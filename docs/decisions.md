# Design decisions

The choices an interviewer is most likely to ask about, with the reason for each and what it costs. The structure itself is in [architecture.md](architecture.md).

## 1. No npm dependencies

**Decision.** Everything uses Node.js built-ins (`node:http`, `node:fs`, `node:test`, `node:util` `parseArgs`). `package.json` has no `dependencies` or `devDependencies`. The lint script (`tools/lint.mjs`) runs `node --check` on every `.mjs` file.

**Why.** The benchmark runs next to a live agent setup on a personal machine. With no install step, cloning the repo is enough to run it, and there is no supply chain to audit. It also kept the scope honest: every feature had to be small enough to write by hand.

**Cost.** Some parts are deliberately minimal. `bench/schema.mjs` checks only `type`, `required` and `enum`. The chart in `renderSvg()` is hand-built SVG. Lint catches syntax errors only, not style. The project lives with this because the tool schemas in `bench/tools/` only use those keywords, and the unit tests cover the logic a linter would not.

## 2. Measure through the same streaming endpoint OpenCode uses

**Decision.** `bench/client.mjs` calls Ollama's OpenAI-compatible `/v1/chat/completions` with `stream: true` and `stream_options.include_usage`, rather than Ollama's native `/api/chat`.

**Why.** The leaks this project is about happen on that path. A benchmark on a different endpoint could report numbers that an agent never sees.

**Cost.** The client has to rebuild tool calls from chunks: arguments can arrive in several pieces, indexed by call. `chat()` joins them per index, keeps reasoning text apart from answer text, and turns timeouts, HTTP errors and malformed streams into an `error` field instead of throwing. That is more code than a single JSON request, and it is the most tested module.

## 3. Score only the first tool call, with exactly one outcome per run

**Decision.** `score()` in `bench/score.mjs` looks at the first call only and returns one of six outcomes. The checks run in a fixed order: `ERROR`, then no call (`LEAKED` if tool syntax is in the text, else `NO_CALL`), then `WRONG_TOOL`, then `BAD_ARGS`, then `PASS`. `callCount` records how many calls there were.

**Why.** The first call is where an agent either starts working or stalls, and one outcome per run makes the tables add up to 100%. A fixed order means each run has one clear reason for failing.

**Cost.** It says nothing about multi-turn behaviour, where a model might recover from a wrong first tool. The write-up lists this as the main limit.

## 4. Treat a leak as its own outcome, and never scan reasoning for it

**Decision.** `detectLeak()` looks for several formats in the answer text: Qwen XML (`<function=...>`), `<tool_call>` tags, Mistral's `[TOOL_CALLS]`, gpt-oss harmony markers, and JSON that names an offered tool. It never looks at reasoning text.

**Why.** "The model tried and the client missed it" needs a different fix from "the model did not try". Splitting `LEAKED` from `NO_CALL` is what showed that only qwen3-coder:30b leaks, which is why the relay helps only that model. gpt-oss thinks before it calls, and that thinking must not count as a leak.

**Cost.** A leak in a format the list does not know would be scored `NO_CALL`. The patterns are covered by synthetic tests in `test/score.test.mjs`, but only the Qwen format has real recorded samples.

## 5. Keep the relay a faithful copy

**Decision.** `relay/toolcall-relay.mjs` is the live relay with only two changes: ports and log path come from environment variables (`QTP_PORT`, `QTP_UPSTREAM_PORT`, `QTP_LOG`), and the parsing helpers moved to `relay/parse.mjs` so they can be unit tested. It still repairs only Qwen's `<function=...>` format.

**Why.** The question is how much the relay people actually run helps. Improving it during the benchmark would have measured a relay nobody uses.

**Cost.** Its weaknesses are measured too. In the streaming path it forwards only `content` and `tool_calls` deltas, so reasoning deltas from thinking models are dropped. That is the likely reason first-token time through the relay is much later for gpt-oss:20b (53 ms to 357 ms median) and qwen3.8:27b (120 ms to 557 ms), while total time barely changes. Fixing it is a v2 task.

