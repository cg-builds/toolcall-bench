// Benchmark runner (SPEC.md, milestone 3). Sends the first turn of each task to each model under
// each condition and appends one JSON line per run to <out>/<model>.jsonl. Resumes by skipping runs
// already in that file. After a combination's runs are all in, appends one "variation" line that
// says whether the repeated runs produced different output.
//
// Usage: node bench/run.mjs [--models a,b] [--conditions direct,relay] [--toolsets small,large]
//                           [--temps 0.1,0.7] [--runs 5] [--quick] [--out results/raw]
//                           [--system bench/prompts/strict.txt]
// Env:   BENCH_OLLAMA_URL (default http://127.0.0.1:11434), BENCH_RELAY_URL (default http://127.0.0.1:11435)
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chat } from './client.mjs';
import { score } from './score.mjs';
import { addToTally, painter, runLine, tallyTable, wantsColor } from './console.mjs';

const ROOT = join(fileURLToPath(new URL('.', import.meta.url)), '..');
export const readJson = (...p) => JSON.parse(readFileSync(join(ROOT, ...p), 'utf8').replace(/^﻿/, ''));

export const DEFAULTS = {
  models: ['qwen3-coder:30b', 'qwen3.8:27b', 'gpt-oss:20b', 'mistral-small3.2:24b'],
  conditions: ['direct', 'relay'],
  toolsets: ['small', 'large'],
  temps: [0.1, 0.7],
  runs: 5,
  out: join(ROOT, 'results', 'raw'),
};
const QUICK = { runs: 1, temps: [0.1], toolsets: ['small'] };
const CONDITIONS = ['direct', 'relay'];
const TOOLSETS = ['small', 'large'];
const NUM_CTX = 16384; // SPEC.md: every run uses this context size
const PROBE_MS = 5000;

// Ollama does not report the KV cache type over its API; it is the server's OLLAMA_KV_CACHE_TYPE.
// This reads the runner's environment, which matches the server when both share the user env.
export const kvCacheTypeFrom = (env) => env.OLLAMA_KV_CACHE_TYPE?.trim() || 'unknown';

const list = (s) => String(s).split(',').map((x) => x.trim()).filter(Boolean);

// Reads a replacement system prompt. The file name and a short hash go into every result line,
// so runs made with different prompts can always be told apart. Throws before any request is sent.
export function loadSystemPrompt(path) {
  const full = resolve(path);
  if (!existsSync(full)) throw new Error(`--system file not found: ${full}`);
  const text = readFileSync(full, 'utf8').replace(/^﻿/, '').trim();
  if (!text) throw new Error(`--system file is empty: ${full}`);
  const sha = createHash('sha256').update(text).digest('hex').slice(0, 12);
  return { file: basename(full), sha, text };
}

// The chat() arguments for one benchmark run, minus baseUrl and timeout. bench/capture.mjs uses
// it too, so a captured request is the one the benchmark sends.
export const benchRequest = ({ model, task, tools, temperature, seed, system }) => ({
  model, temperature, seed, tools,
  messages: [{ role: 'system', content: system }, { role: 'user', content: task.user }],
});

// Turns CLI arguments into run options. Throws with a readable message on bad input.
export function parseCli(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      models: { type: 'string' }, conditions: { type: 'string' }, toolsets: { type: 'string' },
      temps: { type: 'string' }, runs: { type: 'string' }, quick: { type: 'boolean' }, out: { type: 'string' },
      system: { type: 'string' },
    },
  });
  const base = values.quick ? { ...DEFAULTS, ...QUICK } : DEFAULTS;
  const opts = {
    models: values.models ? list(values.models) : base.models,
    conditions: values.conditions ? list(values.conditions) : base.conditions,
    toolsets: values.toolsets ? list(values.toolsets) : base.toolsets,
    temps: values.temps ? list(values.temps).map(Number) : base.temps,
    runs: values.runs !== undefined ? Number(values.runs) : base.runs,
    out: values.out ? resolve(values.out) : base.out,
  };
  for (const c of opts.conditions) if (!CONDITIONS.includes(c)) throw new Error(`unknown condition "${c}" (use ${CONDITIONS.join(', ')})`);
  for (const t of opts.toolsets) if (!TOOLSETS.includes(t)) throw new Error(`unknown tool set "${t}" (use ${TOOLSETS.join(', ')})`);
  for (const t of opts.temps) if (!Number.isFinite(t) || t < 0 || t > 2) throw new Error('--temps must be numbers between 0 and 2');
  if (!Number.isInteger(opts.runs) || opts.runs < 1) throw new Error('--runs must be a whole number of at least 1');
  if (!opts.models.length) throw new Error('--models is empty');
  // Only set when the flag is given, so runs without it stay exactly as before.
  if (values.system !== undefined) opts.systemPrompt = loadSystemPrompt(values.system);
  return opts;
}

