// Unit tests for bench/score.mjs and the task and tool files it scores against.
// Real outcomes come from the recorded qwen3-coder samples in test/fixtures/raw. Outcomes those
// samples never show (NO_CALL, BAD_ARGS, ERROR, other leak formats) use small hand-written
// responses below, marked "synthetic".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { score, detectLeak, OUTCOMES } from '../bench/score.mjs';
import { parseCall } from '../relay/parse.mjs';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const RAW = join(ROOT, 'test', 'fixtures', 'raw');
const readJson = (...p) => JSON.parse(readFileSync(join(ROOT, ...p), 'utf8').replace(/^\uFEFF/, ''));

const small = readJson('bench', 'tools', 'small.json');
const large = readJson('bench', 'tools', 'large.json');
const { tasks } = readJson('bench', 'tasks.json');
const taskById = Object.fromEntries(tasks.map((t) => [t.id, t]));
const smallByName = Object.fromEntries(small.map((t) => [t.function.name, t]));

// Joins a recorded SSE stream the way a client would: text deltas concatenated, tool-call
// deltas merged by index with their argument chunks joined.
function readSample(file) {
  let text = '';
  const calls = [];
  for (const line of readFileSync(join(RAW, file), 'utf8').split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (payload === '[DONE]') continue;
    const delta = JSON.parse(payload).choices?.[0]?.delta || {};
    if (typeof delta.content === 'string') text += delta.content;
    for (const tc of delta.tool_calls || []) {
      const c = (calls[tc.index ?? calls.length] ||= { id: tc.id, type: 'function', function: { name: '', arguments: '' } });
      if (tc.function?.name) c.function.name ||= tc.function.name;
      if (tc.function?.arguments) c.function.arguments += tc.function.arguments;
    }
  }
  return { text, toolCalls: calls.filter(Boolean) };
}

const samples = readFileSync(join(RAW, 'index.jsonl'), 'utf8').replace(/^\uFEFF/, '')
  .split(/\r?\n/).filter((l) => l.trim()).map((l) => JSON.parse(l));
const taskFor = (sample) => tasks.find((t) => t.user === sample.prompt);
const call = (name, args) => ({ type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } });

// ---- task and tool files

test('tool sets: 5 small tools, 25 large tools, the small ones repeated unchanged in large', () => {
  assert.equal(small.length, 5);
  assert.equal(large.length, 25);
  for (const t of large) {
    assert.equal(t.type, 'function');
    assert.match(t.function.name, /^[a-z_]+$/);
    assert.ok(t.function.description, `${t.function.name} needs a description`);
    assert.equal(t.function.parameters?.type, 'object', `${t.function.name} parameters must be an object schema`);
    for (const r of t.function.parameters.required || []) assert.ok(t.function.parameters.properties?.[r], `${t.function.name}: required ${r} is not a property`);
  }
  assert.equal(new Set(large.map((t) => t.function.name)).size, large.length, 'tool names must be unique');
  for (const t of small) assert.deepEqual(large.find((l) => l.function.name === t.function.name), t);
});

test('tasks: about 12, unique ids, accepted tools exist, checks are well formed', () => {
  const names = new Set(large.map((t) => t.function.name));
  assert.equal(tasks.length, 12);
  assert.equal(new Set(tasks.map((t) => t.id)).size, tasks.length);
  for (const t of tasks) {
    assert.ok(t.user, `${t.id} needs a user prompt`);
    assert.ok(t.accept.length, `${t.id} accepts no tool`);
    for (const a of t.accept) assert.ok(names.has(a), `${t.id}: unknown tool ${a}`);
    for (const c of t.checks) {
      assert.ok(t.accept.includes(c.tool), `${t.id}: check on a tool it does not accept`);
      assert.ok(large.find((l) => l.function.name === c.tool).function.parameters.properties[c.arg], `${t.id}: ${c.tool} has no ${c.arg}`);
      assert.equal(['equals', 'contains', 'endsWith', 'matches'].filter((k) => Object.hasOwn(c, k)).length, 1, `${t.id}: one condition per check`);
      if (c.matches) new RegExp(c.matches, c.flags || '');
    }
  }
  for (const s of samples) assert.ok(taskFor(s), `no task for recorded prompt "${s.prompt}"`);
});

