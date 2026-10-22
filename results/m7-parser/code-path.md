# M7 step 1: the code path from mistral's output to `/v1` tool_calls

Source: Ollama tag `v0.40.6`, commit `2476d5ead197abe04629651028f83d48dc75d2b2`, shallow clone, read only. No live calls were made for this step. All references are `file:line` at that tag.

## Which parser mistral gets

1. `server/routes.go:3223` sends the chat to llama-server's own chat handling (`handleNativeChat`) only in native mode. `server/routes.go:2893-2899` picks rendered mode when `usesOllamaRenderedChat` is true, and `server/routes.go:2910-2923` makes that true when the model has a Go template and `OLLAMA_GO_TEMPLATE` is set to true (`goTemplateEnvSet`, `server/images.go:361-363`).
   - This machine: the M6 debug log has `OLLAMA_GO_TEMPLATE:true` (`results/m6-empty/method-check/ollama-debug-excerpt.log`), and the model's config blob (`sha256-7ae30172...`) has no `parser` or `renderer` field. So mistral runs in rendered mode with its Go template.
2. `server/routes.go:93-99`: with no `Config.Parser` and no harmony, the parser name is empty, so `builtinParser` stays nil (`server/routes.go:3228-3242`). The model-specific `model/parsers/ministral.go` is not used.
3. `server/routes.go:3282-3285`: with tools in the request and no built-in parser, Ollama uses the generic parser `tools.NewParser(m.Template.Template, req.Tools)` from `tools/tools.go`.

## How it detects the start of a call

- `tools/template.go:17-47` (`parseTag`) finds the first `if` node that mentions `.ToolCalls` and takes its first non-blank text node, cut at `{`. In mistral's template (blob `sha256-706c4d11...`, line 11) that is `[TOOL_CALLS]`, so the tag is `[TOOL_CALLS]`.
- `llm/llama_server.go:1538-1557` and `:1700` pass that tag to llama-server as a preserved token, so `[TOOL_CALLS]` comes through as text. The other control tokens are not in that list.
- `tools/tools.go:61-87`: text before the tag goes out as content. Once the tag is found (`findTag`, `tools/tools.go:110-124`), the parser switches to `toolsState_ToolCalling`, and from then on everything stays in its buffer.

## How it matches the tool name

- `tools/tools.go:168-225` (`findTool`):
  - Lines 183-191: if the buffer ends with a proper prefix of any tool name, it returns nil and waits for more text. For `todoread` the last byte `d` is a prefix of `delete_file`, so it waits. This check only delays matching. It never rejects a name.
  - Lines 198-218: otherwise it returns the tool whose name appears earliest in the buffer (`bytes.Index`), preferring the longer name on a tie. A shared prefix such as `todo` in `todoread` and `todowrite` does not make either name match the other, because the whole name must appear.

## How it reads arguments

- `tools/tools.go:128-160` (`parseToolCall`): it needs both a tool and a non-nil arguments map (lines 134-137). If `findArguments` returns nil, no call is made.
- `tools/tools.go:234-343` (`findArguments`) scans for the first balanced `{...}` that is valid JSON (lines 265-280), then runs `findObject` on it:
  - **Lines 296-304: if the object has a top-level key `"name"`, it is treated as a wrapper like `{"name": ..., "arguments": {...}}`.** It returns the value of `arguments` or `parameters`, and if neither exists it returns `nil, true` (line 303).
  - Lines 329-331 then return that nil map, and `parseToolCall` drops the call at line 135.
  - An empty object `{}` has no `name` key, so it falls through to line 333 and returns an empty map that is not nil. The call is delivered.
- `tools/tools.go:230-233` (TODO comment): an omitted arguments object is not supported. With no `{` in the buffer, `findArguments` returns nil at line 342.
- Upstream tests only cover the wrapper form: `tools/tools_test.go:51` and `:231` use `[TOOL_CALLS] [{"name": ..., "arguments": ...}]`.

## What it does with output it cannot parse

- `tools/tools.go:98-102`: `done()` only works for the `{` and `[` tags (lines 349-358). For `[TOOL_CALLS]` it returns false, so the buffer is never flushed back as content.
- `server/routes.go:3367-3393`: when the parser returns no content and no calls, nothing is sent until `r.Done`. Then `res.Message.Content = toolParser.Content()` (line 3389).
- `tools/tools.go:394-404` (`Content`): for a tag that is not `{` or `[` it returns `""`. The buffered call text is thrown away without an error or a log line.
- `openai/openai.go:424-431` (`FinishChunk`): with no tool call sent, `finish_reason` stays `"stop"`.

## What the code predicts for the M6 cases

| M6 case | What the parser sees after the tag | Predicted by the code |
| --- | --- | --- |
| control `grep{"pattern": ..., "include": ...}` | object without `name` | delivered (matches M6) |
| `find_symbol{"name": "spawn_enemy", "kind": "function"}` | object whose top-level key `name` is a real argument | wrapper branch, nil args, dropped (`tools.go:296-303`, `:135`), empty content at done (`:394-404`) |
| `todoread` with nothing after it | no `{` at all | no args, dropped (`tools.go:342`, `:135`), empty content at done |
| `todoread{}` (delivered 3 times in M6 step 1) | `{}` | empty map, delivered (`tools.go:333`) |

`find_symbol` is the only tool in `bench/tools/large.json` with a parameter called `name`, and it is not in `small.json`. That would also explain why `/v1` never delivered a `find_symbol` call in 720 runs. These are predictions from reading the code. The live cases in `plan.md` test them.

## Hypotheses, each with a check that could prove it wrong

| # | Hypothesis | Code | Check that could prove it wrong |
| --- | --- | --- | --- |
| H1 | An arguments object with a top-level `name` key is read as a wrapper and the call is dropped | `tools.go:296-304`, `:135` | Rename the `find_symbol` parameter `name` to `symbol`. If the model writes the same call with `symbol` and `/v1` still drops it, H1 is false. Also: rename the tool and keep `name`. If that is delivered, H1 is false. |
| H2 | A call with no arguments object is dropped | `tools.go:230-233`, `:342`, `:394-404` | Next-steps with the small set plus `todoread`. If the model writes bare `todoread` and `/v1` delivers it, H2 is false. |
| H3 | Name matching is affected by `todoread`/`todowrite` sharing the prefix `todo` | the code says no: `tools.go:183-191` only waits, `:198-218` matches whole names | Large set without `todowrite`. If the model writes the same bare `todoread` and `/v1` now delivers it, H3 is true and the code reading is wrong. |
| H4 | Something about the large tool set itself (size, prompt length) causes the drop | the code says no: nothing in `tools/tools.go` depends on the number of tools except `longest` (`:175-180`) | Small set plus `find_symbol`. If the model writes the same `name` call and `/v1` delivers it, the set matters and H1 alone is not the answer. |
| H5 | The tag never reaches the parser for these cases (control tokens stripped) | `llama_server.go:1538-1557` | Already argued against by the M6 control: `grep` in the same shape arrives, so `[TOOL_CALLS]` reaches the parser. A case where `/v1` returns the call text as `content` would show the tag was missed. |
