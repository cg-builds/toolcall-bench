// StreamRewriter: the streaming half of the relay as a pure state machine, with no HTTP in it.
// It takes parsed upstream SSE chunks one at a time and returns the chunks to send to the client.
// Plain text passes straight through. When the text turns into a leaked "<function=NAME>..." call,
// the rewriter captures it and sends one proper OpenAI tool_calls chunk instead. Reasoning passes through unchanged.
import { randomBytes } from 'node:crypto';
import { parseCall, partialMarkerSuffix } from './parse.mjs';

// The SSE terminator. It sits in the output arrays next to the chunk objects; the caller writes it as "data: [DONE]".
export const DONE = '[DONE]';

const MARKER = '<function=';

// Fields different servers use for thinking text (Ollama sends "reasoning"). The same list as bench/client.mjs.
const REASONING_FIELDS = ['reasoning', 'reasoning_content', 'thinking'];

function hasReasoning(delta) {
  return REASONING_FIELDS.some((field) => typeof delta?.[field] === 'string' && delta[field]);
}

// After a repaired call the model often keeps writing (a closing tag, an explanation of the call).
// That text is dropped, and past this many characters the stream is ended so the GPU is freed.
const MAX_SUPPRESSED_CHARS = 4000;

export class StreamRewriter {
  constructor({ toolsByName, model }) {
    this.toolsByName = toolsByName;
    this.model = model;
    // Tail of the text that could be the start of a marker, kept back until the next chunk decides.
    this.held = '';
    // Text from "<function=" on, while the call is still being written.
    this.captured = '';
    // 'text' passes content through, 'capturing' collects a leaked call, 'emitted' drops what follows it.
    this.mode = 'text';
    this.sawNative = false;
    this.finished = false;
    // The last upstream chunk, whose id, created and model the relay's own chunks copy.
    this.lastChunk = null;
    this.suppressedChars = 0;
    // Set when the suppression limit ended the stream, so the caller knows to close the upstream.
    this.stoppedEarly = false;
    // The repaired call ({ name, args }) once one was sent, for the caller's log and stats.
    this.repairedCall = null;
    // Native tool_calls chunks seen, for the caller's stats.
    this.nativeChunks = 0;
  }

  // One parsed upstream chunk in, the chunks to send out.
  onChunk(chunk) {
    if (this.finished) return [];
    const out = [];
    this.lastChunk = chunk;
    const choice = chunk.choices?.[0];
    // A chunk without choices is the usage report that closes the stream.
    if (!choice) {
      if (chunk.usage) out.push(...this.end(chunk.usage));
      return out;
    }
    const delta = choice.delta;
    if (delta?.tool_calls) {
      this.sawNative = true;
      this.nativeChunks++;
      out.push(chunk);
    } else {
      const hasContent = typeof delta?.content === 'string' && delta.content;
      if (hasReasoning(delta)) out.push(this.reasoningOnly(chunk, hasContent));
      if (hasContent) this.onContent(delta.content, out);
    }
    // A finish_reason alone is not the end: a usage chunk or [DONE] may still follow.
    if (choice.finish_reason && chunk.usage) out.push(...this.end(chunk.usage));
    return out;
  }

  // Thinking text goes out at once and is never searched for a leaked call: holding it back is what made
  // the first token late for thinking models, and it is not part of the answer. A chunk that also carries
  // answer text is sent without it, because that text still has to go through the repair.
  reasoningOnly(chunk, hasContent) {
    if (!hasContent) return chunk;
    const delta = { ...chunk.choices[0].delta };
    delete delta.content;
    return { ...chunk, choices: [{ ...chunk.choices[0], delta }] };
  }

  // The upstream is done ([DONE], usage, end of body or an error). Flushes what is left exactly once.
  end(usage) {
    if (this.finished) return [];
    this.finished = true;
    const out = [];
    if (this.mode === 'capturing') this.tryEmitCall(true, out);
    if (this.mode !== 'emitted' && this.held) this.emitText(this.held, out);
    const reason = this.mode === 'emitted' || this.sawNative ? 'tool_calls' : 'stop';
    out.push(this.makeChunk({}, reason));
    if (usage) out.push({ ...this.makeChunk({}), choices: [], usage });
    out.push(DONE);
    return out;
  }

  onContent(text, out) {
    if (this.mode === 'emitted') {
      this.suppressedChars += text.length;
      if (this.suppressedChars > MAX_SUPPRESSED_CHARS) {
        this.stoppedEarly = true;
        out.push(...this.end());
      }
      return;
    }
    if (this.mode === 'capturing') {
      this.captured += text;
      this.tryEmitCall(false, out);
      return;
    }
    const pending = this.held + text;
    this.held = '';
    const idx = pending.indexOf(MARKER);
    if (idx >= 0) {
      // The model sometimes writes the <tool_call> opener right before the marker; it must not reach the client.
      this.emitText(pending.slice(0, idx).replace(/<tool_call>\s*$/, ''), out);
      this.mode = 'capturing';
      this.captured = pending.slice(idx);
      this.tryEmitCall(false, out);
      return;
    }
    // Hold back only a tail that could still grow into a marker, so plain text is never delayed by more.
    const keep = partialMarkerSuffix(pending);
    this.emitText(pending.slice(0, pending.length - keep), out);
    this.held = pending.slice(pending.length - keep);
  }

  // Sends the captured call once it is complete. On the final try a partial call is parsed as is,
  // and text that does not parse as a known tool goes out as plain text instead.
  tryEmitCall(final, out) {
    if (!this.captured) return;
    if (!final && !this.captured.includes('</function>')) return;
    const call = parseCall(this.captured, this.toolsByName);
    if (!call) {
      if (final) {
        this.emitText(this.captured, out);
        this.captured = '';
        this.mode = 'text';
      }
      return;
    }
    const toolCall = { index: 0, id: 'call_' + randomBytes(4).toString('hex'), type: 'function',
      function: { name: call.name, arguments: JSON.stringify(call.args) } };
    out.push(this.makeChunk({ tool_calls: [toolCall] }));
    this.mode = 'emitted';
    this.repairedCall = call;
  }

  emitText(text, out) {
    if (text) out.push(this.makeChunk({ content: text }));
  }

  // The relay's own chunks look like the upstream's, so clients see one consistent stream.
  makeChunk(delta, finishReason = null) {
    const last = this.lastChunk;
    return {
      id: last?.id || 'chatcmpl-proxy',
      object: 'chat.completion.chunk',
      created: last?.created || Math.floor(Date.now() / 1000),
      model: last?.model || this.model,
      system_fingerprint: last?.system_fingerprint || 'fp_ollama',
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    };
  }
}
