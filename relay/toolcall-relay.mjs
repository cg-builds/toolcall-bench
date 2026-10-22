// qwen-toolcall-proxy: a tiny relay between OpenCode and Ollama.
// Qwen3-Coder sometimes writes a tool call as text (missing its opening <tool_call> tag),
// so Ollama passes it through as plain text and OpenCode never runs it. This relay spots
// "<function=NAME>...<parameter=KEY>VALUE</parameter>...</function>" in the reply and
// rebuilds it into a proper OpenAI tool call. Everything else is passed through unchanged.
// Listens on 127.0.0.1:11435 and forwards to Ollama on 127.0.0.1:11434. No dependencies.
// Env: QTP_PORT (listen port), QTP_UPSTREAM_PORT (Ollama port), QTP_LOG (log file path, unset = no log).
// The streaming repair itself lives in rewriter.mjs; this file is the HTTP shell around it.
import http from 'node:http';
import { appendFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCall } from './parse.mjs';
import { StreamRewriter, DONE } from './rewriter.mjs';

// Chat bodies are buffered whole so the relay can read their tools; the cap bounds the memory one request can take.
const MAX_BODY_BYTES = 8 * 1024 * 1024;

// Hop-by-hop headers describe one connection, not the message, so a proxy must not pass them on.
// A client's transfer-encoding next to the relay's own content-length would also make the upstream reject the request.
const HOP_BY_HOP = ['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'proxy-connection'];

function withoutHopByHop(headers) {
  const out = { ...headers };
  for (const name of HOP_BY_HOP) delete out[name];
  return out;
}

// A client that hangs up (a cancelled agent turn) must stop the upstream request too,
// or Ollama keeps generating, and holding the GPU, for a reply nobody will read.
function closeUpstreamWhenClientLeaves(res, up) {
  res.on('close', () => {
    if (!res.writableEnded) up.destroy();
  });
}

// The upstream failed or was closed by us. Answer only if the reply is still open: writing to an
// ended reply raises write-after-end, and an unhandled one crashes the relay.
function sendProxyError(res, e) {
  if (res.writableEnded || res.destroyed) return;
  if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { message: 'proxy: ' + e.message } }));
}

function forward(relay, req, res, bodyBuf) {
  const { upstreamHost, upstreamPort } = relay;
  const up = http.request({ host: upstreamHost, port: upstreamPort, path: req.url, method: req.method,
    headers: { ...withoutHopByHop(req.headers), host: `${upstreamHost}:${upstreamPort}` } }, (upRes) => { res.writeHead(upRes.statusCode, withoutHopByHop(upRes.headers)); upRes.pipe(res); });
  up.on('error', (e) => sendProxyError(res, e));
  closeUpstreamWhenClientLeaves(res, up);
  if (bodyBuf) up.end(bodyBuf); else req.pipe(up);
}

function handleChat(relay, req, res, bodyBuf) {
  const { upstreamHost, upstreamPort, log, stats } = relay;
  let body;
  try { body = JSON.parse(bodyBuf.toString('utf8')); } catch { return forward(relay, req, res, bodyBuf); }
  const tools = Array.isArray(body.tools) ? body.tools : [];
  if (!tools.length) return forward(relay, req, res, bodyBuf);
  const toolsByName = Object.fromEntries(tools.map((t) => [t?.function?.name, t]));
  { // size report: shows what each request spends context on
    const msgs = Array.isArray(body.messages) ? body.messages : [];
    const sys = msgs.filter((m) => m.role === 'system').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('');
    const names = tools.map((t) => t?.function?.name).join(',');
    log(`request model=${body.model} tools=${tools.length} tool_chars=${JSON.stringify(tools).length} system_chars=${sys.length} total_chars=${bodyBuf.length} messages=${msgs.length} names=${names.slice(0, 700)}`);
  }

  const up = http.request({ host: upstreamHost, port: upstreamPort, path: req.url, method: 'POST',
    headers: { ...withoutHopByHop(req.headers), host: `${upstreamHost}:${upstreamPort}`, 'content-length': bodyBuf.length } }, (upRes) => {
    if (upRes.statusCode !== 200) { res.writeHead(upRes.statusCode, withoutHopByHop(upRes.headers)); return upRes.pipe(res); }

    if (!body.stream) { // non-streaming: repair the whole message at once
      const parts = [];
      upRes.on('data', (d) => parts.push(d));
      upRes.on('end', () => {
        let out = Buffer.concat(parts).toString('utf8');
        try {
          const j = JSON.parse(out);
          const msg = j.choices?.[0]?.message;
          if (msg && !(msg.tool_calls?.length) && typeof msg.content === 'string' && msg.content.includes('<function=')) {
            const idx = msg.content.indexOf('<function=');
            const call = parseCall(msg.content.slice(idx), toolsByName);
            if (call) {
              msg.content = msg.content.slice(0, idx).replace(/<tool_call>\s*$/, '').trimEnd();
              msg.tool_calls = [{ id: 'call_' + randomBytes(4).toString('hex'), type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }];
              j.choices[0].finish_reason = 'tool_calls';
              stats.repaired++; log(`repaired (non-stream) ${call.name}`);
              out = JSON.stringify(j);
            }
          }
        } catch { /* pass through */ }
        const h = withoutHopByHop(upRes.headers); delete h['content-length'];
        res.writeHead(200, h); res.end(out);
      });
      return;
    }

    res.writeHead(200, withoutHopByHop(upRes.headers));
    pipeRewrittenStream(relay, upRes, res, up, new StreamRewriter({ toolsByName, model: body.model }));
  });
  up.on('error', (e) => sendProxyError(res, e));
  closeUpstreamWhenClientLeaves(res, up);
  up.end(bodyBuf);
}

