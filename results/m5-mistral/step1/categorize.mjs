// Step 1 of M5: sort mistral NO_CALL runs by what the reply says. Rules are checked in order,
// so each run lands in exactly one category. Reads only; no live calls.
// Usage: node results/m5-mistral/step1/categorize.mjs results/raw/mistral-small3.2_24b.jsonl
import { readFileSync } from 'node:fs';
const RULES = [
  ['empty reply', (t) => t.trim() === ''],
  ['says it has no tools', (t) => /don't have (the capability|access)|I'm sorry, but I (currently )?don't/i.test(t)],
  ['asks a question or for a go-ahead', (t) => /\?\s*$|could you please provide|would you like me/i.test(t)],
  ['lists steps instead of acting', (t) => /\b(I will|I'll|here are (the|some|a few) (steps|actions)|sequence of steps|first,? I)\b/i.test(t)],
];
const rows = readFileSync(process.argv[2], 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse)
  .filter((r) => r.kind === 'run' && r.outcome === 'NO_CALL');
const table = {};
const tasks = new Set();
for (const r of rows) {
  const cat = RULES.find(([, test]) => test(r.textHead))?.[0] ?? 'UNSORTED';
  tasks.add(r.task);
  table[cat] ??= {};
  const key = `${r.task}|${r.condition}`;
  table[cat][key] = (table[cat][key] || 0) + 1;
  if (cat === 'empty reply') (table._tokens ??= new Set()).add(r.usage?.completion_tokens);
}
const tokens = [...(table._tokens || [])].sort((a, b) => a - b);
delete table._tokens;
const taskList = [...tasks].sort();
console.log(`| Category | ${taskList.join(' | ')} | Direct | Relay | Total |`);
console.log(`|---|${taskList.map(() => '---:').join('|')}|---:|---:|---:|`);
const totals = { direct: 0, relay: 0 };
for (const [cat, cells] of Object.entries(table)) {
  const per = taskList.map((t) => (cells[`${t}|direct`] || 0) + (cells[`${t}|relay`] || 0));
  const d = taskList.reduce((s, t) => s + (cells[`${t}|direct`] || 0), 0);
  const rl = taskList.reduce((s, t) => s + (cells[`${t}|relay`] || 0), 0);
  totals.direct += d; totals.relay += rl;
  console.log(`| ${cat} | ${per.join(' | ')} | ${d} | ${rl} | ${d + rl} |`);
}
console.log(`\nNO_CALL rows: ${rows.length}; table total direct ${totals.direct}, relay ${totals.relay}, sum ${totals.direct + totals.relay}`);
console.log(`completion_tokens on empty replies: ${tokens.join(', ')}`);
