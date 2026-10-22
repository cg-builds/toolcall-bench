// One-variable probes of Ollama's tool-call parser (milestone 7). Builds a variant tool set from
// bench/tools/<base>.json by name (add from large.json, drop, rename a tool, rename a parameter),
// then for one case saves, in <out>/<case>/:
//   request.json, stream.sse, meta.json  the /v1 capture, made by bench/capture.mjs with the variant
//   tools.json                           the base, the edits and the variant tool set as sent
//   raw.json                             /api/generate with raw: true and the tools JSON in Go key
//                                        order (the M6 "go" method), request and full reply
// Never overwrites an existing case folder.
//
// Usage: node bench/probe-parser.mjs --case <name> --task <id> --base small|large --temp 0.1 --seed 1
//          [--add name,...] [--drop name,...] [--rename old=new,...] [--rename-prop tool.old=new,...]
//          [--model mistral-small3.2:24b] [--system bench/prompts/strict.txt] [--out results/m7-parser]
//          [--dry-run]   (prints the variant tool names and sends nothing)
// Env:   BENCH_OLLAMA_URL (default http://127.0.0.1:11434)
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { TIMEOUT_MS } from './client.mjs';
import { captureCase } from './capture.mjs';
import { benchRequest, loadSystemPrompt, readJson } from './run.mjs';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
export const DEFAULT_OUT = join(ROOT, 'results', 'm7-parser');
const BASES = ['small', 'large'];
const NAME = /^[A-Za-z0-9_-]+$/;

const list = (s) => (s ? s.split(',').map((x) => x.trim()).filter(Boolean) : []);
const pairs = (s, flag) => list(s).map((p) => {
  const [from, to, extra] = p.split('=');
  if (!from || !to || extra !== undefined) throw new Error(`${flag} expects old=new, got "${p}"`);
  return [from.trim(), to.trim()];
});

// Builds the variant tool set. Edits run in this order: add, drop, rename, rename-prop. Throws on
// an unknown or duplicate name, so a typo can never silently send the base set.
export function buildVariant({ base, add = [], drop = [], rename = [], renameProp = [] }) {
  if (!BASES.includes(base)) throw new Error(`unknown base tool set "${base}" (use ${BASES.join(', ')})`);
  const tools = structuredClone(readJson('bench', 'tools', `${base}.json`));
  const large = readJson('bench', 'tools', 'large.json');
  const find = (name) => tools.findIndex((t) => t.function.name === name);

  for (const name of add) {
    if (find(name) !== -1) throw new Error(`--add: "${name}" is already in the ${base} set`);
    const t = large.find((x) => x.function.name === name);
    if (!t) throw new Error(`--add: no tool "${name}" in large.json`);
    tools.push(structuredClone(t));
  }
  for (const name of drop) {
    const i = find(name);
    if (i === -1) throw new Error(`--drop: no tool "${name}" in the variant`);
    tools.splice(i, 1);
  }
  for (const [from, to] of rename) {
    const i = find(from);
    if (i === -1) throw new Error(`--rename: no tool "${from}" in the variant`);
    if (!NAME.test(to)) throw new Error(`--rename: "${to}" is not a valid tool name`);
    if (find(to) !== -1) throw new Error(`--rename: "${to}" is already in the variant`);
    tools[i].function.name = to;
  }
  for (const [path, to] of renameProp) {
    const [toolName, from, extra] = path.split('.');
    if (!toolName || !from || extra !== undefined) throw new Error(`--rename-prop expects tool.old=new, got "${path}=${to}"`);
    const t = tools[find(toolName)];
    if (!t) throw new Error(`--rename-prop: no tool "${toolName}" in the variant`);
    const p = t.function.parameters;
    if (!p?.properties || !(from in p.properties)) throw new Error(`--rename-prop: "${toolName}" has no parameter "${from}"`);
    if (!NAME.test(to)) throw new Error(`--rename-prop: "${to}" is not a valid parameter name`);
    if (to in p.properties) throw new Error(`--rename-prop: "${toolName}" already has a parameter "${to}"`);
    // Same key position, so the only change in the prompt is the name itself.
    p.properties = Object.fromEntries(Object.entries(p.properties).map(([k, v]) => [k === from ? to : k, v]));
    if (Array.isArray(p.required)) p.required = p.required.map((k) => (k === from ? to : k));
  }
  return tools;
}

