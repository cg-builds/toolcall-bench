# Architecture

Toolcall Bench is three small Node.js programs with no npm dependencies. A runner (`bench/run.mjs`) sends coding-agent prompts to local models in Ollama, either directly or through a repair relay (`relay/toolcall-relay.mjs`), scores the first tool call of each reply and appends one JSON line per run to `results/raw/`. A report builder (`bench/report.mjs`) then turns those lines into `summary.md`, `summary.csv` and `chart.svg`. Everything runs on one machine against `127.0.0.1`.

## System context

```mermaid
flowchart TB
    dev(["Developer at the terminal"])
    opencode["OpenCode (agent tool, not part of this repo)"]

    subgraph repo["toolcall-bench"]
        run["Runner<br/>bench/run.mjs"]
        relay["Relay<br/>relay/toolcall-relay.mjs<br/>127.0.0.1:11435"]
        report["Report builder<br/>bench/report.mjs"]
        raw[("results/raw/*.jsonl")]
        out["results/summary.md<br/>summary.csv, chart.svg"]
    end

    ollama["Ollama<br/>127.0.0.1:11434"]

    dev -->|"npm run bench, npm run report"| repo
    run -->|"relay condition: streamed chat,<br/>/__proxy/health before and after"| relay
    run -->|"direct condition: streamed chat;<br/>always: /api/version, /api/tags, /api/ps"| ollama
    relay -->|"forwards request unchanged"| ollama
    run -->|"append one line per run"| raw
    raw -->|"read only"| report
    report -->|"overwrite"| out
    opencode -.->|"same relay in daily use"| relay
```

The runner talks to Ollama's OpenAI-compatible `/v1/chat/completions` endpoint with `stream: true`, the same way OpenCode does. In the relay condition the only difference is the base URL. OpenCode is shown dotted because it is the reason the relay exists, but the benchmark never involves it.

## Components

```mermaid
flowchart TB
    subgraph bench["bench/"]
        run["run.mjs<br/>CLI, loop, resume, probes"]
        client["client.mjs<br/>chat(): streaming client"]
        score["score.mjs<br/>score(), detectLeak()"]
        schema["schema.mjs<br/>validate()"]
        data["tasks.json<br/>tools/small.json, tools/large.json"]
        report["report.mjs<br/>loadResults(), summarize(), render*"]
    end

    subgraph relaydir["relay/"]
        relay["toolcall-relay.mjs<br/>createRelay(): HTTP server, SSE lines"]
        rewriter["rewriter.mjs<br/>StreamRewriter: onChunk(), end()"]
        parse["parse.mjs<br/>parseCall(), coerce(), partialMarkerSuffix()"]
    end

    subgraph tests["test/"]
        unit["*.test.mjs (node:test)<br/>fake Ollama and relay servers"]
        fixtures["fixtures/raw<br/>recorded qwen3-coder SSE"]
    end

    subgraph results["results/"]
        raw[("raw/*.jsonl")]
        summary["summary.md, summary.csv, chart.svg"]
    end

    run --> client
    run --> score
    run --> data
    score --> schema
    relay --> parse
    relay --> rewriter
    rewriter --> parse
    report -->|"DEFAULTS (model order)"| run
    run --> raw
    raw --> report
    report --> summary
    unit --> fixtures
    unit -.->|"tests"| run
    unit -.->|"tests"| parse
    unit -.->|"tests"| rewriter
```

`report.mjs` imports only `DEFAULTS` from `run.mjs`, to list models in the same order as the runner. The relay does not import anything from `bench/`, so it can be copied back to its live location as one folder.

## One run through the relay

This is the most important path: a single relay run, from the runner's request to the stored JSON line. A direct run is the same without the relay and the two health calls.

```mermaid
sequenceDiagram
    autonumber
    participant R as run.mjs
    participant C as client.mjs chat()
    participant P as toolcall-relay.mjs
    participant O as Ollama
    participant F as results/raw/model.jsonl

    R->>P: GET /__proxy/health (repaired count before)
    R->>C: chat(model, messages, tools, temperature, seed)
    C->>P: POST /v1/chat/completions, stream: true
    P->>O: forward the same body
    O-->>P: SSE chunks
    alt chunk has tool_calls (native call)
        P-->>C: pass chunk through
    else chunk has content
        P->>P: hold back text that could start a function or tool_call marker
        P->>P: once a function marker appears, capture text until it closes
        P->>P: parseCall() against the offered tools, coerce() each value
        P-->>C: one rebuilt tool_calls chunk, or the text if parsing fails
    end
    P-->>C: finish chunk, usage, [DONE]
    Note over C: joins argument chunks per call index,<br/>times first token, 120 s timeout,<br/>never throws (errors go in error)
    C-->>R: toolCalls, text, reasoning, timings, usage, error
    alt connection error
        R->>O: GET /api/version
        R->>P: GET /__proxy/health
        Note over R: Ollama down: stop, resume later.<br/>Relay down: skip the rest of the relay condition.
    end
    R->>P: GET /__proxy/health (repaired count after)
    R->>R: relayRepaired = after > before
    R->>R: score(): ERROR, NO_CALL / LEAKED, WRONG_TOOL, BAD_ARGS, PASS
    R->>F: append one "run" line
```

Two details matter for the results:

- Reasoning deltas (`reasoning`, `reasoning_content` or `thinking`, which the client reads as thinking text) pass through the relay unchanged and are never searched for a leaked call, so through the relay the client's first token is the first thinking chunk, as it is directly. The v1 relay dropped them; milestone M3 changed that and the M4 rerun in `results/m4-rerun/` measured the effect.
- After a repaired call the relay discards further text, and stops reading from Ollama once more than 4000 characters have been dropped.

