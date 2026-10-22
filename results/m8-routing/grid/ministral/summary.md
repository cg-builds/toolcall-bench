# Toolcall Bench: summary

240 run(s) from 1 file(s). Pass rate is the share of runs scored PASS.

## Headline: pass rate, direct vs relay

| Model | Direct | Relay | Difference |
| --- | --- | --- | --- |
| mistral-small3.2-ministral:24b | 83.3% (n=240) | n/a (n=0) | n/a |

## Outcomes

| Model | Condition | n | PASS | WRONG_TOOL | BAD_ARGS | LEAKED | NO_CALL | ERROR |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| mistral-small3.2-ministral:24b | direct | 240 | 200 (83.3%) | 19 (7.9%) | 0 (0.0%) | 0 (0.0%) | 19 (7.9%) | 2 (0.8%) |

## Pass rate by tool set

| Model | Condition | small | large |
| --- | --- | --- | --- |
| mistral-small3.2-ministral:24b | direct | 82.5% (n=120) | 84.2% (n=120) |

## Pass rate by temperature

| Model | Condition | t=0.1 | t=0.7 |
| --- | --- | --- | --- |
| mistral-small3.2-ministral:24b | direct | 84.2% (n=120) | 82.5% (n=120) |

## Relay repairs

| Model | Relay runs | Repaired | Repaired and passed | Repair unknown |
| --- | --- | --- | --- | --- |
| mistral-small3.2-ministral:24b | 0 | 0 | 0 | 0 |

In total the relay repaired 0 of 0 relay run(s); 0 of those passed.

## Leak formats

| Model | direct |
| --- | --- |
| mistral-small3.2-ministral:24b | none |

## Variation between repeated runs

Combinations (model, condition, tool set, temperature, task) whose repeated runs gave different output. Null means only one run, so variation could not be measured.

| Model | Varied | Did not vary | Null |
| --- | --- | --- | --- |
| mistral-small3.2-ministral:24b | 18 | 30 | 0 |

## Reproducibility

| Model | Ollama version | Model digest | numCtx | kvCacheType | Flags |
| --- | --- | --- | --- | --- | --- |
| mistral-small3.2-ministral:24b | 0.40.6 | 9706a5fa54ed | unknown | q8_0 | FLAG: numCtx is not 16384 |

## Latency

Medians per model and condition, leaving out each model's first run (the model load).

| Model | Condition | Runs used | Median first token | Median total |
| --- | --- | --- | --- | --- |
| mistral-small3.2-ministral:24b | direct | 239 | 211 ms | 251 ms |

## Input notes

Skipped 0 unreadable line(s) and 0 duplicate run line(s) (the last copy of a duplicated run is used). Input files were not changed.
