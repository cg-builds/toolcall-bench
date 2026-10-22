// Unit tests for bench/capture.mjs. A local node:http server stands in for Ollama, so no live call
// is made. Captures go to a temp folder, never results/.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { captureCase, parseCli } from '../bench/capture.mjs';
import { runBench, loadSystemPrompt } from '../bench/run.mjs';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const MODEL = 'mistral-small3.2:24b';
const { tasks } = JSON.parse(readFileSync(join(ROOT, 'bench', 'tasks.json'), 'utf8').replace(/^﻿/, ''));
const json = (res, body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

// Awkward on purpose: CRLF and LF mixed, a 2-byte UTF-8 character split across two writes,
// a stray byte that is not valid UTF-8, and no newline at the end.
const PARTS = [
  Buffer.from('data: {"choices":[{"delta":{"content":"caf'),
  Buffer.from([0xc3]),
  Buffer.from([0xa9, ...Buffer.from('"}}]}\r\n\r\n')]),
  Buffer.from([0xff, 0x0a]),
  Buffer.from('data: {"choices":[{"delta":{}}],"usage":{"completion_tokens":20}}\n\ndata: [DONE]'),
];
const STREAM = Buffer.concat(PARTS);

let server, url, out, bodies;
const listen = async (s) => { await new Promise((r) => s.listen(0, '127.0.0.1', r)); return `http://127.0.0.1:${s.address().port}`; };

before(async () => {
  server = createServer((req, res) => {
    if (req.url === '/api/version') return json(res, { version: '0.0.0-test' });
    if (req.url === '/api/tags') return json(res, { models: [{ name: MODEL, digest: 'abc123def4567890' }] });
    if (req.url === '/api/ps') return json(res, { models: [{ name: MODEL, model: MODEL, context_length: 16384 }] });
    if (req.url !== '/v1/chat/completions') { res.writeHead(404); return res.end(); }
    const chunks = [];
    req.on('data', (d) => chunks.push(d)).on('end', async () => {
      bodies.push(Buffer.concat(chunks).toString('utf8'));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const p of PARTS) { res.write(p); await new Promise((r) => setTimeout(r, 5)); }
      res.end();
    });
  });
  url = await listen(server);
});
after(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => { out = mkdtempSync(join(tmpdir(), 'toolcall-capture-')); bodies = []; });

const opts = (extra = {}) => ({ caseName: 'c1', taskId: tasks[0].id, toolset: 'large', temperature: 0.1, seed: 1, model: MODEL, out, ollamaUrl: url, ...extra });

test('saves the raw SSE bytes byte for byte, plus request and meta', async () => {
  const r = await captureCase(opts());
  const saved = readFileSync(join(r.dir, 'stream.sse'));
  assert.equal(Buffer.compare(saved, STREAM), 0);
  assert.equal(readFileSync(join(r.dir, 'request.json'), 'utf8'), bodies[0]);
  const meta = JSON.parse(readFileSync(join(r.dir, 'meta.json'), 'utf8'));
  assert.equal(meta.status, 200);
  assert.equal(meta.bytes, STREAM.length);
  assert.equal(meta.error, null);
  assert.equal(meta.ollamaVersion, '0.0.0-test');
  assert.equal(meta.modelDigest, 'abc123def4567890');
  assert.match(meta.sha256, /^[0-9a-f]{64}$/);
  rmSync(out, { recursive: true, force: true });
});

test('request body equals what bench/run.mjs sends for the same case', async () => {
  const promptFile = join(out, 'strict.txt');
  writeFileSync(promptFile, 'Always call a tool.\n');
  const systemPrompt = loadSystemPrompt(promptFile);
  await runBench({ models: [MODEL], conditions: ['direct'], toolsets: ['large'], temps: [0.1], runs: 1, out, ollamaUrl: url, env: {}, systemPrompt, log: () => {} });
  const sentByRun = bodies.find((b) => JSON.parse(b).messages[1].content === tasks[0].user);
  assert.ok(sentByRun);
  const r = await captureCase(opts({ systemPrompt }));
  assert.equal(readFileSync(join(r.dir, 'request.json'), 'utf8'), sentByRun);
  const meta = JSON.parse(readFileSync(join(r.dir, 'meta.json'), 'utf8'));
  assert.equal(meta.promptFile, 'strict.txt');
  assert.equal(meta.promptSha, systemPrompt.sha);
  rmSync(out, { recursive: true, force: true });
});

test('never overwrites an existing case folder', async () => {
  await captureCase(opts());
  const sent = bodies.length;
  await assert.rejects(captureCase(opts()), /already exists/);
  assert.equal(bodies.length, sent);
  rmSync(out, { recursive: true, force: true });
});

test('bad options fail with a readable message before anything is sent', async () => {
  await assert.rejects(captureCase(opts({ caseName: '../escape' })), /--case/);
  await assert.rejects(captureCase(opts({ taskId: 'nope' })), /unknown task "nope"/);
  await assert.rejects(captureCase(opts({ toolset: 'huge' })), /unknown tool set/);
  await assert.rejects(captureCase(opts({ temperature: 3 })), /--temp/);
  await assert.rejects(captureCase(opts({ seed: 1.5 })), /--seed/);
  assert.equal(bodies.length, 0);
  assert.throws(() => parseCli(['--case', 'x']), /--task is required/);
  rmSync(out, { recursive: true, force: true });
});

test('connection error is recorded in meta.json, not thrown', async () => {
  const dead = createServer();
  const deadUrl = await listen(dead);
  await new Promise((r) => dead.close(r));
  const r = await captureCase(opts({ ollamaUrl: deadUrl }));
  assert.match(r.error, /^connection error/);
  assert.equal(existsSync(join(r.dir, 'stream.sse')), true);
  assert.equal(r.bytes, 0);
  rmSync(out, { recursive: true, force: true });
});
