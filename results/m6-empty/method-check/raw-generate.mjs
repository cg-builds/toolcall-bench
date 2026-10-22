// Step 3 of M6: does /api/generate with raw: true and mistral's own template give the same output
// as /v1/chat/completions for the same case, seed and temperature? Renders the template from
// /api/show by hand (tools JSON as bench/run.mjs sends it), sends both requests, and writes
// <out>/<case>.json with both requests and both replies. Live calls to Ollama.
// Usage: node results/m6-empty/method-check/raw-generate.mjs <case> <task> <toolset> <temp> <seed> [asis|go]
// "asis" (default, the first attempt) writes the tools JSON in request order. "go" writes it the way
// Ollama's Go structs encode it: parameters as type, required, properties; property names sorted
// (a Go map); each property as type, items, description, enum; nested maps sorted.
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBody, chat } from '../../../bench/client.mjs';
import { benchRequest, loadSystemPrompt, readJson } from '../../../bench/run.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const OLLAMA = process.env.BENCH_OLLAMA_URL || 'http://127.0.0.1:11434';
const [caseName, taskId, toolset, temp, seed, toolsOrder = 'asis'] = process.argv.slice(2);
if (!['asis', 'go'].includes(toolsOrder)) throw new Error('tools order must be asis or go');
const file = join(HERE, `${caseName}.json`);
if (existsSync(file)) throw new Error(`${file} already exists`);
const task = readJson('bench', 'tasks.json').tasks.find((t) => t.id === taskId);
if (!task) throw new Error(`unknown task "${taskId}"`);
const system = loadSystemPrompt(join(HERE, '..', '..', '..', 'bench', 'prompts', 'strict.txt')).text;
const req = benchRequest({ model: 'mistral-small3.2:24b', task, tools: readJson('bench', 'tools', `${toolset}.json`), temperature: Number(temp), seed: Number(seed), system });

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
const toolsJson = JSON.stringify(toolsOrder === 'go' ? req.tools.map(goTool) : req.tools);

// mistral-small3.2 template (Ollama 0.40.6 /api/show) for one system and one user message.
const prompt = `[SYSTEM_PROMPT]${req.messages[0].content}[/SYSTEM_PROMPT][AVAILABLE_TOOLS]${toolsJson}[/AVAILABLE_TOOLS][INST]${req.messages[1].content}[/INST]`;
const genBody = { model: req.model, prompt, raw: true, stream: false, options: { temperature: req.temperature, seed: req.seed } };
const gen = await (await fetch(new URL('/api/generate', OLLAMA), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(genBody) })).json();
const v1 = await chat({ baseUrl: OLLAMA, ...req });

const same = gen.prompt_eval_count === v1.usage?.prompt_tokens;
writeFileSync(file, JSON.stringify({
  case: caseName, at: new Date().toISOString(), toolsOrder,
  verdict: { samePromptTokens: same, rawPromptTokens: gen.prompt_eval_count, v1PromptTokens: v1.usage?.prompt_tokens, rawEvalCount: gen.eval_count, v1CompletionTokens: v1.usage?.completion_tokens },
  raw: { request: genBody, response: gen },
  v1: { request: buildBody(req), text: v1.text, toolCalls: v1.toolCalls, usage: v1.usage, error: v1.error },
}, null, 2) + '\n');
console.log(`${caseName}: prompt tokens raw ${gen.prompt_eval_count} vs v1 ${v1.usage?.prompt_tokens}; completion raw ${gen.eval_count} vs v1 ${v1.usage?.completion_tokens}`);
console.log(`  raw response: ${JSON.stringify(gen.response)}`);
console.log(`  v1 text: ${JSON.stringify(v1.text)} calls: ${JSON.stringify(v1.toolCalls.map((c) => c.function))}`);
