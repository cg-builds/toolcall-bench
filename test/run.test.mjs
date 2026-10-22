// Unit tests for bench/run.mjs. Two local node:http servers stand in for Ollama and the relay and
// replay the recorded SSE samples in test/fixtures/raw. Results go to a temp folder, never results/raw.
import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBench, parseCli, fileFor, kvCacheTypeFrom, loadSystemPrompt } from '../bench/run.mjs';

const RAW = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures', 'raw');
const MODEL = 'qwen3-coder:30b';
const { system: defaultSystem, tasks } = JSON.parse(readFileSync(join(RAW, '..', '..', '..', 'bench', 'tasks.json'), 'utf8').replace(/^﻿/, ''));

// Seed 1 replays a native call, seed 2 a leaked one, so repeated runs differ.
const sampleFor = (seed) => (seed === 1 ? 'qwen3-coder-02-native.sse' : 'qwen3-coder-01-leaked.sse');
const json = (res, body) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

function chatHandler(onCall) {
  return (req, res) => {
    let body = '';
    req.on('data', (d) => (body += d)).on('end', () => {
      const b = JSON.parse(body);
      onCall?.(b);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(readFileSync(join(RAW, sampleFor(b.seed))));
    });
  };
}

let ollama, relay, ollamaUrl, relayUrl, deadUrl, out, relayStats, ctx, ollamaBodies;
const listen = async (s) => { await new Promise((r) => s.listen(0, '127.0.0.1', r)); return `http://127.0.0.1:${s.address().port}`; };

before(async () => {
  const ollamaChat = chatHandler((b) => ollamaBodies.push(b));
  ollama = createServer((req, res) => {
    if (req.url === '/api/version') return json(res, { version: '0.0.0-test' });
    if (req.url === '/api/tags') return json(res, { models: [{ name: MODEL, digest: 'abc123def4567890' }] });
    if (req.url === '/api/ps') return json(res, { models: [{ name: MODEL, model: MODEL, context_length: ctx }] });
    if (req.url === '/v1/chat/completions') return ollamaChat(req, res);
    res.writeHead(404); res.end();
  });
  // The fake relay "repairs" every call for the run-tests task.
  const relayChat = chatHandler((b) => { if (b.messages.at(-1).content === 'Run the tests') relayStats.repaired++; });
  relay = createServer((req, res) => {
    if (req.url === '/__proxy/health') return json(res, relayStats);
    if (req.url === '/v1/chat/completions') return relayChat(req, res);
    res.writeHead(404); res.end();
  });
  ollamaUrl = await listen(ollama);
  relayUrl = await listen(relay);
  const dead = createServer();
  deadUrl = await listen(dead);
  await new Promise((r) => dead.close(r));
});
after(() => { for (const s of [ollama, relay]) { s.closeAllConnections(); s.close(); } });
beforeEach(() => {
  out = mkdtempSync(join(tmpdir(), 'toolcall-bench-'));
  relayStats = { requests: 0, repaired: 0, native: 0 };
  ctx = 16384;
  ollamaBodies = [];
});

const lines = (file) => readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const quiet = (msgs) => (m) => msgs.push(m);
const opts = (extra = {}) => ({ models: [MODEL], conditions: ['direct', 'relay'], toolsets: ['small'], temps: [0.7], runs: 2, out, ollamaUrl, relayUrl, env: {}, ...extra });

test('parseCli: --quick gives 1 run, 1 temperature, small tool set; flags override', () => {
  const q = parseCli(['--quick']);
  assert.equal(q.runs, 1);
  assert.deepEqual(q.temps, [0.1]);
  assert.deepEqual(q.toolsets, ['small']);
  const o = parseCli(['--models', 'a,b', '--conditions', 'direct', '--toolsets', 'large', '--temps', '0.1,0.7', '--runs', '3', '--out', out]);
  assert.deepEqual([o.models, o.conditions, o.toolsets, o.temps, o.runs, o.out], [['a', 'b'], ['direct'], ['large'], [0.1, 0.7], 3, out]);
  assert.throws(() => parseCli(['--conditions', 'cloud']), /unknown condition/);
  assert.throws(() => parseCli(['--runs', '0']), /--runs/);
  rmSync(out, { recursive: true, force: true });
});

