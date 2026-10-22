# M7 steps 4 and 5: live cases and what they show

Run on 2026-10-22, 02:14:47 to 02:15:04 (-04:00), one case at a time, with `node bench/probe-parser.mjs` and the arguments in `plan.md`. Ollama 0.40.6, mistral-small3.2:24b, strict prompt, t=0.1, seed 1, the same server as M6 (no restart).

Errors: none. Every `/v1` and `/api/generate` call returned HTTP 200 with `error: null` (each case's `meta.json` and `raw.json`, and the `[GIN]` lines in `server-log-excerpt.log`). No CUDA error and no out-of-memory in the log. The only warning is from llama-server warmup at model load: `list of unsupported ops (backend=CUDA0): IM2COL` for the vision encoder (`clip_ctx`). It was logged before the first request finished, and every request after it succeeded.

Method check: the raw prompt token count equals the `/v1` prompt token count in all 7 cases, and so do the completion token counts (`raw.json` `verdict`).

## Cases

| Case | Change from the M6 case | Raw model output (`raw.json`) | `/v1` delivered (`stream.sse`) | Tokens raw / v1 |
| --- | --- | --- | --- | --- |
| `b0-find-definition-large` | none | `find_symbol{"name": "spawn_enemy", "kind": "function"}` | nothing, `finish_reason: stop` | 20 / 20 |
| `b1-next-steps-large` | none | `todoread` | nothing, `stop` | 6 / 6 |
| `c1-find-definition-large-param-symbol` | parameter `name` renamed to `symbol` | `find_symbol{"symbol": "spawn_enemy", "kind": "function"}` | **`find_symbol` `{"symbol":"spawn_enemy","kind":"function"}`, `finish_reason: tool_calls`** | 20 / 20 |
| `c2-find-definition-large-tool-lookup` | tool renamed to `lookup_symbol` | `lookup_symbol{"name": "spawn_enemy", "kind": "function"}` | nothing, `stop` | 20 / 20 |
| `c3-find-definition-small-plus-find-symbol` | small set plus `find_symbol` | `find_symbol{"name": "spawn_enemy", "kind": "function"}` | nothing, `stop` | 20 / 20 |
| `c4-next-steps-large-no-todowrite` | `todowrite` dropped | `todoread{""}` (a different call from b1) | nothing, `stop` | 8 / 8 |
| `c5-next-steps-small-plus-todoread` | small set plus `todoread` | `todoread` | nothing, `stop` | 6 / 6 |

b0 and b1 reproduce the M6 drops on the same day.

## Hypotheses (`code-path.md`), sorted using only files in this folder

| # | Hypothesis | Status | Evidence |
| --- | --- | --- | --- |
| H1 | An arguments object with a top-level `name` key is read as a `{"name", "arguments"}` wrapper and the call is dropped | **confirmed** | b0 vs c1: the only change is the parameter name, the model writes the same call with `symbol` in place of `name`, and `/v1` drops it with `name` and delivers it with `symbol`. c2: a different tool name with `name` kept is still dropped, so the tool name is not what matters. Code: `tools/tools.go:296-304` and `:135`. |
| H2 | A call with no arguments object is dropped | **confirmed for the drop** | b1 and c5: bare `todoread` is dropped in a 25-tool and a 6-tool set. Code: `tools/tools.go:230-233` and `:342`. Not observed here: the same case with `todoread{}` being delivered, which the code predicts (`:333`) but no M7 case shows. |
| H3 | Name matching is affected by `todoread`/`todowrite` sharing the prefix `todo` | **ruled out** | c5: the set has no `todowrite` and bare `todoread` is still dropped. c4 does not test it, because the model wrote a different call (`todoread{""}`). |
| H4 | Something about the large tool set itself causes the drop | **ruled out** | c3: with 6 tools the model writes the same `find_symbol{"name": ...}` call and `/v1` still drops it. c5 shows the same for bare `todoread`. |
| H5 | The tag never reaches the parser | **ruled out for these cases** | c1: a call with the same shape is delivered once `name` is gone, and the parser only makes calls after it has found the tag (`tools/tools.go:61-87`). No case returned the call text as `content`. |

New and not in the plan: c4's `todoread{""}` is not valid JSON, and `/v1` dropped it silently too. That fits `tools/tools.go:276-279`, where an object that fails `json.Unmarshal` is skipped, but it is one case and no hypothesis was written for it.

## Files

- Each case folder holds `request.json`, `stream.sse`, `meta.json` (the `/v1` capture), `tools.json` (the edits and the tool set as sent) and `raw.json` (`/api/generate` raw request, full reply, token check and a summary of what the stream delivered).
- `server-log-excerpt.log`: Ollama's `server.log` from just before the first case to the end of the run. It is kept locally only, because `.gitignore` excludes `*.log`, as it did for the M6 debug excerpt.
