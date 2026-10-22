# M8 Route B: live check of `OLLAMA_GO_TEMPLATE=false` (run 2026-10-22)

Plan: `route-b-plan.md`. Prediction from `code-path.md`: with Go templates off, mistral-small3.2:24b has no `tools` capability, and a request with tools gets HTTP 400 before any model load. **Result: confirmed.**

## Timeline (-04:00)

| Time | Step | Evidence |
| --- | --- | --- |
| 13:37:37 | CG turned off auto-update in the tray app's Settings | `app.log` (settings POST); `db.sqlite` read only: `auto_update_enabled=0` |
| 13:38:01 | CG quit the tray app; port 11434 refused connections | `app.log` "shutting down ollama server" |
| 13:39:12 | Before state recorded from the log, since the server was already down | `route-b/before-show.json` (`capabilities: null`, with the reason in `note`) |
| 13:39:19 | Hand-run `ollama serve` with `OLLAMA_GO_TEMPLATE=false`, `OLLAMA_CONTEXT_LENGTH=16384`, `OLLAMA_NO_CLOUD=0`, `OLLAMA_MODELS=<default path>`, version 0.40.6 | `route-b/serve-output.txt` |
| 13:39:19 | **Gate passed:** all 37 `server config` keys equal the tray server's, except `OLLAMA_GO_TEMPLATE` (`true` to `false`) | the config lines in `before-show.json` and `serve-output.txt` |
| 13:39:36 | `/api/show` capabilities: `["completion","vision"]`, **no `tools`** | `route-b/after-show.json` |
| 13:39:36 | M7 b0 request (`capture.mjs`, large set, find-definition, t=0.1, seed 1, strict prompt): **HTTP 400** in 10 ms | `route-b/b-find-definition-large/` (`stream.sse` holds the 151-byte JSON error) |
| after 13:39:36 | Hand-run server stopped; port 11434 free | `serve-output.txt` ends at the 400 |
| 13:40:25 | CG restarted the tray app, still 0.40.6, no upgrade | `app.log` "starting Ollama ... version=0.40.6" |
| after 13:40:26 | **Restore check passed:** version 0.40.6, capabilities `["completion","vision","tools"]`, all 37 config keys equal the before line, `auto_update_enabled=0` | `route-b/restore-check.json` |

## What `/v1` returned

```
HTTP 400
{"error":{"message":"registry.ollama.ai/library/mistral-small3.2:24b does not support tools","type":"invalid_request_error","param":null,"code":null}}
```

`serve-output.txt` shows no llama-server start and no model load. The only lines for the request are the `[GIN] 400` line and the warning that `server/images.go:874` predicts: "model is missing tokenizer.chat_template and Go TEMPLATE support is unavailable; chat responses may be poorly formatted". There was no ERROR, CUDA error or crash.

## Predictions from `code-path.md`, sorted

| Prediction | Status | Evidence |
| --- | --- | --- |
| No `tools` capability with Go templates off | confirmed | `after-show.json`, compared with `restore-check.json` |
| HTTP 400 "does not support tools" for a request with tools | confirmed | `b-find-definition-large/meta.json` (status 400) and `stream.sse` |
| Rejected before any model load, so llama.cpp's parser is never reached | confirmed | no llama-server or load lines in `serve-output.txt`; 10 ms total |
| `images.go:874` warning logged | confirmed | `serve-output.txt` |

So Route B cannot carry tool calls for this model in Ollama 0.40.6. Reading llama.cpp `b11669` is not needed for M8.

## Correction found while planning

`OLLAMA_GO_TEMPLATE` was never set on this machine. The `server config` line prints its value with the default of true (`envconfig/config.go:177-190`, `:317`), which is why M6 recorded it as set by the tray app. The before and restore config lines both read `OLLAMA_GO_TEMPLATE:true` with the variable absent from the User and Machine environment and from the tray app's additions (`app/server/server.go:244-274`). M7's conclusion is unchanged: mistral still renders the Go template and uses the generic parser, through `server/routes.go:2922` rather than the `goTemplateEnvSet` branch M7 cited (`route-b-plan.md`).
