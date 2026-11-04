# Toolcall Bench: summary

480 run(s) from 2 file(s). Pass rate is the share of runs scored PASS.

## Headline: pass rate, direct vs relay

| Model | Direct | Relay | Difference |
| --- | --- | --- | --- |
| gpt-oss:20b | 95.8% (n=240) | n/a (n=0) | n/a |
| gemma4:26b | 85.4% (n=240) | n/a (n=0) | n/a |

## Outcomes

| Model | Condition | n | PASS | WRONG_TOOL | BAD_ARGS | LEAKED | NO_CALL | ERROR |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gpt-oss:20b | direct | 240 | 230 (95.8%) | 10 (4.2%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |
| gemma4:26b | direct | 240 | 205 (85.4%) | 35 (14.6%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |

## Pass rate by tool set

| Model | Condition | small | large |
| --- | --- | --- | --- |
| gpt-oss:20b | direct | 92.5% (n=120) | 99.2% (n=120) |
| gemma4:26b | direct | 80.8% (n=120) | 90.0% (n=120) |

## Pass rate by temperature

| Model | Condition | t=0.1 | t=0.7 |
| --- | --- | --- | --- |
| gpt-oss:20b | direct | 95.8% (n=120) | 95.8% (n=120) |
| gemma4:26b | direct | 85.8% (n=120) | 85.0% (n=120) |

## Relay repairs

| Model | Relay runs | Repaired | Repaired and passed | Repair unknown |
| --- | --- | --- | --- | --- |
| gpt-oss:20b | 0 | 0 | 0 | 0 |
| gemma4:26b | 0 | 0 | 0 | 0 |

In total the relay repaired 0 of 0 relay run(s); 0 of those passed.

## Leak formats

| Model | direct |
| --- | --- |
| gpt-oss:20b | none |
| gemma4:26b | none |

## Variation between repeated runs

Combinations (model, condition, tool set, temperature, task) whose repeated runs gave different output. Null means only one run, so variation could not be measured.

| Model | Varied | Did not vary | Null |
| --- | --- | --- | --- |
| gpt-oss:20b | 18 | 30 | 0 |
| gemma4:26b | 6 | 42 | 0 |

## Reproducibility

| Model | Ollama version | Model digest | numCtx | kvCacheType | Flags |
| --- | --- | --- | --- | --- | --- |
| gpt-oss:20b | 0.40.14 | f38aa0c53da5 | 16384 | q8_0 | ok |
| gemma4:26b | 0.40.14 | 001e5dafc3c7 | unknown | q8_0 | FLAG: numCtx is not 16384 |

## Latency

Medians per model and condition, leaving out each model's first run (the model load).

| Model | Condition | Runs used | Median first token | Median total |
| --- | --- | --- | --- | --- |
| gpt-oss:20b | direct | 239 | 64 ms | 372 ms |
| gemma4:26b | direct | 239 | 129 ms | 325 ms |

## Input notes

Skipped 0 unreadable line(s) and 0 duplicate run line(s) (the last copy of a duplicated run is used). Input files were not changed.
