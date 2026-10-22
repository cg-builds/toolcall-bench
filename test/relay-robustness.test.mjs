// Robustness tests for relay/toolcall-relay.mjs (milestone M1). The relay starts listening on import and
// exports nothing, so it runs here as a child process pointed at a fake upstream on a free local port.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const RELAY = join(fileURLToPath(new URL('.', import.meta.url)), '..', 'relay', 'toolcall-relay.mjs');
const TOOLS = [{ type: 'function', function: { name: 'read', parameters: { type: 'object', properties: { path: { type: 'string' } } } } }];

// Each test swaps in its own upstream behavior; every upstream request is counted.
let onUpstream = (req, res) => res.end();
let upstreamRequests = 0;
let upstream, relay, relayPort, relayExit = null, relayStderr = '';

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function chunkLine(delta) {
  const chunk = { id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: null }] };
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

function chatBody(extra = {}) {
  return JSON.stringify({ model: 'm', stream: true, tools: TOOLS, messages: [{ role: 'user', content: 'hi' }], ...extra });
}

async function freePort() {
  const probe = createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

// Sends one request to the relay and collects the whole answer.
function send(path, { method = 'POST', headers = {}, body = null, chunked = false } = {}) {
  return new Promise((resolve, reject) => {
    const allHeaders = { 'content-type': 'application/json', ...headers };
    if (body !== null && !chunked) allHeaders['content-length'] = Buffer.byteLength(body);
    const req = request({ host: '127.0.0.1', port: relayPort, path, method, headers: allHeaders, agent: false }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (text += d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

async function relayIsAlive() {
  if (relayExit !== null) return false;
  try {
    const health = await send('/__proxy/health', { method: 'GET' });
    return health.status === 200;
  } catch {
    return false;
  }
}

before(async () => {
  upstream = createServer((req, res) => {
    upstreamRequests++;
    onUpstream(req, res);
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  relayPort = await freePort();
  const env = { ...process.env, QTP_PORT: String(relayPort), QTP_UPSTREAM_PORT: String(upstream.address().port), QTP_LOG: '' };
  relay = spawn(process.execPath, [RELAY], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  relay.stderr.on('data', (d) => (relayStderr += d));
  relay.on('exit', (code) => (relayExit = code));
  // Wait until the relay answers its health check.
  for (let i = 0; i < 60 && !(await relayIsAlive()); i++) await delay(50);
  assert.ok(await relayIsAlive(), `relay did not start: ${relayStderr}`);
});

after(async () => {
  relay.kill();
  upstream.closeAllConnections();
  await new Promise((resolve) => upstream.close(resolve));
});

// Aborts a streaming request after its first chunk and measures how long the upstream keeps going.
async function upstreamCloseDelayAfterAbort(body) {
  let upstreamClosedAt = 0;
  const upstreamClosed = new Promise((resolve) => {
    onUpstream = (req, res) => {
      req.resume();
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(chunkLine({ content: 'thinking ' }));
      const timer = setInterval(() => res.write(chunkLine({ content: 'still thinking ' })), 20);
      res.on('close', () => {
        clearInterval(timer);
        upstreamClosedAt = Date.now();
        resolve();
      });
    };
  });
  let abortedAt = 0;
  const req = request({ host: '127.0.0.1', port: relayPort, path: '/v1/chat/completions', method: 'POST',
    headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }, agent: false }, (res) => {
    res.once('data', () => {
      abortedAt = Date.now();
      req.destroy();
    });
  });
  req.on('error', () => { /* expected: we hang up on purpose */ });
  req.end(body);
  await Promise.race([upstreamClosed, delay(1500)]);
  assert.ok(abortedAt > 0, 'client never received a first chunk');
  assert.ok(upstreamClosedAt > 0, 'upstream request was still open 1.5 s after the client aborted');
  return upstreamClosedAt - abortedAt;
}

test('client abort closes the upstream request within 200 ms (chat with tools)', async () => {
  const ms = await upstreamCloseDelayAfterAbort(chatBody());
  assert.ok(ms < 200, `upstream closed ${ms} ms after the abort`);
});

test('client abort closes the upstream request within 200 ms (forwarded chat without tools)', async () => {
  const ms = await upstreamCloseDelayAfterAbort(chatBody({ tools: [] }));
  assert.ok(ms < 200, `upstream closed ${ms} ms after the abort`);
});

test('a 9 MB body gets 413 and the upstream receives nothing', async () => {
  onUpstream = (req, res) => res.end('{}');
  const before = upstreamRequests;
  const big = chatBody({ messages: [{ role: 'user', content: 'x'.repeat(9 * 1024 * 1024) }] });
  const answer = await send('/v1/chat/completions', { body: big });
  assert.equal(answer.status, 413);
  assert.match(JSON.parse(answer.text).error.message, /larger than 8 MB/);
  assert.equal(upstreamRequests, before);
});

test('a body just under 8 MB is still forwarded', async () => {
  onUpstream = (req, res) => {
    req.resume();
    req.on('end', () => res.end('{"ok":true}'));
  };
  const before = upstreamRequests;
  const body = JSON.stringify({ model: 'm', pad: 'x'.repeat(8 * 1024 * 1024 - 100) });
  const answer = await send('/v1/chat/completions', { body });
  assert.equal(answer.status, 200);
  assert.equal(upstreamRequests, before + 1);
});

test('a native tool_calls chunk after [DONE] does not throw or write', async () => {
  onUpstream = (req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const late = chunkLine({ tool_calls: [{ index: 0, id: 'call_late', type: 'function', function: { name: 'read', arguments: '{}' } }] });
    res.end(chunkLine({ content: 'hello' }) + 'data: [DONE]\n\n' + late);
  };
  const answer = await send('/v1/chat/completions', { body: chatBody() });
  assert.equal(answer.status, 200);
  assert.ok(answer.text.endsWith('data: [DONE]\n\n'), 'reply must end with [DONE]');
  assert.ok(!answer.text.includes('call_late'), 'nothing may be written after [DONE]');
  await delay(100);
  assert.ok(await relayIsAlive(), `relay crashed: ${relayStderr}`);
});

test('hop-by-hop headers are stripped in both directions (plain forward)', async () => {
  let seen = null;
  onUpstream = (req, res) => {
    seen = req.headers;
    res.writeHead(200, { 'content-type': 'application/json', 'proxy-connection': 'close', 'x-upstream': '1' });
    res.end('{}');
  };
  const answer = await send('/api/tags', { method: 'GET', headers: { 'keep-alive': 'timeout=5', 'proxy-connection': 'keep-alive', 'x-client': '1' } });
  assert.equal(answer.status, 200);
  assert.equal(seen['x-client'], '1');
  assert.equal(seen['keep-alive'], undefined);
  assert.equal(seen['proxy-connection'], undefined);
  assert.equal(answer.headers['x-upstream'], '1');
  assert.equal(answer.headers['proxy-connection'], undefined);
});

test('hop-by-hop headers are stripped in both directions (chat with tools, chunked body)', async () => {
  let seen = null;
  onUpstream = (req, res) => {
    seen = req.headers;
    req.resume();
    res.writeHead(200, { 'content-type': 'text/event-stream', 'proxy-connection': 'close' });
    res.end(chunkLine({ content: 'ok' }) + 'data: [DONE]\n\n');
  };
  const answer = await send('/v1/chat/completions', { body: chatBody(), chunked: true, headers: { 'proxy-connection': 'keep-alive' } });
  assert.equal(answer.status, 200);
  assert.equal(seen['transfer-encoding'], undefined);
  assert.equal(seen['content-length'], String(Buffer.byteLength(chatBody())));
  assert.equal(seen['proxy-connection'], undefined);
  assert.equal(answer.headers['proxy-connection'], undefined);
});
