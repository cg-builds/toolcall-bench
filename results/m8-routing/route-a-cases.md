# M8 Route A, step 4: the 5 cases on the `PARSER ministral` model (run 2026-10-22)

Model: `mistral-small3.2-ministral:24b`, which is `mistral-small3.2:24b` plus `PARSER ministral` (`bench/modelfiles/`, setup in `route-a-setup-plan.md`). Ollama 0.40.6 tray server, strict prompt, t=0.1, seed 1, direct. Each case ran `node bench/probe-parser.mjs` with the same arguments as M7 plus `--model mistral-small3.2-ministral:24b --out results/m8-routing/route-a`, one at a time from 14:37:32 to 14:37:45 (-04:00). `a-control` ran first as the gate.

## Same model output as M6 and M7

For every case, the raw prompt and the raw model output (`/api/generate`, `raw: true`, which does not use the chat parser) are byte-identical to the matching M6 or M7 capture, with the same completion token count. Together with `route-a/render-check.json`, this means the model saw the same prompt and wrote the same text, so the only thing that changed is what Ollama's parser did with it.

| Case | Compared with | Raw output | Tokens |
| --- | --- | --- | --- |
| `a-control` | M6 `go-control-strict-find-definition-small-t0.1-s1.json` | `grep{"pattern": "function\\s+spawn_enemy\\s*\\(\|func\\s+spawn_enemy\\s*\\(", "include": "*.gd"}` | 41 |
| `a-b0` | M7 `b0-find-definition-large` | `find_symbol{"name": "spawn_enemy", "kind": "function"}` | 20 |
| `a-b1` | M7 `b1-next-steps-large` | `todoread` | 6 |
| `a-c1` | M7 `c1-find-definition-large-param-symbol` | `find_symbol{"symbol": "spawn_enemy", "kind": "function"}` | 20 |
| `a-c4` | M7 `c4-next-steps-large-no-todowrite` | `todoread{""}` | 8 |

## What `/v1` delivered: generic parser (M7) vs ministral parser (M8)

| Case | M7, generic parser | M8, ministral parser | Prediction (`code-path.md`) | Status |
| --- | --- | --- | --- | --- |
| `a-control` | delivered (M6) | **delivered**: `grep` with the same pattern and include, `tool_calls` | delivered | confirmed (gate passed) |
| `a-b0` | nothing, `stop` | **delivered**: `find_symbol` `{"name":"spawn_enemy","kind":"function"}`, `tool_calls` | delivered | confirmed |
| `a-b1` | nothing, `stop` | nothing, `stop`, HTTP 200, no error | still dropped, no error | confirmed |
| `a-c1` | delivered | delivered, `tool_calls` | delivered | confirmed |
| `a-c4` | nothing, `stop` | **HTTP 500**, body `{"error":{"message":"invalid character '}' after object key","type":"api_error",...}}`, no SSE stream | HTTP 500 with a JSON error | confirmed |

Errors: the only status that is not 200 is `a-c4`'s 500. That is the predicted parser error (`model/parsers/ministral.go:296-298`), not a crash. `route-a/server-log-cases.txt`, which holds all server log lines from the case runs, has no ERROR, WARN, CUDA error, out-of-memory or panic. The 500 appears only as its `[GIN]` line.

## What this shows

- The `name`-key drop from M7 is gone with the ministral parser. The same model output that the generic parser threw away (`a-b0`) is delivered intact.
- `[ARGS]` reaches the parser. Otherwise `a-control` would not have been delivered, because the parser only moves from the tool name to the arguments on `[ARGS]` (`ministral.go:220-234`).
- A bare call is still dropped silently (`a-b1`), so Route A does not fix every empty reply.
- Output that is not valid JSON changes from a silent empty reply to an HTTP 500 (`a-c4`). bench scores that as ERROR, not NO_CALL, so a full-grid comparison has to report ERROR separately.

How much this changes the score over a full run is not shown here. That is SPEC.md M8 step 5 (the 240-run grid).
