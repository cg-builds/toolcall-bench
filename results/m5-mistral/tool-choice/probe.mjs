// M5 step 4: does Ollama honor tool_choice on /v1/chat/completions? Sends ONE request and records
// it. The case is open-project-godot, large tool set, t=0.1, seed 2, which gave NO_CALL in every
// v1 run. tool_choice forces "glob", a tool that does not fit the request, so only a server that
// honors tool_choice would answer with a glob call. Writes request.json and response.json here.
// Usage: node results/m5-mistral/tool-choice/probe.mjs   (live call, ask CG first)
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const ROOT = join(HERE, '..', '..', '..');
const readJson = (...p) => JSON.parse(readFileSync(join(ROOT, ...p), 'utf8').replace(/^﻿/, ''));
const ollamaUrl = process.env.BENCH_OLLAMA_URL || 'http://127.0.0.1:11434';
const FORCED = 'glob';

const { system, tasks } = readJson('bench', 'tasks.json');
const task = tasks.find((t) => t.id === 'open-project-godot');
const request = {
  model: 'mistral-small3.2:24b',
  messages: [{ role: 'system', content: system }, { role: 'user', content: task.user }],
  tools: readJson('bench', 'tools', 'large.json'),
  tool_choice: { type: 'function', function: { name: FORCED } },
  temperature: 0.1,
  seed: 2,
  stream: false,
};
writeFileSync(join(HERE, 'request.json'), JSON.stringify(request, null, 2) + '\n');

const version = await (await fetch(new URL('/api/version', ollamaUrl))).json();
const res = await fetch(new URL('/v1/chat/completions', ollamaUrl), {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(request),
  signal: AbortSignal.timeout(300000),
});
const body = await res.json();
const record = { at: new Date().toISOString(), ollamaVersion: version.version, httpStatus: res.status, body };
writeFileSync(join(HERE, 'response.json'), JSON.stringify(record, null, 2) + '\n');

// Honored only if the reply is exactly a call to the forced tool.
const calls = body.choices?.[0]?.message?.tool_calls || [];
const names = calls.map((c) => c.function?.name);
const honored = names.length > 0 && names.every((n) => n === FORCED);
console.log(`Ollama ${version.version}, HTTP ${res.status}, tool calls: [${names.join(', ')}]`);
console.log(`tool_choice forcing "${FORCED}" honored: ${honored ? 'yes' : 'no'}`);
