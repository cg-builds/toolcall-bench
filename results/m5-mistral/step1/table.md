# M5 step 1: mistral NO_CALL runs by category

Source: `results/raw/mistral-small3.2_24b.jsonl`, rows with outcome NO_CALL, sorted by `textHead`.
Produced by: `node results/m5-mistral/step1/categorize.mjs results/raw/mistral-small3.2_24b.jsonl`

| Category | find-definition | list-scenes | next-steps | open-project-godot | read-readme | run-tests | Direct | Relay | Total |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| asks a question or for a go-ahead | 0 | 0 | 4 | 0 | 2 | 2 | 4 | 4 | 8 |
| lists steps instead of acting | 2 | 0 | 6 | 0 | 0 | 0 | 4 | 4 | 8 |
| says it has no tools | 0 | 2 | 0 | 18 | 2 | 2 | 12 | 12 | 24 |
| empty reply | 20 | 0 | 0 | 0 | 0 | 2 | 11 | 11 | 22 |

NO_CALL rows: 62; table total direct 31, relay 31, sum 62
completion_tokens on empty replies: 20, 30, 33
