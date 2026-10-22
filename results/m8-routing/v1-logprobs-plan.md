# M8 Route A: settle D2 with `/v1` logprobs (not run yet)

Open question (`dropped-results.md`): in the 8 runs the ministral parser drops, did the `/v1` generation contain `[ARGS]`? The raw method can't show this, because it is a separate generation and it hides control tokens.

## What the code says (Ollama `v0.40.6`)

1. **A `/v1` request can ask for logprobs.** `logprobs` and `top_logprobs` map onto the chat request (`openai/openai.go:127-128`, `:809-810`). Ollama then asks llama-server for `n_probs` (`llm/llama_server.go:1703-1704`).
2. **Ollama forwards a token, with its logprob, only when llama-server sends it as text:** `if lsResp.Content != "" && !lsResp.Stop` (`llm/llama_server.go:1840-1845`). That is why raw `/api/generate` hides control tokens: that path preserves none, so they come through as empty text. The token string is copied as is (`:1936-1952`).
3. **Which control tokens arrive as text depends on the parser.** With `PARSER ministral`, the preserved tokens are `[TOOL_CALLS]`, `[THINK]`, `[/THINK]` and `[ARGS]` (`model/parsers/ministral.go:67-74`, `server/routes.go:2840-2845`). With the generic parser, only the tag `[TOOL_CALLS]` is preserved (`server/routes.go:2847-2851`, `llm/llama_server.go:1538-1557`). All of them are single control tokens in this GGUF (`code-path.md`), as llama-server requires (`llm/llama_server.go:1544-1546`).
4. **Logprobs reach the client even while the parser holds the text back.** The built-in parser path sends a response whenever it has logprobs (`server/routes.go:3348`), and the generic path does the same while it buffers (`:3380-3386`). The `/v1` writer puts them in `choices[0].logprobs.content` (`openai/openai.go:356-391`).

So on the ministral model, `/v1` with `logprobs: true` should list `[ARGS]` as a token if, and only if, the generation produced it.

## Predictions, each with a check that could prove it wrong

| Case | Prediction if D2 is true | Wrong if |
| --- | --- | --- |
| `d1` to `d8` on ministral | tokens include `[TOOL_CALLS]` and the tool name, then `{"...` with **no `[ARGS]`** token; empty reply | an `[ARGS]` token appears; D2 is then ruled out for that run, and D4 stays open |
| `k1` on ministral | tokens include `[TOOL_CALLS]`, `bash`, **`[ARGS]`**, `{"...`; `bash` delivered | no `[ARGS]` token, yet the call is delivered (that would contradict `ministral.go:220-234`) |
| `d1` and `k1` on the base model (contrast) | `[TOOL_CALLS]` is listed, `[ARGS]` is never listed (it isn't preserved there), and the call is delivered | `[ARGS]` is listed on the base model (then point 3 is wrong) |
| every case | the outcome with logprobs on matches the same case without them (dropped stays dropped, delivered stays delivered) | it flips; that case is reported as inconclusive, because logprobs changed the run |

## Method

New script `results/m8-routing/v1-logprobs/v1-logprobs.mjs <case> <task> <toolset> <temp> <seed> <model>`. It builds the body exactly as `bench/capture.mjs` does (`buildBody(benchRequest(...))`, strict prompt) and adds `logprobs: true`, which is the only difference. It saves to `v1-logprobs/<case>/`:
- `request.json`
- `stream.sse` (raw bytes)
- `tokens.json`: the token strings in order, whether `[TOOL_CALLS]` and `[ARGS]` appear and where, and what was delivered (using `summarizeStream` from `bench/probe-parser.mjs`)

It never overwrites.

Cases: `d1` to `d8` and `k1` on `mistral-small3.2-ministral:24b`, plus `d1-base` and `k1-base` on `mistral-small3.2:24b`. That's 11 calls, about 30 s, with no restart and no change to `bench/`. Any ERROR or crash is reported.

## Files

- New: `results/m8-routing/v1-logprobs/v1-logprobs.mjs` and its case folders.
