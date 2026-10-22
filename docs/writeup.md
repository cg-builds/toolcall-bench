# Which local model can you trust with tool calls?

## Problem

Agent tools like OpenCode depend on the model making real tool calls: a structured `tool_calls` entry the client can run. Local models served by Ollama often get this wrong in a quiet way. They write the call out as text, in their own syntax, and the agent sees a chat reply instead of an action. Nothing crashes. The agent just stops doing anything useful.

I had a small relay that sits between OpenCode and Ollama and repairs one such format: Qwen's `<function=...>` leak. I wanted to know two things. How often does each model make a correct first tool call, and how much does the relay actually help?

## Method

**Models.** Four local models: qwen3-coder:30b (the model the relay was built for), qwen3.8:27b (a newer Qwen), gpt-oss:20b and mistral-small3.2:24b.

**Conditions.** Each request went either directly to Ollama or through the relay. The client talks to Ollama's OpenAI-compatible `/v1/chat/completions` endpoint with streaming on, the same way OpenCode does.

**Tool sets.** A `small` set of core agent tools (glob, read, grep, list, bash) and a `large` set of realistic agent tools written for this repo, including git, todo and symbol tools.

**Temperatures.** 0.1 and 0.7.

**Tasks.** 12 tasks set in a Godot 4 game project, such as "Find all GDScript files" (expects `glob` with a `*.gd` pattern), "Run the tests" (expects `bash`) and the open-ended "what are the next steps on this project" (any read-only tool is fine).

**Runs.** 5 runs per combination, with a fixed seed per run index (seeds 1 to 5). That is 4 models × 2 conditions × 2 tool sets × 2 temperatures × 12 tasks × 5 runs = 1920 runs.

**Scoring.** Each run gets one outcome from its first tool call: `PASS`, `WRONG_TOOL`, `BAD_ARGS`, `LEAKED`, `NO_CALL` or `ERROR`. The README has the definitions. A call the relay repaired counts as a real call.

**Reproducibility.** Every result records the Ollama version, model digest, context size and KV cache type. All runs used Ollama 0.40.6, `numCtx` 16384 and KV cache type `q8_0`. The digests (first 12 characters) were:

| Model | Digest |
| --- | --- |
| qwen3-coder:30b | 06c1097efce0 |
| qwen3.8:27b | aaee06c39dcf |
| gpt-oss:20b | f38aa0c53da5 |
| mistral-small3.2:24b | 5a408ab55df5 |

All raw results are committed in `results/raw/`, one JSONL file per model. The tables below come from `results/summary.md`, built by `npm run report`.

## Results

![Tool-call pass rate by model, direct vs relay](../results/chart.svg)

### The headline number

**qwen3-coder:30b goes from 37.9% to 83.8% correct first tool calls when it runs through the relay, a gain of 45.8 percentage points.** Each figure is over 240 runs.

Directly, 129 of its 240 runs (53.8%) leaked the call as Qwen-style XML text. Through the relay, none leaked.

### Ranking without the relay

| Rank | Model | Direct pass rate |
| --- | --- | --- |
| 1 | gpt-oss:20b | 95.4% |
| 2 | qwen3.8:27b | 87.9% |
| 3 | mistral-small3.2:24b | 65.8% |
| 4 | qwen3-coder:30b | 37.9% |

For the other three models the relay changed nothing: their pass rates are identical in both conditions. With the relay, qwen3-coder:30b moves from last to third, between qwen3.8:27b and mistral-small3.2:24b.

### How the models fail

Each model fails in its own way, and that matters more than the pass rate when picking a fix.

| Model (direct) | WRONG_TOOL | BAD_ARGS | LEAKED | NO_CALL |
| --- | --- | --- | --- | --- |
| qwen3-coder:30b | 20 | 0 | 129 | 0 |
| qwen3.8:27b | 29 | 0 | 0 | 0 |
| gpt-oss:20b | 10 | 1 | 0 | 0 |
| mistral-small3.2:24b | 45 | 6 | 0 | 31 |

There were no `ERROR` outcomes in any condition.

