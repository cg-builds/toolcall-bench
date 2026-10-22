// Step 1 of M8: read the metadata header of a GGUF file, read only, and report what Route B and
// Route A depend on: whether tokenizer.chat_template exists, and whether mistral's tool-call
// markers are single control tokens. Reads key/value metadata only, never tensor data. No Ollama call.
// Usage: node results/m8-routing/read-gguf.mjs <gguf blob> [--save-template <file>]
import { closeSync, existsSync, fstatSync, openSync, readSync, writeFileSync } from 'node:fs';

const [file, flag, templateOut] = process.argv.slice(2);
if (!file) throw new Error('usage: read-gguf.mjs <gguf blob> [--save-template <file>]');
if (flag !== undefined && (flag !== '--save-template' || !templateOut)) throw new Error('only --save-template <file> is supported');
if (templateOut && existsSync(templateOut)) throw new Error(`${templateOut} already exists`);

const MARKERS = ['[TOOL_CALLS]', '[ARGS]', '[CALL_ID]', '[AVAILABLE_TOOLS]', '[/AVAILABLE_TOOLS]', '[INST]', '[/INST]', '</s>'];
const TOKEN_TYPES = { 1: 'normal', 2: 'unknown', 3: 'control', 4: 'user_defined', 5: 'unused', 6: 'byte' };

// Sequential reader that pulls the file in 4 MiB chunks, so only the header is ever read.
const fd = openSync(file, 'r');
const size = fstatSync(fd).size;
let buf = Buffer.alloc(0), base = 0, pos = 0;
const need = (n) => {
  if (pos + n <= base + buf.length) return;
  if (pos + n > size) throw new Error(`header runs past end of file at byte ${pos}`);
  const keep = buf.subarray(pos - base);
  const more = Buffer.alloc(Math.max(n - keep.length, 4 << 20));
  const got = readSync(fd, more, 0, more.length, base + buf.length);
  buf = Buffer.concat([keep, more.subarray(0, got)]);
  base = pos;
};
const take = (n) => { need(n); const b = buf.subarray(pos - base, pos - base + n); pos += n; return b; };
const u32 = () => take(4).readUInt32LE(0);
const u64 = () => { const v = take(8).readBigUInt64LE(0); if (v > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`length ${v} too large at byte ${pos - 8}`); return Number(v); };
const str = () => take(u64()).toString('utf8');
const SCALAR = {
  0: () => take(1).readUInt8(0), 1: () => take(1).readInt8(0), 2: () => take(2).readUInt16LE(0), 3: () => take(2).readInt16LE(0),
  4: u32, 5: () => take(4).readInt32LE(0), 6: () => take(4).readFloatLE(0), 7: () => take(1).readUInt8(0) !== 0,
  8: str, 10: () => take(8).readBigUInt64LE(0), 11: () => take(8).readBigInt64LE(0), 12: () => take(8).readDoubleLE(0),
};
const value = (type) => {
  if (type === 9) {
    const itemType = u32(), count = u64();
    if (!SCALAR[itemType]) throw new Error(`unsupported array item type ${itemType} at byte ${pos}`);
    return Array.from({ length: count }, SCALAR[itemType]);
  }
  if (!SCALAR[type]) throw new Error(`unknown value type ${type} at byte ${pos}`);
  return SCALAR[type]();
};

try {
  if (take(4).toString('latin1') !== 'GGUF') throw new Error('not a GGUF file (bad magic)');
  const version = u32(), tensorCount = u64(), kvCount = u64();
  const kv = new Map();
  for (let i = 0; i < kvCount; i++) { const key = str(); kv.set(key, value(u32())); }

  const tokens = kv.get('tokenizer.ggml.tokens') || [];
  const types = kv.get('tokenizer.ggml.token_type') || [];
  const template = kv.get('tokenizer.chat_template');
  const report = {
    file, version, tensorCount, kvCount, headerBytes: pos,
    architecture: kv.get('general.architecture') ?? null,
    tokenizerModel: kv.get('tokenizer.ggml.model') ?? null,
    vocabSize: tokens.length,
    chatTemplate: typeof template === 'string' ? { present: true, chars: template.length } : { present: false },
    chatTemplateKeys: [...kv.keys()].filter((k) => k.startsWith('tokenizer.chat_template')),
    markers: Object.fromEntries(MARKERS.map((m) => {
      const ids = tokens.flatMap((t, id) => (t === m ? [id] : []));
      return [m, ids.map((id) => ({ id, type: TOKEN_TYPES[types[id]] ?? types[id] ?? null }))];
    })),
  };
  console.log(JSON.stringify(report, (_, v) => (typeof v === 'bigint' ? v.toString() : v), 2));
  if (templateOut) {
    if (typeof template !== 'string') throw new Error('no tokenizer.chat_template to save');
    writeFileSync(templateOut, template);
    console.log(`saved ${template.length} chars to ${templateOut}`);
  }
} finally { closeSync(fd); }
