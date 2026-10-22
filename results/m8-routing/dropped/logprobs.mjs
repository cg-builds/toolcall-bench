// M8 dropped-call study: resend a recorded raw request (dropped/<case>/raw.json from
// bench/probe-parser.mjs) with logprobs on, to list the tokens Ollama shows. Control tokens such as
// [TOOL_CALLS] and [ARGS] are not listed, so eval_count minus the listed tokens is how many were
// hidden (the M6 method, results/m6-empty/method-check/logprobs.mjs). Writes dropped/<case>/logprobs.json.
// Usage: node results/m8-routing/dropped/logprobs.mjs <case>
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const OLLAMA = process.env.BENCH_OLLAMA_URL || 'http://127.0.0.1:11434';
const caseName = process.argv[2];
if (!/^[A-Za-z0-9._-]+$/.test(caseName || '')) throw new Error('usage: logprobs.mjs <case>');
const out = join(HERE, caseName, 'logprobs.json');
if (existsSync(out)) throw new Error(`${out} already exists`);
const rec = JSON.parse(readFileSync(join(HERE, caseName, 'raw.json'), 'utf8'));
const request = { ...rec.raw.request, logprobs: true };
const res = await fetch(new URL('/api/generate', OLLAMA), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request), signal: AbortSignal.timeout(300_000) });
if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
const g = await res.json();
const tokens = (g.logprobs || []).map((t) => t.token);
writeFileSync(out, JSON.stringify({
  case: caseName, at: new Date().toISOString(),
  evalCount: g.eval_count, listedTokens: tokens.length, hiddenTokens: g.eval_count - tokens.length,
  sameTextAsRecorded: g.response === rec.raw.response?.response, response: g.response, tokens, request,
}, null, 2) + '\n');
console.log(`${caseName}: eval_count ${g.eval_count}, listed ${tokens.length}, hidden ${g.eval_count - tokens.length}, same text ${g.response === rec.raw.response?.response}`);
