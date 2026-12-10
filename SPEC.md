# toolcall-bench: SPEC

## Goal
Measure how reliably local models in Ollama make correct tool calls on coding-agent tasks, and how much a small repair relay improves them. For developers running local agents (OpenCode and similar) who need to know which model to trust.

The headline result: correct tool-call rate per model, direct to Ollama vs through the relay.

## Scope (v1)
- **Relay:** a copy of `qwen-toolcall-proxy.mjs` as `relay/toolcall-relay.mjs`. Same behavior; ports and log path set by environment variables; logs off by default. The live copy in `~/.config/opencode` is not touched.
- **Benchmark runner:** `bench/run.mjs` sends each task to each model under each condition and records one result per run.
- **Report:** `bench/report.mjs` turns raw results into `results/summary.md`, `results/summary.csv`, `results/chart.svg` and `results/report.html`.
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
bench/report.mjs              results/raw/*.jsonl -> summary.md, summary.csv, chart.svg, report.html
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

## Milestones v2 (follow-up studies)

These use their own numbering (M1, M2, ...), separate from the v1 milestones 1 to 6 above. M1 to M4 (relay robustness, `StreamRewriter` refactor, reasoning passthrough, the M4 rerun) are recorded in their commits and in `docs/writeup.md` and are not repeated here. M5 and M6 were specified in chat and never committed, so their entries below are reconstructed from the commits, `results/` and `docs/writeup.md`. Work one milestone at a time. M8 is done, and no later milestone is specified yet.

### M5. Why mistral answers with text (done, commit `cb9ec73`)

Reconstructed. Files: `bench/run.mjs` (`--system` flag), `bench/prompts/strict.txt`, `results/m5-mistral/`, `docs/writeup.md`.

1. With no live calls, sort mistral-small3.2:24b's 62 text-only replies from v1 by what they say (`results/m5-mistral/step1/`): says it has no tools, empty reply, asks a question, lists steps.
2. Add `--system <file>` to `bench/run.mjs`. Record the prompt file name and a short sha256 in every result line.
3. Write a stronger system prompt (`bench/prompts/strict.txt`) aimed at the categories found. The tasks and tool sets stay the same.
4. Run mistral direct on the full grid twice on the same day: once with the v1 prompt (`results/m5-mistral/baseline/`) and once with the strict one (`results/m5-mistral/strict/`), 240 runs each.
5. Check with one recorded request whether `tool_choice` has any effect on `/v1/chat/completions` (`results/m5-mistral/tool-choice/`).
6. Add the M5 section to `docs/writeup.md`.

### M6. Where mistral's empty replies go (done, commit `b1b6d9b`)

Reconstructed. Files: new `bench/capture.mjs`, new `test/capture.test.mjs`, `results/m6-empty/`, `docs/writeup.md`.

1. With no live calls, list every empty reply in the M5 data (no text, no tool call, completion tokens used) by prompt, task, tool set and temperature (`results/m6-empty/step1/`).
2. Write `bench/capture.mjs`. It sends the same request body as `bench/run.mjs` for one case and saves `request.json`, the raw stream bytes and `meta.json`. Test it against a local fake server.
3. Method check: send the same prompt to `/api/generate` with `raw: true` to see what the model wrote. Reproduce `/v1` token for token on a PASS control before trusting it (`results/m6-empty/method-check/`). A debug restart of Ollama needs my OK first.
4. Capture the reproducible empty cases plus the control, and record what the model wrote next to what `/v1` delivered (`results/m6-empty/findings.md`).
5. Add the M6 section to `docs/writeup.md`, including what is still unknown.

### M7. Why Ollama drops mistral's tool calls (done, commit `1123287`)

Files: new `bench/probe-parser.mjs`, new `test/probe-parser.test.mjs`, new `results/m7-parser/`, `docs/writeup.md`. Approved change during the milestone: `bench/capture.mjs` got an optional `tools` field, with its existing behavior and tests unchanged.

Background: M6 showed that mistral-small3.2:24b's empty replies are tool calls the model wrote that the `/v1` stream never delivered. With the large tool set at t=0.1, seed 1, the model wrote `find_symbol{"name": "spawn_enemy", "kind": "function"}` (20 tokens) and `todoread` with no arguments object (6 tokens). `/v1` sent neither text nor a tool call, with `finish_reason: "stop"`. The control `grep{...}` has the same shape and the same 3 hidden tokens, and it arrives. In 720 earlier large-set runs `/v1` delivered `todoread` 27 times, always with a JSON arguments object, and never delivered `find_symbol`. Which code drops the calls, and why, is still open.

1. Read the code, no live calls. Find the code in Ollama 0.40.6 that turns mistral's output into `tool_calls` for `/v1/chat/completions` (tool-call parser, template-based detection, streaming buffer). Ask me before downloading or cloning anything. Write down, with file and line references at the 0.40.6 tag, how it detects the start of a call, how it matches the tool name, how it reads arguments, and what it does with output it cannot parse. Give each hypothesis a check that could prove it wrong.
2. Plan controlled live runs that change one thing at a time and reuse `bench/capture.mjs` and the M6 Go key order method for every case. Each run records the request, the raw stream and the raw model output. Show me the plan and the case list, and ask before any live run.
3. Write `bench/probe-parser.mjs`: it builds a variant tool set from `bench/tools/large.json` by name (add, drop, rename) and passes it to `capture.mjs`, so each variant keeps the same request building. Test it with a local fake server: the variant tool set is exactly what was asked for, and the request body otherwise equals what `bench/run.mjs` sends.
4. After my OK, run the cases. For each one, record whether the model wrote the same call (raw output) and whether `/v1` delivered it. Report any ERROR or CUDA crash, never drop it.
5. Sort each hypothesis into confirmed, ruled out, or still open, using only files in `results/m7-parser/`. Do not fix anything, and do not change the relay in this milestone.
6. Add a short M7 section to `docs/writeup.md`: the code path with its references, the case table, and what is confirmed. Update the M6 "still unknown" list only where a case shows the answer.

Acceptance checks:
- [x] Every code claim names a file and line at the 0.40.6 tag.
- [x] Each live case changes one thing from an M6 case and has its request, raw stream and raw model output.
- [x] `probe-parser.mjs` test with a local fake server passes; `bench/run.mjs` is unchanged, and `bench/capture.mjs` behavior and tests are unchanged (see the approved change above).
- [x] `results/raw/`, `results/m5-mistral/` and `results/m6-empty/` are untouched (append only rule).
- [x] The writeup claims no cause that no captured file or code reference shows.

Interview line: "Once I knew the calls were lost inside Ollama, I read the parser and ran one-variable experiments to find exactly which rule threw them away."

### M8. Routing mistral around Ollama's generic tool parser (done, commits `baba1f5` to `34d6236`)

Outcome (details in `results/m8-routing/` and `docs/writeup.md`):
- **Route B** can't carry tool calls for this model. With Go templates off, it has no `tools` capability, and `/v1` returns HTTP 400 before any model load.
- **Route A** keeps the prompt byte-identical and delivers the `find_symbol` calls M7 lost. But it drops calls the model writes without `[ARGS]`. Over a same-session control grid, the net result is +4 PASS.
- **Corrections to the text below,** kept as it was planned:
  - `OLLAMA_GO_TEMPLATE` was never set; it defaults to true.
  - Route B is rejected by the capability check before llama-server, so llama.cpp was never read.
- **Steps added beyond the plan, each with your OK:**
  - the render check covered all 5 inputs and the M7 Go-order prompt
  - the grid got a base-model control run (G1)
  - two follow-ups explained the new drops (`dropped-*.md`, `v1-logprobs-*.md`)

Files: new `bench/modelfiles/mistral-small3.2-ministral.Modelfile`, new `results/m8-routing/` (captures, notes and a small render-check script, like M6's `method-check/`), `docs/writeup.md`.

Background: M7 showed that Ollama 0.40.6 sends mistral-small3.2:24b through the generic parser in `tools/tools.go`. That parser drops any call whose arguments have a top-level `name` key (`tools/tools.go:296-304`) and any call with no arguments object (`:342`), without an error. It is chosen because `OLLAMA_GO_TEMPLATE` is true and the model's config names no parser (`server/routes.go:2910-2923`, `:3282-3285`). *Corrected in M8: the variable is not set and only defaults to true (`envconfig/config.go:177-190`, `:317`). With no GGUF chat template, the branch that applies is `server/routes.go:2922`, which gives the same result.* The relay cannot repair these calls, because Ollama sends nothing for it to repair. M8 tests two ways around that parser, without changing the relay or Ollama.

#### What the code says before any run (read from `v0.40.6`, commit `2476d5e`)

**Route A: `PARSER ministral` in a derived model.**
- A Modelfile `PARSER` line sets `Config.Parser` (`parser/parser.go:134-135`, `server/create.go:90`). `ParserForName("ministral")` returns `MinistralParser` with thinking off (`model/parsers/parsers.go:70-71`).
- With a parser set, the chat still renders mistral's Go template, because only `Config.Renderer` switches the renderer (`server/prompt.go:135-136`, `server/routes.go:2910-2911`). So the prompt should be byte-identical to M7. The generic parser is skipped, because `MinistralParser.HasToolSupport()` is true (`model/parsers/ministral.go:52-54`, `server/routes.go:3283`).
- Format it expects: `[TOOL_CALLS]` then the tool name up to `[ARGS]`, then one balanced JSON value (`ministral.go:125-137`, `:220-256`). `[ARGS]` is a preserved token (`:67-74`), so llama-server emits it as text. The generic path preserves only `[TOOL_CALLS]`, which fits M7's raw output showing no `[ARGS]`.
- The tool name must match exactly (`ministral.go:98-105`, `:291`). The arguments are unmarshaled directly with no wrapper rule (`:296-299`), so `{"name": "spawn_enemy", ...}` should come through.
- Differences that matter for scoring:
  - `Add` ignores `done` (`ministral.go:275`), so a bare `todoread` with no `[ARGS]` or JSON stays buffered and is still dropped without an error.
  - An unknown tool name or arguments that are not valid JSON make `Add` return an error (`:292-298`). `server/routes.go:3335-3338` and `:3398-3400` then cancel the request and send an `error` object. So `todoread{""}` should become an error instead of an empty reply. bench scoring may count that as ERROR rather than NO_CALL.
- Unknown until run: whether mistral really writes `[ARGS]` between the name and the arguments. M6 showed 3 hidden tokens per call but not which ones. If `[ARGS]` is missing, the parser waits forever in `ministralCollectingToolName` (`:233-234`), and every call is dropped, the control included.

**Route B: `OLLAMA_GO_TEMPLATE=false`.**
- With the variable set and false, `shouldUseGoTemplate` returns false (`server/routes.go:2914-2923`, `server/images.go:361-363`). With no parser or renderer, the chat goes to `handleNativeChat` (`server/routes.go:3223-3225`, `:3422`). That hands messages and tools to llama-server, which renders the GGUF's own Jinja `chat_template` and does its own tool-call parsing.
- So Route B changes two things at once, the template and the parser. Its prompt will differ from M7, and its cases are compared to M7 by outcome, not token for token.
- llama-server's parser is llama.cpp `b11669` (`LLAMA_CPP_VERSION`), and its source is not in the Ollama repo. Reading it needs a second shallow clone. Ask first.
- Whether the GGUF has a `tokenizer.chat_template` at all is unknown. Without one, `server/images.go:873-874` warns that responses "may be poorly formatted".
- The variable is server-wide: while it is false, every model on this machine, OpenCode's included, goes native.
- *Corrected in M8 step 1, and confirmed live:*
  - *The GGUF has no `tokenizer.chat_template`. So with the variable false, the model has no `tools` capability (`server/images.go:212-216`, `:451-454`).*
  - *A request with tools gets HTTP 400 "does not support tools" from the capability check (`server/routes.go:274-276`, `:3581-3584`), before `handleNativeChat` or llama-server is reached. The llama.cpp parser was therefore not needed.*
  - *Step 6 ran as one live check on a hand-started server instead of a tray restart, because a restart would have installed the downloaded v0.40.8 update (`app/cmd/app/app.go:399-422`).*

#### Steps

1. **Read, no live calls.** Confirm Route A's claims above against `ministral.go`. Read the GGUF header of the local blob (`sha256-41a5b0c3...`, read only) for `tokenizer.chat_template`, and save the template text to `results/m8-routing/`. Ask before cloning llama.cpp `b11669`. If approved, find its tool-call parsing for this template and write down, with file and line, how it detects a call, reads the name and arguments, and handles output it cannot parse. Give each route's predictions a check that could prove them wrong.
2. **Plan the runs and ask before any live call.** Show the case list below with predictions filled in from step 1.
3. **Route A setup, after my OK.** Add the Modelfile (`FROM mistral-small3.2:24b`, `PARSER ministral`, nothing else) and run `ollama create mistral-small3.2-ministral:24b -f <file>`. That adds one local model from the existing blobs, with no download. Before any generation, check with `_debug_render_only` (`api/types.go:124`) that both models render byte-identical prompts for the M7 b0 request, and save both renders.
4. **Route A cases, after my OK.** Use `bench/probe-parser.mjs --model mistral-small3.2-ministral:24b` with the same arguments as M7, so request building and raw capture are reused unchanged:

   | Case | Same as M7 | Prediction |
   | --- | --- | --- |
   | `a-b0` | b0 (`find_symbol{"name": ...}`) | delivered |
   | `a-b1` | b1 (bare `todoread`) | still dropped, no error |
   | `a-c1` | c1 (`symbol`) | delivered |
   | `a-c4` | c4 (`todoread{""}`) | an error object in the stream |
   | `a-control` | M6 control (small, `grep`) | delivered |

   If `a-control` is not delivered, stop and report: the `[ARGS]` assumption is wrong.
5. **Route A measurement, after my OK.** One full direct run of the derived model with the strict prompt, the same grid as M5's `results/m5-mistral/strict/` (240 runs), in a new folder. Compare PASS, NO_CALL, ERROR and empty replies per task with M5 strict. Expect one to a few hours; ask before starting.
6. **Route B cases, after my OK and only if step 1 found a chat template.** Changing the variable needs a tray app restart. Ask first, record the exact settings before, and restore them afterwards. Cases: the M7 b0, b1, c1 and control requests against the original model. Record the rendered prompt (`_debug_render_only`), request, raw stream and prompt tokens. No full-grid run in M8.
7. **Sort each prediction** into confirmed, ruled out or still open, using only files in `results/m8-routing/`. Do not change the relay, Ollama, the bench scoring, or the base model.
8. **Add a short M8 section to `docs/writeup.md`:** the two code paths with references, the case tables, the Route A grid compared with M5 strict, and what each route costs (Route A: a derived model and errors in place of empty replies for some bad output; Route B: a server-wide setting and a different prompt). Update the M7 text only where a case answers something.

Acceptance checks:
- [x] Every code claim names a file and line at Ollama `v0.40.6`. llama.cpp `b11669` wasn't needed, because Route B never reaches it.
- [x] Route A cases have byte-identical renders for both models, plus request, raw stream and raw model output (`route-a/render-check.json`, `route-a/<case>/`).
- [x] The Route B case has its request and raw stream, and the tray app settings are restored and recorded (`route-b/`, `route-b-results.md`). There is no rendered prompt, because the request is rejected before rendering. `after-show.json` records the missing `tools` capability instead.
- [x] Any ERROR, CUDA error or timeout is reported, never dropped. The 3 expected parser 500s (`a-c4` and 2 grid runs) are counted as ERROR, separately from crashes, and there were none.
- [x] `results/raw/`, `results/m5-mistral/`, `results/m6-empty/` and `results/m7-parser/` are untouched (`git diff 1123287 HEAD` on them is empty).
- [x] The base model `mistral-small3.2:24b` is unchanged: its manifest matches tag digest `5a408ab5...` (`route-a/create-check.json`). The derived model is still installed; removing it is your call.
- [x] The writeup claims no improvement that the Route A grid does not show (+4 PASS net, with the losses listed).

Interview line: "After finding the rule that dropped the calls, I routed the model to the parser built for its format, proved the prompt was unchanged, and measured what that fixed and what it broke."

Work on branch `m8-routing`, cut from `m7-ollama-parser`. Do not push. This touches 3 files plus a results folder; per AGENTS.md, list every file and wait for my OK before writing code.

## Done means
- `npm run bench -- --quick` finishes against a running Ollama and writes results.
- `npm run report` produces `summary.md`, `summary.csv` and `chart.svg` from those results.
- `tools\check.cmd` passes on a clean checkout.
- README shows the chart from the full run, and every number in `docs/writeup.md` can be traced to `results/`.