## Runner pipeline

```mermaid
flowchart TB
    start(["npm run bench"]) --> pre["Preflight: arguments,<br/>Ollama, relay"]
    pre -- "bad arguments: exit 2<br/>Ollama down: exit 1" --> halt(["Nothing run"])
    pre -- "ok, or relay down<br/>(relay condition dropped)" --> models["Each model in turn<br/>(skipped if not pulled)"]
    models --> next["Next run<br/>(skipped if already in the JSONL)"]
    next --> request["chat() and score()"]
    request --> conn{"Connection error?"}
    conn -- "Ollama gone" --> stop(["Stop; the next start resumes"])
    conn -- "relay gone: skip the rest<br/>of the relay condition" --> next
    conn -- no --> append["Append run line<br/>(warn once if num_ctx is not 16384)"]
    append --> combo{"Combination<br/>complete?"}
    combo -- yes --> vary["Append variation line"]
    combo -- no --> next
    vary --> next
```

The report builder is a simpler pipeline. `loadResults()` reads every `.jsonl` file in `results/raw/`, counts lines that are not JSON objects as unreadable, keeps the last copy of a duplicated run, and keeps the variation line with the most runs. `summarize()` groups the runs, and three renderers write the outputs. The latency medians leave out each model's earliest run, which includes loading the model.

## Data model

There is no database. Each model has one append-only JSONL file with two kinds of line.

| Line | Key fields | Notes |
| --- | --- | --- |
| `kind: "run"` | `model`, `condition`, `toolset`, `temperature`, `task`, `run` | `seed` is `run + 1`. `outcome` is one of `PASS`, `WRONG_TOOL`, `BAD_ARGS`, `LEAKED`, `NO_CALL`, `ERROR`. Also `callCount`, `tool`, `args`, `reason`, `leakFormat`, `timings`, `usage`, `relayRepaired` (`null` when the relay health check failed), `ollamaVersion`, `modelDigest`, `numCtx`, `kvCacheType`, `outputHash`, `toolCalls`, and the first 500 characters of text as `textHead` |
| `kind: "variation"` | `model`, `condition`, `toolset`, `temperature`, `task` | `runs`, `distinct` (number of different output hashes), `varied` (`null` when there was only one run) |

The runner resumes on the run key, and the report de-duplicates on the same key plus the model.

## Trust boundaries

| Boundary | Risk | Where it is handled |
| --- | --- | --- |
| Network listener of the relay | Other machines sending requests through it | `relay/toolcall-relay.mjs`: listens on `127.0.0.1` only |
| Request body arriving at the relay | Body that is not JSON, or has no tools | `handleChat()`: forwards it unchanged instead of failing |
| Ollama unreachable from the relay | Hung or broken client | `forward()` and `handleChat()`: answer `502` with a JSON error |
| Model text after a repaired call | Endless output holding the connection open | `onContent()`: destroys the upstream request after 4000 dropped characters |
| Leaked tool-call text | Calling a tool the client never offered | `parseCall()` in `relay/parse.mjs`: returns `null` for names not in the request's tools |
| Streamed reply arriving at the runner | Slow, broken or malformed stream | `chat()` in `bench/client.mjs`: 120 s timeout, bad JSON and missing `[DONE]` become `error`, never a throw |
| Tool call arguments from the model | Invalid JSON, wrong types, wrong values | `score()` in `bench/score.mjs` and `validate()` in `bench/schema.mjs` |
| Model names used as file names | `:` and `/` are not valid on Windows | `fileFor()` in `bench/run.mjs`: replaces them with `_` |
| Evidence in `results/raw/` | Results lost or edited | `run.mjs` only appends; `report.mjs` only reads that folder, and a test checks nothing is written there |
| Recorded KV cache type | Ollama's API does not report it | `kvCacheTypeFrom()` in `bench/run.mjs`: read from the runner's own environment, `unknown` when unset |

## Where to look in the code

| Question | Open |
| --- | --- |
| How is a leaked Qwen call turned into a real one? | `relay/parse.mjs`, `parseCall()` and `coerce()` |
| How does the relay rewrite a stream without delaying plain text? | `relay/rewriter.mjs`, `StreamRewriter.onContent()` and `partialMarkerSuffix()` in `relay/parse.mjs` |
| How are chunked tool-call arguments joined? | `bench/client.mjs`, `chat()` |
| How is one reply turned into an outcome? | `bench/score.mjs`, `score()` and `detectLeak()` |
| Which schema rules are checked? | `bench/schema.mjs`, `validate()` (type, required, enum) |
| What counts as a pass for each task? | `bench/tasks.json` (`accept` and `checks`) |
| How does resume work? | `bench/run.mjs`, `readExisting()` and the `done` set in `runBench()` |
| How is "the relay repaired it" detected? | `bench/run.mjs`, the `before` and `after` health calls in `runBench()` |
| How are duplicates and load runs handled in the report? | `bench/report.mjs`, `loadResults()` and `withoutLoadRuns()` |
| How is the chart drawn without a library? | `bench/report.mjs`, `renderSvg()` |
| How do the tests avoid a live Ollama? | `test/run.test.mjs` and `test/client.test.mjs` (fake servers replaying `test/fixtures/raw`) |

The reasons behind these choices are in [decisions.md](decisions.md).
