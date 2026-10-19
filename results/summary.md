# Toolcall Bench: summary

1920 run(s) from 4 file(s). Pass rate is the share of runs scored PASS.

## Headline: pass rate, direct vs relay

| Model | Direct | Relay | Difference |
| --- | --- | --- | --- |
| qwen3-coder:30b | 37.9% (n=240) | 83.8% (n=240) | +45.8 pp |
| qwen3.8:27b | 87.9% (n=240) | 87.9% (n=240) | +0.0 pp |
| gpt-oss:20b | 95.4% (n=240) | 95.4% (n=240) | +0.0 pp |
| mistral-small3.2:24b | 65.8% (n=240) | 65.8% (n=240) | +0.0 pp |

## Outcomes

| Model | Condition | n | PASS | WRONG_TOOL | BAD_ARGS | LEAKED | NO_CALL | ERROR |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| qwen3-coder:30b | direct | 240 | 91 (37.9%) | 20 (8.3%) | 0 (0.0%) | 129 (53.8%) | 0 (0.0%) | 0 (0.0%) |
| qwen3-coder:30b | relay | 240 | 201 (83.8%) | 35 (14.6%) | 4 (1.7%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |
| qwen3.8:27b | direct | 240 | 211 (87.9%) | 29 (12.1%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |
| qwen3.8:27b | relay | 240 | 211 (87.9%) | 29 (12.1%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |
| gpt-oss:20b | direct | 240 | 229 (95.4%) | 10 (4.2%) | 1 (0.4%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |
| gpt-oss:20b | relay | 240 | 229 (95.4%) | 11 (4.6%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) | 0 (0.0%) |
| mistral-small3.2:24b | direct | 240 | 158 (65.8%) | 45 (18.8%) | 6 (2.5%) | 0 (0.0%) | 31 (12.9%) | 0 (0.0%) |
| mistral-small3.2:24b | relay | 240 | 158 (65.8%) | 45 (18.8%) | 6 (2.5%) | 0 (0.0%) | 31 (12.9%) | 0 (0.0%) |

## Pass rate by tool set

| Model | Condition | small | large |
| --- | --- | --- | --- |
| qwen3-coder:30b | direct | 37.5% (n=120) | 38.3% (n=120) |
| qwen3-coder:30b | relay | 73.3% (n=120) | 94.2% (n=120) |
| qwen3.8:27b | direct | 83.3% (n=120) | 92.5% (n=120) |
| qwen3.8:27b | relay | 83.3% (n=120) | 92.5% (n=120) |
| gpt-oss:20b | direct | 91.7% (n=120) | 99.2% (n=120) |
| gpt-oss:20b | relay | 92.5% (n=120) | 98.3% (n=120) |
| mistral-small3.2:24b | direct | 61.7% (n=120) | 70.0% (n=120) |
| mistral-small3.2:24b | relay | 61.7% (n=120) | 70.0% (n=120) |

## Pass rate by temperature

| Model | Condition | t=0.1 | t=0.7 |
| --- | --- | --- | --- |
| qwen3-coder:30b | direct | 31.7% (n=120) | 44.2% (n=120) |
| qwen3-coder:30b | relay | 86.7% (n=120) | 80.8% (n=120) |
| qwen3.8:27b | direct | 87.5% (n=120) | 88.3% (n=120) |
| qwen3.8:27b | relay | 87.5% (n=120) | 88.3% (n=120) |
| gpt-oss:20b | direct | 95.8% (n=120) | 95.0% (n=120) |
| gpt-oss:20b | relay | 95.8% (n=120) | 95.0% (n=120) |
| mistral-small3.2:24b | direct | 67.5% (n=120) | 64.2% (n=120) |
| mistral-small3.2:24b | relay | 67.5% (n=120) | 64.2% (n=120) |

## Relay repairs

| Model | Relay runs | Repaired | Repaired and passed | Repair unknown |
| --- | --- | --- | --- | --- |
| qwen3-coder:30b | 240 | 130 | 112 | 0 |
| qwen3.8:27b | 240 | 0 | 0 | 0 |
| gpt-oss:20b | 240 | 0 | 0 | 0 |
| mistral-small3.2:24b | 240 | 0 | 0 | 0 |

In total the relay repaired 130 of 960 relay run(s); 112 of those passed.

## Leak formats

| Model | direct | relay |
| --- | --- | --- |
| qwen3-coder:30b | qwen-xml 129 | none |
| qwen3.8:27b | none | none |
| gpt-oss:20b | none | none |
| mistral-small3.2:24b | none | none |

## Variation between repeated runs

Combinations (model, condition, tool set, temperature, task) whose repeated runs gave different output. Null means only one run, so variation could not be measured.

| Model | Varied | Did not vary | Null |
| --- | --- | --- | --- |
| qwen3-coder:30b | 63 | 33 | 0 |
| qwen3.8:27b | 19 | 77 | 0 |
| gpt-oss:20b | 37 | 59 | 0 |
| mistral-small3.2:24b | 66 | 30 | 0 |

## Reproducibility

| Model | Ollama version | Model digest | numCtx | kvCacheType | Flags |
| --- | --- | --- | --- | --- | --- |
| qwen3-coder:30b | 0.40.6 | 06c1097efce0 | 16384 | q8_0 | ok |
| qwen3.8:27b | 0.40.6 | aaee06c39dcf | 16384 | q8_0 | ok |
| gpt-oss:20b | 0.40.6 | f38aa0c53da5 | 16384 | q8_0 | ok |
| mistral-small3.2:24b | 0.40.6 | 5a408ab55df5 | 16384 | q8_0 | ok |

## Latency

Medians per model and condition, leaving out each model's first run (the model load).

| Model | Condition | Runs used | Median first token | Median total |
| --- | --- | --- | --- | --- |
| qwen3-coder:30b | direct | 239 | 27 ms | 265 ms |
| qwen3-coder:30b | relay | 240 | 28 ms | 263 ms |
| qwen3.8:27b | direct | 239 | 120 ms | 600 ms |
| qwen3.8:27b | relay | 240 | 557 ms | 602 ms |
| gpt-oss:20b | direct | 239 | 53 ms | 351 ms |
| gpt-oss:20b | relay | 240 | 357 ms | 357 ms |
| mistral-small3.2:24b | direct | 239 | 228 ms | 422 ms |
| mistral-small3.2:24b | relay | 240 | 227 ms | 423 ms |

## Input notes

Skipped 0 unreadable line(s) and 0 duplicate run line(s) (the last copy of a duplicated run is used). Input files were not changed.