test('writes one line per run with all recorded fields, plus variation lines', async () => {
  const msgs = [];
  const s = await runBench(opts({ log: quiet(msgs) }));
  const all = lines(fileFor(out, MODEL));
  const runs = all.filter((r) => r.kind === 'run');
  assert.equal(runs.length, 2 * tasks.length * 2);
  assert.equal(s.written, runs.length);
  const r = runs.find((x) => x.condition === 'direct' && x.task === 'find-gdscript' && x.run === 0);
  assert.equal(r.model, MODEL);
  assert.equal(r.toolset, 'small');
  assert.equal(r.temperature, 0.7);
  assert.equal(r.seed, 1);
  assert.equal(r.outcome, 'PASS');
  assert.equal(r.tool, 'glob');
  assert.equal(r.callCount, 1);
  assert.equal(typeof r.timings.totalMs, 'number');
  assert.ok('usage' in r);
  assert.equal(r.relayRepaired, false);
  assert.equal(r.ollamaVersion, '0.0.0-test');
  assert.equal(r.modelDigest, 'abc123def4567890');
  assert.equal(r.numCtx, 16384);
  assert.equal(r.kvCacheType, 'unknown');
  assert.equal(runs.find((x) => x.task === 'find-gdscript' && x.run === 1).outcome, 'LEAKED');

  const variations = all.filter((x) => x.kind === 'variation');
  assert.equal(variations.length, 2 * tasks.length);
  assert.ok(variations.every((v) => v.varied === true && v.distinct === 2 && v.runs === 2));
  rmSync(out, { recursive: true, force: true });
});

test('records kvCacheType from OLLAMA_KV_CACHE_TYPE', async () => {
  assert.equal(kvCacheTypeFrom({}), 'unknown');
  assert.equal(kvCacheTypeFrom({ OLLAMA_KV_CACHE_TYPE: ' ' }), 'unknown');
  await runBench(opts({ conditions: ['direct'], runs: 1, env: { OLLAMA_KV_CACHE_TYPE: 'q8_0' }, log: quiet([]) }));
  const runs = lines(fileFor(out, MODEL)).filter((r) => r.kind === 'run');
  assert.ok(runs.length > 0 && runs.every((r) => r.kvCacheType === 'q8_0'));
  rmSync(out, { recursive: true, force: true });
});

test('relay runs record whether the relay repaired the call', async () => {
  await runBench(opts({ log: quiet([]) }));
  const runs = lines(fileFor(out, MODEL)).filter((r) => r.kind === 'run' && r.condition === 'relay');
  assert.ok(runs.filter((r) => r.task === 'run-tests').every((r) => r.relayRepaired === true));
  assert.ok(runs.filter((r) => r.task !== 'run-tests').every((r) => r.relayRepaired === false));
  rmSync(out, { recursive: true, force: true });
});

test('resume skips runs already in the file and adds no duplicate lines', async () => {
  await runBench(opts({ runs: 1, log: quiet([]) }));
  const first = lines(fileFor(out, MODEL));
  assert.ok(first.filter((x) => x.kind === 'variation').every((v) => v.varied === null));
  const s = await runBench(opts({ runs: 2, log: quiet([]) }));
  assert.equal(s.skipped, 2 * tasks.length);
  assert.equal(s.written, 2 * tasks.length);
  const third = await runBench(opts({ runs: 2, log: quiet([]) }));
  assert.equal(third.written, 0);
  const all = lines(fileFor(out, MODEL));
  const keys = all.filter((r) => r.kind === 'run').map((r) => [r.condition, r.task, r.run].join('|'));
  assert.equal(new Set(keys).size, keys.length);
  rmSync(out, { recursive: true, force: true });
});

test('Ollama down: clear message, nothing written, no crash', async () => {
  const msgs = [];
  const s = await runBench(opts({ ollamaUrl: deadUrl, log: quiet(msgs) }));
  assert.equal(s.ollamaDown, true);
  assert.match(msgs.join('\n'), /Ollama is not reachable/);
  assert.equal(existsSync(fileFor(out, MODEL)), false);
  rmSync(out, { recursive: true, force: true });
});

