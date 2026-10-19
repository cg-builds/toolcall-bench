// Parsing helpers for the relay, split out of toolcall-relay.mjs so they can be unit tested.
// parseCall turns leaked "<function=NAME><parameter=KEY>VALUE</parameter></function>" text
// into { name, args }; coerce converts one parameter value using the tool's JSON schema.
const MARKERS = ['<function=', '<tool_call>'];

export function coerce(raw, schema) {
  const v = raw.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
  const t = schema?.type;
  if (t === 'string' || (Array.isArray(t) && t.includes('string'))) return v;
  const s = v.trim();
  // The model sometimes writes Python-style literals (True / False / None).
  if (/^(true|false)$/i.test(s) && (!t || t === 'boolean' || (Array.isArray(t) && t.includes('boolean')))) return s.toLowerCase() === 'true';
  if (/^(none|null)$/i.test(s)) return null;
  if (t) { try { return JSON.parse(s); } catch { return v; } }
  if (/^(-?\d+(\.\d+)?|true|false|null)$/.test(s) || /^[[{]/.test(s)) { try { return JSON.parse(s); } catch { /* keep text */ } }
  return v;
}

export function parseCall(text, toolsByName) {
  const m = text.match(/<function=([^>\s]+)\s*>([\s\S]*?)(?:<\/function>|$)/);
  if (!m) return null;
  const name = m[1].trim();
  if (!toolsByName[name]) return null;
  const props = toolsByName[name]?.function?.parameters?.properties || {};
  const args = {};
  const re = /<parameter=([^>\s]+)\s*>([\s\S]*?)<\/parameter>/g;
  let p;
  while ((p = re.exec(m[2]))) args[p[1].trim()] = coerce(p[2], props[p[1].trim()]);
  return { name, args };
}

// Longest suffix of s that could be the start of a marker (held back until we know).
export function partialMarkerSuffix(s) {
  let best = 0;
  for (const mk of MARKERS) for (let n = Math.min(mk.length - 1, s.length); n > best; n--) if (s.endsWith(mk.slice(0, n))) { best = n; break; }
  return best;
}
