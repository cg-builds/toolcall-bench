# Toolcall Bench: rules for AI assistants

## Project

- What it is: a benchmark of how reliably local Ollama models make correct tool calls, direct vs through a small repair relay. `SPEC.md` is the source of truth; work one milestone at a time.
- Stack: Node.js 24, ES modules (`.mjs`), no npm dependencies. Tests use built-in `node:test` (`test/*.test.mjs`).
- Commands: `npm test`, `npm run lint`, `npm run bench -- --quick`, `npm run report`, `npm run relay`.
- Ollama runs on 127.0.0.1:11434; the relay listens on 127.0.0.1:11435.

## How to work

- Only open files the task needs.
- Before writing code, list the files you will touch. If it is more than 3 files, or anything gets moved or renamed, wait for an OK.
- Do not reformat or rename code you are not changing.
- Never add an npm dependency. Use `node:` built-ins.
- Code must run on Windows, macOS and Linux: use `node:path`, no shell-specific commands.
- Unit tests use recorded sample responses, never a live Ollama call.

## Off-limits

- Never open or print secrets: `.env*`, `*key*.txt`, `*.pem`, credential files, `service.json`. Refer to them by name only.
- Never read from or write to `~/.config/opencode`. The relay in this repo is a copy; the live one stays untouched.
- `results/raw/` is benchmark evidence: append only, never edit or delete results by hand.

## Checking your work

- `tools\check.cmd` checks this project in one step and ends with `CHECK: PASS` or `CHECK: FAIL`. Use it as the verify command for every PLAN step, and run it after every change.
- `tools\check.cmd -Fix` applies automatic fixes (formatting, lint) first.
- Never report a step as done while `CHECK: FAIL`.