test('relay down: relay condition skipped with a message, direct still runs', async () => {
  const msgs = [];
  await runBench(opts({ relayUrl: deadUrl, runs: 1, log: quiet(msgs) }));
  assert.match(msgs.join('\n'), /Relay is not reachable.*Skipping the relay condition/);
  const runs = lines(fileFor(out, MODEL)).filter((r) => r.kind === 'run');
  assert.equal(runs.length, tasks.length);
  assert.ok(runs.every((r) => r.condition === 'direct'));
  rmSync(out, { recursive: true, force: true });
});

test('model not pulled: skipped with a message, other models still run', async () => {
  const msgs = [];
  await runBench(opts({ models: ['missing:7b', MODEL], conditions: ['direct'], runs: 1, log: quiet(msgs) }));
  assert.match(msgs.join('\n'), /missing:7b: not pulled/);
  assert.equal(existsSync(fileFor(out, 'missing:7b')), false);
  assert.equal(lines(fileFor(out, MODEL)).filter((r) => r.kind === 'run').length, tasks.length);
  rmSync(out, { recursive: true, force: true });
});

test('warns when the loaded context size is not 16384', async () => {
  ctx = 65536;
  const msgs = [];
  await runBench(opts({ conditions: ['direct'], runs: 1, log: quiet(msgs) }));
  assert.match(msgs.join('\n'), /WARNING: .*num_ctx 65536/);
  assert.equal(lines(fileFor(out, MODEL))[0].numCtx, 65536);
  rmSync(out, { recursive: true, force: true });
});

test('--system: the file text is the system message and every run line names the prompt', async () => {
  const promptFile = join(out, 'strict.txt');
  writeFileSync(promptFile, 'Always call a tool.\n');
  const systemPrompt = parseCli(['--system', promptFile]).systemPrompt;
  assert.equal(systemPrompt.file, 'strict.txt');
  assert.equal(systemPrompt.text, 'Always call a tool.');
  assert.match(systemPrompt.sha, /^[0-9a-f]{12}$/);

  await runBench(opts({ conditions: ['direct'], runs: 1, systemPrompt, log: quiet([]) }));
  assert.equal(ollamaBodies.length, tasks.length);
  assert.ok(ollamaBodies.every((b) => b.messages[0].role === 'system' && b.messages[0].content === 'Always call a tool.'));
  const runs = lines(fileFor(out, MODEL)).filter((r) => r.kind === 'run');
  assert.ok(runs.every((r) => r.promptFile === 'strict.txt' && r.promptSha === systemPrompt.sha));
  rmSync(out, { recursive: true, force: true });
});

test('without --system: tasks.json prompt is sent and run lines carry no prompt fields', async () => {
  assert.equal('systemPrompt' in parseCli([]), false);
  await runBench(opts({ conditions: ['direct'], runs: 1, log: quiet([]) }));
  assert.ok(ollamaBodies.every((b) => b.messages[0].content === defaultSystem));
  const runs = lines(fileFor(out, MODEL)).filter((r) => r.kind === 'run');
  assert.ok(runs.every((r) => !('promptFile' in r) && !('promptSha' in r)));
  rmSync(out, { recursive: true, force: true });
});

test('--system: a missing or empty file fails with a readable message', () => {
  assert.throws(() => parseCli(['--system', join(out, 'nope.txt')]), /--system file not found: .*nope\.txt/);
  const empty = join(out, 'empty.txt');
  writeFileSync(empty, '  \n');
  assert.throws(() => loadSystemPrompt(empty), /--system file is empty: .*empty\.txt/);
  rmSync(out, { recursive: true, force: true });
});

test('will not resume into a file made with a different system prompt', async () => {
  await runBench(opts({ conditions: ['direct'], runs: 1, log: quiet([]) }));
  const before = readFileSync(fileFor(out, MODEL), 'utf8');
  const promptFile = join(out, 'strict.txt');
  writeFileSync(promptFile, 'Always call a tool.');
  const msgs = [];
  const s = await runBench(opts({ conditions: ['direct'], runs: 2, systemPrompt: loadSystemPrompt(promptFile), log: quiet(msgs) }));
  assert.equal(s.written, 0);
  assert.match(msgs.join('\n'), /different system prompt/);
  assert.equal(readFileSync(fileFor(out, MODEL), 'utf8'), before);
  rmSync(out, { recursive: true, force: true });
});