- **qwen3-coder:30b** mostly leaks. When it does make a real call, it sometimes picks the wrong tool.
- **qwen3.8:27b** never leaks. All 29 of its failures are wrong tools, and they cluster on two tasks: 19 times it answered "read the README" with `glob`, and 10 times it answered "run the tests" with `list`.
- **gpt-oss:20b** is the most reliable, with 11 failures in 240 runs.
- **mistral-small3.2:24b** has two problems. In 31 runs (12.9%) it replied with text and no call at all, most often on the find-definition task (11) and the open-project-godot task (9). Its 45 wrong-tool runs mostly used `bash` where a read tool was expected: 17 times on read-readme and 10 times on open-project-godot.

### Tool set effect

Every model passed at least as often with the large tool set as with the small one.

| Model | Condition | small | large |
| --- | --- | --- | --- |
| qwen3-coder:30b | direct | 37.5% | 38.3% |
| qwen3-coder:30b | relay | 73.3% | 94.2% |
| qwen3.8:27b | direct | 83.3% | 92.5% |
| gpt-oss:20b | direct | 91.7% | 99.2% |
| mistral-small3.2:24b | direct | 61.7% | 70.0% |

Each cell is 120 runs. The biggest gap is qwen3-coder:30b through the relay, at 20.9 points. I expected more tools to cause more confusion. One possible reason for the opposite is that the large set includes more specific tools that match some tasks better, but this run does not test that directly.

### Temperature effect

For three of the four models, temperature made little difference: within 3.3 points between 0.1 and 0.7. The exception is qwen3-coder:30b. Directly it did better at 0.7 (44.2%) than at 0.1 (31.7%). Through the relay it did slightly worse at 0.7 (80.8%) than at 0.1 (86.7%).

### What the relay repaired

The relay repaired 130 of qwen3-coder:30b's 240 relay runs, and none for the other models. Of those 130 repairs:

- 112 passed,
- 14 were a wrong tool,
- 4 had bad arguments.

So the relay turns a leak into a real call, but it cannot make the model choose the right tool. Through the relay, qwen3-coder:30b had 35 wrong-tool runs, compared with 20 directly. Some calls that were hidden as leaks before turn out to be wrong once they are repaired. Of the 14 repaired wrong-tool runs, 9 were "run the tests" answered with `list`.

### Run-to-run variation

For each combination of model, condition, tool set, temperature and task (96 per model), the runner recorded whether the 5 seeded runs gave different output.

| Model | Varied (of 96) | Varied at t=0.1 (of 48) | Varied at t=0.7 (of 48) |
| --- | --- | --- | --- |
| qwen3-coder:30b | 63 | 19 | 44 |
| qwen3.8:27b | 19 | 3 | 16 |
| gpt-oss:20b | 37 | 9 | 28 |
| mistral-small3.2:24b | 66 | 22 | 44 |

qwen3.8:27b is close to deterministic. Even at 0.7 only 16 of its 48 combinations varied, so its 5 runs per combination are less independent than they look.

### Relay update: reasoning passthrough (M4 rerun)

After v1 the relay was changed to pass reasoning chunks through unchanged (milestone M3). To measure that, gpt-oss:20b and qwen3.8:27b ran again on the full grid, direct and through the new relay: 960 runs with the same Ollama 0.40.6, the same model digests and the same `q8_0` KV cache. The results are in `results/m4-rerun/`; the v1 results in `results/raw/` are unchanged.

| Model | Condition | Median first token | Median total |
| --- | --- | --- | --- |
| qwen3.8:27b | direct | 117 ms | 609 ms |
| qwen3.8:27b | relay | 116 ms | 608 ms |
| gpt-oss:20b | direct | 47 ms | 350 ms |
| gpt-oss:20b | relay | 46 ms | 350 ms |

Through the relay, first-token time now matches direct for both models. In v1 it was 357 ms against 53 ms for gpt-oss:20b and 557 ms against 120 ms for qwen3.8:27b. This supports the v1 explanation that the delay came from the dropped reasoning chunks. As in v1, the medians leave out each model's first run.

