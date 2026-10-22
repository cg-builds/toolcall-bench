// Unit tests for bench/probe-parser.mjs. A local node:http server stands in for Ollama, so no live
// call is made. Captures go to a temp folder, never results/.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildVariant, probeCase, rawGenerateBody, summarizeStream, parseCli } from '../bench/probe-parser.mjs';
import { benchRequest, loadSystemPrompt, runBench } from '../bench/run.mjs';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const MODEL = 'mistral-small3.2:24b';
const readRepo = (...p) => JSON.parse(readFileSync(join(ROOT, ...p), 'utf8').replace(/^﻿/, ''));
const { tasks } = readRepo('bench', 'tasks.json');
const LARGE = readRepo('bench', 'tools', 'large.json');
const SMALL = readRepo('bench', 'tools', 'small.json');
const names = (tools) => tools.map((t) => t.function.name);
const json = (res, body, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

const STREAM = [
  'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"grep","arguments":""}}]}}]}',
  'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"pattern\\":\\"x\\"}"}}]}}]}',
  'data: {"choices":[{"delta":{},"finish_reason":"tool_calls"}]}',
  'data: {"choices":[],"usage":{"prompt_tokens":644,"completion_tokens":41}}',
  'data: [DONE]', '',
].join('\n\n');

let server, url, out, seen, generateStatus;
const listen = async (s) => { await new Promise((r) => s.listen(0, '127.0.0.1', r)); return `http://127.0.0.1:${s.address().port}`; };

before(async () => {
  server = createServer((req, res) => {
    if (req.url === '/api/version') return json(res, { version: '0.0.0-test' });
    if (req.url === '/api/tags') return json(res, { models: [{ name: MODEL, digest: 'abc123def4567890' }] });
    if (req.url === '/api/ps') return json(res, { models: [{ name: MODEL, model: MODEL, context_length: 16384 }] });
    const chunks = [];
    req.on('data', (d) => chunks.push(d)).on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      seen.push({ url: req.url, body });
      if (req.url === '/v1/chat/completions') { res.writeHead(200, { 'content-type': 'text/event-stream' }); return res.end(STREAM); }
      if (req.url === '/api/generate') {
        if (generateStatus !== 200) return json(res, { error: 'boom' }, generateStatus);
        return json(res, { response: 'grep{"pattern": "x"}', prompt_eval_count: 644, eval_count: 41, done: true });
      }
      res.writeHead(404); res.end();
    });
  });
  url = await listen(server);
});
after(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => { out = mkdtempSync(join(tmpdir(), 'toolcall-probe-')); seen = []; generateStatus = 200; });

const strict = () => loadSystemPrompt(join(ROOT, 'bench', 'prompts', 'strict.txt'));
const opts = (edits, extra = {}) => ({ caseName: 'p1', taskId: 'find-definition', temperature: 0.1, seed: 1, edits, model: MODEL, systemPrompt: strict(), out, ollamaUrl: url, ...extra });
const without = (body, key) => { const o = JSON.parse(body); delete o[key]; return o; };

test('each edit gives exactly the tool set asked for, and nothing else changes', () => {
  assert.deepEqual(buildVariant({ base: 'large' }), LARGE);
  assert.deepEqual(names(buildVariant({ base: 'small', add: ['find_symbol'] })), [...names(SMALL), 'find_symbol']);
  assert.deepEqual(buildVariant({ base: 'small', add: ['find_symbol'] }).at(-1), LARGE.find((t) => t.function.name === 'find_symbol'));
  assert.deepEqual(names(buildVariant({ base: 'large', drop: ['todowrite'] })), names(LARGE).filter((n) => n !== 'todowrite'));

  const renamed = buildVariant({ base: 'large', rename: [['find_symbol', 'lookup_symbol']] });
  const i = names(LARGE).indexOf('find_symbol');
  assert.deepEqual(names(renamed), names(LARGE).map((n) => (n === 'find_symbol' ? 'lookup_symbol' : n)));
  assert.deepEqual(renamed[i].function.parameters, LARGE[i].function.parameters);

  const prop = buildVariant({ base: 'large', renameProp: [['find_symbol.name', 'symbol']] });
  const before = LARGE[i].function.parameters, after = prop[i].function.parameters;
  assert.deepEqual(Object.keys(after.properties), Object.keys(before.properties).map((k) => (k === 'name' ? 'symbol' : k)));
  assert.deepEqual(after.properties.symbol, before.properties.name);
  assert.deepEqual(after.required, before.required.map((k) => (k === 'name' ? 'symbol' : k)));
  assert.deepEqual(prop.filter((_, j) => j !== i), LARGE.filter((_, j) => j !== i));
  assert.deepEqual(readRepo('bench', 'tools', 'large.json'), LARGE, 'large.json itself is not changed');
});

test('bad edits throw instead of sending the base set', () => {
  assert.throws(() => buildVariant({ base: 'huge' }), /unknown base tool set/);
  assert.throws(() => buildVariant({ base: 'small', add: ['nope'] }), /no tool "nope" in large.json/);
  assert.throws(() => buildVariant({ base: 'large', add: ['grep'] }), /already in the large set/);
  assert.throws(() => buildVariant({ base: 'small', drop: ['todoread'] }), /--drop: no tool "todoread"/);
  assert.throws(() => buildVariant({ base: 'large', rename: [['find_symbol', 'grep']] }), /already in the variant/);
  assert.throws(() => buildVariant({ base: 'large', renameProp: [['find_symbol.nope', 'x']] }), /has no parameter "nope"/);
  assert.throws(() => buildVariant({ base: 'large', renameProp: [['find_symbol.name', 'kind']] }), /already has a parameter "kind"/);
  assert.throws(() => parseCli(['--case', 'x', '--task', 't', '--base', 'large', '--temp', '0.1', '--seed', '1', '--rename', 'a']), /expects old=new/);
});

