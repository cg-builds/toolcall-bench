// Tests for the relay split of milestone M2. StreamRewriter is tested directly, with no HTTP;
// createRelay is tested against a fake upstream on a free local port, and every recorded fixture in
// test/fixtures/raw is replayed through it and compared with test/fixtures/relay-golden, which was
// captured from the relay before the refactor. Random call ids are normalized to call_ID.
// M3 adds reasoning passthrough, checked against real gpt-oss:20b streams in test/fixtures/raw-gpt-oss.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StreamRewriter, DONE } from '../relay/rewriter.mjs';
import { createRelay } from '../relay/toolcall-relay.mjs';

const FIXTURES = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures');
const RAW = join(FIXTURES, 'raw');
const GOLDEN = join(FIXTURES, 'relay-golden');
// Real gpt-oss:20b streams with reasoning, recorded for M3. Kept apart from raw/, whose index.jsonl the qwen tests read.
const RAW_GPT_OSS = join(FIXTURES, 'raw-gpt-oss');

// The same small tool set as parse.test.mjs; the golden files were captured with it.
const tool = (name, props) => ({ type: 'function', function: { name, parameters: { type: 'object', properties: props } } });
const TOOLS = [
  tool('glob', { pattern: { type: 'string' }, path: { type: 'string' } }),
  tool('read', { filePath: { type: 'string' }, offset: { type: 'number' }, limit: { type: 'number' } }),
  tool('grep', { pattern: { type: 'string' }, path: { type: 'string' } }),
  tool('list', { path: { type: 'string' } }),
  tool('bash', { command: { type: 'string' }, timeout: { type: 'number' } }),
];
const toolsByName = Object.fromEntries(TOOLS.map((t) => [t.function.name, t]));

const LIST_CALL = '<function=list><parameter=path>.</parameter></function>';

// ---- StreamRewriter helpers ----

function upstreamChunk(delta, finishReason = null) {
  return { id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model: 'm', system_fingerprint: 'fp_test',
    choices: [{ index: 0, delta, finish_reason: finishReason }] };
}

function newRewriter() {
  return new StreamRewriter({ toolsByName, model: 'm' });
}

// Feeds text pieces as content chunks, then ends the stream; returns every chunk sent out.
function rewrite(pieces) {
  const rewriter = newRewriter();
  const out = [];
  for (const piece of pieces) out.push(...rewriter.onChunk(upstreamChunk({ content: piece })));
  out.push(...rewriter.end());
  return out;
}

const objects = (out) => out.filter((c) => c !== DONE);
const textOf = (out) => objects(out).map((c) => c.choices[0]?.delta?.content || '').join('');
const callsOf = (out) => objects(out).flatMap((c) => c.choices[0]?.delta?.tool_calls || []);
const finishReasonOf = (out) => objects(out).map((c) => c.choices[0]?.finish_reason).filter(Boolean).at(-1);

function assertListCall(out) {
  const calls = callsOf(out);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].function.name, 'list');
  assert.deepEqual(JSON.parse(calls[0].function.arguments), { path: '.' });
  assert.match(calls[0].id, /^call_[0-9a-f]{8}$/);
  assert.equal(finishReasonOf(out), 'tool_calls');
}

// ---- StreamRewriter: acceptance checks ----

test('a leaked call split across two chunks at every offset still repairs', () => {
  const message = 'Let me look. ' + LIST_CALL;
  const markerStart = message.indexOf('<function=');
  // Covers every split inside "<function=" and every other split of the message too.
  for (let offset = 1; offset < message.length; offset++) {
    const out = rewrite([message.slice(0, offset), message.slice(offset)]);
    assertListCall(out);
    assert.equal(textOf(out), 'Let me look. ', `split at ${offset} (marker starts at ${markerStart})`);
  }
});

test('text before the marker is emitted and a trailing <tool_call> before it is stripped', () => {
  const out = rewrite(['Sure, listing files.\n<tool_call>\n' + LIST_CALL + '\n</tool_call>']);
  assertListCall(out);
  assert.equal(textOf(out), 'Sure, listing files.\n');
  assert.ok(!JSON.stringify(out).includes('<tool_call>'), 'no <tool_call> text may reach the client');
});

