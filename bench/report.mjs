// Report builder (SPEC.md, milestone 4). Reads every *.jsonl file in the input folder and writes
// summary.md, summary.csv, chart.svg and report.html to the output folder. Input files are only ever read.
//
// Usage: node bench/report.mjs [--in results/raw] [--out results]
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { DEFAULTS as RUN_DEFAULTS } from './run.mjs';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
export const DEFAULTS = { in: join(ROOT, 'results', 'raw'), out: join(ROOT, 'results') };
export const OUTCOMES = ['PASS', 'WRONG_TOOL', 'BAD_ARGS', 'LEAKED', 'NO_CALL', 'ERROR'];
const CONDITIONS = ['direct', 'relay'];
const NUM_CTX = 16384; // SPEC.md: every run uses this context size

const runKey = (r) => JSON.stringify([r.model, r.condition, r.toolset, r.temperature, r.task, r.run]);
const comboKey = (r) => JSON.stringify([r.model, r.condition, r.toolset, r.temperature, r.task]);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isRun = (r) => typeof r.model === 'string' && typeof r.condition === 'string' && typeof r.outcome === 'string';

// Reads the input folder. Returns { runs, variations, files, unreadable, duplicates, problem }.
// problem is a readable message when there is nothing to report on (missing or empty folder).
// A line is unreadable when it is not a JSON object, or is a run line without model, condition or outcome.
export function loadResults(dir) {
  const data = { runs: [], variations: [], files: [], unreadable: 0, duplicates: 0, problem: null };
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    data.problem = `Input folder ${dir} does not exist. Run the benchmark first (npm run bench) or pass --in <folder>.`;
    return data;
  }
  data.files = readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort();
  const runs = new Map();
  const variations = new Map();
  for (const file of data.files) {
    for (const line of readFileSync(join(dir, file), 'utf8').replace(/^﻿/, '').split(/\r?\n/)) {
      if (!line.trim()) continue;
      let r;
      try { r = JSON.parse(line); } catch { data.unreadable++; continue; }
      if (!isObject(r)) { data.unreadable++; continue; }
      if (r.kind === 'run') {
        if (!isRun(r)) { data.unreadable++; continue; }
        const k = runKey(r);
        if (runs.has(k)) { data.duplicates++; runs.delete(k); }
        runs.set(k, r); // the last copy of a run wins
      } else if (r.kind === 'variation') {
        const k = comboKey(r);
        const prev = variations.get(k);
        if (!prev || !(Number(prev.runs) > Number(r.runs))) variations.set(k, r); // highest runs wins
      }
    }
  }
  data.runs = [...runs.values()];
  data.variations = [...variations.values()];
  if (!data.files.length) data.problem = `No .jsonl files in ${dir}. Run the benchmark first (npm run bench) or pass --in <folder>.`;
  else if (!data.runs.length) data.problem = `No run lines found in the ${data.files.length} file(s) in ${dir}.`;
  return data;
}

// --- small helpers ---------------------------------------------------------------------------

