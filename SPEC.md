# toolcall-bench: SPEC

## Goal
Measure how reliably local models in Ollama make correct tool calls on coding-agent tasks, and how much a small repair relay improves them. For developers running local agents (OpenCode and similar) who need to know which model to trust.

The headline result: correct tool-call rate per model, direct to Ollama vs through the relay.

## Scope (v1)
- **Relay:** a copy of `qwen-toolcall-proxy.mjs` as `relay/toolcall-relay.mjs`. Same behavior; ports and log path set by environment variables; logs off by default. The live copy in `~/.config/opencode` is not touched.
- **Benchmark runner:** `bench/run.mjs` sends each task to each model under each condition and records one result per run.
- **Report:** `bench/report.mjs` turns raw results into `results/summary.md`, `results/summary.csv` and `results/chart.svg`.
- **Write-up:** `README.md` (what it is, how to run, results chart) and `docs/writeup.md` (portfolio piece).

## Out of scope
- Cloud models, fine-tuning, a UI.
- Extending the relay to formats other than Qwen's `<function=...>` leak. v1 reports each model's failure types; a relay fix for them is a v2 idea driven by those findings.
- Multi-turn agent loops. v1 measures the first tool call of a task.

## Stack and constraints
- Node.js 24, ES modules (`.mjs`), **no npm dependencies**. Tests use the built-in `node:test`.
- Talks to Ollama's OpenAI-compatible endpoint `/v1/chat/completions` with `stream: true`, the same way OpenCode does.
- Windows 11 is the dev machine; code must also run on macOS and Linux (use `node:path`, no shell-specific calls).
- Never commit `service.json`, relay logs, or anything from `~/.config/opencode` other than the relay source.

## Models
| Model | Size | Why |
| --- | --- | --- |
| qwen3-coder:30b | 17.3 GB | The model the relay was built for |
| qwen3.8:27b | 16.5 GB | Newer Qwen, same family |
| gpt-oss:20b | 12.8 GB | OpenAI's open model, documented tool calling |
| mistral-small3.2:24b | 14.1 GB | Vendor claims improved function calling |

All runs use the same context size (`num_ctx` 16384) and record the Ollama version, model digest and KV cache type, so results are reproducible.

## Conditions
- **direct:** model to Ollama on 11434.
- **relay:** model through the relay on 11435.
- **Tool sets:** `small` (5 core agent tools: glob, read, grep, list, bash) and `large` (about 25 realistic agent tools, written for this repo, no third-party schemas copied).
- **Temperatures:** 0.1 and 0.7.
- **Runs:** 5 per combination, with a fixed seed per run index. `--quick` does 1 run, 1 temperature, small tool set.

## Tasks
`bench/tasks.json`: about 12 tasks, each with a system prompt, a user prompt, the acceptable tool names, and argument checks. Examples:
- "Find all GDScript files" expects `glob` with a pattern containing `*.gd`.
- "Open project.godot" expects `read` with a path ending in `project.godot`.
- "Run the tests" expects `bash`.
- "What are the next steps on this project?" accepts any read-only tool (open-ended, like the current test).

## Scoring (one outcome per run)
| Outcome | Meaning |
| --- | --- |
| `PASS` | A real tool call (native or repaired by the relay), acceptable tool, args are valid JSON, required args present, types match the schema, task checks pass |
| `WRONG_TOOL` | A real call, but not an acceptable tool for the task |
| `BAD_ARGS` | Right tool, but args are invalid JSON, missing, wrong type, or fail a task check |
| `LEAKED` | Tool-call syntax appeared in plain text instead of a real call |
| `NO_CALL` | Text only, no attempt to call a tool |
| `ERROR` | HTTP error, timeout (120 s) or malformed stream |

Each result also records: whether the relay repaired it, latency to first token and total, and output token count when Ollama reports it.

## Files
```
relay/toolcall-relay.mjs      the relay (from qwen-toolcall-proxy.mjs)
relay/parse.mjs               parseCall / coerce, split out so they can be unit tested
bench/run.mjs                 CLI runner: --models --conditions --toolsets --temps --runs --quick --out
bench/client.mjs              streaming chat client, returns {toolCalls, text, timings, usage}
bench/score.mjs               classifies one response into an outcome
bench/schema.mjs              minimal JSON-schema check: type, required, enum
bench/tools/small.json        tool set definitions
bench/tools/large.json
bench/tasks.json              tasks and their checks
bench/report.mjs              results/raw/*.jsonl -> summary.md, summary.csv, chart.svg
test/*.test.mjs               unit tests (parse, schema, score, report) with recorded sample responses
results/raw/                  one JSONL file per model (committed: it is the evidence)
tools/check.cmd, check.ps1    project check
```

## Edge cases that must be handled
- Ollama not running, or the relay not running for the relay condition: say so clearly and skip that condition, do not crash.
- A model that is not pulled: skip it with a message.
- Streamed tool calls whose arguments arrive in several chunks: join them before parsing.
- More than one tool call in a response: score the first, record the count.
- Thinking or reasoning text before the call (gpt-oss): not counted as a leak.
- Interrupted run: `run.mjs` resumes, skipping results already in the JSONL file.
- Run models one at a time, in order, so Ollama never swaps models mid-run.
- Seeds: the recorded samples in `test/fixtures/raw/` show identical outputs for different seeds at temperature 0.7 (runs 01, 05, 09). Before the full run, check whether `/v1/chat/completions` honors `seed` (or needs `options.seed` on `/api/chat`), and record in each result whether repeated runs actually varied.

## Recorded samples
`test/fixtures/raw/` holds 12 real streamed responses from qwen3-coder:30b, direct to Ollama, temperature 0.7, small tool set (`index.jsonl` lists prompt and kind for each). 8 of 12 leaked the tool call as text. Unit tests use these instead of live calls.

## Milestones
1. **Repo skeleton:** folders, `package.json` (scripts: `test`, `lint`), relay copied in with `parse.mjs` split out, unit tests for `parseCall` and `coerce` using real leaked samples. Check passes.
2. **Scoring:** `schema.mjs`, `score.mjs`, tool sets, `tasks.json`, unit tests for every outcome using recorded sample responses.
3. **Runner:** `client.mjs` and `run.mjs` with all flags, resume, skip logic. `--quick` works against your Ollama.
4. **Report:** `report.mjs` builds the table, CSV and an SVG bar chart (pass rate per model, direct vs relay) with no dependencies.
5. **Full run:** pull the two new models, run everything (expect a few hours; run it overnight), commit `results/`.
6. **Write-up:** README with the chart and how to reproduce; `docs/writeup.md` with the problem, method, results, the one headline number, limits, and next steps.

## Done means
- `npm run bench -- --quick` finishes against a running Ollama and writes results.
- `npm run report` produces `summary.md`, `summary.csv` and `chart.svg` from those results.
- `tools\check.cmd` passes on a clean checkout.
- README shows the chart from the full run, and every number in `docs/writeup.md` can be traced to `results/`.