test('Go-order raw prompt for the unedited large set equals the M6 go capture byte for byte', () => {
  const m6 = readRepo('results', 'm6-empty', 'method-check', 'go-strict-find-definition-large-t0.1-s1.json');
  const task = tasks.find((t) => t.id === 'find-definition');
  const body = rawGenerateBody(benchRequest({ model: MODEL, task, tools: LARGE, temperature: 0.1, seed: 1, system: strict().text }));
  assert.deepEqual(body, m6.raw.request);
});

test('request body equals what bench/run.mjs sends, except for the variant tools', async () => {
  const promptFile = join(out, 'strict.txt');
  writeFileSync(promptFile, readFileSync(join(ROOT, 'bench', 'prompts', 'strict.txt')));
  const systemPrompt = loadSystemPrompt(promptFile);
  await runBench({ models: [MODEL], conditions: ['direct'], toolsets: ['large'], temps: [0.1], runs: 1, out, ollamaUrl: url, env: {}, systemPrompt, log: () => {} });
  const task = tasks.find((t) => t.id === 'find-definition');
  const sentByRun = seen.find((s) => s.url === '/v1/chat/completions' && JSON.parse(s.body).messages[1].content === task.user).body;

  const same = await probeCase(opts({ base: 'large' }, { caseName: 'same', systemPrompt }));
  assert.equal(readFileSync(join(same.dir, 'request.json'), 'utf8'), sentByRun);

  const edits = { base: 'large', drop: ['todowrite'], renameProp: [['find_symbol.name', 'symbol']] };
  const r = await probeCase(opts(edits, { caseName: 'variant', systemPrompt }));
  const sent = readFileSync(join(r.dir, 'request.json'), 'utf8');
  assert.deepEqual(JSON.parse(sent).tools, buildVariant(edits));
  assert.deepEqual(without(sent, 'tools'), without(sentByRun, 'tools'));
  const saved = JSON.parse(readFileSync(join(r.dir, 'tools.json'), 'utf8'));
  assert.deepEqual(saved.tools, buildVariant(edits));
  assert.deepEqual(saved.edits, edits);
  rmSync(out, { recursive: true, force: true });
});

test('raw.json holds the Go-order generate request, the reply and the token check', async () => {
  const edits = { base: 'small', add: ['find_symbol'] };
  const r = await probeCase(opts(edits));
  const gen = seen.find((s) => s.url === '/api/generate');
  const raw = JSON.parse(readFileSync(join(r.dir, 'raw.json'), 'utf8'));
  assert.deepEqual(raw.raw.request, JSON.parse(gen.body));
  assert.deepEqual(raw.raw.request, rawGenerateBody(benchRequest({ model: MODEL, task: tasks.find((t) => t.id === 'find-definition'), tools: buildVariant(edits), temperature: 0.1, seed: 1, system: strict().text })));
  assert.equal(raw.raw.response.response, 'grep{"pattern": "x"}');
  assert.deepEqual(raw.verdict, { samePromptTokens: true, rawPromptTokens: 644, v1PromptTokens: 644, rawEvalCount: 41, v1CompletionTokens: 41 });
  assert.deepEqual(raw.v1.toolCalls, [{ name: 'grep', arguments: '{"pattern":"x"}' }]);
  assert.equal(raw.v1.finishReason, 'tool_calls');
  assert.deepEqual(r.errors, []);
  const meta = JSON.parse(readFileSync(join(r.dir, 'meta.json'), 'utf8'));
  assert.deepEqual(meta.tools, names(buildVariant(edits)));
  rmSync(out, { recursive: true, force: true });
});

test('a failed generate call is recorded and reported, and folders are never overwritten', async () => {
  generateStatus = 500;
  const r = await probeCase(opts({ base: 'large' }));
  const raw = JSON.parse(readFileSync(join(r.dir, 'raw.json'), 'utf8'));
  assert.equal(raw.raw.error, 'HTTP 500');
  assert.deepEqual(r.errors, ['raw: HTTP 500']);
  assert.equal(raw.verdict.samePromptTokens, false);
  const sent = seen.length;
  await assert.rejects(probeCase(opts({ base: 'large' })), /already exists/);
  await assert.rejects(probeCase(opts({ base: 'large', drop: ['nope'] }, { caseName: 'p2' })), /--drop/);
  assert.equal(seen.length, sent);
  rmSync(out, { recursive: true, force: true });
});

test('summarizeStream joins text and tool-call chunks and counts bad lines', () => {
  const s = summarizeStream(Buffer.from('data: {"choices":[{"delta":{"content":"a"}}]}\r\n\r\ndata: nope\n\ndata: {"choices":[{"delta":{"content":"b"},"finish_reason":"stop"}]}\n\ndata: [DONE]'));
  assert.deepEqual(s, { text: 'ab', toolCalls: [], finishReason: 'stop', usage: null, badLines: 1 });
});
