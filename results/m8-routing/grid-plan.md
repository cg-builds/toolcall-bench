# M8 Route A, step 5: full grid on the ministral parser model (not run yet)

Question: over the same 240-run grid as M5's strict run, how do PASS, NO_CALL, ERROR and empty replies change when only the parser changes?

## How M5 strict was run (from `results/m5-mistral/strict/raw/mistral-small3.2_24b.jsonl`)

- 240 run lines plus 48 variation lines: 12 tasks × 2 tool sets (small, large) × 2 temperatures (0.1, 0.7) × 5 runs (seeds 1 to 5), direct only, strict prompt (`promptSha c2a7724fb161`), Ollama 0.40.6, num_ctx 16384, KV cache `q8_0`.
- It took about 91 seconds (first run 05:29:12Z, last 05:30:43Z). So the grid is minutes, not hours, and SPEC.md M8 step 5's "one to a few hours" was too high.
- `bench/run.mjs` records an HTTP 500 as `resp.error`, and `score` scores it ERROR (`bench/score.mjs:52`). Only a connection error stops the run (`bench/run.mjs:188-194`), so `a-c4`-style 500s are written and counted, not dropped.

## Recommended design: two runs, back to back

M5 strict ran this morning, and M6 found one t=0.7 case that changed with the same seed. So comparing with M5 alone would mix the parser change with run-to-run drift. Running the base model again right before the derived one gives a same-session control:

| Run | Model | Folder |
| --- | --- | --- |
| G1 control | `mistral-small3.2:24b` | `results/m8-routing/grid/base/` |
| G2 parser | `mistral-small3.2-ministral:24b` | `results/m8-routing/grid/ministral/` |

Commands (the same flags as M5 strict, with only `--models` and `--out` changed):
```
node bench/run.mjs --models mistral-small3.2:24b --conditions direct --toolsets small,large --temps 0.1,0.7 --runs 5 --system bench/prompts/strict.txt --out results/m8-routing/grid/base
node bench/run.mjs --models mistral-small3.2-ministral:24b --conditions direct --toolsets small,large --temps 0.1,0.7 --runs 5 --system bench/prompts/strict.txt --out results/m8-routing/grid/ministral
```
Then `node bench/report.mjs --in <folder> --out <folder>` for each, as M5 did.

That's about 480 runs in all, probably a few minutes. Both use the tray server as it is now (0.40.6, auto-update off), with no restart.

## Comparison (new script `results/m8-routing/grid/compare.mjs`, read only, no live calls)

It reads G1, G2 and M5 strict, and writes `grid/comparison.md`:
1. Outcome counts per run (PASS, WRONG_TOOL, BAD_ARGS, NO_CALL, ERROR), split by tool set and by task.
2. Empty replies (no text, no tool call, completion tokens used: the M6 definition) per task.
3. ERROR reasons, grouped by message. The parser errors from `ministral.go:292-298` should show as HTTP 500 with "invalid character" or "tool '...' not found".
4. Paired transitions G1 to G2 by run key (tool set, temperature, task, seed). For example: empty NO_CALL to PASS, empty NO_CALL to ERROR, PASS to anything else. Only identical keys are compared.
5. G1 against M5 strict with the same pairing, to show how much moves with no change at all (the noise floor).

## Predictions, each with a check that could prove it wrong

| Prediction | Wrong if |
| --- | --- |
| G1 reproduces M5 strict closely; the t=0.1 runs should match their M5 outcomes | t=0.1 outcomes differ from M5 in many keys (then the noise floor is high) |
| The `find_symbol` empty replies (find-definition, large: 10 of 10 at t=0.1 and 0.7 in M5) become delivered `find_symbol` calls in G2 | they stay empty in G2 |
| Those delivered calls score PASS: `bench/tasks.json` find-definition accepts `grep` and `find_symbol`, with the check `find_symbol.name` equals `spawn_enemy`. So find-definition large should go from 10 empty to up to 10 more PASS, and M5 strict's total of 18 empty replies should drop by about 10 | the delivered calls score anything other than PASS |
| Bare `todoread` empty replies (next-steps, large, t=0.1: 5 of 5 in M5) stay empty NO_CALL in G2 | they become calls or errors |
| Every new ERROR in G2 is a parser error (HTTP 500), with no crash | any ERROR in G2 that isn't a 500 parser message, or any CUDA error or out-of-memory |
| Runs that were not empty in G1 have the same outcome in G2 | a non-empty G1 run changes outcome in G2 (beyond the noise floor from point 5) |

## Files

- New: `results/m8-routing/grid/compare.mjs`, plus the two run folders and `comparison.md`.
- No change to `bench/run.mjs`, `score.mjs`, `tasks.json` or any older results folder.

Ask before starting G1.