// ---- recorded samples, scored as they arrived (direct to Ollama)

const directExpected = {
  '01': 'LEAKED', '02': 'PASS', '03': 'PASS', '04': 'LEAKED', '05': 'LEAKED', '06': 'LEAKED',
  '07': 'WRONG_TOOL', '08': 'LEAKED', '09': 'LEAKED', '10': 'LEAKED', '11': 'PASS', '12': 'LEAKED',
};

for (const s of samples) {
  const n = s.file.match(/-(\d+)-/)[1];
  test(`recorded ${s.file} scores ${directExpected[n]} direct`, () => {
    const r = score(readSample(s.file), taskFor(s), small);
    assert.equal(r.outcome, directExpected[n]);
    if (s.kind === 'leaked') assert.equal(r.leakFormat, 'qwen-xml');
    else assert.equal(r.callCount, 1);
  });
}

test('recorded 07 used list for "Open project.godot", which is the wrong tool', () => {
  const r = score(readSample('qwen3-coder-07-native.sse'), taskById['open-project-godot'], small);
  assert.equal(r.tool, 'list');
  assert.equal(r.reason, 'tool is not acceptable for this task');
});

// ---- recorded leaked samples after the relay's parser repairs them

const repairedExpected = { 'next-steps': 'PASS', 'find-gdscript': 'PASS', 'run-tests': 'WRONG_TOOL' };

for (const s of samples.filter((x) => x.kind === 'leaked')) {
  const task = taskFor(s);
  test(`recorded ${s.file} scores ${repairedExpected[task.id]} once repaired`, () => {
    const { text } = readSample(s.file);
    const fixed = parseCall(text.slice(text.indexOf('<function=')), smallByName);
    const r = score({ text: text.slice(0, text.indexOf('<function=')), toolCalls: [call(fixed.name, fixed.args)] }, task, small);
    assert.equal(r.outcome, repairedExpected[task.id]);
  });
}

// ---- synthetic responses for outcomes the recordings do not show

test('synthetic: ERROR when the client reports an error, whatever else came back', () => {
  const r = score({ error: 'timeout after 120 s', toolCalls: [call('glob', { pattern: '*.gd' })] }, taskById['find-gdscript'], small);
  assert.deepEqual([r.outcome, r.reason], ['ERROR', 'timeout after 120 s']);
});

test('synthetic: NO_CALL for plain text, including tool names mentioned in prose', () => {
  assert.equal(score({ text: 'You could use glob to find the .gd files.', toolCalls: [] }, taskById['find-gdscript'], small).outcome, 'NO_CALL');
  assert.equal(score({}, taskById['find-gdscript'], small).outcome, 'NO_CALL');
});

test('synthetic: reasoning text is never a leak', () => {
  const thought = 'I should call <function=glob> with pattern **/*.gd';
  assert.equal(score({ reasoning: thought, text: '', toolCalls: [] }, taskById['find-gdscript'], small).outcome, 'NO_CALL');
  assert.equal(score({ reasoning: thought, text: '', toolCalls: [call('glob', { pattern: '**/*.gd' })] }, taskById['find-gdscript'], small).outcome, 'PASS');
});

test('synthetic: a real call wins over leaked-looking text', () => {
  const r = score({ text: '<tool_call>', toolCalls: [call('glob', { pattern: '**/*.gd' })] }, taskById['find-gdscript'], small);
  assert.equal(r.outcome, 'PASS');
});

test('synthetic: WRONG_TOOL for a tool that was not offered', () => {
  const r = score({ toolCalls: [call('run_tests', {})] }, taskById['run-tests'], small);
  assert.deepEqual([r.outcome, r.reason], ['WRONG_TOOL', 'tool was not offered']);
  assert.equal(score({ toolCalls: [call('run_tests', {})] }, taskById['run-tests'], large).outcome, 'PASS');
});

