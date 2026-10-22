# M6 step 1: mistral empty-reply runs

Produced by: `node results/m6-empty/step1/empty-runs.mjs results/m5-mistral/baseline/raw/mistral-small3.2_24b.jsonl results/m5-mistral/strict/raw/mistral-small3.2_24b.jsonl results/raw/mistral-small3.2_24b.jsonl`

```
results/m5-mistral/baseline/raw/mistral-small3.2_24b.jsonl: 240 mistral runs, 10 empty
results/m5-mistral/strict/raw/mistral-small3.2_24b.jsonl: 240 mistral runs, 18 empty
results/raw/mistral-small3.2_24b.jsonl: 480 mistral runs, 22 empty
```

| Source | Prompt | Task | Condition | Tool set | Temp | Empty / runs | Seeds | completion_tokens | Outcome |
|---|---|---|---|---|---:|---|---|---|---|
| baseline/raw | v1 | find-definition | direct | small | 0.7 | 1/5 | 3 | 35 | NO_CALL |
| baseline/raw | v1 | find-definition | direct | large | 0.1 | 5/5 ALL | 1,2,3,4,5 | 20,20,20,20,20 | NO_CALL |
| baseline/raw | v1 | find-definition | direct | large | 0.7 | 4/5 | 2,3,4,5 | 20,20,20,20 | NO_CALL |
| strict/raw | strict.txt | find-definition | direct | small | 0.7 | 2/5 | 3,5 | 40,41 | NO_CALL |
| strict/raw | strict.txt | next-steps | direct | large | 0.1 | 5/5 ALL | 1,2,3,4,5 | 6,6,6,6,6 | NO_CALL |
| strict/raw | strict.txt | find-definition | direct | large | 0.1 | 5/5 ALL | 1,2,3,4,5 | 20,20,20,20,20 | NO_CALL |
| strict/raw | strict.txt | find-definition | direct | large | 0.7 | 5/5 ALL | 1,2,3,4,5 | 20,20,20,20,20 | NO_CALL |
| strict/raw | strict.txt | find-player-mentions | direct | large | 0.7 | 1/5 | 2 | 19 | NO_CALL |
| results/raw | v1 | run-tests | direct | small | 0.7 | 1/5 | 3 | 33 | NO_CALL |
| results/raw | v1 | find-definition | direct | small | 0.7 | 1/5 | 3 | 30 | NO_CALL |
| results/raw | v1 | find-definition | direct | large | 0.1 | 5/5 ALL | 1,2,3,4,5 | 20,20,20,20,20 | NO_CALL |
| results/raw | v1 | find-definition | direct | large | 0.7 | 4/5 | 2,3,4,5 | 20,20,20,20 | NO_CALL |
| results/raw | v1 | run-tests | relay | small | 0.7 | 1/5 | 3 | 33 | NO_CALL |
| results/raw | v1 | find-definition | relay | small | 0.7 | 1/5 | 3 | 30 | NO_CALL |
| results/raw | v1 | find-definition | relay | large | 0.1 | 5/5 ALL | 1,2,3,4,5 | 20,20,20,20,20 | NO_CALL |
| results/raw | v1 | find-definition | relay | large | 0.7 | 4/5 | 2,3,4,5 | 20,20,20,20 | NO_CALL |