**Since v1 (milestone M3).** The relay in this repo now goes further than the live copy on purpose: reasoning chunks (`reasoning`, `reasoning_content` or `thinking`) pass through unchanged and are never searched for a leaked call. Three gpt-oss:20b streams recorded for M3 (`test/fixtures/raw-gpt-oss/`) confirm that Ollama sends the field as `reasoning`, and that the v1 relay forwarded none of those chunks. Everything else the relay sends is byte for byte unchanged. The latency figures above come from the v1 relay. The M4 rerun (`results/m4-rerun/`, 960 runs of gpt-oss:20b and qwen3.8:27b) measured the effect: median first-token time through the relay is now 46 ms against 47 ms direct for gpt-oss:20b, and 116 ms against 117 ms for qwen3.8:27b.

## 6. Detect repairs from the relay's own counter

**Decision.** For each relay run, `runBench()` reads `/__proxy/health` before and after the request. `relayRepaired` is true when the `repaired` counter went up, `false` when it did not, and `null` when either health call failed.

**Why.** The repaired stream is designed to look exactly like a native call, so the client cannot tell them apart. The counter is the relay's own record, and reading it does not change the relay's behaviour.

**Cost.** It only works because runs are sequential: two runs in parallel would share the counter. It also costs two extra local HTTP calls per run. The report has a "Repair unknown" column so `null` results are visible rather than hidden.

## 7. Append-only JSONL as the evidence, and derive everything else

**Decision.** `run.mjs` appends one line per run to `results/raw/<model>.jsonl` and never rewrites the file. It resumes by skipping run keys already present. After all runs of a combination are in, it appends a `variation` line. `report.mjs` builds every table, the CSV and the chart from those lines and never writes to `results/raw/`.

**Why.** A full run can be interrupted by a crash, a reboot or a stopped Ollama. With append and resume, nothing is lost and nothing runs twice. Keeping the raw lines as the single source means every number in the write-up can be traced back to a line.

**Cost.** Files can contain duplicates or broken lines after a crash. `loadResults()` handles both: it counts unreadable lines and keeps the last copy of a duplicated run, and the summary reports both counts. The files are also large, about 400 KB per model, and they are committed on purpose.

## 8. Run models one at a time, and leave the load run out of latency

**Decision.** The runner's outer loop is the model, so all of a model's runs finish before the next model starts. `withoutLoadRuns()` in the report drops each model's earliest run from the latency medians.

**Why.** Ollama swaps models in and out of GPU memory. Interleaving models would put a model load into many runs and make latency meaningless.

**Cost.** A full run takes longer than it would in parallel, and per-model results arrive in order rather than all at once.

## 9. Record what is needed to reproduce a run, even when Ollama will not say it

**Decision.** Every run line records the Ollama version (`/api/version`), the model digest (`/api/tags`), the loaded context size (`/api/ps`) and the KV cache type. The runner warns when the context size is not 16384.

**Why.** Tool-call reliability can change with the Ollama version, the quantization behind a model tag, and memory settings. Without these fields two runs of "the same model" might not be comparable.

**Cost.** Ollama's API does not report the KV cache type, so `kvCacheTypeFrom()` reads `OLLAMA_KV_CACHE_TYPE` from the runner's own environment. That is only correct when the runner and the Ollama server share the same environment. The code comment says so, and the value is `unknown` when unset.

## 10. Tests replay recorded streams against fake servers

**Decision.** `test/fixtures/raw/` holds real streamed responses from qwen3-coder:30b. `test/client.test.mjs` and `test/run.test.mjs` start local `node:http` servers that replay them as Ollama and the relay. Run output goes to a temporary folder, never to `results/raw/`.

**Why.** Tests must run without a GPU or a live model, give the same result every time, and finish quickly. The 85 tests run in about half a second.

**Cost.** Only one model is recorded. The other models' behaviour (gpt-oss reasoning, Mistral formats) is covered by synthetic chunks written by hand, which are only as good as the author's reading of those formats.

## 11. What it deliberately does not do

**Decision.** No cloud models, no UI, no multi-turn agent loop, and no relay support for formats other than Qwen's.

**Why.** Each would have turned a focused measurement into a much larger project before the first numbers existed. The v1 failure types now show which of these is worth doing next.

**Cost.** The results answer a narrow question: how reliable is the first tool call of a short coding task, on one machine. The write-up says this plainly in its limits.
