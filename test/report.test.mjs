// Unit tests for bench/report.mjs. Inputs are small hand-written JSONL files in temp folders;
// nothing here reads or writes results/.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadResults, summarize, renderCsv, renderSvg, renderMarkdown, renderHtml, writeReport, csvField, median } from '../bench/report.mjs';

const temps = [];
const tempDir = () => { const d = mkdtempSync(join(tmpdir(), 'report-test-')); temps.push(d); return d; };
after(() => { for (const d of temps) rmSync(d, { recursive: true, force: true }); });

let clock = 0;
const run = (over) => ({
  kind: 'run', at: new Date(Date.UTC(2026, 9, 19, 0, 0, clock++)).toISOString(),
  model: 'qwen3-coder:30b', condition: 'direct', toolset: 'small', temperature: 0.1, task: 't1', run: 0,
  outcome: 'PASS', relayRepaired: false, timings: { firstTokenMs: 100, totalMs: 200 },
  ollamaVersion: '0.40.6', modelDigest: 'a'.repeat(64), numCtx: 16384, kvCacheType: 'unknown', ...over,
});
const jsonl = (rows) => rows.map((r) => (typeof r === 'string' ? r : JSON.stringify(r))).join('\n') + '\n';
const folder = (files) => {
  const d = tempDir();
  for (const [name, rows] of Object.entries(files)) writeFileSync(join(d, name), jsonl(rows));
  return d;
};

// Minimal XML well-formedness check: balanced tags, quoted attributes, escaped text.
function parseXml(src) {
  const body = src.replace(/^<\?xml[^>]*\?>/, '').trim();
  const stack = [];
  const counts = {};
  const re = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+="[^"<]*")*)\s*(\/?)>|([^<]+)|(<)/gy;
  let m, root = null, pos = 0;
  while ((m = re.exec(body))) {
    pos = re.lastIndex;
    if (m[6]) throw new Error(`stray "<" at ${m.index}`);
    if (m[5] !== undefined) {
      if (/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;)/.test(m[5])) throw new Error('unescaped "&"');
      if (!stack.length && m[5].trim()) throw new Error('text outside the root element');
      continue;
    }
    const [, close, name, attrs, self] = m;
    if (close) { if (stack.pop() !== name) throw new Error(`mismatched </${name}>`); continue; }
    if (!stack.length && root) throw new Error('more than one root element');
    root ||= name;
    counts[name] = (counts[name] || 0) + 1;
    if (/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;)/.test(attrs)) throw new Error('unescaped "&" in attribute');
    if (!self) stack.push(name);
  }
  if (pos !== body.length) throw new Error(`could not parse at ${pos}`);
  if (stack.length) throw new Error(`unclosed <${stack.at(-1)}>`);
  return { root, counts };
}

test('pass rate per model and condition, and the difference in points', () => {
  const d = folder({
    'a.jsonl': [
      run({ run: 0 }), run({ run: 1, outcome: 'LEAKED', leakFormat: 'function_tag' }), run({ run: 2, outcome: 'NO_CALL' }), run({ run: 3 }),
      run({ condition: 'relay', run: 0, relayRepaired: true }), run({ condition: 'relay', run: 1, relayRepaired: true }),
      run({ condition: 'relay', run: 2, relayRepaired: true, outcome: 'BAD_ARGS' }), run({ condition: 'relay', run: 3 }),
    ],
  });
  const s = summarize(loadResults(d));
  const m = s.byModel[0];
  assert.equal(m.cond.direct.n, 4);
  assert.equal(m.cond.direct.passRate, 50);
  assert.equal(m.cond.relay.passRate, 75);
  assert.deepEqual(m.repairs, { relayRuns: 4, repaired: 3, repairedPassed: 2, unknown: 0 });
  assert.equal(m.leaks.direct.get('function_tag'), 1);
  const md = renderMarkdown(s);
  assert.match(md, /\| qwen3-coder:30b \| 50\.0% \(n=4\) \| 75\.0% \(n=4\) \| \+25\.0 pp \|/);
  assert.match(md, /LEAKED/);
  assert.doesNotMatch(md, /—/, 'no em dashes in the report');
});

test('models follow the SPEC order, then others alphabetically', () => {
  const d = folder({
    'x.jsonl': [run({ model: 'zeta:1b' }), run({ model: 'gpt-oss:20b' }), run({ model: 'alpha:7b' }), run({ model: 'qwen3-coder:30b' })],
  });
  assert.deepEqual(summarize(loadResults(d)).models, ['qwen3-coder:30b', 'gpt-oss:20b', 'alpha:7b', 'zeta:1b']);
});

