# M8 step 1: both routes, read from the code (no live calls)

Sources: Ollama tag `v0.40.6` (commit `2476d5e`), the same read-only shallow clone as M7; the local GGUF blob of mistral-small3.2:24b, read only with `read-gguf.mjs` (metadata header only, 8,384,385 bytes, no tensor data). No Ollama API call and no generation was made for this step. llama.cpp was not cloned (see Route B).

## GGUF header (`read-gguf.mjs`)

`node results/m8-routing/read-gguf.mjs <blob sha256-41a5b0c3...>` reported: GGUF version 3, 43 metadata keys, 585 tensors, architecture `mistral3`, tokenizer `gpt2`, 131,072 tokens.

- **No `tokenizer.chat_template`** (and no `tokenizer.chat_template.*` key). The only chat template this model has is Ollama's Go template layer (`sha256-706c4d11...`, read in M7). So `gguf-chat-template.jinja` was not written.
- Tool-call markers are single control tokens: `[TOOL_CALLS]` id 9, `[ARGS]` id 32, `[CALL_ID]` id 33, `[AVAILABLE_TOOLS]` 5, `[/AVAILABLE_TOOLS]` 6, `[INST]` 3, `[/INST]` 4, `</s>` 2, all type `control`.

## Route A: `PARSER ministral` in a derived model

Each claim from SPEC.md M8, checked against the source:

| Claim | Result | Where |
| --- | --- | --- |
| A Modelfile `PARSER` line sets `Config.Parser` | confirmed | `parser/parser.go:134-135`, `server/create.go:90` |
| `ParserForName("ministral")` gives `MinistralParser` with thinking off | confirmed; the registry lookup comes first (`:49-52`), and no `Register("ministral", ...)` exists in `model/` | `model/parsers/parsers.go:70-71` |
| A parser alone keeps mistral's Go template, so the prompt is unchanged | confirmed: only `Config.Renderer` switches the renderer; otherwise `m.Template.Execute` | `server/prompt.go:135-155` |
| A parser set means rendered mode, not native | confirmed | `server/routes.go:2893-2899`, `:2910-2911` |
| The generic parser is skipped | confirmed: `HasToolSupport()` is true, so `toolParser` stays nil | `model/parsers/ministral.go:52-54`, `server/routes.go:3283-3285` |
| `[ARGS]` is passed to llama-server as a preserved token | confirmed: the built-in parser's tokens are used, and the generic tag is `""` | `ministral.go:67-74`, `server/routes.go:2840-2851`, `llm/llama_server.go:1538-1541` |
| llama-server can preserve `[ARGS]` | now supported by the GGUF: it is one control token (id 32), which is what `llm/llama_server.go:1544-1546` requires | GGUF header above |
| Expected format `[TOOL_CALLS]name[ARGS]{json}` | confirmed | `ministral.go:125-137`, `:220-256` |
| Exact tool name, arguments unmarshaled directly, no `name`-wrapper rule | confirmed | `ministral.go:98-105`, `:291-299` |
| `Add` ignores `done`, so a bare call stays buffered | confirmed: `done` is never read | `ministral.go:275-315` |
| Unknown tool or invalid JSON gives an error that cancels the request | confirmed | `ministral.go:292-298`, `server/routes.go:3335-3338`, `:3398-3400` |
| The derived model advertises `tools` | confirmed: `parserCapabilities` adds it for a parser with tool support | `server/images.go:470-484` |

**Refinement of the error shape.** The error goes out through `streamResponse` (`server/routes.go:2602-2611`). If nothing has been written yet, it is sent as `c.JSON(500, {"error": ...})`. The built-in parser path writes nothing for a response with no content, thinking, calls, logprobs or done (`server/routes.go:3348-3353`), and the model's first token is `[TOOL_CALLS]`, so nothing has been written. The `/v1` writer then sees a status that is not 200 and sends an OpenAI-style error body (`middleware/openai.go:178-181`, `:65-79`). So the prediction for invalid JSON is **HTTP 500 with a JSON error body, not an SSE stream**. `bench/client.mjs` treats a status that is not OK as an error, which bench scores as ERROR.

### Route A predictions, each with a check that could prove it wrong

| Case | Prediction | Wrong if |
| --- | --- | --- |
| render check | `_debug_render_only` gives byte-identical prompts for both models | the two renders differ in any byte |
| `a-control` (small, `grep`) | delivered | not delivered: then mistral does not emit `[ARGS]` as text after all, and the remaining cases tell us nothing |
| `a-b0` (`find_symbol{"name": ...}`) | delivered with `{"name":"spawn_enemy","kind":"function"}` | the model writes the same call (raw) and `/v1` drops it |
| `a-c1` (`symbol`) | delivered | dropped or an error |
| `a-b1` (bare `todoread`) | empty reply, HTTP 200, no error | delivered, or any error |
| `a-c4` (`todoread{""}`) | HTTP 500, JSON error body, no stream | HTTP 200 with an empty stream (the error was swallowed) or a delivered call |

The raw output for each case comes from `/api/generate` with `raw: true`. That path never uses the chat parser, so the model's output should match M7 token for token. Only what `/v1` makes of it should change.

## Route B: `OLLAMA_GO_TEMPLATE=false`

The code says Route B cannot carry tool calls for this model at all:

1. With the variable set to false, `shouldUseGoTemplate` is false (`server/routes.go:2914-2923`, `server/images.go:361-363`). With no parser or renderer, `usesOllamaRenderedChat` is false, so the chat would go native (`server/routes.go:2893-2899`, `:3223-3225`).
2. **Before that, the capability check runs.** The chat handler asks for `tools` whenever the request has tools (`server/routes.go:3162-3165`), and `scheduleRunnerForModel` checks it (`server/routes.go:3189`, `:274-276`). For this model:
   - From the GGUF: with rendered chat off, the `tools` capability would come from `tokenizer.chat_template` (`server/images.go:212-216`). That key is empty, so nothing is added (`:239-246`).
   - From the Go template: it is skipped, because the model has one but Go templates are off (`server/images.go:451-454`).
   - From a parser: none is set (`server/images.go:470-474`).
   - The config blob has no `capabilities` field (M7 `code-path.md`), so `configCapabilities` adds nothing either (`server/images.go:189`).
3. So `CheckCapabilities` fails with `errCapabilities` (`server/images.go:567-598`), and `handleScheduleError` returns **HTTP 400** with an error ending in "does not support tools" (`server/routes.go:3581-3584`). This happens before any llama-server call, so llama.cpp's tool parser is never reached.

Also, `server/images.go:873-874` would log the warning that the model "is missing tokenizer.chat_template and Go TEMPLATE support is unavailable".

**Prediction:** every tool request to mistral-small3.2:24b returns HTTP 400 with OLLAMA_GO_TEMPLATE=false. **Wrong if:** a single request with tools returns HTTP 200. Checking that would need one live call after a tray restart, which SPEC step 6 makes conditional on step 1 finding a chat template. Step 1 found none.

**Consequence for M8:** reading llama.cpp `b11669` is not needed, because no request reaches it. Route B steps 6 and the llama.cpp parts of steps 1 and 8 drop out, unless a different model with a GGUF chat template is ever in scope.

## Files

- `read-gguf.mjs`: the GGUF metadata reader used above (`node:fs` only, reads the header in 4 MiB chunks, never writes unless `--save-template` is given, never overwrites).
- `gguf-chat-template.jinja`: not written, because the GGUF has no chat template.
