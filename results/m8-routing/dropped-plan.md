# M8 Route A: why the ministral parser drops 8 calls the generic parser delivers (not run yet)

From `grid/comparison.md`, G1 to G2: 6 runs of recent-commits/small (`bash`) and 2 runs of find-player-mentions/large/t=0.7 (`glob`) were delivered by the generic parser and came out as empty replies with `PARSER ministral`. The prompt bytes are the same (`route-a/render-check.json`), so the model most likely wrote the same thing both times, and the ministral parser did not turn it into a call.

## What the code says an empty reply needs

`MinistralParser` emits nothing, and returns no error, only while it waits:
- in `ministralCollectingToolName` for an `[ARGS]` that never comes (`model/parsers/ministral.go:220-234`), or
- in `ministralCollectingToolArgs` for a JSON value that never closes (`:236-256`).

`Add` ignores `done` (`:275`), so whatever is buffered at the end is dropped. An unknown name or invalid JSON would give an HTTP 500 instead (`:292-298`), as seen in `a-c4` and the 2 grid ERRORs. So these 8 runs did not reach `toolByName` or `json.Unmarshal`.

## Hypotheses, and what the raw text and the hidden-token count would show

Raw output hides control tokens. `logprobs` lists only the visible ones, so `eval_count` minus the listed tokens is the number hidden (the M6 method). The working form `[TOOL_CALLS]name[ARGS]{...}</s>` has 3 hidden tokens (M6, and M7 b0).

| # | Hypothesis | Raw visible text | Hidden tokens |
| --- | --- | --- | --- |
| D1 | The older Mistral format `[TOOL_CALLS][{"name": ..., "arguments": {...}}]`. The generic parser accepts it as a wrapper (`tools/tools.go:296-299`). The ministral parser waits for `[ARGS]` forever. | starts with `[{"name": "bash"` | 2 (`[TOOL_CALLS]`, `</s>`) |
| D2 | `name{...}` with no `[ARGS]` token | `bash{"command": ...}` | 2 |
| D3 | The call arrives, but the JSON never closes for `findJSONEnd` (`ministral.go:320-359`), for example an unbalanced bracket inside a string | `bash[ARGS]`-style text with a JSON body | 3, but the text explains the imbalance |
| D4 | Something else | anything not above | any |

Each hypothesis is ruled out by any of the 8 runs that doesn't show its text and count. If the model wrote something different from G1 (the generic parser doesn't deliver it either in the same session), that run is reported as such and doesn't count.

## Cases

The 8 dropped runs plus 1 control from the same task that both parsers delivered:

| Case | Tool set | Temp | Task | Seed | G1 | G2 |
| --- | --- | --- | --- | --- | --- | --- |
| `d1` | small | 0.1 | recent-commits | 1 | PASS `bash` | empty |
| `d2` | small | 0.1 | recent-commits | 3 | PASS `bash` | empty |
| `d3` | small | 0.1 | recent-commits | 4 | PASS `bash` | empty |
| `d4` | small | 0.1 | recent-commits | 5 | PASS `bash` | empty |
| `d5` | small | 0.7 | recent-commits | 3 | PASS `bash` | empty |
| `d6` | small | 0.7 | recent-commits | 5 | PASS `bash` | empty |
| `d7` | large | 0.7 | find-player-mentions | 2 | WRONG_TOOL `glob` | empty |
| `d8` | large | 0.7 | find-player-mentions | 4 | WRONG_TOOL `glob` | empty |
| `k1` | small | 0.1 | recent-commits | 2 | PASS `bash` | PASS `bash` |

## Per case (in `results/m8-routing/dropped/`)

1. `node bench/probe-parser.mjs --case <case> --task <task> --base <set> --temp <t> --seed <s> --model mistral-small3.2-ministral:24b --out results/m8-routing/dropped`. This gives `/v1` on the ministral model (should reproduce the drop) and the Go-order raw output.
2. `node bench/capture.mjs --case <case> --task <task> --toolset <set> --temp <t> --seed <s> --system bench/prompts/strict.txt --out results/m8-routing/dropped/base`. This gives `/v1` on the base model in the same minute (should reproduce the delivery).
3. `node results/m8-routing/dropped/logprobs.mjs <case>`. **New script**, the M6 `logprobs.mjs` method pointed at `dropped/<case>/raw.json` (the M6 script only writes into `results/m6-empty/`). It resends the raw request with `logprobs: true`, and records `eval_count`, the listed tokens, the hidden count and whether the text matches the recorded raw output.

That's 9 cases × 4 calls = 36 calls, about a minute, with no restart. Any ERROR or crash is reported.

## Files

- New: `results/m8-routing/dropped/logprobs.mjs`, plus the case folders.
- No change to `bench/` or any earlier results folder.
