# Architecture

Toolcall Bench is three small Node.js programs with no npm dependencies, plus two diagnostic tools. A runner (`bench/run.mjs`) sends coding-agent prompts to local models in Ollama, either directly or through a repair relay (`relay/toolcall-relay.mjs`), scores the first tool call of each reply and appends one JSON line per run to `results/raw/`. A report builder (`bench/report.mjs`) then turns those lines into `summary.md`, `summary.csv`, `chart.svg` and a one-page `report.html`. The diagnostic tools (`bench/capture.mjs`, `bench/probe-parser.mjs`) send the runner's request for one case and save the raw reply bytes; they were used for the M6 to M8 studies. Everything runs on one machine against `127.0.0.1`.

## Entry points

| Command | File | What it does |
| --- | --- | --- |
| `npm run bench` | `bench/run.mjs` | Runs the benchmark grid and appends to `<out>/<model>.jsonl` (default `results/raw/`) |
| `npm run report` | `bench/report.mjs` | Reads every `.jsonl` in `--in` (default `results/raw/`) and writes the four outputs to `--out` (default `results/`) |
| `npm run relay` | `relay/toolcall-relay.mjs` | Starts the relay on `127.0.0.1:${QTP_PORT:-11435}` |
| `node bench/capture.mjs` | `bench/capture.mjs` | Captures one case into `<out>/<case>/` (default `results/m6-empty/`) |
| `node bench/probe-parser.mjs` | `bench/probe-parser.mjs` | Builds a variant tool set, captures one case with it, and adds a raw `/api/generate` reply (default `results/m7-parser/`) |
| `npm test`, `npm run lint`, `tools\check.cmd` | `test/*.test.mjs`, `tools/lint.mjs`, `tools/check.ps1` | Unit tests, syntax check, and both together |

The scripts in `results/m*/` (for example `results/m8-routing/grid/compare.mjs`) are one-off analysis scripts kept next to the data they read. They are not part of the package scripts.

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
        out["results/summary.md<br/>summary.csv, chart.svg, report.html"]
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
        capture["capture.mjs<br/>captureCase()"]
        probe["probe-parser.mjs<br/>buildVariant(), probeCase()"]
        prompts["prompts/strict.txt<br/>modelfiles/*.Modelfile"]
    end

    subgraph relaydir["relay/"]
        relay["toolcall-relay.mjs<br/>createRelay(): HTTP server, SSE lines"]
        rewriter["rewriter.mjs<br/>StreamRewriter: onChunk(), end()"]
        parse["parse.mjs<br/>parseCall(), coerce(), partialMarkerSuffix()"]
    end

    subgraph tests["test/"]
        unit["*.test.mjs (node:test)<br/>fake Ollama and relay servers"]
        fixtures["fixtures/raw, raw-gpt-oss<br/>recorded SSE; relay-golden"]
    end

    subgraph results["results/"]
        raw[("raw/*.jsonl")]
        summary["summary.md, summary.csv,<br/>chart.svg, report.html"]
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
    run -.->|"--system file"| prompts
    capture -->|"benchRequest(), readJson()"| run
    capture -->|"buildBody()"| client
    probe --> capture
    probe --> data
    unit --> fixtures
    unit -.->|"tests"| run
    unit -.->|"tests"| parse
    unit -.->|"tests"| rewriter
```

`report.mjs` imports only `DEFAULTS` from `run.mjs`, to list models in the same order as the runner. `capture.mjs` imports `benchRequest()` from `run.mjs` and `buildBody()` from `client.mjs`, so a captured body is the one the benchmark sends. The relay does not import anything from `bench/`, so it can be copied back to its live location as one folder. The Modelfile is not read by any code; it is the input to `ollama create` for the M8 derived model.

`test/fixtures/raw/` holds 12 recorded qwen3-coder:30b streams and `test/fixtures/raw-gpt-oss/` holds 3 recorded gpt-oss:20b streams. `test/fixtures/relay-golden/` holds what the relay sent for each of those 15 inputs before the M2 refactor. `test/relay.test.mjs` checks that the relay still sends exactly that, apart from random call ids and, for gpt-oss, the reasoning chunks that M3 now passes through.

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
- The relay only rewrites `POST /v1/chat/completions` requests whose JSON body has a non-empty `tools` array. Other requests, and bodies that are not JSON, are forwarded unchanged. A non-streaming request (`stream` not true) is repaired once on the whole reply, in `handleChat()`. The runner always streams.

## Runner pipeline

```mermaid
flowchart TB
    start(["npm run bench"]) --> pre["Preflight: arguments,<br/>Ollama, relay"]
    pre -- "bad arguments: exit 2<br/>Ollama down: exit 1" --> halt(["Nothing run"])
    pre -- "ok, or relay down<br/>(relay condition dropped)" --> models["Each model in turn<br/>(skipped if not pulled, or if its file<br/>holds runs with another system prompt)"]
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

