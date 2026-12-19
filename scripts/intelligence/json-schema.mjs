// A small JSON Schema validator for the closed subset the intelligence
// schemas use (schemas/intelligence/*.schema.json). No npm dependencies:
// workflow-lint runs the tests without `npm ci`.
//
// Supported keywords: type (one name or a list; `integer` and `null`
// included), const, enum, properties, required, additionalProperties (only
// `false`), items, prefixItems, minItems, maxItems, uniqueItems, pattern,
// minLength, maxLength, minimum, maximum, exclusiveMinimum, oneOf, anyOf,
// $ref to `#` or
// `#/$defs/<name>`, $defs. Annotations: $schema, $id, $comment, title,
// description.
//
// Fail-closed rules, checked before any value is validated (checkSchema):
//   - UNSUPPORTED_KEYWORD: any other keyword, so a schema is never silently
//     under-enforced;
//   - OPEN_OBJECT: an object schema without `additionalProperties: false`;
//   - OPEN_ARRAY: a schema that allows arrays without saying what may be in
//     them: no `items`, or `prefixItems` without `items` (an open tail);
//   - REF_CYCLE: a $ref that reaches itself without reading into the value
//     (through $ref, oneOf or anyOf only), which would never end;
//   - UNCONSTRAINED_SCHEMA: a schema with none of type, const, enum, $ref,
//     oneOf, anyOf (it would accept anything), or a boolean schema;
//   - BAD_SCHEMA: a keyword whose value has the wrong shape;
//   - UNSUPPORTED_REF / UNRESOLVED_REF: a $ref that is not local or names
//     nothing.
// docs/intelligence/README.md has the conventions.

import { types } from 'node:util';

const { isProxy } = types;

const ANNOTATIONS = new Set(['$schema', '$id', '$comment', 'title', 'description']);
const KEYWORDS = new Set([
  ...ANNOTATIONS, '$defs', '$ref', 'type', 'const', 'enum', 'properties', 'required', 'additionalProperties', 'items', 'prefixItems',
  'minItems', 'maxItems', 'uniqueItems', 'pattern', 'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'oneOf', 'anyOf',
]);
const TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);
const CONSTRAINING = ['type', 'const', 'enum', '$ref', 'oneOf', 'anyOf'];
const OBJECT_KEYWORDS = ['properties', 'required', 'additionalProperties'];

/** A schema this validator refuses to use. `code` names the rule, `path` the place in the schema. */
export class SchemaError extends Error {
  constructor(code, path, message) {
    super(`${code} at ${path || '#'}: ${message}`);
    this.name = 'SchemaError';
    this.code = code;
    this.path = path || '#';
  }
}

/** A value that does not match its schema. `errors` is the full list. */
export class ValidationError extends Error {
  constructor(label, errors) {
    super(`SCHEMA_VIOLATION: ${label}: ${errors.slice(0, 5).map((e) => `${e.path || '/'} ${e.message}`).join('; ')}${errors.length > 5 ? `; and ${errors.length - 5} more` : ''}`);
    this.name = 'ValidationError';
    this.code = 'SCHEMA_VIOLATION';
    this.errors = errors;
  }
}

/**
 * True when every own property is as JSON.parse makes it: a string key, a data property (no
 * getter or setter) and enumerable. An array's `length` is the one non-enumerable key allowed.
 */
const ownDataOnly = (v) => Reflect.ownKeys(v).every((k) => {
  if (typeof k !== 'string') return false;
  const d = Reflect.getOwnPropertyDescriptor(v, k);
  return 'value' in d && (d.enumerable || (k === 'length' && Array.isArray(v)));
});

/**
 * A plain object as JSON.parse makes it: Object.prototype or null as prototype,
 * not a Proxy, data properties only. A getter or a Proxy trap could show the
 * validator one value and the digest another, or grow a list while it is walked.
 */
