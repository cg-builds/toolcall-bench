# M7 step 2: live case plan (not run yet)

Every case uses mistral-small3.2:24b, the strict prompt (`bench/prompts/strict.txt`), t=0.1, seed 1, direct to Ollama 0.40.6, with the same server settings as M6. Each case changes exactly one thing from an M6 case. That one thing is always the tool set, built by `bench/probe-parser.mjs` from `bench/tools/large.json` or `small.json`.

## What each case records, in `results/m7-parser/<case>/`

- `tools.json`: the variant tool set exactly as sent, plus the edit that made it.
- `request.json`, `stream.sse`, `meta.json`: the `/v1/chat/completions` capture, made with the same request building as `bench/capture.mjs`.
- `raw.json`: `/api/generate` with `raw: true` and the tools JSON in Go key order (the M6 `go` method), holding the request and the full reply. This is the raw model output.
- The method check: the raw prompt token count must equal the `/v1` prompt token count. If it does not, the case is marked "method mismatch" and gives no evidence either way.

Per case, two questions: did the model write the predicted call (raw output), and did `/v1` deliver it? If the model writes something else, the case is recorded as it happened and counts neither for nor against the hypothesis.

## Cases

| Case | Based on M6 case | The one change | Tests | Prediction from `code-path.md` |
| --- | --- | --- | --- | --- |
| `b0-find-definition-large` | `strict-find-definition-large-t0.1-s1` | none (a same-day rerun) | that the M6 drop still happens today | `find_symbol{"name": ...}` written, dropped |
| `b1-next-steps-large` | `strict-next-steps-large-t0.1-s1` | none (a same-day rerun) | same | bare `todoread` written, dropped |
| `c1-find-definition-large-param-symbol` | b0 | `find_symbol` parameter `name` renamed to `symbol` (in `properties` and `required`) | H1 | `find_symbol{"symbol": ...}` delivered |
| `c2-find-definition-large-tool-lookup` | b0 | tool `find_symbol` renamed to `lookup_symbol`, parameter `name` kept | H1 (name matching ruled out) | `lookup_symbol{"name": ...}` dropped |
| `c3-find-definition-small-plus-find-symbol` | control (small set) | small set plus `find_symbol` from large | H4 | if the model calls `find_symbol` with `name`, dropped; if it calls `grep`, delivered |
| `c4-next-steps-large-no-todowrite` | b1 | `todowrite` dropped | H3 | bare `todoread` still dropped |
| `c5-next-steps-small-plus-todoread` | small set, next-steps | small set plus `todoread` from large | H2, H4 | bare `todoread` dropped, `todoread{}` delivered |

That makes 7 cases with 2 model calls each (stream capture plus raw generate), 14 calls in total, run one at a time. Any ERROR, CUDA error, out-of-memory or timeout is written to the case's `meta.json` and reported. Nothing is dropped or rerun silently. No Ollama restart is needed.