test('duplicates use the last copy and are counted; unreadable lines are skipped and counted', () => {
  const d = folder({
    'a.jsonl': [run({ run: 0, outcome: 'NO_CALL' }), '{not json', run({ run: 0, outcome: 'PASS' }), '42', run({ run: 1 })],
    'b.jsonl': [run({ run: 1, outcome: 'ERROR' }), JSON.stringify({ kind: 'run', outcome: 'PASS' }), '{"kind":"note"}'],
  });
  const before = readFileSync(join(d, 'a.jsonl'), 'utf8');
  const data = loadResults(d);
  assert.equal(data.runs.length, 2);
  assert.equal(data.duplicates, 2);
  assert.equal(data.unreadable, 3); // bad JSON, a bare number, a run line without model or condition
  const s = summarize(data);
  assert.deepEqual(s.byModel[0].cond.direct.counts, { PASS: 1, WRONG_TOOL: 0, BAD_ARGS: 0, LEAKED: 0, NO_CALL: 0, ERROR: 1 });
  assert.match(renderMarkdown(s), /Skipped 3 unreadable line\(s\) and 2 duplicate run line\(s\)/);
  assert.equal(readFileSync(join(d, 'a.jsonl'), 'utf8'), before, 'input files are never changed');
});

test('variation uses the line with the highest runs per key', () => {
  const v = (over) => ({ kind: 'variation', model: 'qwen3-coder:30b', condition: 'direct', toolset: 'small', temperature: 0.1, task: 't1', ...over });
  const d = folder({
    'a.jsonl': [
      run({}),
      v({ runs: 5, varied: true }), v({ runs: 1, varied: null }),
      v({ task: 't2', runs: 1, varied: null }), v({ task: 't2', runs: 3, varied: false }),
      v({ task: 't3', runs: 1, varied: null }),
    ],
  });
  const data = loadResults(d);
  assert.equal(data.variations.length, 3);
  assert.deepEqual(summarize(data).byModel[0].variation, { true: 1, false: 1, null: 1 });
});

test('latency medians leave out each model\'s first run', () => {
  const d = folder({
    'a.jsonl': [
      run({ run: 1, timings: { firstTokenMs: 10, totalMs: 20 } }),
      run({ run: 0, at: '2026-01-01T00:00:00.000Z', timings: { firstTokenMs: 9000, totalMs: 9999 } }),
      run({ run: 2, timings: { firstTokenMs: 30, totalMs: 40 } }),
    ],
  });
  const lat = summarize(loadResults(d)).byModel[0].latency.direct;
  assert.deepEqual(lat, { firstTokenMs: 20, totalMs: 30, n: 2 });
  assert.equal(median([3, null, 1, 2]), 2);
  assert.equal(median([]), null);
});

test('reproducibility flags more than one value and a numCtx other than 16384', () => {
  const d = folder({
    'a.jsonl': [run({ run: 0 }), run({ run: 1, ollamaVersion: '0.41.0' }), run({ model: 'gpt-oss:20b', numCtx: 4096 })],
  });
  const [qwen, gpt] = summarize(loadResults(d)).byModel;
  assert.deepEqual(qwen.flags, ['more than one ollamaVersion']);
  assert.deepEqual(gpt.flags, ['numCtx is not 16384']);
});

test('an empty or missing folder gives a clear message and writes nothing', () => {
  const empty = tempDir();
  const out = join(tempDir(), 'out');
  const r1 = writeReport({ in: empty, out });
  assert.equal(r1.ok, false);
  assert.match(r1.message, /No \.jsonl files/);
  const r2 = writeReport({ in: join(empty, 'nope'), out });
  assert.equal(r2.ok, false);
  assert.match(r2.message, /does not exist/);
  assert.equal(existsSync(out), false);
});

test('CSV has a header, one row per combination, and quotes where needed', () => {
  assert.equal(csvField('plain'), 'plain');
  assert.equal(csvField('a,b'), '"a,b"');
  assert.equal(csvField('say "hi"'), '"say ""hi"""');
  assert.equal(csvField('two\nlines'), '"two\nlines"');
  assert.equal(csvField(null), '');
  const d = folder({
    'a.jsonl': [run({ model: 'odd,"name"', run: 0 }), run({ model: 'odd,"name"', run: 1, outcome: 'WRONG_TOOL' }), run({ model: 'odd,"name"', temperature: 0.7 })],
  });
  const lines = renderCsv(summarize(loadResults(d))).trim().split('\n');
  assert.equal(lines[0], 'model,condition,toolset,temperature,n,PASS,WRONG_TOOL,BAD_ARGS,LEAKED,NO_CALL,ERROR,pass_rate,repaired,median_first_token_ms,median_total_ms');
  assert.equal(lines.length, 3);
  assert.equal(lines[1], '"odd,""name""",direct,small,0.1,2,1,1,0,0,0,0,0.5000,0,100,200');
  assert.equal(lines[2], '"odd,""name""",direct,small,0.7,1,1,0,0,0,0,0,1.0000,0,100,200');
});

