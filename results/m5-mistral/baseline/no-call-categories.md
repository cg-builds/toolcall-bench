# M5 baseline: mistral NO_CALL runs by category

Source: `results/m5-mistral/baseline/raw/mistral-small3.2_24b.jsonl`.
Produced by: `node results/m5-mistral/step1/categorize.mjs results/m5-mistral/baseline/raw/mistral-small3.2_24b.jsonl`

| Category | changed-files | find-definition | list-scenes | next-steps | open-project-godot | read-readme | run-tests | Direct | Relay | Total |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| says it has no tools | 0 | 0 | 1 | 0 | 9 | 1 | 1 | 12 | 0 | 12 |
| asks a question or for a go-ahead | 1 | 1 | 0 | 4 | 1 | 0 | 0 | 7 | 0 | 7 |
| lists steps instead of acting | 0 | 1 | 0 | 1 | 0 | 0 | 0 | 2 | 0 | 2 |
| empty reply | 0 | 10 | 0 | 0 | 0 | 0 | 0 | 10 | 0 | 10 |

NO_CALL rows: 31; table total direct 31, relay 0, sum 31
completion_tokens on empty replies: 20, 35
