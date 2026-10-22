// Step 1 of M6: list every mistral empty-reply run (empty textHead, no toolCalls,
// completion_tokens > 0), grouped by prompt, task, condition, tool set and temperature.
// "ALL" marks a combination that was empty in every repeated run. Reads only; no live calls.
// Usage: node results/m6-empty/step1/empty-runs.mjs <file.jsonl> [<file.jsonl> ...]
import { readFileSync } from 'node:fs';
const isEmpty = (r) => !r.textHead && !(r.toolCalls?.length) && (r.usage?.completion_tokens ?? 0) > 0;
const combos = new Map();
for (const f of process.argv.slice(2)) {
  const rows = readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean).map(JSON.parse)
    .filter((r) => r.kind === 'run' && r.model === 'mistral-small3.2:24b');
  let n = 0;
  for (const r of rows) {
    const key = [f.split(/[\\/]/).slice(-3, -1).join('/'), r.promptFile ?? 'v1', r.task, r.condition, r.toolset, r.temperature].join(' | ');
    const c = combos.get(key) ?? { runs: 0, empty: [], tokens: [], outcomes: new Set() };
    c.runs++;
    if (isEmpty(r)) { c.empty.push(r.seed); c.tokens.push(r.usage.completion_tokens); c.outcomes.add(r.outcome); n++; }
    combos.set(key, c);
  }
  console.log(`${f}: ${rows.length} mistral runs, ${n} empty`);
}
console.log('\n| Source | Prompt | Task | Condition | Tool set | Temp | Empty / runs | Seeds | completion_tokens | Outcome |');
console.log('|---|---|---|---|---|---:|---|---|---|---|');
for (const [k, c] of combos) if (c.empty.length)
  console.log(`| ${k} | ${c.empty.length}/${c.runs}${c.empty.length === c.runs ? ' ALL' : ''} | ${c.empty.join(',')} | ${c.tokens.join(',')} | ${[...c.outcomes]} |`);