// Splits the upstream SSE body into lines, runs each parsed chunk through the rewriter and writes what it returns.
// All repair decisions are the rewriter's; this function only moves bytes and keeps stats.
function pipeRewrittenStream(relay, upRes, res, up, rewriter) {
  const { log, stats } = relay;
  let sse = '';
  let nativeCounted = 0;
  let repairLogged = false;

  // Nothing may be written once the reply has ended or the client has gone. A late upstream
  // chunk (for example a native tool call after [DONE]) would otherwise raise write-after-end and crash the relay.
  const canWrite = () => !res.writableEnded && !res.destroyed;

  const write = (chunks) => {
    noteStats();
    for (const chunk of chunks) {
      if (!canWrite()) return;
      if (chunk === DONE) {
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }
      res.write('data: ' + JSON.stringify(chunk) + '\n\n');
    }
  };

  // The rewriter only counts; the relay-wide stats and the log line are kept here.
  const noteStats = () => {
    stats.native += rewriter.nativeChunks - nativeCounted;
    nativeCounted = rewriter.nativeChunks;
    if (rewriter.repairedCall && !repairLogged) {
      repairLogged = true;
      stats.repaired++;
      const call = rewriter.repairedCall;
      log(`repaired ${call.name} ${JSON.stringify(call.args).slice(0, 200)}`);
    }
  };

  const onLine = (line) => {
    if (!line.startsWith('data:')) return;
    const payload = line.slice(5).trim();
    if (payload === '[DONE]') return write(rewriter.end());
    let chunk;
    try { chunk = JSON.parse(payload); } catch { return; }
    const out = rewriter.onChunk(chunk);
    // Too much text after a repaired call: stop the model instead of reading on.
    if (rewriter.stoppedEarly) up.destroy();
    write(out);
  };

  upRes.setEncoding('utf8');
  upRes.on('data', (d) => {
    sse += d;
    let i;
    while ((i = sse.indexOf('\n')) >= 0) {
      const line = sse.slice(0, i).trim();
      sse = sse.slice(i + 1);
      onLine(line);
    }
  });
  upRes.on('end', () => write(rewriter.end()));
  upRes.on('error', () => write(rewriter.end()));
}

function sendTooLarge(res) {
  res.writeHead(413, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { message: `proxy: request body is larger than ${MAX_BODY_BYTES / (1024 * 1024)} MB` } }));
}

// A body over the cap is still read to its end and thrown away: closing the connection with unread
// data in it resets it, and the client would see a reset instead of the 413 answer.
function readChatBody(relay, req, res) {
  const parts = [];
  let size = 0;
  req.on('data', (d) => {
    size += d.length;
    if (size <= MAX_BODY_BYTES) parts.push(d);
  });
  req.on('end', () => {
    if (size > MAX_BODY_BYTES) return sendTooLarge(res);
    handleChat(relay, req, res, Buffer.concat(parts));
  });
}

// Builds the relay as an http.Server that is not listening yet, so tests can start it on any port.
// log is an optional function taking one message string.
export function createRelay({ upstreamHost = '127.0.0.1', upstreamPort = 11434, log = () => {} } = {}) {
  const stats = { started: new Date().toISOString(), requests: 0, repaired: 0, native: 0 };
  const relay = { upstreamHost, upstreamPort, log, stats };
  return http.createServer((req, res) => {
    stats.requests++;
    if (req.url === '/__proxy/health') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(stats)); }
    if (req.method === 'POST' && req.url.startsWith('/v1/chat/completions')) return readChatBody(relay, req, res);
    forward(relay, req, res, null);
  });
}

// Started directly (npm run relay): read the environment and listen, as before.
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const UP_HOST = '127.0.0.1';
  const UP_PORT = Number(process.env.QTP_UPSTREAM_PORT || 11434);
  const PORT = Number(process.env.QTP_PORT || 11435);
  const LOG = process.env.QTP_LOG || ''; // log file path; logging is off when unset
  const log = (msg) => { if (!LOG) return; try { appendFileSync(LOG, `${new Date().toISOString()} ${msg}\n`); } catch { /* ignore */ } };
  createRelay({ upstreamHost: UP_HOST, upstreamPort: UP_PORT, log })
    .listen(PORT, '127.0.0.1', () => log(`listening on 127.0.0.1:${PORT} -> ${UP_HOST}:${UP_PORT}`));
}