test('SVG parses as XML and has one bar per model and condition', () => {
  const d = folder({
    'a.jsonl': [
      run({}), run({ condition: 'relay' }),
      run({ model: 'gpt-oss:20b', outcome: 'NO_CALL' }), run({ model: 'gpt-oss:20b', condition: 'relay' }),
      run({ model: 'a<b>&c' }), // only direct: one bar, and a name that needs escaping
    ],
  });
  const svg = renderSvg(summarize(loadResults(d)));
  assert.throws(() => parseXml('<svg><g></svg>'), /mismatched/, 'the checker rejects broken XML');
  assert.throws(() => parseXml('<svg><text>a & b</text></svg>'), /unescaped/);
  const { root } = parseXml(svg);
  assert.equal(root, 'svg');
  const bars = [...svg.matchAll(/<path class="bar" data-model="([^"]*)" data-condition="([^"]*)"/g)].map((m) => `${m[1]}|${m[2]}`);
  assert.deepEqual(bars.sort(), ['a&lt;b&gt;&amp;c|direct', 'gpt-oss:20b|direct', 'gpt-oss:20b|relay', 'qwen3-coder:30b|direct', 'qwen3-coder:30b|relay']);
  assert.match(svg, /<rect x="0" y="0" width="\d+" height="\d+" fill="#fcfcfb"\/>/, 'has a background rect');
  assert.match(svg, />100%</);
  assert.match(svg, />0\.0%</, 'value label on a zero bar');
  for (const f of svg.matchAll(/font-family="([^"]*)"/g)) assert.equal(f[1], 'sans-serif');
});

test('writeReport writes the four files into --out', () => {
  const d = folder({ 'a.jsonl': [run({}), run({ condition: 'relay' })] });
  const out = join(tempDir(), 'nested', 'out');
  const r = writeReport({ in: d, out });
  assert.equal(r.ok, true);
  assert.deepEqual(readdirSync(out).sort(), ['chart.svg', 'report.html', 'summary.csv', 'summary.md']);
  assert.deepEqual(readdirSync(d), ['a.jsonl'], 'nothing written into the input folder');
  const html = readFileSync(join(out, 'report.html'), 'utf8');
  assert.ok(!html.includes(tmpdir()), 'the page does not carry the machine path of the input folder');
});

test('report.html: escaped names, one bar per model and condition, no scripts or network', () => {
  const d = folder({
    'a.jsonl': [
      run({}), run({ run: 1, outcome: 'LEAKED' }), run({ run: 2, outcome: 'LEAKED' }),
      run({ condition: 'relay' }), run({ condition: 'relay', run: 1, relayRepaired: true }), run({ condition: 'relay', run: 2, outcome: 'WRONG_TOOL' }),
      run({ model: 'a<b>&c' }), // only direct: one bar, and a name that needs escaping
    ],
  });
  const s = summarize(loadResults(d));
  const html = renderHtml(s, 'raw');
  assert.equal(renderHtml(s, 'raw'), html, 'same input, same bytes');
  assert.match(html, /^<!DOCTYPE html>/);
  assert.ok(!html.includes('a<b>&c'), 'model names are escaped');
  assert.ok(html.includes('a&lt;b&gt;&amp;c'));
  assert.ok(!/<script|https?:\/\/|@import|<link/i.test(html), 'self-contained');
  const bars = [...html.matchAll(/<rect class="bar" data-model="([^"]*)" data-condition="([^"]*)"/g)].map((m) => `${m[1]}|${m[2]}`);
  assert.deepEqual(bars.sort(), ['a&lt;b&gt;&amp;c|direct', 'qwen3-coder:30b|direct', 'qwen3-coder:30b|relay']);
  for (const svg of html.match(/<svg[\s\S]*?<\/svg>/g)) assert.equal(parseXml(svg).root, 'svg');
  // Stat cards: direct 1 of 3 passed, relay 2 of 3; 2 leaked of 4 direct runs; 1 repair of 3 relay runs.
  assert.match(html, /<dt>Biggest relay gain<\/dt><dd>66\.7%<\/dd>/);
  assert.match(html, /&#9650; 33\.3 pp/);
  assert.match(html, /<dt>Leaked as text, direct<\/dt><dd>2 <span class="of">of 4<\/span>/);
  assert.match(html, /<dt>Relay repairs<\/dt><dd>1 <span class="of">of 3<\/span>/);
  assert.equal((html.match(/<tbody>[\s\S]*<\/tbody>/)[0].match(/<tr>/g) || []).length, 3, 'one table row per model and condition');
  assert.match(html, /data-outcome="LEAKED"/);
});

test('report.html with no relay runs says there is no gain', () => {
  const d = folder({ 'a.jsonl': [run({}), run({ run: 1, outcome: 'NO_CALL' })] });
  const html = renderHtml(summarize(loadResults(d)));
  assert.match(html, /<dt>Biggest relay gain<\/dt><dd>None<\/dd>/);
  assert.match(html, /<dt>Relay repairs<\/dt><dd>0 <span class="of">of 0<\/span>/);
});
