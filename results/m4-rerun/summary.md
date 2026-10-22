# Toolcall Bench: summary

960 run(s) from 2 file(s). Pass rate is the share of runs scored PASS.

## Headline: pass rate, direct vs relay

| Model | Direct | Relay | Difference |
| --- | --- | --- | --- |
| qwen3.8:27b | 87.9% (n=240) | 87.5% (n=240) | -0.4 pp |
| gpt-oss:20b | 95.0% (n=240) | 96.7% (n=240) | +1.7 pp |

## Outcomes

| Model | Condition | n | PASS | WRONG_TOOL | BAD_ARGS | LEAKED | NO_CALL | ERROR |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| qwen3.8:27b | direct | 240 | 211 (87.9%) | 29 (12.1%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |
| qwen3.8:27b | relay | 240 | 210 (87.5%) | 29 (12.1%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) | 1 (0.4%) |
| gpt-oss:20b | direct | 240 | 228 (95.0%) | 12 (5.0%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |
| gpt-oss:20b | relay | 240 | 232 (96.7%) | 7 (2.9%) | 1 (0.4%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |

## Pass rate by tool set

| Model | Condition | small | large |
| --- | --- | --- | --- |
| qwen3.8:27b | direct | 83.3% (n=120) | 92.5% (n=120) |
| qwen3.8:27b | relay | 82.5% (n=120) | 92.5% (n=120) |
| gpt-oss:20b | direct | 90.0% (n=120) | 100.0% (n=120) |
| gpt-oss:20b | relay | 93.3% (n=120) | 100.0% (n=120) |

## Pass rate by temperature

| Model | Condition | t=0.1 | t=0.7 |
| --- | --- | --- | --- |
| qwen3.8:27b | direct | 87.5% (n=120) | 88.3% (n=120) |
| qwen3.8:27b | relay | 86.7% (n=120) | 88.3% (n=120) |
| gpt-oss:20b | direct | 95.8% (n=120) | 94.2% (n=120) |
| gpt-oss:20b | relay | 96.7% (n=120) | 96.7% (n=120) |

## Relay repairs

| Model | Relay runs | Repaired | Repaired and passed | Repair unknown |
| --- | --- | --- | --- | --- |
| qwen3.8:27b | 240 | 0 | 0 | 0 |
| gpt-oss:20b | 240 | 0 | 0 | 0 |

In total the relay repaired 0 of 480 relay run(s); 0 of those passed.

## Leak formats

| Model | direct | relay |
| --- | --- | --- |
| qwen3.8:27b | none | none |
| gpt-oss:20b | none | none |

## Variation between repeated runs

Combinations (model, condition, tool set, temperature, task) whose repeated runs gave different output. Null means only one run, so variation could not be measured.

| Model | Varied | Did not vary | Null |
| --- | --- | --- | --- |
| qwen3.8:27b | 20 | 76 | 0 |
| gpt-oss:20b | 39 | 57 | 0 |

## Reproducibility

| Model | Ollama version | Model digest | numCtx | kvCacheType | Flags |
| --- | --- | --- | --- | --- | --- |
| qwen3.8:27b | 0.40.6 | aaee06c39dcf | 16384 | q8_0 | ok |
| gpt-oss:20b | 0.40.6 | f38aa0c53da5 | 16384 | q8_0 | ok |

## Latency

Medians per model and condition, leaving out each model's first run (the model load).

| Model | Condition | Runs used | Median first token | Median total |
| --- | --- | --- | --- | --- |
| qwen3.8:27b | direct | 239 | 117 ms | 609 ms |
| qwen3.8:27b | relay | 240 | 116 ms | 608 ms |
| gpt-oss:20b | direct | 239 | 47 ms | 350 ms |
| gpt-oss:20b | relay | 240 | 46 ms | 350 ms |

## Input notes

Skipped 0 unreadable line(s) and 0 duplicate run line(s) (the last copy of a duplicated run is used). Input files were not changed.