export const isPlainObject = (v) => {
  if (v === null || typeof v !== 'object' || Array.isArray(v) || isProxy(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return (proto === Object.prototype || proto === null) && ownDataOnly(v);
};
const isCount = (v) => Number.isSafeInteger(v) && v >= 0;

/**
 * True when an array is not a Proxy, has Array.prototype as its prototype, holds
 * only data properties, and its own keys are
 * exactly its indexes 0..length-1 (plus `length`): no hole and no other property. JSON.parse only makes such arrays.
 * The cost follows the properties present, not `length`, so `a.length = 1e9`
 * on an empty array is answered at once.
 */
export function isDenseArray(value) {
  // A subclass or a changed prototype can supply its own map or Symbol.species: not JSON.parse output.
  if (isProxy(value) || Object.getPrototypeOf(value) !== Array.prototype) return false;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== value.length + 1) return false;
  for (let i = 0; i < value.length; i++) if (keys[i] !== String(i)) return false;
  // No index getter: it could change what each walk reads, or grow the array while it is walked.
  return ownDataOnly(value);
}

/** JSON text with object keys sorted at every depth; used for equality and for stable output. Throws on a sparse array. */
export function canonicalJson(value, indent) {
  const sort = (v) => {
    if (Array.isArray(v)) {
      if (!isDenseArray(v)) throw new TypeError('canonicalJson: a sparse array, an array with other properties, or an array that is not a plain Array');
      const out = [];
      for (let i = 0; i < v.length; i++) out.push(sort(v[i]));
      return out;
    }
    if (isPlainObject(v)) return Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])]));
    return v;
  };
  return JSON.stringify(sort(value), null, indent);
}

/** The JSON Schema type name of a value, or null when it is not a JSON value. */
function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  switch (typeof value) {
    case 'string': return 'string';
    case 'boolean': return 'boolean';
    case 'number': return Number.isFinite(value) ? 'number' : null;
    case 'object': return isPlainObject(value) ? 'object' : null;
    default: return null;
  }
}

function resolveRef(root, ref, path) {
  if (ref === '#') return root;
  const m = /^#\/\$defs\/([^/~]+)$/.exec(typeof ref === 'string' ? ref : '');
  if (!m) throw new SchemaError('UNSUPPORTED_REF', path, `only "#" and "#/$defs/<name>" are supported, found ${JSON.stringify(ref)}`);
  const target = root.$defs?.[m[1]];
  if (target === undefined) throw new SchemaError('UNRESOLVED_REF', path, `${ref} names no definition`);
  return target;
}

function checkNode(root, schema, path) {
  if (!isPlainObject(schema)) throw new SchemaError('UNCONSTRAINED_SCHEMA', path, 'a schema must be an object (boolean schemas are not supported)');
  for (const key of Object.keys(schema)) if (!KEYWORDS.has(key)) throw new SchemaError('UNSUPPORTED_KEYWORD', path, `keyword ${JSON.stringify(key)} is not implemented`);
  if (!CONSTRAINING.some((k) => k in schema)) throw new SchemaError('UNCONSTRAINED_SCHEMA', path, `needs one of ${CONSTRAINING.join(', ')}`);
  const bad = (keyword, message) => new SchemaError('BAD_SCHEMA', `${path}/${keyword}`, message);

  let types = null;
  if ('type' in schema) {
    types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.length || types.some((t) => !TYPES.has(t)) || new Set(types).size !== types.length) throw bad('type', `must be a type name or a list of distinct type names, found ${JSON.stringify(schema.type)}`);
  }
  if ('$ref' in schema) resolveRef(root, schema.$ref, `${path}/$ref`);
  if ('enum' in schema && (!Array.isArray(schema.enum) || !schema.enum.length)) throw bad('enum', 'must be a non-empty list');
  for (const key of ['const', 'enum']) if (key in schema && typeOf(schema[key]) === null) throw bad(key, 'must be a JSON value');

  if (types?.includes('object') || OBJECT_KEYWORDS.some((k) => k in schema)) {
    if (schema.additionalProperties !== false) throw new SchemaError('OPEN_OBJECT', path, 'an object schema must set additionalProperties: false');
    if (!types?.includes('object')) throw bad('type', 'a schema with properties, required or additionalProperties must list the type object');
    if ('properties' in schema && !isPlainObject(schema.properties)) throw bad('properties', 'must be an object');
    const names = Object.keys(schema.properties ?? {});
    if ('required' in schema) {
      const req = schema.required;
      if (!Array.isArray(req) || req.some((r) => typeof r !== 'string') || new Set(req).size !== req.length) throw bad('required', 'must be a list of distinct names');
      for (const r of req) if (!names.includes(r)) throw bad('required', `${JSON.stringify(r)} is required but is not a declared property`);
    }
    for (const name of names) checkNode(root, schema.properties[name], `${path}/properties/${name}`);
  }
  if ('prefixItems' in schema) {
    if (!Array.isArray(schema.prefixItems) || !schema.prefixItems.length) throw bad('prefixItems', 'must be a non-empty list of schemas');
    schema.prefixItems.forEach((s, i) => checkNode(root, s, `${path}/prefixItems/${i}`));
  }
  if ('items' in schema) {
    // `items: false` closes a tuple; it is the one boolean schema accepted.
    if (schema.items === false) {
      if (!('prefixItems' in schema)) throw bad('items', '`false` is only supported after prefixItems');
    } else checkNode(root, schema.items, `${path}/items`);
  }
  for (const key of ['minItems', 'maxItems', 'minLength', 'maxLength']) if (key in schema && !isCount(schema[key])) throw bad(key, 'must be a non-negative integer');
  for (const key of ['minimum', 'maximum', 'exclusiveMinimum']) if (key in schema && typeOf(schema[key]) !== 'number') throw bad(key, 'must be a number');
  if ('uniqueItems' in schema && typeof schema.uniqueItems !== 'boolean') throw bad('uniqueItems', 'must be true or false');
  if ('pattern' in schema) {
    if (typeof schema.pattern !== 'string') throw bad('pattern', 'must be a string');
    try {
      new RegExp(schema.pattern, 'u');
    } catch (error) {
      throw bad('pattern', `is not a valid regular expression: ${error.message}`);
    }
  }
  for (const key of ['oneOf', 'anyOf']) {
    if (!(key in schema)) continue;
    if (!Array.isArray(schema[key]) || !schema[key].length) throw bad(key, 'must be a non-empty list of schemas');
    schema[key].forEach((s, i) => checkNode(root, s, `${path}/${key}/${i}`));
  }
  if (types?.includes('array') || 'prefixItems' in schema || 'items' in schema) {
    // An array schema must say what every item may be: `items` as a schema,
    // or a tuple closed with `items: false`. Otherwise anything nests inside.
    if (!('items' in schema)) throw new SchemaError('OPEN_ARRAY', path, 'prefixItems' in schema ? 'prefixItems without items leaves the tail open; add `items: false` or an items schema' : 'an array schema must set items (or prefixItems with items: false)');
    if (!types?.includes('array')) throw bad('type', 'a schema with items or prefixItems must list the type array');
  }
  if ('$defs' in schema) {
    if (schema !== root) throw bad('$defs', 'is only supported at the root of the schema');
    if (!isPlainObject(schema.$defs)) throw bad('$defs', 'must be an object');
    for (const [name, s] of Object.entries(schema.$defs)) checkNode(root, s, `${path}/$defs/${name}`);
  }
}

