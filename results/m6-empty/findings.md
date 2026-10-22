# M6 findings: where mistral's empty replies go

Ollama 0.40.6, mistral-small3.2:24b, strict prompt (`bench/prompts/strict.txt`, sha256 `c2a7724fb161`), direct, seed 1, KV cache q8_0, num_ctx 16384. Captured on 2026-10-22. No ERROR, CUDA error or out-of-memory in any capture or in the debug log.

## Method check (step 3)

**First attempt, did not reproduce.** `/api/generate` with `raw: true` and the template from `/api/show`, with the tools JSON in request order (`method-check/<case>.json` without the `go-` prefix). The prompt had 3 extra tokens with 5 tools (647 vs 644) and 16 with 25 tools (2038 vs 2022), and the control's `grep` pattern differed.

**Debug log.** Ollama was restarted for this session only with `OLLAMA_DEBUG=1`, with the tray app's other settings unchanged (`method-check/ollama-debug-excerpt.log`). In 0.40.6 the log shows only `prompt_len`, not the prompt text. Both the `/v1` request and the hand-rendered raw prompt are 9154 characters, but llama-server tokenized them to 2022 and 2038 tokens. The prompt cache shared only the first 207 tokens, which is where the tools JSON starts. So the text matched in length but the key order in the tools JSON differed.

**Second attempt, reproduces.** The tools JSON was rewritten in the order Ollama's Go structs encode it (`raw-generate.mjs ... go`): `required` before `properties`, property names sorted, and each property as type, items, description, enum. Result (`method-check/go-*.json`):

| Case | Prompt tokens raw / v1 | Completion tokens raw / v1 | Output |
| --- | --- | --- | --- |
| control, find-definition, small, t=0.1 | 644 / 644 | 41 / 41 | same `grep` call, same pattern and include |
| find-definition, large, t=0.1 | 2022 / 2022 | 20 / 20 | raw: a `find_symbol` call; v1: nothing |
| next-steps, large, t=0.1 | 2021 / 2021 | 6 / 6 | raw: `todoread`; v1: nothing |

So this method shows what the model wrote for these cases. One limit: raw text hides control tokens. `logprobs` (`method-check/go-*-logprobs.json`) lists the visible tokens. In all three cases, including the control that `/v1` parses correctly, exactly 3 of the generated tokens are not listed: 41 vs 38, 20 vs 17, and 6 vs 3. Which tokens those are, for example `[TOOL_CALLS]`, `[ARGS]` and end of sequence, is not shown.

## Per case

| Case folder | What the model wrote (raw) | What the `/v1` stream delivered | Category |
| --- | --- | --- | --- |
| `strict-find-definition-large-t0.1-s1` | `find_symbol{"name": "spawn_enemy", "kind": "function"}`, 20 tokens, 3 hidden | empty `content`, no `tool_calls`, `finish_reason: "stop"`, completion_tokens 20 | complete, valid tool call that the stream drops |
| `strict-next-steps-large-t0.1-s1` | `todoread` and nothing after it, 6 tokens, 3 hidden | empty `content`, no `tool_calls`, `finish_reason: "stop"`, completion_tokens 6 | tool call with no arguments object that the stream drops |
| `strict-find-definition-large-t0.7-s1` | not run: this time the stream was not empty, so there was no empty reply to explain | text ("To locate the file where...") then a `grep` call, completion_tokens 110 | not reproduced; in M5 this seed was empty at 20 tokens |
| `control-strict-find-definition-small-t0.1-s1` | `grep{...}`, 41 tokens, 3 hidden | one `grep` call, `finish_reason: "tool_calls"`, completion_tokens 41 | control: PASS, as in M5 |
| `debug-strict-find-definition-large-t0.1-s1` | (same case as the first row, on the debug server) | empty again, 20 tokens | reproduced a third time |

Cross-check against earlier runs (`step1/delivered-calls.txt`, read only):
- Across 720 large-set runs, `/v1` delivered `todoread` 27 times, always with a JSON arguments object: `{"path":"."}` 21 times, `{}` 3 times, `{"path":".tasks"}` 3 times. The dropped `todoread` has none.
- `/v1` never delivered a `find_symbol` call in any of those runs.

The `find_symbol` arguments fit the tool's schema: `name` is required, and `kind` is one of its enum values.

## What this shows, and what is still unknown

Shown: in both reproduced empty replies, the model wrote a tool call naming a tool that exists, and Ollama's `/v1` stream delivered neither text nor a tool call. The generated tokens are spent and lost in the server between model output and the stream.

Not shown:
- Which code path drops them, and why `find_symbol` with valid arguments is dropped while `grep` in the same shape is delivered. The hidden-token counts are the same for both.
- Whether the missing arguments object is what drops `todoread`. Every delivered `todoread` had one, but that is a correlation.
- Why the t=0.7 case changed with the same seed.

## Files

- Each case folder holds `request.json` (the exact body sent), `stream.sse` (raw bytes) and `meta.json`. Made with `node bench/capture.mjs --case <folder> --task <task> --toolset <set> --temp <t> --seed 1 --system bench/prompts/strict.txt`.
- Raw output: `method-check/<case>.json`, from `node results/m6-empty/method-check/raw-generate.mjs <case> <task> <set> <t> 1 [asis|go]`.
- Tokens: `method-check/<case>-logprobs.json`, from `node results/m6-empty/method-check/logprobs.mjs <case>`.
