# Toolcall Bench

Toolcall Bench measures how often local Ollama models make a correct first tool call on short coding-agent tasks, sent directly to Ollama and through a small relay that rebuilds Qwen tool calls leaked as text. Every published number is rebuilt by one command from append-only JSONL files committed in `results/`, and the whole project runs on Node.js built-ins with no npm dependencies.

## Demo

[![Toolcall Bench explainer: a live run of qwen3-coder:30b direct and through the relay, a leaked call replayed through the relay, and the report page](docs/media/toolcall-bench-explainer-preview.webp)](docs/media/toolcall-bench-explainer.mp4)

**47-second explainer:** [docs/media/toolcall-bench-explainer.mp4](docs/media/toolcall-bench-explainer.mp4) (1920x1080, no sound, with captions).

The benchmark run in the video is live: `node bench/run.mjs --models qwen3-coder:30b --conditions direct,relay --quick` (12 tasks, small tool set, t=0.1, one seed) on Ollama 0.40.21 with `OLLAMA_CONTEXT_LENGTH=16384`, through `relay/toolcall-relay.mjs`, written to a scratch folder that is not committed. In that run 4 of 12 passed directly and 8 of 12 through the relay; the published figures come from the 1,920 committed runs, not from this one. The side by side replays the recorded stream `test/fixtures/raw/qwen3-coder-01-leaked.sse` chunk by chunk through the relay's `StreamRewriter`; the "holding back" note is a label added for the video. The report scene is the real output of `node bench/report.mjs` and the generated `results/report.html`.

| | |
| --- | --- |
| ![A live run: per-run outcomes, then the tally by condition](docs/img/bench-run.png) | ![A leaked qwen3-coder call as text, and the same stream as one tool call through the relay](docs/img/relay-repair.png) |
| ![The generated report page](docs/img/report.png) | |

## Tech stack

- **Runtime:** Node.js. `package.json` declares `"engines": { "node": ">=22" }`; the tests in this README were run on Node.js 24.21.0.
- **Languages:** JavaScript as ES modules (`.mjs`, `"type": "module"`). PowerShell and a `.cmd` wrapper for the project check (`tools/check.ps1`, `tools/check.cmd`).
- **Frameworks and libraries:** none. `package.json` has no `dependencies` or `devDependencies`. The code uses `node:http`, `node:fs`, `node:crypto`, `node:path`, `node:url`, `node:util` (`parseArgs`), `node:child_process` (lint only) and the global `fetch`.
- **Storage:** no database. Results are JSONL files, one per model (`results/raw/*.jsonl`). Captures are plain files (`request.json`, `stream.sse`, `meta.json`).
- **Models and providers:** a local Ollama server, called on its OpenAI-compatible `/v1/chat/completions` endpoint with `stream: true`. Default models in `bench/run.mjs`: `qwen3-coder:30b`, `qwen3.8:27b`, `gpt-oss:20b`, `mistral-small3.2:24b`. The diagnostic tools default to `mistral-small3.2:24b`. A derived model, `mistral-small3.2-ministral:24b`, is defined by `bench/modelfiles/mistral-small3.2-ministral.Modelfile`.
- **Testing and tooling:** `node:test` (136 tests in `test/*.test.mjs`), a syntax-only lint (`tools/lint.mjs`, runs `node --check` on every `.mjs` file), and `tools\check.cmd`, which runs lint and tests and ends with `CHECK: PASS` or `CHECK: FAIL`.

## Architecture and data flow

`bench/run.mjs` reads the 12 tasks in `bench/tasks.json` and a tool set (`bench/tools/small.json` with 5 tools or `bench/tools/large.json` with 25), and for each model, condition, tool set, temperature, task and seed it sends one streamed chat request. In the `direct` condition the request goes to Ollama on `127.0.0.1:11434`. In the `relay` condition it goes to `relay/toolcall-relay.mjs` on `127.0.0.1:11435`, which forwards the body to Ollama and rewrites the reply stream: text that starts with `<function=NAME>` is held back, parsed against the offered tools and sent on as one OpenAI `tool_calls` chunk.

`bench/client.mjs` joins the streamed chunks into tool calls, text, reasoning, timings and usage, and never throws. `bench/score.mjs` turns that into exactly one outcome (`PASS`, `WRONG_TOOL`, `BAD_ARGS`, `LEAKED`, `NO_CALL` or `ERROR`) based on the first tool call, and the runner appends one line to `results/raw/<model>.jsonl`. `bench/report.mjs` reads those files and writes `summary.md`, `summary.csv`, `chart.svg` and a one-page `report.html`. Two diagnostic tools, `bench/capture.mjs` and `bench/probe-parser.mjs`, send the same request body for a single case and save the raw bytes of the reply.