const checked = new WeakSet();

/** The $ref targets a schema reaches while still at the same value: through $ref, oneOf and anyOf. */
function sameValueRefs(schema, out = []) {
  if (!isPlainObject(schema)) return out;
  if (typeof schema.$ref === 'string') out.push(schema.$ref);
  for (const key of ['oneOf', 'anyOf']) for (const s of schema[key] ?? []) sameValueRefs(s, out);
  return out;
}

/** Throws REF_CYCLE when a $ref can reach itself without reading into the value. */
function checkRefCycles(root) {
  const state = new Map();
  const visitRef = (ref, trail) => {
    if (state.get(ref) === 'done') return;
    if (state.get(ref) === 'open') throw new SchemaError('REF_CYCLE', '#', `${[...trail, ref].join(' -> ')} refers back to itself without reading into the value`);
    state.set(ref, 'open');
    for (const next of sameValueRefs(resolveRef(root, ref, ref))) visitRef(next, [...trail, ref]);
    state.set(ref, 'done');
  };
  for (const ref of sameValueRefs(root)) visitRef(ref, ['#']);
  for (const name of Object.keys(root.$defs ?? {})) visitRef(`#/$defs/${name}`, []);
}

/** Throws a SchemaError unless every part of the schema is implemented and closed. */
export function checkSchema(schema) {
  if (isPlainObject(schema) && checked.has(schema)) return;
  checkNode(schema, schema, '#');
  checkRefCycles(schema);
  checked.add(schema);
}

const matchesType = (name, value) => {
  const actual = typeOf(value);
  return name === 'integer' ? actual === 'number' && Number.isInteger(value) : actual === name;
};