test('plain text is never held back by more than 10 characters', () => {
  // Fed one character at a time, with many near-misses of both markers in it.
  const input = 'a < b, <fun x, <tool_cal y, <function z, <tool_call, then <functio and done';
  const rewriter = newRewriter();
  let sent = '';
  for (let i = 0; i < input.length; i++) {
    sent += textOf(rewriter.onChunk(upstreamChunk({ content: input[i] })));
    const heldBack = i + 1 - sent.length;
    assert.ok(heldBack <= 10, `held back ${heldBack} characters after "${input.slice(0, i + 1)}"`);
  }
  sent += textOf(rewriter.end());
  assert.equal(sent, input);
});

test('[DONE] before </function> parses the partial capture', () => {
  const out = rewrite(['Listing. <function=list><parameter=path>.</parameter>']);
  assertListCall(out);
  assert.equal(textOf(out), 'Listing. ');
});

test('[DONE] before </function> flushes the capture as text when it does not parse', () => {
  const out = rewrite(['Listing. <function=li']);
  assert.equal(callsOf(out).length, 0);
  assert.equal(textOf(out), 'Listing. <function=li');
  assert.equal(finishReasonOf(out), 'stop');
});

test('an unknown tool name is flushed as plain text, never as a call', () => {
  const leaked = 'Ok. <function=delete_all><parameter=path>/</parameter></function> more text';
  const out = rewrite([leaked]);
  assert.equal(callsOf(out).length, 0);
  assert.equal(textOf(out), leaked);
  assert.equal(finishReasonOf(out), 'stop');
});

test('native tool_calls chunks pass through unchanged and set finish_reason tool_calls', () => {
  const native = upstreamChunk({ tool_calls: [{ index: 0, id: 'call_native', type: 'function', function: { name: 'read', arguments: '{"filePath":"a"}' } }] });
  const copy = structuredClone(native);
  const rewriter = newRewriter();
  const out = rewriter.onChunk(native);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], copy);
  const tail = rewriter.end();
  assert.equal(finishReasonOf(tail), 'tool_calls');
  assert.equal(tail.at(-1), DONE);
});

test('usage arrives as a chunk with choices: [], then [DONE]', () => {
  const usage = { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 };
  const rewriter = newRewriter();
  rewriter.onChunk(upstreamChunk({ content: 'hello' }));
  rewriter.onChunk(upstreamChunk({}, 'stop'));
  const out = rewriter.onChunk({ id: 'chatcmpl-test', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [], usage });
  assert.equal(out.length, 3);
  assert.equal(out[0].choices[0].finish_reason, 'stop');
  assert.deepEqual(out[1].choices, []);
  assert.deepEqual(out[1].usage, usage);
  assert.equal(out[2], DONE);
  // The stream is over: a later [DONE] from upstream adds nothing.
  assert.deepEqual(rewriter.end(), []);
});

test('over 4,000 suppressed characters after a repair ends the stream', () => {
  const rewriter = newRewriter();
  assert.equal(callsOf(rewriter.onChunk(upstreamChunk({ content: LIST_CALL }))).length, 1);
  for (let i = 0; i < 4; i++) {
    assert.deepEqual(rewriter.onChunk(upstreamChunk({ content: 'x'.repeat(1000) })), []);
  }
  // Exactly 4,000 is still allowed.
  assert.equal(rewriter.finished, false);
  const out = rewriter.onChunk(upstreamChunk({ content: 'x' }));
  assert.equal(rewriter.stoppedEarly, true);
  assert.equal(rewriter.finished, true);
  assert.equal(finishReasonOf(out), 'tool_calls');
  assert.equal(out.at(-1), DONE);
  assert.ok(!textOf(out).includes('x'), 'suppressed text must not be sent');
  assert.deepEqual(rewriter.onChunk(upstreamChunk({ content: 'late' })), []);
});

// ---- StreamRewriter: reasoning passthrough (M3) ----

const reasoningChunk = (text, field = 'reasoning') => upstreamChunk({ content: '', [field]: text });