export function median(values) {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

const rate = (pass, n) => (n ? (100 * pass) / n : null);
const fmtPct = (p) => (p === null ? 'n/a' : `${p.toFixed(1)}%`);
const fmtMs = (ms) => (ms === null ? 'n/a' : `${Math.round(ms)} ms`);
const countBy = (items, fn) => items.reduce((m, x) => m.set(fn(x), (m.get(fn(x)) || 0) + 1), new Map());
const uniq = (items) => [...new Set(items)];

function orderModels(models) {
  const known = RUN_DEFAULTS.models.filter((m) => models.includes(m));
  return [...known, ...models.filter((m) => !known.includes(m)).sort()];
}
const orderConditions = (cs) => [...CONDITIONS.filter((c) => cs.includes(c)), ...cs.filter((c) => !CONDITIONS.includes(c)).sort()];
const orderToolsets = (ts) => [...['small', 'large'].filter((t) => ts.includes(t)), ...ts.filter((t) => t !== 'small' && t !== 'large').sort()];
const orderTemps = (ts) => [...ts].sort((a, b) => Number(a) - Number(b));

function stats(runs) {
  const counts = Object.fromEntries(OUTCOMES.map((o) => [o, 0]));
  for (const r of runs) counts[r.outcome] = (counts[r.outcome] || 0) + 1;
  return { n: runs.length, counts, passRate: rate(counts.PASS, runs.length) };
}

// The first run of each model by time is the model load; latency medians leave it out.
function withoutLoadRuns(runs) {
  const first = new Map();
  runs.forEach((r, i) => {
    const prev = first.get(r.model);
    const at = typeof r.at === 'string' ? r.at : null;
    if (!prev || (at !== null && (prev.at === null || at < prev.at))) first.set(r.model, { at, i });
  });
  const skip = new Set([...first.values()].map((f) => f.i));
  return runs.filter((_, i) => !skip.has(i));
}

// Groups everything the three outputs need. Pure: takes loadResults() output.
export function summarize(data) {
  const { runs } = data;
  const models = orderModels(uniq(runs.map((r) => r.model)));
  const conditions = orderConditions(uniq(runs.map((r) => r.condition)));
  const toolsets = orderToolsets(uniq(runs.map((r) => r.toolset)));
  const temps = orderTemps(uniq(runs.map((r) => r.temperature)));
  const latencyRuns = withoutLoadRuns(runs);
  const pick = (list, where) => list.filter((r) => Object.entries(where).every(([k, v]) => r[k] === v));
  const latency = (list) => ({
    firstTokenMs: median(list.map((r) => r.timings?.firstTokenMs)),
    totalMs: median(list.map((r) => r.timings?.totalMs)),
    n: list.length,
  });

  const byModel = models.map((model) => {
    const mine = pick(runs, { model });
    const cond = Object.fromEntries(conditions.map((condition) => [condition, stats(pick(mine, { condition }))]));
    const relay = pick(mine, { condition: 'relay' });
    const repairedRuns = relay.filter((r) => r.relayRepaired === true);
    const leaks = (condition) => countBy(pick(mine, { condition }).filter((r) => r.outcome === 'LEAKED'), (r) => r.leakFormat || 'unknown');
    const vars = data.variations.filter((v) => v.model === model);
    const values = (field) => uniq(mine.map((r) => r[field] ?? 'unknown'));
    const repro = { ollamaVersion: values('ollamaVersion'), modelDigest: values('modelDigest'), numCtx: values('numCtx'), kvCacheType: values('kvCacheType') };
    const flags = [];
    for (const [field, vals] of Object.entries(repro)) if (vals.length > 1) flags.push(`more than one ${field}`);
    if (repro.numCtx.some((v) => v !== NUM_CTX)) flags.push(`numCtx is not ${NUM_CTX}`);
    return {
      model,
      cond,
      byToolset: Object.fromEntries(conditions.map((c) => [c, Object.fromEntries(toolsets.map((t) => [t, stats(pick(mine, { condition: c, toolset: t }))]))])),
      byTemp: Object.fromEntries(conditions.map((c) => [c, Object.fromEntries(temps.map((t) => [t, stats(pick(mine, { condition: c, temperature: t }))]))])),
      repairs: {
        relayRuns: relay.length,
        repaired: repairedRuns.length,
        repairedPassed: repairedRuns.filter((r) => r.outcome === 'PASS').length,
        unknown: relay.filter((r) => r.relayRepaired !== true && r.relayRepaired !== false).length,
      },
      leaks: Object.fromEntries(conditions.map((c) => [c, leaks(c)])),
      variation: {
        true: vars.filter((v) => v.varied === true).length,
        false: vars.filter((v) => v.varied === false).length,
        null: vars.filter((v) => v.varied !== true && v.varied !== false).length,
      },
      repro,
      flags,
      latency: Object.fromEntries(conditions.map((c) => [c, latency(pick(latencyRuns, { model, condition: c }))])),
    };
  });

  const rows = [];
  for (const model of models) for (const condition of conditions) for (const toolset of toolsets) for (const temperature of temps) {
    const list = pick(runs, { model, condition, toolset, temperature });
    if (!list.length) continue;
    const lat = latency(pick(latencyRuns, { model, condition, toolset, temperature }));
    rows.push({
      model, condition, toolset, temperature, ...stats(list), repaired: list.filter((r) => r.relayRepaired === true).length,
      firstTokenMs: lat.firstTokenMs, totalMs: lat.totalMs,
    });
  }
  return { models, conditions, toolsets, temps, byModel, rows, files: data.files.length, runs: runs.length, unreadable: data.unreadable, duplicates: data.duplicates };
}

// --- summary.md ------------------------------------------------------------------------------

const mdCell = (v) => String(v).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
const table = (head, body) => [
  `| ${head.map(mdCell).join(' | ')} |`,
  `| ${head.map(() => '---').join(' | ')} |`,
  ...body.map((row) => `| ${row.map(mdCell).join(' | ')} |`),
].join('\n');
const withN = (s) => (s.n ? `${fmtPct(s.passRate)} (n=${s.n})` : 'n/a (n=0)');
const share = (k, n) => (n ? `${k} (${fmtPct((100 * k) / n)})` : '0');
const diffPp = (a, b) => (a === null || b === null ? 'n/a' : `${b - a >= 0 ? '+' : ''}${(b - a).toFixed(1)} pp`);
const formats = (m) => (m.size ? [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([f, c]) => `${f} ${c}`).join(', ') : 'none');

export function renderMarkdown(s) {
  const out = ['# Toolcall Bench: summary', ''];
  out.push(`${s.runs} run(s) from ${s.files} file(s). Pass rate is the share of runs scored PASS.`, '');

  out.push('## Headline: pass rate, direct vs relay', '');
  out.push(table(['Model', 'Direct', 'Relay', 'Difference'], s.byModel.map((m) => {
    const d = m.cond.direct || stats([]);
    const r = m.cond.relay || stats([]);
    return [m.model, withN(d), withN(r), diffPp(d.passRate, r.passRate)];
  })), '');

  out.push('## Outcomes', '');
  out.push(table(['Model', 'Condition', 'n', ...OUTCOMES], s.byModel.flatMap((m) => s.conditions
    .filter((c) => m.cond[c].n)
    .map((c) => [m.model, c, m.cond[c].n, ...OUTCOMES.map((o) => share(m.cond[c].counts[o], m.cond[c].n))]))), '');

  out.push('## Pass rate by tool set', '');
  out.push(table(['Model', 'Condition', ...s.toolsets], s.byModel.flatMap((m) => s.conditions
    .filter((c) => m.cond[c].n)
    .map((c) => [m.model, c, ...s.toolsets.map((t) => withN(m.byToolset[c][t]))]))), '');

  out.push('## Pass rate by temperature', '');
  out.push(table(['Model', 'Condition', ...s.temps.map((t) => `t=${t}`)], s.byModel.flatMap((m) => s.conditions
    .filter((c) => m.cond[c].n)
    .map((c) => [m.model, c, ...s.temps.map((t) => withN(m.byTemp[c][t]))]))), '');

  out.push('## Relay repairs', '');
  out.push(table(['Model', 'Relay runs', 'Repaired', 'Repaired and passed', 'Repair unknown'], s.byModel.map((m) =>
    [m.model, m.repairs.relayRuns, m.repairs.repaired, m.repairs.repairedPassed, m.repairs.unknown])), '');
  const tot = s.byModel.reduce((a, m) => ({ runs: a.runs + m.repairs.relayRuns, rep: a.rep + m.repairs.repaired, ok: a.ok + m.repairs.repairedPassed }), { runs: 0, rep: 0, ok: 0 });
  out.push(`In total the relay repaired ${tot.rep} of ${tot.runs} relay run(s); ${tot.ok} of those passed.`, '');

  out.push('## Leak formats', '');
  out.push(table(['Model', ...s.conditions], s.byModel.map((m) => [m.model, ...s.conditions.map((c) => formats(m.leaks[c]))])), '');

  out.push('## Variation between repeated runs', '');
  out.push('Combinations (model, condition, tool set, temperature, task) whose repeated runs gave different output. Null means only one run, so variation could not be measured.', '');
  out.push(table(['Model', 'Varied', 'Did not vary', 'Null'], s.byModel.map((m) => [m.model, m.variation.true, m.variation.false, m.variation.null])), '');

  out.push('## Reproducibility', '');
  const short = (d) => (typeof d === 'string' && /^[0-9a-f]{16,}$/i.test(d) ? d.slice(0, 12) : d);
  out.push(table(['Model', 'Ollama version', 'Model digest', 'numCtx', 'kvCacheType', 'Flags'], s.byModel.map((m) => [
    m.model, m.repro.ollamaVersion.join(', '), m.repro.modelDigest.map(short).join(', '),
    m.repro.numCtx.join(', '), m.repro.kvCacheType.join(', '), m.flags.length ? `FLAG: ${m.flags.join('; ')}` : 'ok',
  ])), '');

  out.push('## Latency', '');
  out.push("Medians per model and condition, leaving out each model's first run (the model load).", '');
  out.push(table(['Model', 'Condition', 'Runs used', 'Median first token', 'Median total'], s.byModel.flatMap((m) => s.conditions
    .filter((c) => m.cond[c].n)
    .map((c) => [m.model, c, m.latency[c].n, fmtMs(m.latency[c].firstTokenMs), fmtMs(m.latency[c].totalMs)]))), '');

  out.push('## Input notes', '');
  out.push(`Skipped ${s.unreadable} unreadable line(s) and ${s.duplicates} duplicate run line(s) (the last copy of a duplicated run is used). Input files were not changed.`, '');
  return out.join('\n');
}

// --- summary.csv -----------------------------------------------------------------------------

export function csvField(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function renderCsv(s) {
  const head = ['model', 'condition', 'toolset', 'temperature', 'n', ...OUTCOMES, 'pass_rate', 'repaired', 'median_first_token_ms', 'median_total_ms'];
  const lines = [head.join(',')];
  for (const r of s.rows) {
    lines.push([
      r.model, r.condition, r.toolset, r.temperature, r.n, ...OUTCOMES.map((o) => r.counts[o]),
      r.passRate === null ? '' : (r.passRate / 100).toFixed(4), r.repaired,
      r.firstTokenMs === null ? '' : Math.round(r.firstTokenMs), r.totalMs === null ? '' : Math.round(r.totalMs),
    ].map(csvField).join(','));
  }
  return lines.join('\n') + '\n';
}

// --- chart.svg -------------------------------------------------------------------------------

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// Fixed light surface so the chart reads the same in light and dark viewers.
const COLORS = { surface: '#fcfcfb', text: '#0b0b0b', muted: '#52514e', grid: '#e4e3df', axis: '#a8a7a1', direct: '#2a78d6', relay: '#eb6834' };

// Bar with 4px rounded top corners, square at the baseline.
function barPath(x, y, w, h) {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}

export function renderSvg(s) {
  const conds = s.conditions.length ? s.conditions : CONDITIONS;
  const barW = 44, gap = 2, groupPad = 56;
  const groupW = conds.length * barW + (conds.length - 1) * gap;
  const left = 64, right = 24, top = 92, plotH = 280, bottom = 56;
  const width = Math.max(560, left + right + s.models.length * (groupW + groupPad));
  const height = top + plotH + bottom;
  const plotW = width - left - right;
  const y = (pct) => top + plotH - (pct / 100) * plotH;
  const font = 'font-family="sans-serif"';
  const color = (c) => COLORS[c] || COLORS.muted;
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="chart-title">`,
    `<rect x="0" y="0" width="${width}" height="${height}" fill="${COLORS.surface}"/>`,
    `<text id="chart-title" x="${left}" y="32" ${font} font-size="18" font-weight="bold" fill="${COLORS.text}">Tool-call pass rate by model, direct vs relay</text>`,
    `<text x="${left}" y="54" ${font} font-size="12" fill="${COLORS.muted}">Share of runs scored PASS. ${s.runs} run(s) in total.</text>`,
  ];
  // Legend
  let lx = left;
  for (const c of conds) {
    parts.push(`<rect x="${lx}" y="66" width="12" height="12" rx="2" fill="${color(c)}"/>`);
    parts.push(`<text x="${lx + 18}" y="76" ${font} font-size="12" fill="${COLORS.text}">${xml(c)}</text>`);
    lx += 18 + c.length * 8 + 24;
  }
  // Gridlines and axis labels
  for (let p = 0; p <= 100; p += 20) {
    parts.push(`<line x1="${left}" x2="${left + plotW}" y1="${y(p)}" y2="${y(p)}" stroke="${p ? COLORS.grid : COLORS.axis}" stroke-width="1"/>`);
    parts.push(`<text x="${left - 8}" y="${y(p) + 4}" ${font} font-size="11" text-anchor="end" fill="${COLORS.muted}">${p}%</text>`);
  }
  // Bars
  const step = s.models.length ? plotW / s.models.length : plotW;
  s.byModel.forEach((m, i) => {
    const gx = left + i * step + (step - groupW) / 2;
    conds.forEach((c, j) => {
      const st = m.cond[c];
      if (!st || !st.n) return;
      const x = gx + j * (barW + gap);
      const h = (st.passRate / 100) * plotH;
      const label = `${m.model}, ${c}: ${fmtPct(st.passRate)} (n=${st.n})`;
      parts.push(`<path class="bar" data-model="${xml(m.model)}" data-condition="${xml(c)}" d="${barPath(x, y(st.passRate), barW, h)}" fill="${color(c)}"><title>${xml(label)}</title></path>`);
      parts.push(`<text x="${x + barW / 2}" y="${y(st.passRate) - 6}" ${font} font-size="11" text-anchor="middle" fill="${COLORS.text}">${fmtPct(st.passRate)}</text>`);
    });
    parts.push(`<text x="${gx + groupW / 2}" y="${top + plotH + 22}" ${font} font-size="12" text-anchor="middle" fill="${COLORS.text}">${xml(m.model)}</text>`);
  });
  parts.push('</svg>');
  return parts.join('\n') + '\n';
}

// --- report.html -----------------------------------------------------------------------------
// One self-contained page: inline CSS, inline SVG, no scripts, no network. Light only, like the chart.
// Ink chrome; the relay bars take the one chart hue, direct bars are grey, and LEAKED is the only red.

const LABELS = { PASS: 'Pass', WRONG_TOOL: 'Wrong tool', BAD_ARGS: 'Bad args', LEAKED: 'Leaked', NO_CALL: 'No call', ERROR: 'Error' };
const SEGMENT = { PASS: '#141414', ERROR: '#4d4d4d', WRONG_TOOL: '#8a8a8a', BAD_ARGS: '#b8b8b8', NO_CALL: '#dcdcdc', LEAKED: '#c4242a' };
const CONDITION_FILL = { direct: '#8a8a8a', relay: '#1d5fbf' };
const fmtPp = (d) => `${d.toFixed(1)} pp`;

// Shared layout for both bar charts: per model a name row, then one bar row per condition.
function barLayout(s, valueW) {
  const W = 498, labelW = 52, head = 20, row = 22, bar = 12, groupGap = 14, axis = 22;
  const groups = s.byModel.map((m) => ({ m, conds: s.conditions.filter((c) => m.cond[c] && m.cond[c].n) })).filter((g) => g.conds.length);
  const x0 = labelW, x1 = W - valueW;
  let y = 0;
  const placed = groups.map((g) => {
    const top = y;
    y += head + g.conds.length * row + groupGap;
    return { ...g, top, rows: g.conds.map((c, i) => ({ c, y: top + head + i * row + (row - bar) / 2 })) };
  });
  const plotH = Math.max(0, y - groupGap);
  return { W, H: plotH + axis + 4, x0, x1, bar, plotH, placed, x: (pct) => x0 + (pct / 100) * (x1 - x0) };
}

function axisParts(L) {
  const out = [];
  for (let p = 0; p <= 100; p += 25) {
    const x = L.x(p);
    out.push(`<line x1="${x}" x2="${x}" y1="0" y2="${L.plotH}" stroke="${p ? '#f0f0f0' : '#d4d4d4'}" stroke-width="1"/>`);
    out.push(`<text class="tm" x="${x}" y="${L.plotH + 16}" text-anchor="${p === 0 ? 'start' : p === 100 ? 'end' : 'middle'}">${p}%</text>`);
  }
  return out;
}

function groupLabels(L, g) {
  const out = [`<text class="ti id" x="0" y="${g.top + 13}">${xml(g.m.model)}</text>`];
  for (const r of g.rows) out.push(`<text class="tm" x="0" y="${r.y + L.bar - 2}">${xml(r.c)}</text>`);
  return out;
}

function passRateSvg(s) {
  const L = barLayout(s, 48);
  const parts = [`<svg viewBox="0 0 ${L.W} ${L.H}" role="img" aria-label="Pass rate by model, direct and relay">`, ...axisParts(L)];
  for (const g of L.placed) {
    parts.push(...groupLabels(L, g));
    for (const r of g.rows) {
      const st = g.m.cond[r.c];
      const w = L.x(st.passRate) - L.x0;
      const fill = CONDITION_FILL[r.c] || '#141414';
      parts.push(`<rect class="bar" data-model="${xml(g.m.model)}" data-condition="${xml(r.c)}" x="${L.x0}" y="${r.y}" width="${w.toFixed(1)}" height="${L.bar}" fill="${fill}"><title>${xml(`${g.m.model}, ${r.c}: ${fmtPct(st.passRate)} of ${st.n} runs`)}</title></rect>`);
      parts.push(`<text class="${r.c === 'direct' ? 'tm' : 'ti'}" x="${(L.x0 + w + 6).toFixed(1)}" y="${r.y + L.bar - 2}">${fmtPct(st.passRate)}</text>`);
    }
  }
  parts.push('</svg>');
  return parts.join('');
}

function outcomesSvg(s) {
  const L = barLayout(s, 4);
  const parts = [`<svg viewBox="0 0 ${L.W} ${L.H}" role="img" aria-label="Outcome of every run by model and condition">`, ...axisParts(L)];
  for (const g of L.placed) {
    parts.push(...groupLabels(L, g));
    for (const r of g.rows) {
      const st = g.m.cond[r.c];
      let acc = 0;
      for (const o of OUTCOMES) {
        const k = st.counts[o] || 0;
        if (!k) continue;
        const xa = L.x((100 * acc) / st.n), xb = L.x((100 * (acc + k)) / st.n);
        acc += k;
        parts.push(`<rect class="seg" data-outcome="${o}" x="${xa.toFixed(1)}" y="${r.y}" width="${(xb - xa).toFixed(1)}" height="${L.bar}" fill="${SEGMENT[o]}" stroke="#ffffff" stroke-width="1"><title>${xml(`${g.m.model}, ${r.c}: ${LABELS[o]} ${k} of ${st.n} (${fmtPct((100 * k) / st.n)})`)}</title></rect>`);
      }
    }
  }
  parts.push('</svg>');
  return parts.join('');
}

function legend(items) {
  return `<ul class="legend">${items.map(([label, color]) => `<li><span class="sw" style="background:${color}"></span>${xml(label)}</li>`).join('')}</ul>`;
}

const HTML_CSS = `:root{--ground:#f2f4f7;--surface:#fff;--border:#e6e6e6;--rule:#f0f0f0;--control:#d4d4d4;--text:#0a0a0a;--muted:#6b6b6b;--positive:#2e7d32;--font:"Geist","Inter","Segoe UI Variable Text","Segoe UI",system-ui,sans-serif;--mono:"Geist Mono","Cascadia Mono",Consolas,ui-monospace,monospace;color-scheme:light}
*{box-sizing:border-box}
body{margin:0;background:var(--ground);color:var(--text);font:14px/20px var(--font);-webkit-font-smoothing:antialiased}
h1,h2,p,dl,dd,figure{margin:0}
.viewer{height:48px;background:var(--surface);border-bottom:1px solid var(--border)}
.viewer-in,main{max-width:1136px;margin:0 auto;padding-left:24px;padding-right:24px}
.viewer-in{height:100%;display:flex;align-items:center;justify-content:space-between;gap:16px}
.brand{font-weight:500}
.viewer-meta{font-size:12px;color:var(--muted)}
main{padding-top:33px;padding-bottom:48px}
.head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;margin-bottom:24px}
h1{font-size:24px;line-height:32px;font-weight:600;letter-spacing:-0.01em}
h2{font-size:16px;line-height:24px;font-weight:600}
.sub{margin-top:4px;font-size:12px;line-height:16px;color:var(--muted);max-width:80ch}
.btn{display:inline-flex;align-items:center;height:30px;padding:0 12px;border:1px solid var(--control);border-radius:6px;background:var(--surface);color:var(--text);font-size:12px;font-weight:500;text-decoration:none;white-space:nowrap}
.btn:hover{background:#f6f6f6}
a:focus-visible{outline:2px solid var(--text);outline-offset:2px}
.card{background:var(--surface);border:1px solid var(--border);border-radius:8px}
.stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px}
.stat{padding:16px 20px}
.stat dt{font-size:12px;line-height:16px;color:var(--muted)}
.stat dd{margin-top:6px;font-size:30px;line-height:36px;font-weight:500;letter-spacing:-0.01em;font-variant-numeric:tabular-nums}
.stat .of{font-size:14px;font-weight:400;color:var(--muted);letter-spacing:0}
.stat p{margin-top:4px;font-size:12px;line-height:16px;color:var(--muted)}
.up{color:var(--positive);font-weight:500}
.nw{white-space:nowrap}
.charts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin-top:12px}
.chart{padding:20px}
.legend{display:flex;flex-wrap:wrap;gap:4px 14px;margin:12px 0 10px;padding:0;list-style:none;font-size:12px;line-height:16px;color:var(--muted)}
.legend li{display:flex;align-items:center;gap:6px}
.sw{display:inline-block;width:10px;height:10px;border-radius:2px}
svg{display:block;width:100%;height:auto;overflow:visible}
svg text{font-family:var(--font);font-size:12px;font-variant-numeric:tabular-nums}
.ti{fill:var(--text)}.tm{fill:var(--muted)}
.id{font-family:var(--mono)}
svg text.id{font-family:var(--mono);font-size:12px}
.records{margin-top:12px}
.records-head{padding:16px 20px 12px}
.scroll{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th{padding:0 12px 8px;border-bottom:1px solid var(--border);font-size:12px;line-height:16px;font-weight:500;color:var(--muted);text-align:left;white-space:nowrap}
td{height:40px;padding:0 12px;border-bottom:1px solid var(--rule);white-space:nowrap}
tbody tr:last-child td{border-bottom:0}
th:first-child,td:first-child{padding-left:20px}
th:last-child,td:last-child{padding-right:20px}
.r{text-align:right}
td.id{font-size:13px}
.zero{color:var(--muted)}
.foot{margin-top:16px;font-size:12px;line-height:18px;color:var(--muted);max-width:90ch}
.foot a{color:var(--text)}
@media (max-width:960px){.charts{grid-template-columns:1fr}.chart svg{max-width:640px}th:first-child,td:first-child{position:sticky;left:0;z-index:1;background:var(--surface);border-right:1px solid var(--rule)}}
@media (max-width:760px){.viewer-in,main{padding-left:16px;padding-right:16px}main{padding-top:24px}.viewer-meta{display:none}.head{flex-direction:column}.stats{grid-template-columns:repeat(2,minmax(0,1fr))}.stat dd{font-size:24px;line-height:30px}svg text,svg text.id{font-size:17px}}`;

export function renderHtml(s, source = 'results/raw') {
  const has = (c) => s.conditions.includes(c);
  const condOf = (m, c) => m.cond[c] || stats([]);

  // Stat 2: the model the relay helped most.
  let best = null;
  if (has('direct') && has('relay')) {
    for (const m of s.byModel) {
      const d = condOf(m, 'direct'), r = condOf(m, 'relay');
      if (!d.n || !r.n) continue;
      const diff = r.passRate - d.passRate;
      if (diff > 0 && (!best || diff > best.diff)) best = { m, d, r, diff };
    }
  }
  // Stat 3: direct runs that leaked the call as text.
  const directN = s.byModel.reduce((a, m) => a + condOf(m, 'direct').n, 0);
  const leakedBy = s.byModel.map((m) => [m.model, condOf(m, 'direct').counts.LEAKED || 0]).filter(([, k]) => k);
  const leaked = leakedBy.reduce((a, [, k]) => a + k, 0);
  // Stat 4: relay repairs.
  const tot = s.byModel.reduce((a, m) => ({ runs: a.runs + m.repairs.relayRuns, rep: a.rep + m.repairs.repaired, ok: a.ok + m.repairs.repairedPassed }), { runs: 0, rep: 0, ok: 0 });

  const stat = (label, value, note) => `<div class="card stat"><dl><dt>${label}</dt><dd>${value}</dd></dl><p>${note}</p></div>`;
  const statsHtml = [
    stat('Runs', String(s.runs), `${s.models.length} model${s.models.length === 1 ? '' : 's'}, ${xml(s.conditions.join(' and '))}`),
    best
      ? stat('Biggest relay gain', fmtPct(best.r.passRate), `<span class="nw">${xml(best.m.model)}</span>, <span class="up nw">&#9650; ${fmtPp(best.diff)}</span> over ${fmtPct(best.d.passRate)} direct`)
      : stat('Biggest relay gain', 'None', 'No model passed more often through the relay.'),
    stat('Leaked as text, direct', `${leaked} <span class="of">of ${directN}</span>`,
      leaked ? (leakedBy.length === 1 ? `All from <span class="nw">${xml(leakedBy[0][0])}</span>` : `From ${leakedBy.length} models`) : 'No direct run leaked its call.'),
    stat('Relay repairs', `${tot.rep} <span class="of">of ${tot.runs}</span>`, tot.rep ? `${tot.ok} of the repaired runs passed` : 'The relay repaired no run.'),
  ].join('');

  const condLegend = s.conditions.map((c) => [c, CONDITION_FILL[c] || '#141414']);
  const outcomeLegend = OUTCOMES.filter((o) => s.byModel.some((m) => s.conditions.some((c) => m.cond[c] && m.cond[c].counts[o]))).map((o) => [LABELS[o], SEGMENT[o]]);

  const num = (v) => `<td class="r${v === 0 ? ' zero' : ''}">${v}</td>`;
  const bodyRows = s.byModel.flatMap((m) => s.conditions.filter((c) => m.cond[c].n).map((c) => {
    const st = m.cond[c];
    const repaired = c === 'relay' ? m.repairs.repaired : null;
    return `<tr><td class="id">${xml(m.model)}</td><td>${xml(c)}</td><td class="r">${st.n}</td><td class="r">${fmtPct(st.passRate)}</td>${OUTCOMES.map((o) => num(st.counts[o] || 0)).join('')}${repaired === null ? '<td class="r zero">n/a</td>' : num(repaired)}<td class="r">${fmtMs(m.latency[c].firstTokenMs)}</td></tr>`;
  })).join('\n');

  const all = (field) => uniq(s.byModel.flatMap((m) => m.repro[field])).join(', ');
  const flags = s.byModel.filter((m) => m.flags.length).map((m) => `${xml(m.model)}: ${xml(m.flags.join('; '))}`);
  const skipped = s.unreadable || s.duplicates ? ` Skipped ${s.unreadable} unreadable and ${s.duplicates} duplicate line(s).` : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Toolcall Bench report</title>
<style>
${HTML_CSS}
</style>
</head>
<body>
<header class="viewer"><div class="viewer-in"><span class="brand">Toolcall Bench</span><span class="viewer-meta">${s.runs} runs from ${s.files} file(s) in ${xml(source)}</span></div></header>
<main>
<div class="head">
<div><h1>Tool-call pass rate, direct vs relay</h1><p class="sub">How often a local model's first tool call is scored PASS when it talks to Ollama directly, and when the same request goes through the relay that turns calls leaked as text back into tool calls.</p></div>
<a class="btn" href="summary.csv">Download CSV</a>
</div>
<section class="stats" aria-label="Key figures">${statsHtml}</section>
<section class="charts">
<figure class="card chart"><h2>Pass rate by model</h2><p class="sub">Share of runs scored PASS.</p>${legend(condLegend)}${passRateSvg(s)}</figure>
<figure class="card chart"><h2>Outcome of every run</h2><p class="sub">Leaked means the call arrived as plain text instead of a tool call.</p>${legend(outcomeLegend)}${outcomesSvg(s)}</figure>
</section>
<section class="card records">
<div class="records-head"><h2>Results by model and condition</h2><p class="sub">Median first token leaves out each model's first run, which includes the model load.</p></div>
<div class="scroll"><table>
<thead><tr><th>Model</th><th>Condition</th><th class="r">Runs</th><th class="r">Pass rate</th>${OUTCOMES.map((o) => `<th class="r">${LABELS[o]}</th>`).join('')}<th class="r">Repaired</th><th class="r">First token</th></tr></thead>
<tbody>
${bodyRows}
</tbody>
</table></div>
</section>
<p class="foot">Setup recorded with the runs: Ollama ${xml(all('ollamaVersion'))}, numCtx ${xml(all('numCtx'))}, KV cache ${xml(all('kvCacheType'))}. ${flags.length ? `Flags: ${flags.join('. ')}.` : 'No reproducibility flags.'}${skipped} Built by bench/report.mjs. Full tables in <a href="summary.md">summary.md</a> and <a href="summary.csv">summary.csv</a>.</p>
</main>
</body>
</html>
`;
}

// --- entry point -----------------------------------------------------------------------------

// The input folder as the page names it: relative to the repo, or just its name when outside it,
// so the page never carries a machine's own path.
function sourceLabel(inDir) {
  const rel = relative(ROOT, inDir);
  return !rel || rel.startsWith('..') || isAbsolute(rel) ? basename(inDir) : rel.split(sep).join('/');
}

// Builds the four outputs. Returns { ok, message, written } and never throws for missing input.
export function writeReport(options = {}) {
  const inDir = resolve(options.in || DEFAULTS.in);
  const outDir = resolve(options.out || DEFAULTS.out);
  const data = loadResults(inDir);
  if (data.problem) return { ok: false, message: data.problem, written: [] };
  const s = summarize(data);
  mkdirSync(outDir, { recursive: true });
  const outputs = [['summary.md', renderMarkdown(s)], ['summary.csv', renderCsv(s)], ['chart.svg', renderSvg(s)], ['report.html', renderHtml(s, sourceLabel(inDir))]];
  const written = outputs.map(([name, body]) => {
    const file = join(outDir, name);
    writeFileSync(file, body);
    return file;
  });
  const note = data.unreadable || data.duplicates ? ` Skipped ${data.unreadable} unreadable and ${data.duplicates} duplicate line(s).` : '';
  return { ok: true, message: `Report from ${s.runs} run(s) in ${s.files} file(s) written to ${outDir}.${note}`, written };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let values;
  try {
    ({ values } = parseArgs({ args: process.argv.slice(2), options: { in: { type: 'string' }, out: { type: 'string' } } }));
  } catch (err) { console.error(`report: ${err.message}`); process.exit(2); }
  const result = writeReport(values);
  (result.ok ? console.log : console.error)(result.ok ? result.message : `report: ${result.message}`);
  process.exitCode = result.ok ? 0 : 1;
}