// Tools JSON the way Ollama's Go structs encode it, ported from
// results/m6-empty/method-check/raw-generate.mjs ("go"): parameters as type, required, properties;
// property names sorted (a Go map); each property as type, items, description, enum; nested maps sorted.
const sortDeep = (o) => Array.isArray(o) ? o.map(sortDeep) : (o && typeof o === 'object') ? Object.fromEntries(Object.keys(o).sort().map((k) => [k, sortDeep(o[k])])) : o;
const goProp = (v) => {
  const r = {};
  for (const k of ['type', 'items', 'description', 'enum']) if (v[k] !== undefined) r[k] = k === 'items' ? sortDeep(v[k]) : v[k];
  return r;
};
const goTool = (t) => {
  const p = t.function.parameters;
  const params = { type: p.type };
  if (p.required !== undefined) params.required = p.required;
  params.properties = Object.fromEntries(Object.keys(p.properties).sort().map((k) => [k, goProp(p.properties[k])]));
  return { type: t.type, function: { name: t.function.name, description: t.function.description, parameters: params } };
};

// The /api/generate body for one benchRequest: mistral-small3.2's template (Ollama 0.40.6) for one
// system and one user message, with the tools JSON in Go key order.
export function rawGenerateBody(req) {
  const toolsJson = JSON.stringify(req.tools.map(goTool));
  const prompt = `[SYSTEM_PROMPT]${req.messages[0].content}[/SYSTEM_PROMPT][AVAILABLE_TOOLS]${toolsJson}[/AVAILABLE_TOOLS][INST]${req.messages[1].content}[/INST]`;
  return { model: req.model, prompt, raw: true, stream: false, options: { temperature: req.temperature, seed: req.seed } };
}

// What the /v1 stream delivered: joined text, tool calls, finish_reason and usage. Lines that are
// not JSON are counted, not thrown.
export function summarizeStream(bytes) {
  const s = { text: '', toolCalls: [], finishReason: null, usage: null, badLines: 0 };
  for (const line of bytes.toString('utf8').split(/\r?\n/)) {
    if (!line.startsWith('data: ') || line === 'data: [DONE]') continue;
    let chunk;
    try { chunk = JSON.parse(line.slice(6)); } catch { s.badLines++; continue; }
    if (chunk.usage) s.usage = chunk.usage;
    for (const c of chunk.choices || []) {
      if (c.finish_reason) s.finishReason = c.finish_reason;
      if (c.delta?.content) s.text += c.delta.content;
      for (const tc of c.delta?.tool_calls || []) {
        const i = tc.index ?? s.toolCalls.length;
        s.toolCalls[i] ??= { name: '', arguments: '' };
        if (tc.function?.name) s.toolCalls[i].name += tc.function.name;
        if (tc.function?.arguments) s.toolCalls[i].arguments += tc.function.arguments;
      }
    }
  }
  return s;
}

async function postJson(url, body, timeoutMs) {
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    try { return { status: res.status, response: JSON.parse(text), error: res.ok ? null : `HTTP ${res.status}` }; } catch { return { status: res.status, response: text, error: `HTTP ${res.status}, reply is not JSON` }; }
  } catch (err) { return { status: null, response: null, error: `request failed: ${err.name === 'TimeoutError' ? 'timeout' : err.cause?.code || err.message}` }; }
}