// Model names hold ":" and "/", which Windows does not allow in file names.
export const fileFor = (out, model) => join(out, `${model.replace(/[^A-Za-z0-9._-]/g, '_')}.jsonl`);
const comboKey = (r) => JSON.stringify([r.condition, r.toolset, r.temperature, r.task]);
const runKey = (r) => JSON.stringify([r.condition, r.toolset, r.temperature, r.task, r.run]);

async function getJson(url, timeoutMs = PROBE_MS) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

// Same output means same tool calls (name and arguments) and same text.
function outputHash(resp) {
  const calls = resp.toolCalls.map((c) => [c.function.name, c.function.arguments]);
  return createHash('sha256').update(JSON.stringify([calls, resp.text])).digest('hex').slice(0, 16);
}

function readExisting(file, log) {
  const runs = [];
  const variations = new Set();
  if (!existsSync(file)) return { runs, variations };
  let bad = 0;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const r = JSON.parse(line);
      if (r.kind === 'run') runs.push(r);
      else if (r.kind === 'variation') variations.add(comboKey(r) + r.runs);
    } catch { bad++; }
  }
  if (bad) log(`  warning: ${bad} unreadable line(s) in ${file}, left as they are`);
  return { runs, variations };
}

// Runs the benchmark. Returns { written, skipped, outcomes, messages } and never throws for
// Ollama, relay or model problems: those are reported through log() and skipped.
export async function runBench(options) {
  const opts = { ...DEFAULTS, ...options };
  const log = opts.log || ((m) => console.log(m));
  const ollamaUrl = opts.ollamaUrl || process.env.BENCH_OLLAMA_URL || 'http://127.0.0.1:11434';
  const relayUrl = opts.relayUrl || process.env.BENCH_RELAY_URL || 'http://127.0.0.1:11435';
  const timeoutMs = opts.timeoutMs;
  const kvCacheType = kvCacheTypeFrom(opts.env ?? process.env);
  const summary = { written: 0, skipped: 0, outcomes: {}, ollamaDown: false };
  // Colour only when printing straight to a terminal; a custom log (tests, files) gets plain text.
  const paint = painter(opts.color ?? (opts.log ? false : wantsColor()));
  const tally = new Map();

  const version = await getJson(new URL('/api/version', ollamaUrl));
  if (!version) {
    log(`Ollama is not reachable at ${ollamaUrl}. Start it and run again; nothing was run.`);
    summary.ollamaDown = true;
    return summary;
  }
  const ollamaVersion = version.version || 'unknown';
  const tags = (await getJson(new URL('/api/tags', ollamaUrl)))?.models || [];
  let conditions = [...opts.conditions];
  if (conditions.includes('relay') && !(await getJson(new URL('/__proxy/health', relayUrl)))) {
    log(`Relay is not reachable at ${relayUrl} (start it with: npm run relay). Skipping the relay condition.`);
    conditions = conditions.filter((c) => c !== 'relay');
  }
  log(`Ollama ${ollamaVersion} at ${ollamaUrl}; conditions: ${conditions.join(', ') || 'none'}; out: ${opts.out}`);

  const { system: defaultSystem, tasks } = readJson('bench', 'tasks.json');
  const system = opts.systemPrompt ? opts.systemPrompt.text : defaultSystem;
  const promptSha = opts.systemPrompt?.sha;
  // Empty when the default prompt is used, so those result lines keep their old shape.
  const promptFields = opts.systemPrompt ? { promptFile: opts.systemPrompt.file, promptSha } : {};
  if (opts.systemPrompt) log(`System prompt: ${opts.systemPrompt.file} (sha256 ${promptSha})`);
  const toolsets = Object.fromEntries(opts.toolsets.map((t) => [t, readJson('bench', 'tools', `${t}.json`)]));
  mkdirSync(opts.out, { recursive: true });

  for (const model of opts.models) {
    const tag = tags.find((m) => m.name === model || m.name === `${model}:latest`);
    if (!tag) { log(`\n${model}: not pulled (ollama pull ${model}). Skipping.`); continue; }
    const file = fileFor(opts.out, model);
    const existing = readExisting(file, log);
    // Resume matches runs by key only, so a file made with another prompt must not be added to.
    if (existing.runs.some((r) => r.promptSha !== promptSha)) {
      log(`\n${model}: ${file} holds runs made with a different system prompt. Use another --out folder. Skipping.`);
      continue;
    }
    const done = new Set(existing.runs.map(runKey));
    const byCombo = new Map();
    for (const r of existing.runs) byCombo.set(comboKey(r), [...(byCombo.get(comboKey(r)) || []), r]);
    let total = 0;
    for (const condition of conditions) for (const toolset of opts.toolsets) for (const temperature of opts.temps) {
      for (const task of tasks) for (let run = 0; run < opts.runs; run++) if (!done.has(runKey({ condition, toolset, temperature, task: task.id, run }))) total++;
    }
    let index = 0;
    const taskWidth = Math.max(...tasks.map((t) => t.id.length)) + (opts.runs > 1 ? ` #${opts.runs - 1}`.length : 0);
    log(`\n${paint.bold(model)} (digest ${tag.digest?.slice(0, 12) || 'unknown'}): ${existing.runs.length} run(s) already in ${file}, ${total} to run`);

    let numCtx = null; // read from /api/ps once the model is loaded
    for (const condition of conditions) {
      const baseUrl = condition === 'relay' ? relayUrl : ollamaUrl;
      let conditionDown = false;
      for (const toolset of opts.toolsets) {
        for (const temperature of opts.temps) {
          for (const task of tasks) {
            for (let run = 0; run < opts.runs && !conditionDown; run++) {
              const key = { condition, toolset, temperature, task: task.id, run };
              if (done.has(runKey(key))) { summary.skipped++; continue; }
              const seed = run + 1;
              const before = condition === 'relay' ? await getJson(new URL('/__proxy/health', relayUrl)) : null;
              const resp = await chat({
                baseUrl, timeoutMs, ...benchRequest({ model, task, tools: toolsets[toolset], temperature, seed, system }),
              });
              if (resp.error?.startsWith('connection error')) {
                // The server went away mid-run: do not record a result that is not the model's.
                if (!(await getJson(new URL('/api/version', ollamaUrl)))) {
                  log(`Ollama stopped responding at ${ollamaUrl}. Stopping; run again to resume.`);
                  summary.ollamaDown = true;
                  return summary;
                }
                if (condition === 'relay' && !(await getJson(new URL('/__proxy/health', relayUrl)))) {
                  log(`Relay stopped responding at ${relayUrl}. Skipping the rest of the relay condition for ${model}.`);
                  conditionDown = true;
                  break;
                }
              }
              const after = condition === 'relay' ? await getJson(new URL('/__proxy/health', relayUrl)) : null;
              const relayRepaired = condition === 'relay'
                ? (before && after ? Number(after.repaired) > Number(before.repaired) : null)
                : false;
              if (numCtx === null && !resp.error) {
                const ps = (await getJson(new URL('/api/ps', ollamaUrl)))?.models || [];
                const loaded = ps.find((m) => m.name === tag.name || m.model === tag.name);
                numCtx = Number.isInteger(loaded?.context_length) ? loaded.context_length : 'unknown';
                if (numCtx !== NUM_CTX) log(`  ${paint.yellow('WARNING:')} ${model} is loaded with num_ctx ${numCtx}, not ${NUM_CTX}. Set OLLAMA_CONTEXT_LENGTH=${NUM_CTX} and restart Ollama.`);
              }
              const scored = score(resp, task, toolsets[toolset]);
              const record = {
                kind: 'run', at: new Date().toISOString(), model, ...key, seed, ...promptFields, ...scored,
                timings: resp.timings, usage: resp.usage, relayRepaired,
                ollamaVersion, modelDigest: tag.digest || 'unknown', numCtx: numCtx ?? 'unknown', kvCacheType,
                outputHash: outputHash(resp), toolCalls: resp.toolCalls, textHead: resp.text.slice(0, 500),
              };
              appendFileSync(file, JSON.stringify(record) + '\n');
              done.add(runKey(key));
              byCombo.set(comboKey(record), [...(byCombo.get(comboKey(record)) || []), record]);
              summary.written++;
              summary.outcomes[scored.outcome] = (summary.outcomes[scored.outcome] || 0) + 1;
              addToTally(tally, model, condition, scored.outcome, relayRepaired);
              log(runLine({ taskWidth }, {
                paint, i: ++index, total, condition, toolset, temperature, task: opts.runs > 1 ? `${task.id} #${run}` : task.id,
                outcome: scored.outcome, repaired: relayRepaired, ms: resp.timings.totalMs, error: resp.error,
              }));
            }
            // Variation line once every run of this combination is in the file.
            const ck = comboKey({ condition, toolset, temperature, task: task.id });
            const combo = (byCombo.get(ck) || []).filter((r) => r.run < opts.runs);
            if (!existing.variations.has(ck + opts.runs) && new Set(combo.map((r) => r.run)).size === opts.runs) {
              const distinct = new Set(combo.map((r) => r.outputHash)).size;
              const v = { kind: 'variation', model, condition, toolset, temperature, task: task.id, runs: opts.runs, distinct, varied: opts.runs > 1 ? distinct > 1 : null };
              appendFileSync(file, JSON.stringify(v) + '\n');
              existing.variations.add(ck + opts.runs);
            }
          }
        }
      }
    }
  }
  const counts = Object.entries(summary.outcomes).map(([k, v]) => `${k} ${v}`).join(', ') || 'none';
  log(`\nDone: ${summary.written} run(s) written, ${summary.skipped} already present. Outcomes: ${counts}`);
  const table = tallyTable(tally, paint);
  if (table.length) log(['', ...table].join('\n'));
  return summary;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let opts;
  try { opts = parseCli(process.argv.slice(2)); } catch (err) { console.error(`run: ${err.message}`); process.exit(2); }
  const summary = await runBench(opts);
  process.exitCode = summary.ollamaDown ? 1 : 0;
}
