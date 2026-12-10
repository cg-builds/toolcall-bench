// Terminal formatting for bench/run.mjs: one aligned line per run with a progress counter and a
// coloured outcome, and a tally table at the end. Colour is used only on a terminal that wants it
// (stdout is a TTY, NO_COLOR is unset); log files and tests get the same text without escapes.

export function wantsColor(stream = process.stdout, env = process.env) {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return false;
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== '0') return true;
  return Boolean(stream?.isTTY);
}

const SGR = { bold: 1, dim: 2, red: 31, green: 32, yellow: 33, blue: 34, cyan: 36, grey: 90 };

export function painter(enabled) {
  const wrap = (code) => (s) => (enabled ? `\x1b[${code}m${s}\x1b[0m` : String(s));
  return Object.fromEntries(Object.entries(SGR).map(([name, code]) => [name, wrap(code)]));
}

// PASS is the only good outcome; LEAKED is the one the relay exists to repair.
const OUTCOME_COLOR = { PASS: 'green', LEAKED: 'yellow', WRONG_TOOL: 'red', BAD_ARGS: 'red', NO_CALL: 'red', ERROR: 'red' };

const pad = (s, n) => String(s) + ' '.repeat(Math.max(0, n - String(s).length));
const padStart = (s, n) => ' '.repeat(Math.max(0, n - String(s).length)) + String(s);

// One run: "  [ 3/24] direct  small  t=0.1  open-project-godot   WRONG_TOOL            237 ms"
export function runLine(p, r) {
  const width = String(r.total).length;
  const counter = r.paint.grey(`[${padStart(r.i, width)}/${r.total}]`);
  const color = r.paint[OUTCOME_COLOR[r.outcome] || 'red'];
  const outcome = color(pad(r.outcome, 10));
  const repaired = r.repaired ? r.paint.cyan('repaired') : '        ';
  const ms = padStart(`${r.ms} ms`, 9);
  const error = r.error ? r.paint.grey(`  ${r.error}`) : '';
  return `  ${counter} ${pad(r.condition, 7)} ${pad(r.toolset, 6)} t=${pad(r.temperature, 4)} ${pad(r.task, p.taskWidth)}  ${outcome} ${repaired} ${ms}${error}`;
}

// Tally of the runs written in this session, one row per model and condition.
export function tallyTable(tally, paint) {
  const rows = [];
  for (const [model, byCondition] of tally) {
    for (const [condition, t] of byCondition) rows.push({ model, condition, ...t });
  }
  if (!rows.length) return [];
  const mw = Math.max(5, ...rows.map((r) => r.model.length));
  const head = `  ${pad('model', mw)}  ${pad('condition', 9)}  ${padStart('runs', 4)}  ${padStart('pass', 4)}  ${padStart('leaked', 6)}  ${padStart('other', 5)}  ${padStart('pass rate', 9)}  repaired`;
  const lines = [paint.grey(head)];
  for (const r of rows) {
    const other = r.n - r.PASS - r.LEAKED;
    const rate = r.n ? `${((100 * r.PASS) / r.n).toFixed(1)}%` : 'n/a';
    const rateColored = r.n && r.PASS === r.n ? paint.green(padStart(rate, 9)) : padStart(rate, 9);
    const repaired = r.condition === 'relay' ? String(r.repaired) : paint.grey('-');
    lines.push(`  ${pad(r.model, mw)}  ${pad(r.condition, 9)}  ${padStart(r.n, 4)}  ${paint.green(padStart(r.PASS, 4))}  ${(r.LEAKED ? paint.yellow : (s) => s)(padStart(r.LEAKED, 6))}  ${(other ? paint.red : (s) => s)(padStart(other, 5))}  ${paint.bold(rateColored)}  ${repaired}`);
  }
  return lines;
}

export function addToTally(tally, model, condition, outcome, repaired) {
  if (!tally.has(model)) tally.set(model, new Map());
  const byCondition = tally.get(model);
  if (!byCondition.has(condition)) byCondition.set(condition, { n: 0, PASS: 0, LEAKED: 0, repaired: 0 });
  const t = byCondition.get(condition);
  t.n++;
  if (outcome === 'PASS') t.PASS++;
  if (outcome === 'LEAKED') t.LEAKED++;
  if (repaired) t.repaired++;
}