Pass rates in the rerun: qwen3.8:27b 87.9% direct and 87.5% through the relay, gpt-oss:20b 95.0% and 96.7% (240 runs each). The relay repaired 0 of the 480 relay runs, so these gaps do not come from repairs; repeated runs varied in 20 of 96 combinations for qwen3.8:27b and 39 of 96 for gpt-oss:20b. The qwen3.8:27b relay figure includes the rerun's only `ERROR`, one run that hit the 120 s timeout.

### Why mistral answers with text (M5)

In v1, mistral-small3.2:24b answered with text instead of a tool call in 62 runs (31 direct, 31 relay). Before changing anything, each reply was sorted by what it said (`results/m5-mistral/step1/`, rules applied in order, one category per run):

| Category | find-definition | list-scenes | next-steps | open-project-godot | read-readme | run-tests | Direct | Relay | Total |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| says it has no tools | 0 | 2 | 0 | 18 | 2 | 2 | 12 | 12 | 24 |
| empty reply | 20 | 0 | 0 | 0 | 0 | 2 | 11 | 11 | 22 |
| asks a question or for a go-ahead | 0 | 0 | 4 | 0 | 2 | 2 | 4 | 4 | 8 |
| lists steps instead of acting | 2 | 0 | 6 | 0 | 0 | 0 | 4 | 4 | 8 |

Most "no tools" replies come from "Open project.godot", which the model reads as launching the Godot editor. The 22 empty replies used 20 to 33 completion tokens but returned no text and no tool call, so they look like output lost in parsing rather than a choice the model made. M6 confirmed this for the two cases it could reproduce: the model wrote a tool call, and Ollama's `/v1` stream delivered nothing. M7 found the rule in Ollama's tool parser that drops them.

A stronger system prompt (`bench/prompts/strict.txt`, sha256 `c2a7724fb161`) keeps the v1 text and adds three rules aimed at the first, third and fourth categories: you do have the tools, "open" or "show" a file means read it, and act now without listing steps or asking first. The tasks and tool sets are unchanged. mistral then ran direct on the full grid twice on the same day with the same Ollama 0.40.6, model digest and `q8_0` KV cache: once with the v1 prompt (`results/m5-mistral/baseline/`) and once with the new one (`results/m5-mistral/strict/`), 240 runs each.

| Prompt | PASS | WRONG_TOOL | BAD_ARGS | NO_CALL | ERROR |
| --- | --- | --- | --- | --- | --- |
| v1 prompt (baseline) | 158 (65.8%) | 47 (19.6%) | 4 (1.7%) | 31 (12.9%) | 0 |
| strict prompt | 205 (85.4%) | 15 (6.3%) | 0 (0.0%) | 20 (8.3%) | 0 |

The prompt changed more than NO_CALL. WRONG_TOOL fell from 47 to 15, mostly because the baseline's 27 `bash` calls for open-project-godot and read-readme went to 0 and those two tasks rose from 1 to 38 PASS, and BAD_ARGS fell from 4 to 0 (all four were find-todos). NO_CALL fell from 31 to 20, but its makeup changed: replies saying "no tools" dropped from 12 to 2 and the asking and step-listing replies from 9 to 0, while empty replies rose from 10 to 18. next-steps still failed 5 times, now with empty replies instead of questions, and find-definition stayed at 12 NO_CALL. One task got worse: find-player-mentions went from 10 to 6 PASS, with WRONG_TOOL (`glob` instead of `grep`) up from 10 to 13 and one new NO_CALL. Repeated runs varied in 32 of 48 combinations with the v1 prompt and 22 of 48 with the strict one, so small per-task changes like this one may be run-to-run noise.

A single recorded request (`results/m5-mistral/tool-choice/`) checked whether Ollama 0.40.6 honors `tool_choice` on `/v1/chat/completions`: forcing `glob` returned HTTP 200 with no tool call and the usual refusal text, so it had no visible effect. M5 does not build on it.

### Where mistral's empty replies go (M6)

An empty reply is a run with no text and no tool call that still used completion tokens. Every one in the M5 data was direct and scored NO_CALL (`results/m6-empty/step1/`, no live calls). "5/5" marks a combination that was empty in every repeated run:

| Prompt | Task | Tool set | Temp | Empty / runs | Seeds | completion_tokens |
| --- | --- | --- | --- | --- | --- | --- |
| v1 | find-definition | small | 0.7 | 1/5 | 3 | 35 |
| v1 | find-definition | large | 0.1 | 5/5 | 1 to 5 | 20 each |
| v1 | find-definition | large | 0.7 | 4/5 | 2 to 5 | 20 each |
| **v1 total** | | | | **10** | | |
| strict | find-definition | small | 0.7 | 2/5 | 3, 5 | 40, 41 |
| strict | find-definition | large | 0.1 | 5/5 | 1 to 5 | 20 each |
| strict | find-definition | large | 0.7 | 5/5 | 1 to 5 | 20 each |
| strict | next-steps | large | 0.1 | 5/5 | 1 to 5 | 6 each |
| strict | find-player-mentions | large | 0.7 | 1/5 | 2 | 19 |
| **strict total** | | | | **18** | | |

The earlier v1 run in `results/raw/` has the same pattern in its 22 empty replies, in direct and relay alike. That includes find-definition with the large tool set at t=0.1, which is empty 5/5 at 20 tokens. So the case reproduces across separate benchmark runs and does not depend on the prompt.

`bench/capture.mjs` sends the same request body as `bench/run.mjs` and saves the raw stream bytes next to it. To see what the model itself wrote, the same prompt went to `/api/generate` with `raw: true`, rendered from mistral's template in `/api/show`. The first attempt did not reproduce `/v1`: the prompt came out 3 to 16 tokens longer. Ollama's debug log (`OLLAMA_DEBUG=1`, one restart for this session) showed both prompts at 9154 characters but tokenized differently. That pointed to key order: Ollama writes the tools JSON in its Go struct order, not the order in the request. With the tools JSON in that order, the raw request matched `/v1` exactly for the PASS control: 644 prompt tokens, 41 completion tokens, the same `grep` call. That is the method used below. It hides control tokens such as `[TOOL_CALLS]`; `logprobs` shows that 3 generated tokens are hidden in every case, the control included.

Three empty cases were captured with the strict prompt, direct, seed 1, plus the control (`results/m6-empty/findings.md`):

| Case | Model wrote (raw) | `/v1` stream delivered | Category |
| --- | --- | --- | --- |
| find-definition, large, t=0.1 | `find_symbol{"name": "spawn_enemy", "kind": "function"}`, 20 tokens | nothing; `finish_reason: "stop"`, 20 completion tokens | complete, valid tool call that the stream drops |
| next-steps, large, t=0.1 | `todoread` with no arguments object, 6 tokens | nothing; `finish_reason: "stop"`, 6 completion tokens | tool call with no arguments object that the stream drops |
| find-definition, large, t=0.7 | not run | text, then a `grep` call, 110 tokens | not reproduced (it was empty in M5 with the same seed) |
| control: find-definition, small, t=0.1 | `grep{...}`, 41 tokens | the same `grep` call, 41 tokens | PASS, as in M5 |

The first case was empty again on the debug server, which makes three reproductions. In 720 earlier large-set runs, `/v1` delivered `todoread` 27 times, each with a JSON arguments object (`{}` at least), and never delivered `find_symbol`. So the empty replies are tool calls the model did write, lost between model output and the `/v1` stream. Still unknown after M6, with the answers M7 found:
- Which code in Ollama drops them. **Answered in M7:** the generic tool parser in `tools/tools.go`.
- Why `find_symbol` with arguments that fit its schema is dropped while `grep` in the same shape arrives. **Answered in M7:** its arguments have a top-level `name` key, which the parser reads as a wrapper object.
- Whether the missing arguments object is what drops `todoread`. **Partly answered in M7:** the code cannot parse a call with no arguments object, and a bare `todoread` was dropped with 25 tools and with 6. No M7 case shows the same call with `{}` being delivered.

### Why Ollama drops mistral's tool calls (M7)

Read from the Ollama source at tag `v0.40.6` (commit `2476d5e`), with full notes in `results/m7-parser/code-path.md`. The model's config names no parser and its GGUF has no chat template, and `OLLAMA_GO_TEMPLATE` is not set, so it takes its default of true. As a result, `/v1` renders mistral's Go template and uses the generic parser `tools.NewParser` (`server/routes.go:2922`, `:3282-3285`; corrected in M8, see below). The path through it:

- **Start of a call:** the tag is the first text after `.ToolCalls` in the template, here `[TOOL_CALLS]` (`tools/template.go:17-47`). Once it is seen, everything after it stays in the parser's buffer (`tools/tools.go:61-87`).
- **Tool name:** the whole name that appears earliest in the buffer wins. A buffer that ends in part of a name only waits for more text (`tools/tools.go:168-225`).
- **Arguments:** the first balanced `{...}` that is valid JSON. If that object has a top-level key `name`, it is taken to be `{"name": ..., "arguments": ...}`, and with no `arguments` or `parameters` key the result is nil (`tools/tools.go:296-304`). With nil arguments, or with no `{` at all, no call is made (`tools/tools.go:135`, `:342`; the TODO at `:230-233` notes the second case).
- **Output it cannot parse:** for a `[TOOL_CALLS]` tag the buffer is never sent back. At the end of the stream `Content()` returns `""` (`tools/tools.go:394-404`, `server/routes.go:3388-3390`), and `finish_reason` stays `stop` (`openai/openai.go:424-431`). Nothing is logged.

Seven live cases, each changing one thing from an M6 case. mistral-small3.2:24b, strict prompt, t=0.1, seed 1, direct. Each case went through `bench/probe-parser.mjs`, which builds a variant tool set and sends it with `bench/capture.mjs`, so the request is otherwise byte for byte what `bench/run.mjs` sends. For this, `captureCase` got an optional `tools` field; its existing behavior and tests are unchanged. Raw output came from `/api/generate` with the tools JSON in Go key order. A unit test checks that this prompt equals the M6 one exactly. In every case the raw and `/v1` token counts matched. There were no errors, CUDA errors or out-of-memory (`results/m7-parser/results.md`).

| Case | Change | Model wrote (raw) | `/v1` delivered |
| --- | --- | --- | --- |
| b0 | none (M6 find-definition, large) | `find_symbol{"name": "spawn_enemy", "kind": "function"}` | nothing, `stop` |
| b1 | none (M6 next-steps, large) | `todoread` | nothing, `stop` |
| c1 | `find_symbol` parameter `name` renamed to `symbol` | `find_symbol{"symbol": "spawn_enemy", "kind": "function"}` | **the call, `tool_calls`** |
| c2 | tool renamed to `lookup_symbol`, `name` kept | `lookup_symbol{"name": "spawn_enemy", "kind": "function"}` | nothing, `stop` |
| c3 | small set plus `find_symbol` | `find_symbol{"name": "spawn_enemy", "kind": "function"}` | nothing, `stop` |
| c4 | large set without `todowrite` | `todoread{""}` (a different call) | nothing, `stop` |
| c5 | small set plus `todoread` | `todoread` | nothing, `stop` |

What is confirmed:
- **The `name` rule.** b0 and c1 differ only in the parameter name. The model wrote the same call both times, and `/v1` dropped it with `name` and delivered it with `symbol`. c2 shows that the tool's own name plays no part.
- **Bare calls are dropped.** b1 and c5 drop `todoread` written with no arguments object.
- **Ruled out:** the shared `todo` prefix (c5 has no `todowrite` and still drops the call) and the large tool set itself (c3 and c5 drop the calls with 6 tools).

`find_symbol` is the only tool in the large set with a parameter called `name`. Every `find_symbol` call the model writes in the expected form therefore hits this rule, which is consistent with `/v1` never delivering one in 720 runs. c4 also showed `/v1` silently dropping an arguments object that is not valid JSON (`{""}`). That fits `tools/tools.go:276-279`, but it is a single case. M7 changes nothing in the relay or in Ollama.

### Routing mistral around the generic parser (M8)

Two ways around the `tools/tools.go` parser were tested, without changing the relay or Ollama. Full notes are in `results/m8-routing/`.

