# Toolcall Bench

Toolcall Bench measures how reliably local Ollama models make a correct tool call on coding-agent tasks, sent directly to Ollama and through a small repair relay. It is for developers who run local agents such as OpenCode and want to know which model they can trust to call tools instead of printing them as text.

The full write-up is in [docs/writeup.md](docs/writeup.md).

## Results

![Tool-call pass rate by model, direct vs relay](results/chart.svg)

Pass rate is the share of runs scored `PASS`, from 1920 runs in total (240 per model and condition).

| Model | Direct | Relay | Difference |
| --- | --- | --- | --- |
| qwen3-coder:30b | 37.9% | 83.8% | +45.8 pp |
| qwen3.8:27b | 87.9% | 87.9% | +0.0 pp |
| gpt-oss:20b | 95.4% | 95.4% | +0.0 pp |
| mistral-small3.2:24b | 65.8% | 65.8% | +0.0 pp |

The relay only changes the result for qwen3-coder:30b, the model it was built for. The full tables (outcomes, tool sets, temperatures, repairs, latency) are in [results/summary.md](results/summary.md) and [results/summary.csv](results/summary.csv).

## Outcomes

Each run gets exactly one outcome, based on the first tool call in the response.

| Outcome | Meaning |
| --- | --- |
| `PASS` | A real tool call (native or repaired by the relay) to an acceptable tool, with valid JSON arguments that match the schema and pass the task checks |
| `WRONG_TOOL` | A real call, but not to a tool that is acceptable for the task |
| `BAD_ARGS` | The right tool, but the arguments are invalid JSON, missing, the wrong type, or fail a task check |
| `LEAKED` | Tool-call syntax appeared in plain text instead of a real call |
| `NO_CALL` | Text only, no attempt to call a tool |
| `ERROR` | HTTP error, timeout, or malformed stream |

## How to reproduce

Requirements:

- Node.js 24. There are no npm dependencies, so there is nothing to install.
- Ollama, started with `OLLAMA_CONTEXT_LENGTH=16384` and `OLLAMA_KV_CACHE_TYPE` set in its environment. The published results used `q8_0`. Each result records the context size and KV cache type, so a run with different settings is easy to spot.
- The four models pulled:

```bash
ollama pull qwen3-coder:30b
```

```bash
ollama pull qwen3.8:27b
```

```bash
ollama pull gpt-oss:20b
```

```bash
ollama pull mistral-small3.2:24b
```

Start the relay in its own terminal and leave it running:

```bash
npm run relay
```

For a short check that everything is wired up (one run, one temperature, small tool set):

```bash
npm run bench -- --quick
```

The full benchmark runs every model, condition, tool set and temperature. It takes a while, and if it is interrupted it resumes where it stopped:

```bash
npm run bench
```

Then build the summary, CSV and chart from `results/raw/`:

```bash
npm run report
```

If Ollama or the relay is not running, or a model is not pulled, the runner says so and skips that part instead of crashing.

To run the unit tests (they use recorded responses, not a live Ollama):

```bash
npm test
```
