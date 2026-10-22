// Step 3 of M8 Route A: do the base model and the PARSER ministral model render the same prompt?
// For each Route A case input, asks /api/chat with _debug_render_only for both models (nothing is
// generated) and compares both renders byte for byte with the M7 Go-order prompt from
// bench/probe-parser.mjs. Writes <out> (default route-a/render-check.json); never overwrites.
// Usage: node results/m8-routing/render-check.mjs [out.json]
// Env:   BENCH_OLLAMA_URL (default http://127.0.0.1:11434)
import { createHash } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildVariant, rawGenerateBody } from '../../bench/probe-parser.mjs';
import { benchRequest, loadSystemPrompt, readJson } from '../../bench/run.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const OLLAMA = process.env.BENCH_OLLAMA_URL || 'http://127.0.0.1:11434';
const MODELS = { base: 'mistral-small3.2:24b', derived: 'mistral-small3.2-ministral:24b' };
const CASES = [
  { case: 'b0', task: 'find-definition', edits: { base: 'large' } },
  { case: 'b1', task: 'next-steps', edits: { base: 'large' } },
  { case: 'c1', task: 'find-definition', edits: { base: 'large', renameProp: [['find_symbol.name', 'symbol']] } },
  { case: 'c4', task: 'next-steps', edits: { base: 'large', drop: ['todowrite'] } },
  { case: 'control', task: 'find-definition', edits: { base: 'small' } },
];
const out = process.argv[2] || join(HERE, 'route-a', 'render-check.json');
if (existsSync(out)) throw new Error(`${out} already exists`);

const sha = (s) => createHash('sha256').update(s).digest('hex');
const system = loadSystemPrompt(join(HERE, '..', '..', 'bench', 'prompts', 'strict.txt')).text;
const tasks = readJson('bench', 'tasks.json').tasks;

async function render(model, req) {
  const body = { model, messages: req.messages, tools: req.tools, stream: false, options: { temperature: req.temperature, seed: req.seed }, _debug_render_only: true };
  try {
    const res = await fetch(new URL('/api/chat', OLLAMA), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(300_000) });
    const json = await res.json().catch(() => null);
    const text = json?._debug_info?.rendered_template;
    return typeof text === 'string' ? { status: res.status, text, error: null } : { status: res.status, text: null, error: json?.error || 'no _debug_info.rendered_template in reply' };
  } catch (err) { return { status: null, text: null, error: err.message }; }
}

const results = [];
for (const c of CASES) {
  const task = tasks.find((t) => t.id === c.task);
  const req = benchRequest({ model: MODELS.base, task, tools: buildVariant(c.edits), temperature: 0.1, seed: 1, system });
  const goOrder = rawGenerateBody(req).prompt;
  const base = await render(MODELS.base, req);
  const derived = await render(MODELS.derived, req);
  const row = {
    case: c.case, task: c.task, edits: c.edits,
    sha256: { goOrder: sha(goOrder), base: base.text === null ? null : sha(base.text), derived: derived.text === null ? null : sha(derived.text) },
    chars: { goOrder: goOrder.length, base: base.text?.length ?? null, derived: derived.text?.length ?? null },
    baseEqualsDerived: base.text !== null && base.text === derived.text,
    baseEqualsGoOrder: base.text === goOrder,
    errors: [base.error && `base: ${base.error}`, derived.error && `derived: ${derived.error}`].filter(Boolean),
    renders: { goOrder, base: base.text, derived: derived.text },
  };
  results.push(row);
  console.log(`${c.case}: base==derived ${row.baseEqualsDerived}, base==goOrder ${row.baseEqualsGoOrder}, chars ${row.chars.base}/${row.chars.derived}/${row.chars.goOrder}${row.errors.length ? `, ERROR ${row.errors.join('; ')}` : ''}`);
}
const pass = results.every((r) => r.baseEqualsDerived && r.baseEqualsGoOrder && !r.errors.length);
writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), models: MODELS, gate: pass ? 'PASS' : 'FAIL', results }, null, 2) + '\n');
console.log(`gate: ${pass ? 'PASS' : 'FAIL'} (${out})`);
process.exitCode = pass ? 0 : 1;
