# M8 Route A: `/v1` logprobs settle D2 (run 2026-10-22, 17:28:58 to 17:29:18 -04:00)

Plan: `v1-logprobs-plan.md`. Each call is the `bench/capture.mjs` body with `logprobs: true` added, sent by `v1-logprobs/v1-logprobs.mjs`. All 11 calls returned HTTP 200. `v1-logprobs/server-log-v1-logprobs.txt` has no ERROR, WARN, CUDA error, out-of-memory or panic.

## Tokens the `/v1` generation produced

| Case | Model | Listed / completion tokens | `[TOOL_CALLS]` at | `[ARGS]` at | Delivered |
| --- | --- | --- | --- | --- | --- |
| `d1` to `d5` | ministral | 25 / 26 | 0 | **none** | nothing, `stop` |
| `d6` | ministral | 27 / 28 (`git log --oneline -n 5`) | 0 | **none** | nothing, `stop` |
| `d7`, `d8` | ministral | 10 / 11 (`glob{"pattern": "**/*.tscn"}`) | 0 | **none** | nothing, `stop` |
| `k1` | ministral | 26 / 27 | 0 | **2** | `bash`, `tool_calls` |
| `d1-base` | base | 25 / 26 | 0 | not listed | `bash`, `tool_calls` |
| `k1-base` | base | 25 / 26 | 0 | not listed | `bash`, `tool_calls` |

Token streams, from `v1-logprobs/<case>/tokens.json`:
- dropped (`d1`): `[TOOL_CALLS][bash][{"][command][":]...["}]`
- delivered (`k1`): `[TOOL_CALLS][bash][[ARGS]][{"][command][":]...["}]`

In every case, completion tokens minus listed tokens is 1. That one is the end-of-sequence token, which Ollama doesn't forward (`llm/llama_server.go:1840`). It also explains the M6 and raw counts: 3 hidden is `[TOOL_CALLS]`, `[ARGS]` and end of sequence, and 2 hidden is `[TOOL_CALLS]` and end of sequence, with no `[ARGS]`.

## Predictions (`v1-logprobs-plan.md`)

| Prediction | Status |
| --- | --- |
| `d1` to `d8` on ministral: `[TOOL_CALLS]`, the name, then `{"...` with no `[ARGS]`; empty reply | **confirmed**, 8 of 8 |
| `k1` on ministral: `[ARGS]` between the name and `{`; `bash` delivered | **confirmed** |
| base model: `[TOOL_CALLS]` listed, `[ARGS]` never listed, call delivered | **confirmed** for `d1-base` and `k1-base` |
| outcomes match the runs without logprobs (dropped stays dropped, delivered stays delivered) | **confirmed**, 11 of 11 |

## D2: confirmed

mistral-small3.2:24b sometimes writes a call as `[TOOL_CALLS]name{json}`, with no `[ARGS]` token. The ministral parser only moves from the tool name to the arguments when it sees `[ARGS]` (`model/parsers/ministral.go:220-234`). It ignores the end of the stream (`:275`), so the buffered call is dropped without an error. The generic parser doesn't need `[ARGS]`: it finds the tool name and the first JSON object (`tools/tools.go:168-225`, `:234-343`). So it delivers these calls, unless the object has a top-level `name` key (M7). D1 and D3 were already ruled out (`dropped-results.md`).

So each parser has a rule that silently drops a different kind of call this model writes:

| Model writes | Generic parser (`tools/tools.go`) | ministral parser (`ministral.go`) |
| --- | --- | --- |
| `[TOOL_CALLS]name[ARGS]{...}` with a top-level `name` key | dropped (M7) | delivered |
| `[TOOL_CALLS]name{...}` (no `[ARGS]`) | delivered | dropped |
| `[TOOL_CALLS]name` with no arguments | dropped | dropped |
| arguments that aren't valid JSON | dropped silently | HTTP 500 |

## Seen but not explained

For `k1`, at the same seed, prompt and temperature, the ministral run wrote `[ARGS]` (27 tokens), while the base run (`k1-base`, 26 tokens) and the raw sample (`dropped/k1`, 26 tokens, 2 hidden) did not. The prompt bytes are identical (`route-a/render-check.json`). The only other known difference on the ministral path is the larger preserved-token list sent to llama-server (`server/routes.go:2840-2845`). Whether that, or something else, changes the sampled token is not shown by any file here.