| Step | Component | Files | Input | Output |
| --- | --- | --- | --- | --- |
| 1 | Runner CLI | `bench/run.mjs` (`parseCli`, `runBench`) | CLI flags, `bench/tasks.json`, `bench/tools/*.json`, optional `--system` file | One request per run, in a fixed order |
| 2 | Request builder | `bench/run.mjs` (`benchRequest`), `bench/client.mjs` (`buildBody`) | Model, task, tools, temperature, seed, system prompt | `/v1/chat/completions` body with `stream: true` |
| 3 | Relay (relay condition only) | `relay/toolcall-relay.mjs`, `relay/rewriter.mjs`, `relay/parse.mjs` | Request body; SSE stream from Ollama | The same stream, with a leaked `<function=...>` call rebuilt as `tool_calls` |
| 4 | Streaming client | `bench/client.mjs` (`chat`) | SSE stream from Ollama or the relay | `{ toolCalls, text, reasoning, timings, usage, error }` |
| 5 | Scorer | `bench/score.mjs` (`score`, `detectLeak`), `bench/schema.mjs` (`validate`) | Client result, task, offered tools | One outcome plus `callCount`, `tool`, `args`, `reason`, `leakFormat` |
| 6 | Evidence store | `bench/run.mjs` (`appendFileSync`) | Scored run plus Ollama version, model digest, `numCtx`, KV cache type | One `run` line per run, one `variation` line per complete combination, in `results/raw/<model>.jsonl` |
| 7 | Report builder | `bench/report.mjs` (`loadResults`, `summarize`, `render*`) | Every `.jsonl` file in `--in` | `summary.md`, `summary.csv`, `chart.svg`, `report.html` in `--out` |

```mermaid
flowchart LR
    cli["1 Runner CLI<br/>bench/run.mjs"] --> build["2 Request builder<br/>benchRequest, buildBody"]
    build -->|"relay"| relay["3 Relay<br/>relay/*.mjs :11435"]
    build -->|"direct"| ollama["Ollama :11434"]
    relay --> ollama
    ollama --> relay
    ollama -->|"direct"| client["4 Streaming client<br/>bench/client.mjs"]
    relay --> client
    client --> score["5 Scorer<br/>score.mjs, schema.mjs"]
    score --> raw[("6 results/raw/*.jsonl")]
    raw --> report["7 Report builder<br/>bench/report.mjs"]
    report --> out["summary.md, summary.csv,<br/>chart.svg, report.html"]
```

**Patterns in the code:**

- **Streaming state machine without I/O:** `relay/rewriter.mjs`. `StreamRewriter` takes one parsed SSE chunk at a time and returns the chunks to send, moving between `text`, `capturing` and `emitted`, so the repair logic is tested without a server.
- **Hold back only a possible marker:** `relay/parse.mjs`. `partialMarkerSuffix()` keeps back just the tail of the text that could still grow into `<function=` or `<tool_call>`, so plain text is not delayed.
- **Errors as data:** `bench/client.mjs`. `chat()` returns HTTP errors, timeouts (120 s), bad JSON and a missing `[DONE]` in an `error` field instead of throwing, and the scorer maps that to `ERROR`.
- **Append-only log with resume:** `bench/run.mjs`. `readExisting()` loads the run keys already in a model's file and the loop skips them, so an interrupted run continues where it stopped.
- **Derived outputs:** `bench/report.mjs`. Every table, the CSV, the chart and the report page are computed from the JSONL files, which the report only reads.
- **One request builder for every sender:** `bench/run.mjs` `benchRequest()` and `bench/client.mjs` `buildBody()` are imported by `bench/capture.mjs`, so a captured request has the same body the benchmark sends.
- **Repair detection by counter:** `bench/run.mjs` reads the relay's `/__proxy/health` before and after each relay run, and `relayRepaired` is true when `repaired` went up.
- **Server factory for tests:** `relay/toolcall-relay.mjs`. `createRelay()` returns an `http.Server` that is not listening yet, so tests start it on any port against a fake Ollama.

## Results

All numbers below were rebuilt with `node bench/report.mjs --in <raw folder> --out <scratch folder>`, and the output was byte-identical to the committed `summary.md`, `summary.csv` and `chart.svg` for every source listed. Shared conditions unless stated: one machine, Ollama 0.40.6, `numCtx` 16384, KV cache type `q8_0`, 12 tasks, small and large tool sets, temperatures 0.1 and 0.7, seeds 1 to 5, so 240 runs per model and condition.

![Tool-call pass rate by model, direct vs relay](results/chart.svg)