**A correction first.** M7's notes took the `OLLAMA_GO_TEMPLATE:true` in the M6 debug log to mean the variable was set, and cited the branch that applies when it is (`results/m7-parser/code-path.md`). In fact it was never set. It is not in the User or Machine environment, and the tray app only adds `OLLAMA_HOST`, `OLLAMA_ORIGINS`, `OLLAMA_MODELS`, `OLLAMA_CONTEXT_LENGTH` and `OLLAMA_NO_CLOUD` (`app/server/server.go:244-274`). The `server config` log line prints the variable with its default of true (`envconfig/config.go:177-190`, `:317`), and the same goes for `OLLAMA_VULKAN`. M7's conclusion is unchanged: with no GGUF chat template, the default still means the Go template and the generic parser (`server/routes.go:2922`, `server/images.go:869-871`).

**Route B, `OLLAMA_GO_TEMPLATE=false`, can't carry tool calls for this model.** The GGUF has no `tokenizer.chat_template` (`results/m8-routing/read-gguf.mjs`). With Go templates off, the model gets no `tools` capability (`server/images.go:212-216`, `:451-454`), and Ollama rejects a request with tools before it loads anything (`server/routes.go:274-276`, `:3581-3584`). One live check confirmed this:
- The setup was a hand-started server with only that variable changed. All 37 server config keys matched the tray server's otherwise.
- `/api/show` listed `["completion","vision"]`.
- The M7 b0 request got HTTP 400 "does not support tools" in 10 ms, with no model load.
- The tray app was then restored and checked: 0.40.6, `tools` back, config unchanged, and auto-update kept off so the pending v0.40.8 update did not install (`results/m8-routing/route-b-results.md`).

**Route A, `PARSER ministral`, uses Ollama's own mistral parser.**
- **Setup:** a derived model `mistral-small3.2-ministral:24b`, built from a 2-line Modelfile (`bench/modelfiles/`).
- **What changed:** it reuses all 5 layers, so nothing was downloaded. Its config adds `"parser": "ministral"`. It also drops `architecture`, `os` and `rootfs`, which Ollama's `ConfigV2` never reads (`types/model/config.go:6-27`).
- **Render gate:** for all 5 case inputs, the base render, the derived render and the M7 Go-order prompt are byte-identical (`route-a/render-check.json`). So the parser is the only change.

The 5 cases, using the M7 requests (`route-a-cases.md`). The raw model output was byte-identical to M6 and M7 in every case:

| Case | Model wrote | Generic parser | ministral parser |
| --- | --- | --- | --- |
| control | `grep{"pattern": ..., "include": "*.gd"}` | delivered | delivered |
| b0 | `find_symbol{"name": "spawn_enemy", "kind": "function"}` | nothing | **delivered** |
| b1 | `todoread` | nothing | nothing |
| c1 | `find_symbol{"symbol": ...}` | delivered | delivered |
| c4 | `todoread{""}` | nothing | **HTTP 500** (invalid JSON) |

**The full grid.** Two 240-run strict grids ran back to back: G1 on the base model as a same-session control, then G2 on the derived model (`results/m8-routing/grid/comparison.md`):

| Run | PASS | WRONG_TOOL | NO_CALL (empty) | ERROR |
| --- | --- | --- | --- | --- |
| M5 strict (same day, earlier) | 205 | 15 | 20 (18) | 0 |
| G1, generic parser | 196 | 21 | 23 (19) | 0 |
| G2, ministral parser | 200 | 19 | 19 (15) | 2 |

With nothing changed, M5 to G1 moved 15 runs, 14 of them at t=0.7. From G1 to G2, 20 runs changed:
- **Gained:** all 10 find-definition/large runs went from empty to PASS with `find_symbol`.
- **Lost:** 6 recent-commits/small runs went from PASS `bash` to empty, 4 of them at t=0.1. Also, 2 find-player-mentions `glob` calls went from WRONG_TOOL to empty.
- **Errors:** 2 empty replies became HTTP 500 (invalid escapes in a regex string).
- **Net: +4 PASS.**

