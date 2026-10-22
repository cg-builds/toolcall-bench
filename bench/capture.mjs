// Capture one benchmark request (milestone 6). Sends the same /v1/chat/completions body that
// bench/run.mjs sends for a case and saves, in <out>/<case>/:
//   request.json  the exact body bytes sent
//   stream.sse    the response bytes exactly as received (node:http, so nothing is decoded)
//   meta.json     the case, the server, status, headers, timing, byte count and sha256
// No scoring. Never overwrites an existing case folder.
//
// Usage: node bench/capture.mjs --case <name> --task <id> --toolset small|large --temp 0.1 --seed 1
//                               [--model mistral-small3.2:24b] [--system bench/prompts/strict.txt]
//                               [--out results/m6-empty]
// Env:   BENCH_OLLAMA_URL (default http://127.0.0.1:11434)
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { request } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { buildBody, TIMEOUT_MS } from './client.mjs';
import { benchRequest, loadSystemPrompt, readJson } from './run.mjs';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
export const DEFAULT_OUT = join(ROOT, 'results', 'm6-empty');
const TOOLSETS = ['small', 'large'];

// Turns CLI arguments into capture options. Throws with a readable message on bad input.
export function parseCli(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      case: { type: 'string' }, task: { type: 'string' }, toolset: { type: 'string' }, temp: { type: 'string' },
      seed: { type: 'string' }, model: { type: 'string' }, system: { type: 'string' }, out: { type: 'string' },
    },
  });
  for (const k of ['case', 'task', 'toolset', 'temp', 'seed']) if (values[k] === undefined) throw new Error(`--${k} is required`);
  const opts = {
    caseName: values.case, taskId: values.task, toolset: values.toolset,
    temperature: Number(values.temp), seed: Number(values.seed),
    model: values.model || 'mistral-small3.2:24b',
    out: values.out ? resolve(values.out) : DEFAULT_OUT,
  };
  if (values.system !== undefined) opts.systemPrompt = loadSystemPrompt(values.system);
  return opts;
}

// Sends one request and resolves with what came back. Never rejects: a connection error or
// timeout is returned in `error`, with the bytes received before it.
function post(url, bodyText, timeoutMs) {
  return new Promise((done) => {
    const chunks = [];
    const result = { status: null, headers: null, error: null };
    const finish = () => done({ ...result, bytes: Buffer.concat(chunks) });
    const req = request(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(bodyText) },
    }, (res) => {
      result.status = res.statusCode;
      result.headers = res.headers;
      res.on('data', (b) => chunks.push(b));
      res.on('error', (err) => { result.error ??= `stream error: ${err.message}`; });
      res.on('close', () => { if (!res.complete) result.error ??= 'stream ended early'; finish(); });
    });
    // Idle timeout: no bytes for this long ends the capture.
    req.setTimeout(timeoutMs, () => { result.error = `no data for ${Math.round(timeoutMs / 1000)} s`; req.destroy(); });
    req.on('error', (err) => { result.error ??= `connection error: ${err.code || err.message}`; finish(); });
    req.end(bodyText);
  });
}

async function getJson(url) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

// Captures one case. Throws on bad options or an existing case folder, before anything is sent.
// `tools` (optional, used by bench/probe-parser.mjs) replaces the tool set read from `toolset`.
export async function captureCase(options) {
  const { caseName, taskId, toolset, temperature, seed, model, systemPrompt, out = DEFAULT_OUT } = options;
  const ollamaUrl = options.ollamaUrl || process.env.BENCH_OLLAMA_URL || 'http://127.0.0.1:11434';
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS;
  if (!/^[A-Za-z0-9._-]+$/.test(caseName || '')) throw new Error('--case may only hold letters, digits, ".", "_" and "-"');
  if (!TOOLSETS.includes(toolset)) throw new Error(`unknown tool set "${toolset}" (use ${TOOLSETS.join(', ')})`);
  if (!Number.isFinite(temperature) || temperature < 0 || temperature > 2) throw new Error('--temp must be a number between 0 and 2');
  if (!Number.isInteger(seed)) throw new Error('--seed must be a whole number');
  if (!model) throw new Error('--model is empty');
  if (options.tools !== undefined && (!Array.isArray(options.tools) || !options.tools.length)) throw new Error('tools must be a non-empty array');
  const url = new URL('/v1/chat/completions', ollamaUrl);
  if (url.protocol !== 'http:') throw new Error(`only http:// servers are supported, got ${url.protocol}`);

  const { system: defaultSystem, tasks } = readJson('bench', 'tasks.json');
  const task = tasks.find((t) => t.id === taskId);
  if (!task) throw new Error(`unknown task "${taskId}"`);
  const dir = join(out, caseName);
  if (existsSync(dir)) throw new Error(`${dir} already exists; captures are never overwritten`);

  const tools = options.tools ?? readJson('bench', 'tools', `${toolset}.json`);
  const system = systemPrompt ? systemPrompt.text : defaultSystem;
  const bodyText = JSON.stringify(buildBody(benchRequest({ model, task, tools, temperature, seed, system })));

  const ollamaVersion = (await getJson(new URL('/api/version', ollamaUrl)))?.version || 'unknown';
  const tag = ((await getJson(new URL('/api/tags', ollamaUrl)))?.models || []).find((m) => m.name === model || m.name === `${model}:latest`);
  const startedAt = new Date().toISOString();
  const start = performance.now();
  const res = await post(url, bodyText, timeoutMs);
  const totalMs = Math.round(performance.now() - start);

  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'request.json'), bodyText);
  writeFileSync(join(dir, 'stream.sse'), res.bytes);
  const meta = {
    case: caseName, model, task: taskId, toolset, temperature, seed,
    ...(options.tools ? { tools: options.tools.map((t) => t.function.name) } : {}),
    ...(systemPrompt ? { promptFile: systemPrompt.file, promptSha: systemPrompt.sha } : {}),
    url: url.href, ollamaVersion, modelDigest: tag?.digest || 'unknown',
    startedAt, totalMs, status: res.status, headers: res.headers,
    bytes: res.bytes.length, sha256: createHash('sha256').update(res.bytes).digest('hex'), error: res.error,
  };
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n');
  return { dir, ...meta };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const r = await captureCase(parseCli(process.argv.slice(2)));
    console.log(`${r.dir}: HTTP ${r.status ?? '-'}, ${r.bytes} bytes, ${r.totalMs} ms${r.error ? ` (${r.error})` : ''}`);
    process.exitCode = r.error || r.status !== 200 ? 1 : 0;
  } catch (err) { console.error(`capture: ${err.message}`); process.exitCode = 2; }
}
