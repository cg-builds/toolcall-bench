// Unit tests for relay/parse.mjs, using the recorded qwen3-coder samples in test/fixtures/raw.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coerce, parseCall, partialMarkerSuffix } from '../relay/parse.mjs';

const RAW = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures', 'raw');

// Minimal stand-ins for the small tool set; parseCall only needs names and property types.
const tool = (name, props) => ({ type: 'function', function: { name, parameters: { type: 'object', properties: props } } });
const toolsByName = Object.fromEntries([
  tool('glob', { pattern: { type: 'string' }, path: { type: 'string' } }),
  tool('read', { filePath: { type: 'string' }, offset: { type: 'number' }, limit: { type: 'number' } }),
  tool('grep', { pattern: { type: 'string' }, path: { type: 'string' } }),
  tool('list', { path: { type: 'string' } }),
  tool('bash', { command: { type: 'string' }, timeout: { type: 'number' } }),
].map((t) => [t.function.name, t]));

// What each leaked sample really asked for, checked by hand against the recorded text.
const expected = {
  'qwen3-coder-01-leaked.sse': { name: 'list', args: { path: '.' } },
  'qwen3-coder-04-leaked.sse': { name: 'list', args: { path: '.' } },
  'qwen3-coder-05-leaked.sse': { name: 'list', args: { path: '.' } },
  'qwen3-coder-06-leaked.sse': { name: 'glob', args: { pattern: '**/*.gd' } },
  'qwen3-coder-08-leaked.sse': { name: 'list', args: { path: '.' } },
  'qwen3-coder-09-leaked.sse': { name: 'list', args: { path: '.' } },
  'qwen3-coder-10-leaked.sse': { name: 'glob', args: { pattern: '**/*.gd' } },
  'qwen3-coder-12-leaked.sse': { name: 'list', args: { path: '.' } },
};

// Joins a recorded SSE stream into its full text content and native tool-call deltas.
function readSample(file) {
  let text = '';
  const toolCalls = [];
  for (const line of readFileSync(join(RAW, file), 'utf8').split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (payload === '[DONE]') continue;
    const delta = JSON.parse(payload).choices?.[0]?.delta || {};
    if (typeof delta.content === 'string') text += delta.content;
    if (delta.tool_calls) toolCalls.push(...delta.tool_calls);
  }
  return { text, toolCalls };
}

const samples = readFileSync(join(RAW, 'index.jsonl'), 'utf8').replace(/^﻿/, '')
  .split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));

test('fixtures: 12 samples, 8 leaked and 4 native', () => {
  assert.equal(samples.length, 12);
  assert.equal(samples.filter((s) => s.kind === 'leaked').length, 8);
  assert.equal(samples.filter((s) => s.kind === 'native').length, 4);
  assert.deepEqual(Object.keys(expected).sort(), samples.filter((s) => s.kind === 'leaked').map((s) => s.file).sort());
});

for (const s of samples.filter((x) => x.kind === 'leaked')) {
  test(`leaked ${s.file} parses into the right call`, () => {
    const { text, toolCalls } = readSample(s.file);
    assert.equal(toolCalls.length, 0, 'leaked sample should have no native tool calls');
    const idx = text.indexOf('<function=');
    assert.ok(idx >= 0, 'leaked sample should contain <function=');
    assert.deepEqual(parseCall(text.slice(idx), toolsByName), expected[s.file]);
  });
}

for (const s of samples.filter((x) => x.kind === 'native')) {
  test(`native ${s.file} is left alone`, () => {
    const { text, toolCalls } = readSample(s.file);
    assert.ok(toolCalls.length >= 1, 'native sample should have a tool call');
    assert.ok(!text.includes('<function='), 'native text should not contain a leaked call');
    assert.equal(parseCall(text, toolsByName), null);
    assert.equal(partialMarkerSuffix(text), 0);
  });
}

test('parseCall ignores unknown tools and handles a call cut off before </function>', () => {
  assert.equal(parseCall('<function=nope>\n<parameter=x>\n1\n</parameter>\n</function>', toolsByName), null);
  assert.deepEqual(parseCall('<function=read>\n<parameter=filePath>\na.txt\n</parameter>\n', toolsByName),
    { name: 'read', args: { filePath: 'a.txt' } });
});

test('coerce follows the schema type', () => {
  assert.equal(coerce('\n42\n', { type: 'string' }), '42');
  assert.equal(coerce('\n42\n', { type: 'number' }), 42);
  assert.equal(coerce('\nTrue\n', { type: 'boolean' }), true);
  assert.equal(coerce('\nNone\n', { type: 'number' }), null);
  assert.deepEqual(coerce('\n{"a":1}\n', undefined), { a: 1 });
  assert.equal(coerce('\nhello\n', undefined), 'hello');
  assert.equal(coerce('\nnot json\n', { type: 'array' }), 'not json');
});

test('partialMarkerSuffix holds back a possible marker start', () => {
  assert.equal(partialMarkerSuffix('text <func'), 5);
  assert.equal(partialMarkerSuffix('text <tool_c'), 7);
  assert.equal(partialMarkerSuffix('plain text'), 0);
});