**Why the ministral parser drops calls the generic one delivers.** The 8 lost runs reproduced. The base model delivered the same calls in the same minute, and the raw output is a plain `bash{...}` or `glob{...}` (`dropped-results.md`). `/v1` with `logprobs: true` settled the cause, because the ministral path preserves `[ARGS]` as a visible token (`llm/llama_server.go:1840`, `model/parsers/ministral.go:67-74`):
- In all 8 dropped runs, the model wrote `[TOOL_CALLS]bash{"command":...}` with **no `[ARGS]`**.
- In the delivered control it wrote `[TOOL_CALLS]bash[ARGS]{...}`.

The ministral parser only reads the arguments after `[ARGS]` and ignores the end of the stream (`ministral.go:220-234`, `:275`). The generic parser doesn't need `[ARGS]` (`v1-logprobs-results.md`). So each parser silently drops a different kind of call this model writes:

| Model writes | Generic parser | ministral parser |
| --- | --- | --- |
| `name[ARGS]{...}` with a top-level `name` key | dropped | delivered |
| `name{...}` with no `[ARGS]` | delivered | dropped |
| `name` with no arguments | dropped | dropped |
| arguments that aren't valid JSON | dropped silently | HTTP 500 |

Still open: for one control run, at the same seed and with the same prompt bytes, only the ministral run wrote `[ARGS]` (27 tokens against 26). No captured file shows why. M8 changes nothing in the relay or in Ollama. The derived model stays installed for reproduction.

## Limits

- **First tool call only.** A real agent loop makes many calls in a row. A model that gets the first one right can still go wrong on the third.
- **12 tasks.** They are all in one kind of project (a Godot 4 game) and all short. A larger and more varied task set could change the ranking.
- **One machine and one KV cache type.** Every run used the same machine, Ollama 0.40.6 and a `q8_0` KV cache. Other cache types or hardware may give different results.
- **The relay only fixes one format.** It repairs Qwen's `<function=...>` leak and nothing else. That is why it helps qwen3-coder:30b and does nothing for the others.
- **qwen3.8:27b barely varies at t=0.7.** Its repeated runs are often identical (32 of 48 combinations did not vary), so its numbers rest on fewer distinct samples than the other models.
- **The v1 relay added first-token latency for gpt-oss and qwen3.8 (fixed in M3, see the M4 rerun above).** Median first-token time goes from 53 ms to 357 ms for gpt-oss:20b and from 120 ms to 557 ms for qwen3.8:27b. Median total time barely moves (351 ms to 357 ms, and 600 ms to 602 ms). For qwen3-coder:30b and mistral-small3.2:24b the first-token time is unchanged. The cause is in the relay code, not in any extra delay: in streaming mode it forwards only answer text and tool-call chunks, and drops reasoning chunks. The client counts a reasoning chunk as the first token, so for a model that thinks before it answers, the first token through the relay is the first answer or call chunk instead. The raw results do not store reasoning text, so this explanation comes from reading the code, not from the data. These medians leave out each model's first run, which includes loading the model.

## Next steps

Ideas for v2, each driven by a failure type seen in v1:

- **mistral NO_CALL.** Done in M5 and measured above. M6 and M7 traced the empty replies to Ollama's tool parser, and M8 showed that switching to Ollama's mistral parser fixes one drop rule but adds another (+4 PASS net), so nothing is fully fixed yet. The v1 note follows. Look at the 31 text-only replies from mistral-small3.2:24b and see whether a stronger system prompt or a tool-choice setting fixes them, before any relay work.
- **mistral WRONG_TOOL.** Most of its wrong calls reach for `bash` to read a file. Test whether clearer tool descriptions in the schema steer it to `read`.
- **Relay WRONG_TOOL after repair.** The relay could check a repaired call against the task's likely intent, or the benchmark could score multi-turn loops where a wrong first tool can still recover.
- **Pass reasoning through the relay.** Done in M3 and measured in the M4 rerun above. The v1 note follows. The relay already streams answer text as it arrives and only holds back what could be a tool call. It drops reasoning chunks, though, which is why the first token for gpt-oss:20b through the relay (357 ms median) is no earlier than its total (357 ms). Forwarding reasoning chunks unchanged should bring the first token back near the direct figure, and it would also give agents like OpenCode the thinking text they currently lose.
- **Wider coverage.** More tasks, multi-turn runs, and a second KV cache type to see how much the setup changes the ranking.