With `--quick` the runner uses 1 run, temperature 0.1 and the small tool set. Note that a `--quick` run into a folder that already holds full runs adds `variation` lines with `runs: 1` for every combination, even though every run is skipped. The report keeps the variation line with the most runs, so its output does not change, but the file does. Use a separate `--out` folder (`results/tmp/` is in `.gitignore`).

The report builder is a simpler pipeline. `loadResults()` reads every `.jsonl` file in `results/raw/`, counts lines that are not JSON objects as unreadable, keeps the last copy of a duplicated run, and keeps the variation line with the most runs. `summarize()` groups the runs, and three renderers write the outputs. The latency medians leave out each model's earliest run, which includes loading the model.

## Diagnostic tools

`captureCase()` in `bench/capture.mjs` validates its options and refuses an existing case folder before it sends anything. It reads the Ollama version and model digest, posts the body built by `buildBody(benchRequest(...))` with `node:http` so the reply bytes are not decoded, and writes `request.json`, `stream.sse` and `meta.json`. It does no scoring. A timeout here is an idle timeout: 120 s with no bytes ends the capture.

`probeCase()` in `bench/probe-parser.mjs` first builds a variant tool set from `bench/tools/<base>.json` (`--add` from `large.json`, `--drop`, `--rename`, `--rename-prop`), throwing on any unknown or duplicate name. It passes that set to `captureCase()` and writes `tools.json`. It then sends the same prompt to `/api/generate` with `raw: true`, written from mistral-small3.2's template with the tools JSON in Ollama's Go key order (`rawGenerateBody()`), and writes `raw.json` with both replies and a token count comparison. Its default system prompt is `bench/prompts/strict.txt`. `--dry-run` prints the variant tool names and sends nothing.

## Data model

There is no database. Each model has one append-only JSONL file with two kinds of line.

| Line | Key fields | Notes |
| --- | --- | --- |
| `kind: "run"` | `model`, `condition`, `toolset`, `temperature`, `task`, `run` | `seed` is `run + 1`. `outcome` is one of `PASS`, `WRONG_TOOL`, `BAD_ARGS`, `LEAKED`, `NO_CALL`, `ERROR`. Also `callCount`, `tool`, `args`, `reason`, `leakFormat`, `timings`, `usage`, `relayRepaired` (`null` when the relay health check failed), `ollamaVersion`, `modelDigest`, `numCtx`, `kvCacheType`, `outputHash`, `toolCalls`, and the first 500 characters of text as `textHead`. With `--system`, also `promptFile` and `promptSha` (first 12 hex characters of the sha256 of the prompt text) |
| `kind: "variation"` | `model`, `condition`, `toolset`, `temperature`, `task` | `runs`, `distinct` (number of different output hashes), `varied` (`null` when there was only one run) |

The runner resumes on the run key, and the report de-duplicates on the same key plus the model. Because resume matches on the run key alone, the runner will not add to a file whose runs have a different `promptSha` (or none, when the new run has one).

A capture folder holds `request.json` (the exact body bytes), `stream.sse` (the exact reply bytes) and `meta.json` (case, model, task, tool set, temperature, seed, URL, Ollama version, model digest, start time, total time, HTTP status and headers, byte count, sha256 of the reply, error). A probe folder adds `tools.json` and `raw.json`.

## Trust boundaries