test('a reasoning chunk passes through unchanged and at once, even while text is held back', () => {
  const rewriter = newRewriter();
  // "<fun" could start a marker, so it is held back.
  assert.equal(textOf(rewriter.onChunk(upstreamChunk({ content: 'Hi <fun' }))), 'Hi ');
  const thinking = reasoningChunk('Need to look at files.');
  const copy = structuredClone(thinking);
  const out = rewriter.onChunk(thinking);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], copy);
  assert.equal(rewriter.held, '<fun');
});

test('every known reasoning field name passes through', () => {
  for (const field of ['reasoning', 'reasoning_content', 'thinking']) {
    const out = newRewriter().onChunk(reasoningChunk('hmm', field));
    assert.equal(out.length, 1, field);
    assert.equal(out[0].choices[0].delta[field], 'hmm');
  }
});

test('reasoning is never searched for a leaked call', () => {
  const rewriter = newRewriter();
  const out = rewriter.onChunk(reasoningChunk('I could write ' + LIST_CALL));
  out.push(...rewriter.end());
  assert.equal(callsOf(out).length, 0);
  assert.equal(out[0].choices[0].delta.reasoning, 'I could write ' + LIST_CALL);
  assert.equal(finishReasonOf(out), 'stop');
});

test('reasoning followed by a leaked call still repairs, in order', () => {
  const rewriter = newRewriter();
  const out = [...rewriter.onChunk(reasoningChunk('List the root.')), ...rewriter.onChunk(upstreamChunk({ content: LIST_CALL }))];
  out.push(...rewriter.end());
  assert.equal(out[0].choices[0].delta.reasoning, 'List the root.');
  assertListCall(out);
});

test('a chunk with reasoning and content is split: reasoning out now, content through the repair', () => {
  const rewriter = newRewriter();
  const mixed = upstreamChunk({ reasoning: 'Calling list.', content: 'Ok. ' + LIST_CALL });
  const out = rewriter.onChunk(mixed);
  out.push(...rewriter.end());
  assert.deepEqual(out[0].choices[0].delta, { reasoning: 'Calling list.' });
  assert.equal(out[0].id, mixed.id);
  assert.equal(textOf(out), 'Ok. ');
  assertListCall(out);
  // The upstream chunk itself is left alone.
  assert.equal(mixed.choices[0].delta.content, 'Ok. ' + LIST_CALL);
});

test('reasoning after a repaired call passes through and does not count toward the 4,000 cutoff', () => {
  const rewriter = newRewriter();
  rewriter.onChunk(upstreamChunk({ content: LIST_CALL }));
  for (let i = 0; i < 5; i++) {
    const out = rewriter.onChunk(reasoningChunk('y'.repeat(1000)));
    assert.equal(out.length, 1);
  }
  assert.equal(rewriter.suppressedChars, 0);
  assert.equal(rewriter.finished, false);
});

// ---- createRelay over HTTP ----

let onUpstream = (req, res) => res.end();
let upstream, relay, relayPort;

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function close(server) {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(resolve));
}

function readBody(req) {
  return new Promise((resolve) => {
    const parts = [];
    req.on('data', (d) => parts.push(d));
    req.on('end', () => resolve(Buffer.concat(parts)));
  });
}

