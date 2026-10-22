// M6 cross-check: which tool calls did the /v1 stream deliver with the large tool set, and with
// what arguments for find_symbol and todoread (the two calls lost in the captured cases). Reads only.
// Usage: node results/m6-empty/step1/delivered-calls.mjs <file.jsonl> [<file.jsonl> ...]
import { readFileSync } from 'node:fs';
const names = {};
const args = {};
for (const f of process.argv.slice(2)) for (const line of readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean)) {
  const r = JSON.parse(line);
  if (r.kind !== 'run' || r.model !== 'mistral-small3.2:24b' || r.toolset !== 'large') continue;
  for (const c of r.toolCalls || []) {
    names[c.function.name] = (names[c.function.name] || 0) + 1;
    if (['find_symbol', 'todoread'].includes(c.function.name)) {
      const k = `${c.function.name} ${r.task} ${c.function.arguments}`;
      args[k] = (args[k] || 0) + 1;
    }
  }
}
console.log('Delivered calls by name (large tool set):');
for (const [n, v] of Object.entries(names).sort((a, b) => b[1] - a[1])) console.log(`  ${n} ${v}`);
console.log(`  find_symbol ${names.find_symbol || 0}`);
console.log('\nDelivered find_symbol / todoread calls by task and arguments:');
for (const [k, v] of Object.entries(args)) console.log(`  ${k}  x${v}`);
