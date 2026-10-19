// Unit tests for bench/client.mjs. A local node:http server on a free port replays the recorded
// qwen3-coder SSE streams in test/fixtures/raw. Streams the samples never show (split argument
// chunks, reasoning, usage, broken streams) are small hand-written ones, marked "synthetic".
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chat } from '../bench/client.mjs';

const RAW = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures', 'raw');
const sse = (chunks) => chunks.map((c) => `data: ${typeof c === 'string' ? c : JSON.stringify(c)}\n\n`).join('');
const delta = (d) => ({ choices: [{ index: 0, delta: d, finish_reason: null }] });

// Each test sets `reply` to decide what the server sends; `lastBody` holds the parsed request.
let server, baseUrl, reply, lastBody;
before(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d)).on('end', () => {
      lastBody = JSON.parse(body);
      reply(req, res);
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.closeAllConnections(); server.close(); });

const replay = (file) => (req, res) => {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end(readFileSync(join(RAW, file)));
};
const send = (text) => (req, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.end(text); };
const call = (extra = {}) => chat({ baseUrl, model: 'qwen3-coder:30b', messages: [{ role: 'user', content: 'hi' }], ...extra });

test('sends a streaming request the way OpenCode does, asking for usage', async () => {
  reply = replay('qwen3-coder-02-native.sse');
  const tools = [{ type: 'function', function: { name: 'glob', parameters: { type: 'object' } } }];
  await call({ tools, temperature: 0.7, seed: 3 });
  assert.equal(lastBody.stream, true);
  assert.deepEqual(lastBody.stream_options, { include_usage: true });
  assert.equal(lastBody.model, 'qwen3-coder:30b');
  assert.equal(lastBody.temperature, 0.7);
  assert.equal(lastBody.seed, 3);
  assert.deepEqual(lastBody.tools, tools);
});

test('recorded native call: tool call joined, text kept, timings set', async () => {
  reply = replay('qwen3-coder-02-native.sse');
  const r = await call();
  assert.equal(r.error, null);
  assert.equal(r.toolCalls.length, 1);
  assert.equal(r.toolCalls[0].function.name, 'glob');
  assert.deepEqual(JSON.parse(r.toolCalls[0].function.arguments), { pattern: '**/*.gd' });
  assert.match(r.text, /GDScript files/);
  assert.equal(r.reasoning, '');
  assert.equal(typeof r.timings.firstTokenMs, 'number');
  assert.ok(r.timings.totalMs >= r.timings.firstTokenMs);
});

test('recorded leaked call: no tool calls, the leak stays in text', async () => {
  reply = replay('qwen3-coder-01-leaked.sse');
  const r = await call();
  assert.equal(r.error, null);
  assert.deepEqual(r.toolCalls, []);
  assert.match(r.text, /<function=/);
});

test('every recorded sample streams without error', async () => {
  const index = readFileSync(join(RAW, 'index.jsonl'), 'utf8').replace(/^﻿/, '').trim().split(/\r?\n/).map((l) => JSON.parse(l));
  for (const s of index) {
    reply = replay(s.file);
    const r = await call();
    assert.equal(r.error, null, s.file);
    assert.equal(r.toolCalls.length > 0, s.kind === 'native', s.file);
  }
});

test('synthetic: argument chunks join by index, reasoning kept apart, usage read', async () => {
  reply = send(sse([
    delta({ role: 'assistant', reasoning: 'Need to look ' }),
    delta({ reasoning: 'at files.' }),
    delta({ tool_calls: [{ index: 0, id: 'a', type: 'function', function: { name: 'read', arguments: '{"filePath":' } }] }),
    delta({ tool_calls: [{ index: 1, id: 'b', type: 'function', function: { name: 'glob', arguments: '{"pat' } }] }),
    delta({ tool_calls: [{ index: 0, function: { arguments: '"project.godot"}' } }] }),
    delta({ tool_calls: [{ index: 1, function: { arguments: 'tern":"*.gd"}' } }] }),
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
    { choices: [], usage: { prompt_tokens: 50, completion_tokens: 12, total_tokens: 62 } },
    '[DONE]',
  ]));
  const r = await call();
  assert.equal(r.error, null);
  assert.equal(r.reasoning, 'Need to look at files.');
  assert.equal(r.text, '');
  assert.deepEqual(r.toolCalls.map((c) => [c.id, c.function.name, JSON.parse(c.function.arguments)]), [
    ['a', 'read', { filePath: 'project.godot' }],
    ['b', 'glob', { pattern: '*.gd' }],
  ]);
  assert.deepEqual(r.usage, { prompt_tokens: 50, completion_tokens: 12, total_tokens: 62 });
});

test('synthetic: SSE lines split across network chunks still parse', async () => {
  const body = sse([delta({ content: 'hello ' }), delta({ content: 'world' }), '[DONE]']);
  reply = (req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(body.slice(0, 17));
    setTimeout(() => res.end(body.slice(17)), 20);
  };
  const r = await call();
  assert.equal(r.error, null);
  assert.equal(r.text, 'hello world');
});

test('HTTP error becomes error, not a crash', async () => {
  reply = (req, res) => { res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"error":"model not found"}'); };
  const r = await call();
  assert.match(r.error, /^HTTP 404: .*model not found/);
  assert.deepEqual(r.toolCalls, []);
});

test('connection error becomes error, not a crash', async () => {
  const probe = createServer();
  await new Promise((r) => probe.listen(0, '127.0.0.1', r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const r = await chat({ baseUrl: `http://127.0.0.1:${port}`, model: 'm', messages: [] });
  assert.match(r.error, /^connection error/);
});

test('synthetic: malformed JSON in the stream becomes error', async () => {
  reply = send(sse([delta({ content: 'ok' }), '{not json', '[DONE]']));
  const r = await call();
  assert.match(r.error, /^malformed stream: bad JSON/);
  assert.equal(r.text, 'ok');
});

test('synthetic: a stream that stops before [DONE] becomes error', async () => {
  reply = send(sse([delta({ content: 'partial' })]));
  const r = await call();
  assert.match(r.error, /ended without \[DONE\]/);
});

test('synthetic: an error object inside the stream becomes error', async () => {
  reply = send(sse([{ error: { message: 'out of memory' } }]));
  const r = await call();
  assert.match(r.error, /out of memory/);
});

test('timeout becomes error, not a crash', async () => {
  reply = (req, res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(sse([delta({ content: 'slow' })])); };
  const r = await call({ timeoutMs: 150 });
  assert.match(r.error, /^timeout after/);
  assert.equal(r.text, 'slow');
});