| Metric | Result | Conditions | Source |
| --- | --- | --- | --- |
| qwen3-coder:30b pass rate, direct vs relay | 37.9% vs 83.8% (+45.8 pp) | 240 runs each, v1 relay, tasks.json system prompt | `results/summary.md` from `results/raw/` |
| qwen3.8:27b pass rate, direct vs relay | 87.9% vs 87.9% | as above | `results/summary.md` |
| gpt-oss:20b pass rate, direct vs relay | 95.4% vs 95.4% | as above | `results/summary.md` |
| mistral-small3.2:24b pass rate, direct vs relay | 65.8% vs 65.8% | as above | `results/summary.md` |
| qwen3-coder:30b runs that leaked the call as text (direct) | 129 of 240 (53.8%) | as above | `results/summary.md` |
| Relay repairs | 130 of 960 relay runs, all qwen3-coder:30b; 112 of those passed | as above | `results/summary.md` |
| Median first-token time through the relay after reasoning passthrough (M4) | gpt-oss:20b 46 ms relay vs 47 ms direct; qwen3.8:27b 116 ms vs 117 ms | 960 runs (2 models, 240 per condition); first run per model left out. The v1 relay figures were 357 ms vs 53 ms and 557 ms vs 120 ms | `results/m4-rerun/summary.md`, `results/summary.md` |
| mistral-small3.2:24b pass rate with a stricter system prompt (M5) | 65.8% with the tasks.json prompt vs 85.4% with `bench/prompts/strict.txt` | direct only, 240 runs each, same day | `results/m5-mistral/baseline/summary.md`, `results/m5-mistral/strict/summary.md` |
| PASS count with Ollama's `ministral` parser (M8 Route A) | 200 of 240 (derived model) vs 196 of 240 (base model) | direct, strict prompt, back to back; the derived model also had 2 HTTP 500 errors. With nothing changed, an earlier same-day base run and the base control differed in 15 of 240 outcomes, so +4 PASS is within run-to-run noise | `results/m8-routing/grid/base/summary.md`, `results/m8-routing/grid/ministral/summary.md`, `results/m8-routing/grid/comparison.md` |

The full tables (outcomes, tool sets, temperatures, leak formats, variation, latency) are in [results/summary.md](results/summary.md) and [results/summary.csv](results/summary.csv). [results/report.html](results/report.html) puts the headline figures, both charts and the per-condition table on one page; download it and open it in a browser, since GitHub shows HTML files as source. The method and the M5 to M8 follow-up studies are in [docs/writeup.md](docs/writeup.md).

## Quickstart

### Prerequisites

- Node.js 22 or newer (`engines` in `package.json`). Verified here on 24.21.0. There are no npm packages, so there is no install step.
- Ollama listening on `127.0.0.1:11434`. The published results used Ollama 0.40.6. Start the Ollama server with `OLLAMA_CONTEXT_LENGTH=16384` in its environment (the runner warns when a model loads with another context size) and with `OLLAMA_KV_CACHE_TYPE` set (the results used `q8_0`).
- The models you want to run, for example:

```bash
ollama pull qwen3-coder:30b
```

```bash
ollama pull qwen3.8:27b
```

```bash
ollama pull gpt-oss:20b
```

```bash
ollama pull mistral-small3.2:24b
```

- Only to reproduce M8 Route A, the derived model (uses the existing `mistral-small3.2:24b` layers):

```bash
ollama create mistral-small3.2-ministral:24b -f bench/modelfiles/mistral-small3.2-ministral.Modelfile
```

### Configure

Nothing in the code reads a `.env` file, so there is no `.env.example`. Settings are plain environment variables, all optional:

| Variable | Required | Default | Purpose |
| --- | --- | --- | --- |
| `BENCH_OLLAMA_URL` | No | `http://127.0.0.1:11434` | Ollama base URL for `bench/run.mjs`, `bench/capture.mjs` and `bench/probe-parser.mjs` |
| `BENCH_RELAY_URL` | No | `http://127.0.0.1:11435` | Relay base URL for the `relay` condition in `bench/run.mjs` |
| `OLLAMA_KV_CACHE_TYPE` | No | recorded as `unknown` | Read by `bench/run.mjs` only to record the KV cache type in each run line. Ollama does not report it, so set it to the same value the Ollama server uses |
| `QTP_PORT` | No | `11435` | Port the relay listens on (always `127.0.0.1`) |
| `QTP_UPSTREAM_PORT` | No | `11434` | Ollama port the relay forwards to (host is always `127.0.0.1`) |
| `QTP_LOG` | No | unset, no logging | Relay log file path |

Setting a variable for one command differs by shell:

```bash
OLLAMA_KV_CACHE_TYPE=q8_0 npm run bench -- --quick --out results/tmp/quick
```

```powershell
$env:OLLAMA_KV_CACHE_TYPE = "q8_0"; npm run bench -- --quick --out results/tmp/quick
```

### Run

Start the relay in its own terminal and leave it running. Verified: it starts and answers `GET /__proxy/health`.

```bash
npm run relay
```

Short wiring check: 1 run, temperature 0.1, small tool set, every default model, both conditions (96 runs). Needs Ollama running and the models pulled. Verified on Ollama 0.40.8 with the relay running: 96 runs written, 0 errors, `numCtx` 16384 for every model. This is a smoke check with one seed per task, not a result. `results/tmp/` is in `.gitignore`. Without `--out`, the runner appends to the committed files in `results/raw/`.

```bash
npm run bench -- --quick --out results/tmp/quick
```

Full benchmark (1920 runs with the defaults; needs Ollama and the four models, not run for this README). It resumes where it stopped when restarted.

```bash
npm run bench
```

Runner flags: `--models a,b`, `--conditions direct,relay`, `--toolsets small,large`, `--temps 0.1,0.7`, `--runs 5`, `--quick`, `--out <folder>`, `--system <file>`. If Ollama is not reachable it prints a message and exits 1 (verified). If the relay is down, the relay condition is skipped. A model that is not pulled is skipped with a message.

Build the summary, CSV, chart and report page. The page is one self-contained file with inline CSS and SVG, no scripts and no network requests. Verified: rebuilding from the committed `results/raw/` gives byte-identical files.

```bash
npm run report
```

`node bench/report.mjs --in <folder> --out <folder>` builds a report for another raw folder, for example `results/m4-rerun/raw`.

### Diagnostic tools

Both need Ollama running, except `--dry-run`, which sends nothing. Verified on Ollama 0.40.8: each command below (without `--dry-run`) wrote its case folder and exited 0.

```bash
node bench/capture.mjs --case my-case --task find-definition --toolset large --temp 0.1 --seed 1 --out results/tmp/captures
```

```bash
node bench/probe-parser.mjs --case my-probe --task find-definition --base large --temp 0.1 --seed 1 --rename-prop find_symbol.name=symbol --dry-run
```

### Test

Verified: 136 tests pass in about 2 seconds. They replay recorded streams against local fake servers and never call a live Ollama.

```bash
npm test
```

```bash
npm run lint
```

The project check (lint and tests, Windows):

```powershell
tools\check.cmd
```

## Known limitations

- Only the first tool call of a single-turn request is scored. There is no multi-turn agent loop.
- `bench/schema.mjs` checks only `type`, `required` and `enum`. Other JSON Schema keywords are ignored.
- The relay repairs only Qwen's `<function=NAME><parameter=KEY>...</parameter></function>` format, and only the first such call in a reply. Text after a repaired call is dropped, and the upstream is closed after 4000 dropped characters.
- The relay always forwards to `127.0.0.1`; only the upstream port is configurable.
- `relayRepaired` comes from the relay's shared `repaired` counter, so it is only correct while runs are sequential, which is how the runner works.
- The recorded KV cache type is read from the runner's environment, not from Ollama, and is only right when it matches the server's setting.
- `bench/probe-parser.mjs` builds its raw `/api/generate` prompt from mistral-small3.2's template, whatever `--model` is given.
- `bench/capture.mjs` and `bench/probe-parser.mjs` accept only `http://` URLs.
- The lint is a syntax check. `tools\check.cmd -Fix` passes `--fix` to it, but `tools/lint.mjs` ignores that flag, so nothing is fixed.
- The recorded test streams cover qwen3-coder:30b (12) and gpt-oss:20b (3). Other model formats are tested with hand-written chunks.
- All published results come from one machine with Ollama 0.40.6 and a `q8_0` KV cache.

## Further docs

- [docs/architecture.md](docs/architecture.md): components, data model, entry points, trust boundaries and configuration.
- [docs/decisions.md](docs/decisions.md): design decisions with their reasons and costs.
- [docs/writeup.md](docs/writeup.md): problem, method, results, and the M4 to M8 follow-up studies.
- [SPEC.md](SPEC.md): scope, scoring rules and milestones.
- [results/summary.md](results/summary.md): the full v1 tables.
- Study folders with their own notes: [results/m4-rerun/](results/m4-rerun/summary.md), [results/m5-mistral/](results/m5-mistral/strict/summary.md), [results/m6-empty/](results/m6-empty/findings.md), [results/m7-parser/](results/m7-parser/results.md), [results/m8-routing/](results/m8-routing/grid/comparison.md).
