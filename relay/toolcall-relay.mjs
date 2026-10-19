// qwen-toolcall-proxy: a tiny relay between OpenCode and Ollama.
// Qwen3-Coder sometimes writes a tool call as text (missing its opening <tool_call> tag),
// so Ollama passes it through as plain text and OpenCode never runs it. This relay spots
// "<function=NAME>...<parameter=KEY>VALUE</parameter>...</function>" in the reply and
// rebuilds it into a proper OpenAI tool call. Everything else is passed through unchanged.
// Listens on 127.0.0.1:11435 and forwards to Ollama on 127.0.0.1:11434. No dependencies.
import http from 'node:http';
import { appendFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';

const UP_HOST = '127.0.0.1';
const UP_PORT = Number(process.env.QTP_UPSTREAM_PORT || 11434);
const PORT = Number(process.env.QTP_PORT || 11435);
const LOG = new URL('./qwen-toolcall-proxy.log', import.meta.url);
const MARKERS = ['<function=', '<tool_call>'];
const stats = { started: new Date().toISOString(), requests: 0, repaired: 0, native: 0 };

const log = (msg) => { try { appendFileSync(LOG, `${new Date().toISOString()} ${msg}\n`); } catch { /* ignore */ } };

function coerce(raw, schema) {
  const v = raw.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
  const t = schema?.type;
  if (t === 'string' || (Array.isArray(t) && t.includes('string'))) return v;
  const s = v.trim();
  // The model sometimes writes Python-style literals (True / False / None).
  if (/^(true|false)$/i.test(s) && (!t || t === 'boolean' || (Array.isArray(t) && t.includes('boolean')))) return s.toLowerCase() === 'true';
  if (/^(none|null)$/i.test(s)) return null;
  if (t) { try { return JSON.parse(s); } catch { return v; } }
  if (/^(-?\d+(\.\d+)?|true|false|null)$/.test(s) || /^[[{]/.test(s)) { try { return JSON.parse(s); } catch { /* keep text */ } }
  return v;
}

function parseCall(text, toolsByName) {
  const m = text.match(/<function=([^>\s]+)\s*>([\s\S]*?)(?:<\/function>|$)/);
  if (!m) return null;
  const name = m[1].trim();
  if (!toolsByName[name]) return null;
  const props = toolsByName[name]?.function?.parameters?.properties || {};
  const args = {};
  const re = /<parameter=([^>\s]+)\s*>([\s\S]*?)<\/parameter>/g;
  let p;
  while ((p = re.exec(m[2]))) args[p[1].trim()] = coerce(p[2], props[p[1].trim()]);
  return { name, args };
}

// Longest suffix of s that could be the start of a marker (held back until we know).
function partialMarkerSuffix(s) {
  let best = 0;
  for (const mk of MARKERS) for (let n = Math.min(mk.length - 1, s.length); n > best; n--) if (s.endsWith(mk.slice(0, n))) { best = n; break; }
  return best;
}

function forward(req, res, bodyBuf) {
  const up = http.request({ host: UP_HOST, port: UP_PORT, path: req.url, method: req.method,
    headers: { ...req.headers, host: `${UP_HOST}:${UP_PORT}` } }, (upRes) => { res.writeHead(upRes.statusCode, upRes.headers); upRes.pipe(res); });
  up.on('error', (e) => { if (!res.headersSent) res.writeHead(502); res.end(JSON.stringify({ error: { message: 'proxy: ' + e.message } })); });
  if (bodyBuf) up.end(bodyBuf); else req.pipe(up);
}

function handleChat(req, res, bodyBuf) {
  let body;
  try { body = JSON.parse(bodyBuf.toString('utf8')); } catch { return forward(req, res, bodyBuf); }
  const tools = Array.isArray(body.tools) ? body.tools : [];
  if (!tools.length) return forward(req, res, bodyBuf);
  const toolsByName = Object.fromEntries(tools.map((t) => [t?.function?.name, t]));
  { // size report: shows what each request spends context on
    const msgs = Array.isArray(body.messages) ? body.messages : [];
    const sys = msgs.filter((m) => m.role === 'system').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('');
    const names = tools.map((t) => t?.function?.name).join(',');
    log(`request model=${body.model} tools=${tools.length} tool_chars=${JSON.stringify(tools).length} system_chars=${sys.length} total_chars=${bodyBuf.length} messages=${msgs.length} names=${names.slice(0, 700)}`);
  }

  const up = http.request({ host: UP_HOST, port: UP_PORT, path: req.url, method: 'POST',
    headers: { ...req.headers, host: `${UP_HOST}:${UP_PORT}`, 'content-length': bodyBuf.length } }, (upRes) => {
    if (upRes.statusCode !== 200) { res.writeHead(upRes.statusCode, upRes.headers); return upRes.pipe(res); }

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
        const h = { ...upRes.headers }; delete h['content-length'];
        res.writeHead(200, h); res.end(out);
      });
      return;
    }

    res.writeHead(200, upRes.headers);
    let sse = '', hold = '', captured = '', capturing = false, emitted = false, native = false, finished = false, last = null, suppressed = 0;
    const send = (o) => res.write('data: ' + JSON.stringify(o) + '\n\n');
    const mk = (delta, finish = null) => ({ id: last?.id || 'chatcmpl-proxy', object: 'chat.completion.chunk', created: last?.created || Math.floor(Date.now() / 1000),
      model: last?.model || body.model, system_fingerprint: last?.system_fingerprint || 'fp_ollama', choices: [{ index: 0, delta, finish_reason: finish }] });
    const emitText = (t) => { if (t) send(mk({ content: t })); };
    const tryEmitCall = (final) => {
      if (emitted || !captured) return;
      if (!final && !captured.includes('</function>')) return;
      const call = parseCall(captured, toolsByName);
      if (!call) { if (final) { emitText(captured); captured = ''; capturing = false; } return; }
      send(mk({ tool_calls: [{ index: 0, id: 'call_' + randomBytes(4).toString('hex'), type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args) } }] }));
      emitted = true; stats.repaired++; log(`repaired ${call.name} ${JSON.stringify(call.args).slice(0, 200)}`);
    };
    const onContent = (text) => {
      if (emitted) { suppressed += text.length; if (suppressed > 4000) { up.destroy(); finish(); } return; }
      if (capturing) { captured += text; tryEmitCall(false); return; }
      const s = hold + text; hold = '';
      const idx = s.indexOf('<function=');
      if (idx >= 0) {
        emitText(s.slice(0, idx).replace(/<tool_call>\s*$/, ''));
        capturing = true; captured = s.slice(idx); tryEmitCall(false); return;
      }
      const keep = partialMarkerSuffix(s);
      emitText(s.slice(0, s.length - keep)); hold = s.slice(s.length - keep);
    };
    const finish = (usage) => {
      if (finished) return; finished = true;
      if (!emitted && capturing) tryEmitCall(true);
      if (!emitted && hold) emitText(hold);
      send(mk({}, emitted ? 'tool_calls' : (native ? 'tool_calls' : 'stop')));
      if (usage) send({ ...mk({}), choices: [], usage });
      res.write('data: [DONE]\n\n'); res.end();
    };
    upRes.setEncoding('utf8');
    upRes.on('data', (d) => {
      sse += d;
      let i;
      while ((i = sse.indexOf('\n')) >= 0) {
        const line = sse.slice(0, i).trim(); sse = sse.slice(i + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') { finish(); continue; }
        let c; try { c = JSON.parse(payload); } catch { continue; }
        last = c;
        const ch = c.choices?.[0];
        if (!ch) { if (c.usage) finish(c.usage); continue; }
        if (ch.delta?.tool_calls) { native = true; stats.native++; send(c); }
        else if (typeof ch.delta?.content === 'string' && ch.delta.content) onContent(ch.delta.content);
        if (ch.finish_reason && !c.usage) { /* wait: usage chunk or [DONE] may follow */ }
        if (ch.finish_reason && c.usage) finish(c.usage);
      }
    });
    upRes.on('end', () => finish());
    upRes.on('error', () => finish());
  });
  up.on('error', (e) => { if (!res.headersSent) res.writeHead(502); res.end(JSON.stringify({ error: { message: 'proxy: ' + e.message } })); });
  up.end(bodyBuf);
}

http.createServer((req, res) => {
  stats.requests++;
  if (req.url === '/__proxy/health') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify(stats)); }
  if (req.method === 'POST' && req.url.startsWith('/v1/chat/completions')) {
    const parts = [];
    req.on('data', (d) => parts.push(d));
    req.on('end', () => handleChat(req, res, Buffer.concat(parts)));
    return;
  }
  forward(req, res, null);
}).listen(PORT, '127.0.0.1', () => log(`listening on 127.0.0.1:${PORT} -> ${UP_HOST}:${UP_PORT}`));
