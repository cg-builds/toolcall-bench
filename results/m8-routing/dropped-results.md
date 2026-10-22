# M8 Route A: the 8 newly dropped calls (run 2026-10-22, 16:18:43 to 16:19:14 -04:00)

Plan: `dropped-plan.md`. Per case: `bench/probe-parser.mjs` on `mistral-small3.2-ministral:24b` (`/v1` plus Go-order raw output), `bench/capture.mjs` on `mistral-small3.2:24b` (`dropped/base/<case>/`), and `dropped/logprobs.mjs` (hidden-token count). The 72 requests all returned HTTP 200, and `dropped/server-log-dropped.txt` has no ERROR, WARN, CUDA error, out-of-memory or panic.

## Results

| Case | Run | Raw output (Go-order, ministral model) | `/v1` ministral | `/v1` base, same minute | Tokens (eval / listed / hidden) |
| --- | --- | --- | --- | --- | --- |
| `d1` | small t=0.1 recent-commits s1 | `bash{"command": "git log -5 --oneline", "description": "Show the last 5 commits"}` | nothing, `stop` | `bash`, same arguments, `tool_calls` | 26 / 24 / 2 |
| `d2` | small t=0.1 recent-commits s3 | same as d1 | nothing, `stop` | `bash`, same arguments | 26 / 24 / 2 |
| `d3` | small t=0.1 recent-commits s4 | same as d1 | nothing, `stop` | `bash`, same arguments | 26 / 24 / 2 |
| `d4` | small t=0.1 recent-commits s5 | same as d1 | nothing, `stop` | `bash`, same arguments | 26 / 24 / 2 |
| `d5` | small t=0.7 recent-commits s3 | same as d1 | nothing, `stop` | `bash`, same arguments | 26 / 24 / 2 |
| `d6` | small t=0.7 recent-commits s5 | same as d1 | nothing, `stop` | `bash` `{"command":"git log --oneline -n 5",...}` (different from raw) | 26 / 24 / 2 |
| `d7` | large t=0.7 find-player-mentions s2 | `glob{"pattern": "**/*Player.*"}` | nothing, `stop` | `glob`, same arguments | 11 / 9 / 2 |
| `d8` | large t=0.7 find-player-mentions s4 | `glob{"pattern": "**/*.tscn"}` | nothing, `stop` | `glob`, same arguments | 11 / 9 / 2 |
| `k1` (control) | small t=0.1 recent-commits s2 | same as d1 | **`bash`, same arguments, `tool_calls`** | `bash`, same arguments | 26 / 24 / 2 |

All 8 drops reproduced on the ministral model, and the base model delivered all 8 in the same minute. Every `logprobs` resend gave the same text as the recorded raw output.

For comparison, every M6 capture hides **3** tokens: the control `grep` (41 / 38 / 3), `find_symbol` (20 / 17 / 3) and bare `todoread` (6 / 3 / 3), in `results/m6-empty/method-check/go-*-logprobs.json`. Every raw sample here hides **2**, including `k1`.

## Hypotheses (`dropped-plan.md`)

| # | Hypothesis | Status | Evidence |
| --- | --- | --- | --- |
| D1 | The older wrapper format `[{"name": ..., "arguments": ...}]` | **ruled out** | All 8 raw outputs start with the tool name and a JSON object (`bash{...}`, `glob{...}`), not `[{"name"`. |
| D3 | The JSON never closes for `findJSONEnd` | **ruled out for these texts** | The argument objects are balanced, with plain strings and no brackets or quotes inside them. The same objects parse when `[ARGS]` is present (`k1`). |
| D2 | No `[ARGS]` token, so the ministral parser waits in `ministralCollectingToolName` (`model/parsers/ministral.go:220-234`) | **still open** | For: the raw samples hide 2 tokens where the working M6 form hides 3, which fits `[TOOL_CALLS]` and `</s>` with no `[ARGS]`. Against using it as proof: `k1` also hides 2 in its raw sample, yet the ministral `/v1` run delivered it. So the raw sample's control tokens don't predict the `/v1` result. The raw `/api/generate` call and the `/v1` call are separate generations, and `d6` shows they can differ (a different `bash` command at t=0.7). |
| D4 | Something else | open | Not excluded while D2 is open. |

## What this shows and what it doesn't

Shown: the 8 drops are real and repeatable. The model writes an ordinary `name{json}` call that the generic parser delivers and the ministral parser doesn't. The JSON and the format (D1, D3) are not the cause.

Not shown: which control tokens the `/v1` generation itself produced. The raw method can't show that, because it is a separate generation with control tokens stripped. Settling D2 needs a token-level view of the `/v1` generation on the ministral model, for example `/v1` with `logprobs: true`, if Ollama lists the preserved `[ARGS]` token there. That is not checked yet.
