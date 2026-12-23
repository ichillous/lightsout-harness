// A tiny JSON Schema checker for tool inputs. No dependencies.
// Supports: type, properties, required, additionalProperties: false, enum, minimum, maximum,
// exclusiveMinimum, minLength, maxLength, pattern, format: "date", items, minItems, maxItems.

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function typeOf(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}

function typeOk(want, v) {
  const got = typeOf(v);
  if (want === 'number') return got === 'number' || got === 'integer';
  return got === want;
}

/** Returns a list of problems, empty when the value fits the schema. */
export function validate(schema, value, at = 'input') {
  const out = [];
  if (!schema || typeof schema !== 'object') return out;
  if (schema.type && !typeOk(schema.type, value)) {
    out.push(`${at} must be ${schema.type === 'integer' ? 'a whole number' : `a${/^[aeiou]/.test(schema.type) ? 'n' : ''} ${schema.type}`}`);
    return out;
  }
  if (schema.enum && !schema.enum.includes(value)) out.push(`${at} must be one of: ${schema.enum.join(', ')}`);
  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) out.push(`${at} must be at least ${schema.minimum}`);
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) out.push(`${at} must be more than ${schema.exclusiveMinimum}`);
    if (schema.maximum !== undefined && value > schema.maximum) out.push(`${at} must be at most ${schema.maximum}`);
  }
  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.trim().length < schema.minLength) out.push(`${at} must have at least ${schema.minLength} character(s)`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength) out.push(`${at} must have at most ${schema.maxLength} characters`);
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) out.push(`${at} has the wrong format`);
    if (schema.format === 'date' && (!DATE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`)))) out.push(`${at} must be a date like 2026-12-31`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) out.push(`${at} needs at least ${schema.minItems} item(s)`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems) out.push(`${at} can have at most ${schema.maxItems} items`);
    if (schema.items) value.forEach((v, i) => out.push(...validate(schema.items, v, `${at}[${i}]`)));
  }
  if (typeOf(value) === 'object') {
    const props = schema.properties || {};
    for (const k of schema.required || []) if (value[k] === undefined) out.push(`${at}.${k} is required`);
    for (const [k, v] of Object.entries(value)) {
      if (props[k]) out.push(...validate(props[k], v, `${at}.${k}`));
      else if (schema.additionalProperties === false) out.push(`${at}.${k} is not allowed`);
    }
  }
  return out;
}