test('synthetic: BAD_ARGS for invalid JSON, non-object args, missing required, wrong type, failed check', () => {
  const read = taskById['read-player-head'];
  const cases = [
    [call('read', '{"filePath": "scripts/player.gd", "limit": 20'), /not valid JSON/],
    [call('read', '["scripts/player.gd"]'), /must be a JSON object/],
    [call('read', { limit: 20 }), /\$\.filePath: required/],
    [call('read', { filePath: 'scripts/player.gd', limit: '20' }), /\$\.limit: expected integer, got string/],
    [call('read', { filePath: 'scripts/enemy.gd', limit: 20 }), /filePath: should end with/],
    [call('read', { filePath: 'scripts/player.gd' }), /limit: missing/],
    [call('read', { filePath: 'scripts/player.gd', limit: 50 }), /limit: expected 20/],
  ];
  for (const [c, reason] of cases) {
    const r = score({ toolCalls: [c] }, read, small);
    assert.equal(r.outcome, 'BAD_ARGS', c.function.arguments);
    assert.match(r.reason, reason);
  }
});

test('synthetic: PASS with Windows paths, parsed-object args, and checks for other tools skipped', () => {
  const read = taskById['read-player-head'];
  assert.equal(score({ toolCalls: [call('read', { filePath: 'C:\\game\\scripts\\player.gd', offset: 0, limit: 20 })] }, read, small).outcome, 'PASS');
  const obj = { type: 'function', function: { name: 'read', arguments: { filePath: 'scripts/player.gd', limit: 20 } } };
  assert.equal(score({ toolCalls: [obj] }, read, small).outcome, 'PASS');
  // find-definition has checks for grep and for find_symbol; a grep call only has to pass the grep one.
  assert.equal(score({ toolCalls: [call('grep', { pattern: 'func spawn_enemy' })] }, taskById['find-definition'], large).outcome, 'PASS');
  assert.equal(score({ toolCalls: [call('find_symbol', { name: 'spawn_enemy', kind: 'function' })] }, taskById['find-definition'], large).outcome, 'PASS');
  assert.equal(score({ toolCalls: [call('read', { filePath: 'Docs/README.md' })] }, taskById['read-readme'], small).outcome, 'PASS');
});

test('synthetic: only the first of several calls is scored, and the count is kept', () => {
  const r = score({ toolCalls: [call('glob', { pattern: '**/*.gd' }), call('bash', { command: 'rm -rf .' })] }, taskById['find-gdscript'], small);
  assert.deepEqual([r.outcome, r.callCount, r.tool], ['PASS', 2, 'glob']);
  const w = score({ toolCalls: [call('bash', { command: 'ls' }), call('glob', { pattern: '**/*.gd' })] }, taskById['find-gdscript'], small);
  assert.deepEqual([w.outcome, w.callCount], ['WRONG_TOOL', 2]);
});

test('synthetic: leak formats other than Qwen XML', () => {
  const names = small.map((t) => t.function.name);
  assert.equal(detectLeak('<tool_call>\n{"name": "glob"}\n</tool_call>', names), 'tool_call-tag');
  assert.equal(detectLeak('[TOOL_CALLS]glob{"pattern": "**/*.gd"}', names), 'mistral');
  assert.equal(detectLeak('<|channel|>commentary to=functions.glob <|constrain|>json', names), 'harmony');
  assert.equal(detectLeak('Sure: {"name": "glob", "arguments": {"pattern": "**/*.gd"}}', names), 'json');
  assert.equal(detectLeak('{"arguments": {"pattern": "**/*.gd"}, "name": "glob"}', names), 'json');
  assert.equal(detectLeak('{"name": "not_a_tool", "arguments": {}}', names), null);
  assert.equal(detectLeak('Use the glob tool with "**/*.gd".', names), null);
  const r = score({ text: '{"name": "glob", "parameters": {"pattern": "*.gd"}}', toolCalls: [] }, taskById['find-gdscript'], small);
  assert.deepEqual([r.outcome, r.leakFormat], ['LEAKED', 'json']);
});

test('OUTCOMES lists the six outcomes from the spec', () => {
  assert.deepEqual(OUTCOMES, ['PASS', 'WRONG_TOOL', 'BAD_ARGS', 'LEAKED', 'NO_CALL', 'ERROR']);
});
