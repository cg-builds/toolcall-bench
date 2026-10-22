# Toolcall Bench: summary

240 run(s) from 1 file(s). Pass rate is the share of runs scored PASS.

## Headline: pass rate, direct vs relay

| Model | Direct | Relay | Difference |
| --- | --- | --- | --- |
| mistral-small3.2:24b | 85.4% (n=240) | n/a (n=0) | n/a |

## Outcomes

| Model | Condition | n | PASS | WRONG_TOOL | BAD_ARGS | LEAKED | NO_CALL | ERROR |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| mistral-small3.2:24b | direct | 240 | 205 (85.4%) | 15 (6.3%) | 0 (0.0%) | 0 (0.0%) | 20 (8.3%) | 0 (0.0%) |

## Pass rate by tool set

| Model | Condition | small | large |
| --- | --- | --- | --- |
| mistral-small3.2:24b | direct | 90.8% (n=120) | 80.0% (n=120) |

## Pass rate by temperature

| Model | Condition | t=0.1 | t=0.7 |
| --- | --- | --- | --- |
| mistral-small3.2:24b | direct | 84.2% (n=120) | 86.7% (n=120) |

## Relay repairs

| Model | Relay runs | Repaired | Repaired and passed | Repair unknown |
| --- | --- | --- | --- | --- |
| mistral-small3.2:24b | 0 | 0 | 0 | 0 |

In total the relay repaired 0 of 0 relay run(s); 0 of those passed.

## Leak formats

| Model | direct |
| --- | --- |
| mistral-small3.2:24b | none |

## Variation between repeated runs

Combinations (model, condition, tool set, temperature, task) whose repeated runs gave different output. Null means only one run, so variation could not be measured.

| Model | Varied | Did not vary | Null |
| --- | --- | --- | --- |
| mistral-small3.2:24b | 22 | 26 | 0 |

## Reproducibility

| Model | Ollama version | Model digest | numCtx | kvCacheType | Flags |
| --- | --- | --- | --- | --- | --- |
| mistral-small3.2:24b | 0.40.6 | 5a408ab55df5 | 16384 | q8_0 | ok |

## Latency

Medians per model and condition, leaving out each model's first run (the model load).

| Model | Condition | Runs used | Median first token | Median total |
| --- | --- | --- | --- | --- |
| mistral-small3.2:24b | direct | 239 | 225 ms | 279 ms |

## Input notes

Skipped 0 unreadable line(s) and 0 duplicate run line(s) (the last copy of a duplicated run is used). Input files were not changed.
