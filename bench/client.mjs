// Streaming chat client for Ollama's OpenAI-compatible /v1/chat/completions, called the way
// OpenCode calls it (stream: true). Never throws: an HTTP error, connection error, timeout or
// malformed stream comes back in `error`, with whatever was received before it.

export const TIMEOUT_MS = 120_000;

// Fields different servers use for thinking text; kept apart from the answer text.
const REASONING_FIELDS = ['reasoning', 'reasoning_content', 'thinking'];

// The request body chat() sends. Exported so bench/capture.mjs sends exactly the same bytes.
export function buildBody({ model, messages, tools, temperature, seed }) {
  const body = { model, messages, stream: true, stream_options: { include_usage: true } };
  if (Array.isArray(tools) && tools.length) body.tools = tools;
  if (temperature !== undefined) body.temperature = temperature;
  if (seed !== undefined) body.seed = seed;
  return body;
}

// Returns { toolCalls, text, reasoning, timings: { firstTokenMs, totalMs }, usage, error }.
// toolCalls: [{ id, type, function: { name, arguments } }] with each call's argument chunks joined.
export async function chat({ baseUrl, model, messages, tools, temperature, seed, timeoutMs = TIMEOUT_MS }) {
  const out = { toolCalls: [], text: '', reasoning: '', timings: { firstTokenMs: null, totalMs: null }, usage: null, error: null };
  const start = performance.now();
  const elapsed = () => Math.round(performance.now() - start);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);

  const body = buildBody({ model, messages, tools, temperature, seed });

  const calls = [];
  try {
    const res = await fetch(new URL('/v1/chat/completions', baseUrl), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).trim().slice(0, 300);
      out.error = `HTTP ${res.status}${detail ? `: ${detail}` : ''}`;
      return out;
    }
    if (!res.body) { out.error = 'malformed stream: empty response body'; return out; }

    let done = false;
    let buffer = '';
    const decoder = new TextDecoder();
    const handle = (line) => {
      if (!line.startsWith('data:')) return; // blank separators, comments, event names
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') { done = true; return; }
      let chunk;
      try { chunk = JSON.parse(payload); } catch { throw new Error(`malformed stream: bad JSON in ${JSON.stringify(payload.slice(0, 80))}`); }
      if (chunk?.error) throw new Error(`stream error: ${chunk.error.message || JSON.stringify(chunk.error)}`);
      if (chunk?.usage) out.usage = chunk.usage;
      const delta = chunk?.choices?.[0]?.delta;
      if (!delta) return;
      let got = false;
      if (typeof delta.content === 'string' && delta.content) { out.text += delta.content; got = true; }
      for (const f of REASONING_FIELDS) if (typeof delta[f] === 'string' && delta[f]) { out.reasoning += delta[f]; got = true; }
      for (const tc of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
        const i = Number.isInteger(tc.index) ? tc.index : calls.length;
        const call = (calls[i] ||= { id: '', type: 'function', function: { name: '', arguments: '' } });
        if (tc.id) call.id = tc.id;
        if (tc.type) call.type = tc.type;
        if (tc.function?.name) call.function.name = tc.function.name;
        const args = tc.function?.arguments;
        if (typeof args === 'string') call.function.arguments += args;
        else if (args && typeof args === 'object') call.function.arguments += JSON.stringify(args);
        got = true;
      }
      if (got && out.timings.firstTokenMs === null) out.timings.firstTokenMs = elapsed();
    };

    for await (const bytes of res.body) {
      buffer += decoder.decode(bytes, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop();
      for (const line of lines) if (!done) handle(line);
    }
    buffer += decoder.decode();
    if (!done && buffer) handle(buffer);
    if (!done) out.error = 'malformed stream: ended without [DONE]';
  } catch (err) {
    if (timedOut) out.error = `timeout after ${Math.round(timeoutMs / 1000)} s`;
    else if (String(err?.message).startsWith('malformed stream') || String(err?.message).startsWith('stream error')) out.error = err.message;
    else out.error = `connection error: ${err?.cause?.code || err?.cause?.message || err?.message || err}`;
  } finally {
    clearTimeout(timer);
    out.toolCalls = calls.filter(Boolean);
    out.timings.totalMs = elapsed();
  }
  return out;
}
