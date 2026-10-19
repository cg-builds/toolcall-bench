// Minimal JSON-schema check for tool arguments: type, required and enum, applied through nested
// properties and items. Returns a list of problems; an empty list means the value is valid.
// Everything else in a schema (format, additionalProperties, minLength, ...) is ignored.

const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

function matchesType(value, type) {
  if (type === 'integer') return Number.isInteger(value);
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  return typeOf(value) === type;
}

export function validate(value, schema, path = '$') {
  if (!schema || typeof schema !== 'object') return [];
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => matchesType(value, t))) return [`${path}: expected ${types.join(' or ')}, got ${typeOf(value)}`];
  }
  const problems = [];
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    problems.push(`${path}: must be one of ${schema.enum.map((e) => JSON.stringify(e)).join(', ')}`);
  }
  if (typeOf(value) === 'object') {
    for (const key of Array.isArray(schema.required) ? schema.required : []) {
      if (!Object.hasOwn(value, key)) problems.push(`${path}.${key}: required`);
    }
    const props = schema.properties && typeof schema.properties === 'object' ? schema.properties : {};
    for (const [key, sub] of Object.entries(props)) {
      if (Object.hasOwn(value, key)) problems.push(...validate(value[key], sub, `${path}.${key}`));
    }
  }
  if (Array.isArray(value) && schema.items) {
    value.forEach((item, i) => problems.push(...validate(item, schema.items, `${path}[${i}]`)));
  }
  return problems;
}
