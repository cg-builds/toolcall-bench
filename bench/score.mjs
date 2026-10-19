// Classifies one model response into a single outcome for a task (SPEC.md, "Scoring").
// response: { toolCalls: [{ function: { name, arguments } }], text, reasoning, error }, where each
// call's arguments is the joined JSON string (or an already parsed object). Only the first call
// is scored; callCount records how many there were. Reasoning text is never scanned for leaks.
import { validate } from './schema.mjs';

export const OUTCOMES = ['PASS', 'WRONG_TOOL', 'BAD_ARGS', 'LEAKED', 'NO_CALL', 'ERROR'];

// Tool-call syntax that shows up as plain text when a model's call is not parsed by Ollama.
const LEAKS = [
  ['qwen-xml', /<function=[^>\s]+\s*>/],
  ['tool_call-tag', /<\/?tool_call>/],
  ['mistral', /\[TOOL_CALLS\]/],
  ['harmony', /<\|(?:channel|constrain|call)\|>|\bto=functions\.\w+/],
];
const JSON_CALL = [
  /\{\s*"name"\s*:\s*"([^"]+)"\s*,\s*"(?:arguments|parameters)"\s*:/g,
  /\{\s*"(?:arguments|parameters)"\s*:[\s\S]{0,400}?"name"\s*:\s*"([^"]+)"/g,
];

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

// Returns the leak format found in text, or null. A JSON leak must name one of the offered tools.
export function detectLeak(text, toolNames = []) {
  if (typeof text !== 'string' || !text) return null;
  for (const [format, re] of LEAKS) if (re.test(text)) return format;
  for (const re of JSON_CALL) for (const m of text.matchAll(re)) if (toolNames.includes(m[1])) return 'json';
  return null;
}

// Paths are compared with forward slashes so Windows-style answers pass the same checks.
const norm = (v) => (typeof v === 'string' ? v.replaceAll('\\', '/') : v);

// Returns why a task check fails for these args, or null when it passes.
function failedCheck(check, args) {
  if (!Object.hasOwn(args, check.arg)) return `${check.arg}: missing`;
  const v = norm(args[check.arg]);
  const str = typeof v === 'string';
  if (Object.hasOwn(check, 'equals') && v !== check.equals) return `${check.arg}: expected ${JSON.stringify(check.equals)}`;
  if (check.contains !== undefined && !(str && v.includes(check.contains))) return `${check.arg}: should contain ${JSON.stringify(check.contains)}`;
  if (check.endsWith !== undefined && !(str && v.endsWith(check.endsWith))) return `${check.arg}: should end with ${JSON.stringify(check.endsWith)}`;
  if (check.matches !== undefined && !(str && new RegExp(check.matches, check.flags || '').test(v))) return `${check.arg}: should match /${check.matches}/`;
  return null;
}

// task: { accept: [tool names], checks: [{ tool, arg, equals | contains | endsWith | matches, flags }] }
// tools: the tool definitions that were offered to the model (OpenAI format).
export function score(response, task, tools) {
  const r = response || {};
  const toolCalls = Array.isArray(r.toolCalls) ? r.toolCalls : [];
  const result = (outcome, extra = {}) => ({ outcome, callCount: toolCalls.length, ...extra });
  if (r.error) return result('ERROR', { reason: String(r.error) });

  const offered = new Map((Array.isArray(tools) ? tools : []).map((t) => [t?.function?.name, t]));
  if (!toolCalls.length) {
    const leak = detectLeak(r.text, [...offered.keys()]);
    return leak ? result('LEAKED', { leakFormat: leak }) : result('NO_CALL');
  }

  const fn = toolCalls[0]?.function || {};
  const tool = fn.name;
  const accept = Array.isArray(task?.accept) ? task.accept : [];
  if (!offered.has(tool)) return result('WRONG_TOOL', { tool, reason: 'tool was not offered' });
  if (!accept.includes(tool)) return result('WRONG_TOOL', { tool, reason: 'tool is not acceptable for this task' });

  let args = fn.arguments ?? {};
  if (typeof args === 'string') {
    try { args = args.trim() ? JSON.parse(args) : {}; } catch { return result('BAD_ARGS', { tool, reason: 'arguments are not valid JSON' }); }
  }
  if (typeOf(args) !== 'object') return result('BAD_ARGS', { tool, reason: 'arguments must be a JSON object' });

  const problems = validate(args, offered.get(tool).function?.parameters || { type: 'object' });
  if (problems.length) return result('BAD_ARGS', { tool, args, reason: problems.join('; ') });
  for (const check of Array.isArray(task?.checks) ? task.checks : []) {
    if (check.tool && check.tool !== tool) continue;
    const why = failedCheck(check, args);
    if (why) return result('BAD_ARGS', { tool, args, reason: why });
  }
  return result('PASS', { tool, args });
}