// Sends one request and collects the whole answer.
function post(port, path, body) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'POST', agent: false,
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => (text += d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

before(async () => {
  upstream = createServer((req, res) => onUpstream(req, res));
  const upstreamPort = await listen(upstream);
  relay = createRelay({ upstreamHost: '127.0.0.1', upstreamPort });
  relayPort = await listen(relay);
});

after(async () => {
  await close(relay);
  await close(upstream);
});

test('createRelay returns a server that is not listening yet', () => {
  const server = createRelay({ upstreamPort: 1 });
  assert.equal(server.listening, false);
});

test('a non-JSON chat body is forwarded untouched', async () => {
  let seen = null;
  onUpstream = async (req, res) => {
    seen = await readBody(req);
    res.end('upstream says hi');
  };
  const body = 'this is { not json';
  const answer = await post(relayPort, '/v1/chat/completions', body);
  assert.equal(seen.toString('utf8'), body);
  assert.equal(answer.status, 200);
  assert.equal(answer.text, 'upstream says hi');
});

test('a chat body without tools is forwarded untouched, leaked text included', async () => {
  let seen = null;
  const stream = `data: ${JSON.stringify(upstreamChunk({ content: LIST_CALL }))}\n\ndata: [DONE]\n\n`;
  onUpstream = async (req, res) => {
    seen = await readBody(req);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(stream);
  };
  const body = JSON.stringify({ model: 'm', stream: true, messages: [{ role: 'user', content: 'hi' }] });
  const answer = await post(relayPort, '/v1/chat/completions', body);
  assert.equal(seen.toString('utf8'), body);
  assert.equal(answer.text, stream);
});

test('an upstream 500 is passed through', async () => {
  onUpstream = async (req, res) => {
    await readBody(req);
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end('{"error":"model crashed"}');
  };
  const body = JSON.stringify({ model: 'm', stream: true, tools: TOOLS, messages: [] });
  const answer = await post(relayPort, '/v1/chat/completions', body);
  assert.equal(answer.status, 500);
  assert.equal(answer.text, '{"error":"model crashed"}');
});

test('an upstream that is down gives a 502 JSON error', async () => {
  // A port that was free a moment ago has nothing listening on it.
  const probe = createServer();
  const deadPort = await listen(probe);
  await close(probe);
  const lonely = createRelay({ upstreamHost: '127.0.0.1', upstreamPort: deadPort });
  const port = await listen(lonely);
  try {
    const body = JSON.stringify({ model: 'm', stream: true, tools: TOOLS, messages: [] });
    const answer = await post(port, '/v1/chat/completions', body);
    assert.equal(answer.status, 502);
    assert.equal(answer.headers['content-type'], 'application/json');
    assert.match(JSON.parse(answer.text).error.message, /^proxy: /);
  } finally {
    await close(lonely);
  }
});

test('replaying every recorded fixture gives the same output as before the refactor', async () => {
  const files = readdirSync(RAW).filter((f) => f.endsWith('.sse')).sort();
  assert.equal(files.length, 12);
  const body = JSON.stringify({ model: 'qwen3-coder:30b', stream: true, tools: TOOLS, messages: [{ role: 'user', content: 'hi' }] });
  for (const file of files) {
    onUpstream = async (req, res) => {
      await readBody(req);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(readFileSync(join(RAW, file)));
    };
    const answer = await post(relayPort, '/v1/chat/completions', body);
    const normalized = answer.text.replace(/call_[0-9a-f]{8}/g, 'call_ID');
    assert.equal(normalized, readFileSync(join(GOLDEN, file), 'utf8'), file);
  }
});

// Splits an SSE body into its "data:" payloads.
const ssePayloads = (text) => text.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());

test('recorded gpt-oss streams: reasoning now passes through, everything else is as before M3', async () => {
  const files = readdirSync(RAW_GPT_OSS).filter((f) => f.endsWith('.sse')).sort();
  assert.equal(files.length, 3);
  const body = JSON.stringify({ model: 'gpt-oss:20b', stream: true, tools: TOOLS, messages: [{ role: 'user', content: 'hi' }] });
  for (const file of files) {
    const recorded = readFileSync(join(RAW_GPT_OSS, file));
    onUpstream = async (req, res) => {
      await readBody(req);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(recorded);
    };
    const answer = await post(relayPort, '/v1/chat/completions', body);
    const isReasoning = (payload) => payload !== '[DONE]' && JSON.parse(payload).choices?.[0]?.delta?.reasoning;

    // The reasoning chunks sent are exactly the upstream's, in the same order.
    const sentReasoning = ssePayloads(answer.text).filter(isReasoning);
    const upstreamReasoning = ssePayloads(recorded.toString('utf8')).filter(isReasoning).map((p) => JSON.stringify(JSON.parse(p)));
    assert.ok(upstreamReasoning.length > 0, `${file} has no reasoning`);
    assert.deepEqual(sentReasoning, upstreamReasoning, file);

    // Without them, the reply is byte for byte what the relay sent before M3.
    const rest = ssePayloads(answer.text).filter((p) => !isReasoning(p)).map((p) => `data: ${p}\n\n`).join('');
    assert.equal(rest, readFileSync(join(GOLDEN, file), 'utf8'), file);
  }
});