| Boundary | Risk | Where it is handled |
| --- | --- | --- |
| Network listener of the relay | Other machines sending requests through it | `relay/toolcall-relay.mjs`: listens on `127.0.0.1` only, and always forwards to `127.0.0.1` |
| Size of a chat body sent to the relay | One request holding a lot of memory, since chat bodies are buffered whole | `readChatBody()`: bodies over 8 MB are read to the end, discarded, and answered with `413` |
| Request body arriving at the relay | Body that is not JSON, or has no tools | `handleChat()`: forwards it unchanged instead of failing |
| Headers passed through the relay | Connection headers from one hop confusing the next, for example `transfer-encoding` next to the relay's own `content-length` | `withoutHopByHop()`: removes `connection`, `keep-alive`, `transfer-encoding`, `upgrade` and `proxy-connection` both ways |
| Client hanging up mid-reply | Ollama keeps generating, and holding the GPU, for nobody | `closeUpstreamWhenClientLeaves()`: destroys the upstream request when the client closes first |
| Ollama unreachable from the relay | Hung or broken client | `forward()` and `handleChat()`: answer `502` with a JSON error, through `sendProxyError()`, which writes nothing once the reply has ended |
| Late upstream chunks after the reply ended | Write-after-end crashing the relay | `pipeRewrittenStream()`: `canWrite()` checks before every write |
| Model text after a repaired call | Endless output holding the connection open | `onContent()`: destroys the upstream request after 4000 dropped characters |
| Leaked tool-call text | Calling a tool the client never offered | `parseCall()` in `relay/parse.mjs`: returns `null` for names not in the request's tools |
| Streamed reply arriving at the runner | Slow, broken or malformed stream | `chat()` in `bench/client.mjs`: 120 s timeout, bad JSON and missing `[DONE]` become `error`, never a throw |
| Tool call arguments from the model | Invalid JSON, wrong types, wrong values | `score()` in `bench/score.mjs` and `validate()` in `bench/schema.mjs` |
| CLI arguments | Bad conditions, tool sets, temperatures or run counts; a missing or empty `--system` file | `parseCli()` and `loadSystemPrompt()` in `bench/run.mjs`: throw a readable message, and the CLI exits 2 before any request |
| Model names used as file names | `:` and `/` are not valid on Windows | `fileFor()` in `bench/run.mjs`: replaces every character outside `A-Za-z0-9._-` with `_` |
| Case names used as folder names | Path traversal, or overwriting an earlier capture | `captureCase()` in `bench/capture.mjs`: allows only `A-Za-z0-9._-`, refuses an existing folder, and accepts only `http://` URLs |
| Variant tool sets | A typo silently sending the base tool set | `buildVariant()` in `bench/probe-parser.mjs`: throws on unknown, duplicate or invalid names |
| Evidence in `results/raw/` | Results lost or edited | `run.mjs` only appends; `report.mjs` only reads that folder, and a test checks nothing is written there |
| Recorded KV cache type | Ollama's API does not report it | `kvCacheTypeFrom()` in `bench/run.mjs`: read from the runner's own environment, `unknown` when unset |

## Configuration

There is no config file and nothing reads a `.env` file. The code reads these environment variables:

| Variable | Default | Read in | Used for |
| --- | --- | --- | --- |
| `BENCH_OLLAMA_URL` | `http://127.0.0.1:11434` | `runBench()`, `captureCase()`, `probeCase()` | Ollama base URL |
| `BENCH_RELAY_URL` | `http://127.0.0.1:11435` | `runBench()` | Relay base URL for the `relay` condition |
| `OLLAMA_KV_CACHE_TYPE` | `unknown` | `kvCacheTypeFrom()` in `bench/run.mjs` | Recorded in each run line only |
| `QTP_PORT` | `11435` | `relay/toolcall-relay.mjs` when started directly | Relay listen port |
| `QTP_UPSTREAM_PORT` | `11434` | same | Ollama port the relay forwards to |
| `QTP_LOG` | unset (no log) | same | Relay log file path |

Fixed values in code: the 120 s client timeout (`TIMEOUT_MS` in `bench/client.mjs`), the 5 s probe timeout for `/api/version`, `/api/tags`, `/api/ps` and `/__proxy/health`, the expected context size 16384 (`NUM_CTX` in `run.mjs` and `report.mjs`), the 8 MB relay body cap and the 4000-character suppression limit. The context size itself is set on the Ollama server (`OLLAMA_CONTEXT_LENGTH`); the runner only reads it from `/api/ps` and warns when it differs.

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
| How is the one-page report built? | `bench/report.mjs`, `renderHtml()` (inline CSS and SVG, no scripts) |
| How do the tests avoid a live Ollama? | `test/run.test.mjs` and `test/client.test.mjs` (fake servers replaying `test/fixtures/raw`) |
| How is one case captured byte for byte? | `bench/capture.mjs`, `captureCase()` and `post()` |
| How are one-variable tool set changes built? | `bench/probe-parser.mjs`, `buildVariant()` and `rawGenerateBody()` |

The reasons behind these choices are in [decisions.md](decisions.md).