// Turns CLI arguments into probe options. Throws with a readable message on bad input.
export function parseCli(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      case: { type: 'string' }, task: { type: 'string' }, base: { type: 'string' }, temp: { type: 'string' }, seed: { type: 'string' },
      add: { type: 'string' }, drop: { type: 'string' }, rename: { type: 'string' }, 'rename-prop': { type: 'string' },
      model: { type: 'string' }, system: { type: 'string' }, out: { type: 'string' }, 'dry-run': { type: 'boolean' },
    },
  });
  for (const k of ['case', 'task', 'base', 'temp', 'seed']) if (values[k] === undefined) throw new Error(`--${k} is required`);
  return {
    caseName: values.case, taskId: values.task, temperature: Number(values.temp), seed: Number(values.seed),
    edits: { base: values.base, add: list(values.add), drop: list(values.drop), rename: pairs(values.rename, '--rename'), renameProp: pairs(values['rename-prop'], '--rename-prop') },
    model: values.model || 'mistral-small3.2:24b',
    systemPrompt: loadSystemPrompt(values.system || join(ROOT, 'bench', 'prompts', 'strict.txt')),
    out: values.out ? resolve(values.out) : DEFAULT_OUT,
    dryRun: Boolean(values['dry-run']),
  };
}

// Runs one probe case. Bad options or an existing folder throw before anything is sent; a failed
// /v1 or /api/generate call is recorded in meta.json or raw.json and returned in `errors`.
export async function probeCase(options) {
  const { caseName, taskId, temperature, seed, edits, model = 'mistral-small3.2:24b', systemPrompt, out = DEFAULT_OUT } = options;
  const ollamaUrl = options.ollamaUrl || process.env.BENCH_OLLAMA_URL || 'http://127.0.0.1:11434';
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  if (!systemPrompt) throw new Error('systemPrompt is required');
  const tools = buildVariant(edits);
  const r = await captureCase({ caseName, taskId, toolset: edits.base, tools, temperature, seed, model, systemPrompt, out, ollamaUrl, timeoutMs });
  writeFileSync(join(r.dir, 'tools.json'), JSON.stringify({ edits, names: tools.map((t) => t.function.name), tools }, null, 2) + '\n');

  const task = readJson('bench', 'tasks.json').tasks.find((t) => t.id === taskId);
  const genBody = rawGenerateBody(benchRequest({ model, task, tools, temperature, seed, system: systemPrompt.text }));
  const gen = await postJson(new URL('/api/generate', ollamaUrl), genBody, timeoutMs);
  const v1 = summarizeStream(readFileSync(join(r.dir, 'stream.sse')));
  const verdict = {
    samePromptTokens: gen.response?.prompt_eval_count !== undefined && gen.response.prompt_eval_count === v1.usage?.prompt_tokens,
    rawPromptTokens: gen.response?.prompt_eval_count ?? null, v1PromptTokens: v1.usage?.prompt_tokens ?? null,
    rawEvalCount: gen.response?.eval_count ?? null, v1CompletionTokens: v1.usage?.completion_tokens ?? null,
  };
  writeFileSync(join(r.dir, 'raw.json'), JSON.stringify({
    case: caseName, at: new Date().toISOString(), toolsOrder: 'go', verdict,
    raw: { request: genBody, status: gen.status, response: gen.response, error: gen.error },
    v1,
  }, null, 2) + '\n');
  const errors = [r.error && `v1: ${r.error}`, r.status !== 200 && `v1: HTTP ${r.status ?? '-'}`, gen.error && `raw: ${gen.error}`].filter(Boolean);
  return { dir: r.dir, verdict, rawResponse: gen.response?.response ?? null, v1, errors };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opts = parseCli(process.argv.slice(2));
    if (opts.dryRun) {
      const names = buildVariant(opts.edits).map((t) => t.function.name);
      console.log(`${opts.caseName}: ${names.length} tools: ${names.join(' ')}`);
    } else {
      const r = await probeCase(opts);
      const v = r.verdict;
      console.log(`${r.dir}: prompt tokens raw ${v.rawPromptTokens} vs v1 ${v.v1PromptTokens}; completion raw ${v.rawEvalCount} vs v1 ${v.v1CompletionTokens}`);
      console.log(`  raw response: ${JSON.stringify(r.rawResponse)}`);
      console.log(`  v1 text: ${JSON.stringify(r.v1.text)} calls: ${JSON.stringify(r.v1.toolCalls)} finish: ${r.v1.finishReason}`);
      for (const e of r.errors) console.log(`  ERROR ${e}`);
      process.exitCode = r.errors.length ? 1 : 0;
    }
  } catch (err) { console.error(`probe-parser: ${err.message}`); process.exitCode = 2; }
}
