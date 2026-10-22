// M8 D2 check: sends the bench/capture.mjs request body for one case to /v1/chat/completions with
// logprobs: true added (the only difference), and lists the tokens Ollama forwards. Preserved
// control tokens such as [TOOL_CALLS] and [ARGS] arrive as text, so they are listed; others are not
// (llm/llama_server.go:1840). Writes v1-logprobs/<case>/: request.json, stream.sse, tokens.json.
// Usage: node results/m8-routing/v1-logprobs/v1-logprobs.mjs <case> <task> <toolset> <temp> <seed> <model>
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBody, TIMEOUT_MS } from '../../../bench/client.mjs';
import { summarizeStream } from '../../../bench/probe-parser.mjs';
import { benchRequest, loadSystemPrompt, readJson } from '../../../bench/run.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const OLLAMA = process.env.BENCH_OLLAMA_URL || 'http://127.0.0.1:11434';
const [caseName, taskId, toolset, temp, seed, model] = process.argv.slice(2);
if (!/^[A-Za-z0-9._-]+$/.test(caseName || '') || !model) throw new Error('usage: v1-logprobs.mjs <case> <task> <toolset> <temp> <seed> <model>');
if (!['small', 'large'].includes(toolset)) throw new Error(`unknown tool set "${toolset}"`);
const dir = join(HERE, caseName);
if (existsSync(dir)) throw new Error(`${dir} already exists`);
const task = readJson('bench', 'tasks.json').tasks.find((t) => t.id === taskId);
if (!task) throw new Error(`unknown task "${taskId}"`);
const system = loadSystemPrompt(join(HERE, '..', '..', '..', 'bench', 'prompts', 'strict.txt')).text;
const tools = readJson('bench', 'tools', `${toolset}.json`);
const body = { ...buildBody(benchRequest({ model, task, tools, temperature: Number(temp), seed: Number(seed), system })), logprobs: true };
const bodyText = JSON.stringify(body);

let status = null, bytes = Buffer.alloc(0), error = null;
try {
  const res = await fetch(new URL('/v1/chat/completions', OLLAMA), { method: 'POST', headers: { 'content-type': 'application/json' }, body: bodyText, signal: AbortSignal.timeout(TIMEOUT_MS) });
  status = res.status;
  bytes = Buffer.from(await res.arrayBuffer());
  if (!res.ok) error = `HTTP ${res.status}`;
} catch (err) { error = `request failed: ${err.message}`; }

const tokens = [];
for (const line of bytes.toString('utf8').split(/\r?\n/)) {
  if (!line.startsWith('data: ') || line === 'data: [DONE]') continue;
  try { for (const c of JSON.parse(line.slice(6)).choices || []) for (const t of c.logprobs?.content || []) tokens.push(t.token); } catch { /* counted by summarizeStream */ }
}
const delivered = summarizeStream(bytes);
const at = (tok) => tokens.indexOf(tok);
const report = {
  case: caseName, model, task: taskId, toolset, temperature: Number(temp), seed: Number(seed), at: new Date().toISOString(), status, error,
  tokenCount: tokens.length, toolCallsTokenAt: at('[TOOL_CALLS]'), argsTokenAt: at('[ARGS]'), hasArgsToken: tokens.includes('[ARGS]'),
  completionTokens: delivered.usage?.completion_tokens ?? null, delivered: delivered.toolCalls, text: delivered.text, finishReason: delivered.finishReason,
  tokens,
};
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, 'request.json'), bodyText);
writeFileSync(join(dir, 'stream.sse'), bytes);
writeFileSync(join(dir, 'tokens.json'), JSON.stringify(report, null, 2) + '\n');
console.log(`${caseName} (${model}): HTTP ${status}${error ? ` ERROR ${error}` : ''}, ${tokens.length} tokens listed of ${report.completionTokens}, [TOOL_CALLS] at ${report.toolCallsTokenAt}, [ARGS] at ${report.argsTokenAt}, delivered ${JSON.stringify(delivered.toolCalls.map((c) => c.name))}, finish ${delivered.finishReason}`);
console.log(`  tokens: ${tokens.map((t) => `[${t}]`).join('')}`);
process.exitCode = error ? 1 : 0;