function visit(root, schema, value, path, errors) {
  const fail = (keyword, message) => errors.push({ path, keyword, message });
  const actual = typeOf(value);
  if (actual === null) return fail('type', 'is not a JSON value');
  // A hole or a non-index property is not JSON. One error, and the array is not walked:
  // its length may be huge while almost nothing is in it.
  if (actual === 'array' && !isDenseArray(value)) return fail('type', 'is not a JSON value (a sparse array, an array with other properties, or an array that is not a plain Array)');
  if ('$ref' in schema) visit(root, resolveRef(root, schema.$ref, path), value, path, errors);
  if ('type' in schema) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((t) => matchesType(t, value))) fail('type', `must be ${types.join(' or ')}, found ${actual}`);
  }
  // canonicalJson throws on a sparse array nested in the value; that value matches no const or enum.
  const text = ('const' in schema || 'enum' in schema) ? (() => { try { return canonicalJson(value); } catch { return null; } })() : null;
  if ('const' in schema && text !== canonicalJson(schema.const)) fail('const', `must be ${JSON.stringify(schema.const)}`);
  if ('enum' in schema && !schema.enum.some((e) => canonicalJson(e) === text)) fail('enum', `must be one of ${JSON.stringify(schema.enum)}`);

  if (actual === 'object' && schema.additionalProperties === false) {
    const properties = schema.properties ?? {};
    for (const name of schema.required ?? []) if (!Object.hasOwn(value, name)) fail('required', `is missing required property ${JSON.stringify(name)}`);
    for (const name of Object.keys(value)) {
      if (Object.hasOwn(properties, name)) visit(root, properties[name], value[name], `${path}/${name}`, errors);
      else fail('additionalProperties', `has undeclared property ${JSON.stringify(name)}`);
    }
  }
  if (actual === 'array') {
    const prefix = schema.prefixItems ?? [];
    // The array is dense here (checked above), so every index holds an item.
    for (let i = 0; i < value.length; i++) {
      const item = value[i];
      if (i < prefix.length) visit(root, prefix[i], item, `${path}/${i}`, errors);
      else if (schema.items === false) errors.push({ path: `${path}/${i}`, keyword: 'items', message: 'is beyond the last allowed item' });
      else if (schema.items) visit(root, schema.items, item, `${path}/${i}`, errors);
    }
    if ('minItems' in schema && value.length < schema.minItems) fail('minItems', `must have at least ${schema.minItems} item(s), found ${value.length}`);
    if ('maxItems' in schema && value.length > schema.maxItems) fail('maxItems', `must have at most ${schema.maxItems} item(s), found ${value.length}`);
    if (schema.uniqueItems === true) {
      // An item that is not JSON (a nested sparse array) is reported by its own visit; skip the comparison then.
      let texts = null;
      try { texts = []; for (let i = 0; i < value.length; i++) texts.push(canonicalJson(value[i])); } catch { texts = null; }
      if (texts && new Set(texts).size !== texts.length) fail('uniqueItems', 'must not repeat an item');
    }
  }
  if (actual === 'string') {
    const length = [...value].length;
    if ('minLength' in schema && length < schema.minLength) fail('minLength', `must be at least ${schema.minLength} character(s)`);
    if ('maxLength' in schema && length > schema.maxLength) fail('maxLength', `must be at most ${schema.maxLength} character(s)`);
    if ('pattern' in schema && !new RegExp(schema.pattern, 'u').test(value)) fail('pattern', `must match ${schema.pattern}`);
  }
  if (actual === 'number') {
    if ('minimum' in schema && value < schema.minimum) fail('minimum', `must be at least ${schema.minimum}`);
    if ('maximum' in schema && value > schema.maximum) fail('maximum', `must be at most ${schema.maximum}`);
    if ('exclusiveMinimum' in schema && value <= schema.exclusiveMinimum) fail('exclusiveMinimum', `must be more than ${schema.exclusiveMinimum}`);
  }
  for (const key of ['oneOf', 'anyOf']) {
    if (!(key in schema)) continue;
    const passing = schema[key].filter((s) => {
      const sub = [];
      visit(root, s, value, path, sub);
      return sub.length === 0;
    }).length;
    if (key === 'oneOf' && passing !== 1) fail('oneOf', `must match exactly one alternative, matched ${passing}`);
    if (key === 'anyOf' && passing === 0) fail('anyOf', 'must match at least one alternative');
  }
}

/**
 * Validates a value. Throws a SchemaError when the schema itself is refused;
 * otherwise returns { valid, errors }, each error { path, keyword, message }
 * with `path` a JSON pointer into the value.
 */
export function validate(schema, value) {
  checkSchema(schema);
  const errors = [];
  visit(schema, schema, value, '', errors);
  return { valid: errors.length === 0, errors };
}

/** Like validate, but throws a ValidationError (code SCHEMA_VIOLATION) naming `label` when the value does not match. */
export function assertValid(schema, value, label = 'value') {
  const { valid, errors } = validate(schema, value);
  if (!valid) throw new ValidationError(label, errors);
  return value;
}
