// The in-repo JSON Schema validator: what it enforces and what it refuses.
// Run with `node --test scripts/intelligence/*.test.mjs` (no npm install needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SchemaError, ValidationError, assertValid, canonicalJson, checkSchema, validate } from './json-schema.mjs';

const closed = (properties, required = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, required, properties });
const keywords = (schema, value) => validate(schema, value).errors.map((e) => `${e.path}:${e.keyword}`);
const refused = (schema, code) => assert.throws(() => checkSchema(schema), (error) => error instanceof SchemaError && error.code === code, `${JSON.stringify(schema)} must be refused as ${code}`);

test('type: every name, lists of names, integer and null', () => {
  const samples = { object: {}, array: [], string: 'a', number: 1.5, integer: 3, boolean: false, null: null };
  for (const [type, value] of Object.entries(samples)) {
    const schema = type === 'object' ? { type, additionalProperties: false } : type === 'array' ? { type, items: { type: 'integer' } } : { type };
    assert.deepEqual(keywords(schema, value), [], type);
    for (const [other, wrong] of Object.entries(samples)) {
      if (other === type || (type === 'number' && other === 'integer')) continue;
      assert.deepEqual(keywords(schema, wrong), [':type'], `${type} must reject a ${other}`);
    }
  }
  assert.deepEqual(keywords({ type: 'integer' }, 3.5), [':type']);
  assert.deepEqual(keywords({ type: 'integer' }, 3.0), []);
  assert.deepEqual(keywords({ type: ['string', 'null'] }, null), []);
  assert.deepEqual(keywords({ type: ['string', 'null'] }, 'a'), []);
  assert.deepEqual(keywords({ type: ['string', 'null'] }, 0), [':type']);
  // Not JSON at all: never valid, whatever the schema says.
  for (const value of [undefined, NaN, Infinity, () => 1, new Date(0), 1n]) assert.equal(validate({ type: ['number', 'string', 'object', 'null'], additionalProperties: false }, value).valid, false);
});

test('const and enum compare by value, whatever the key order', () => {
  assert.deepEqual(keywords({ const: 1 }, 1), []);
  assert.deepEqual(keywords({ const: 1 }, '1'), [':const']);
  assert.deepEqual(keywords({ const: { a: 1, b: [2] } }, { b: [2], a: 1 }), []);
  assert.deepEqual(keywords({ enum: ['a', null, 2] }, null), []);
  assert.deepEqual(keywords({ enum: ['a', null, 2] }, 'b'), [':enum']);
});

test('objects: required, undeclared properties and nested paths', () => {
  const schema = closed({ id: { type: 'string' }, inner: closed({ n: { type: 'integer' } }) }, ['id']);
  assert.deepEqual(keywords(schema, { id: 'x' }), []);
  assert.deepEqual(keywords(schema, {}), [':required']);
  assert.deepEqual(keywords(schema, { id: 'x', extra: 1 }), [':additionalProperties']);
  assert.deepEqual(keywords(schema, { id: 'x', inner: { n: 'one' } }), ['/inner/n:type']);
  assert.deepEqual(keywords(schema, { id: 'x', inner: { n: 1, m: 2 } }), ['/inner:additionalProperties']);
  // Inherited names are not properties of the value.
  assert.deepEqual(keywords(closed({ toString: { type: 'string' } }), {}), [':required']);
  assert.deepEqual(keywords(closed({ a: { type: 'string' } }, []), JSON.parse('{"__proto__": 1}')), [':additionalProperties']);
});

test('arrays: items, prefixItems, minItems, maxItems, uniqueItems', () => {
  const list = { type: 'array', items: { type: 'integer' }, minItems: 1, maxItems: 3, uniqueItems: true };
  assert.deepEqual(keywords(list, [1, 2]), []);
  assert.deepEqual(keywords(list, []), [':minItems']);
  assert.deepEqual(keywords(list, [1, 2, 3, 4]), [':maxItems']);
  assert.deepEqual(keywords(list, [1, 'b']), ['/1:type']);
  assert.deepEqual(keywords(list, [1, 1]), [':uniqueItems']);
  assert.deepEqual(keywords({ type: 'array', uniqueItems: true, items: closed({ a: { type: 'integer' }, b: { type: 'integer' } }) }, [{ a: 1, b: 2 }, { b: 2, a: 1 }]), [':uniqueItems']);
  const tuple = { type: 'array', prefixItems: [{ type: 'string' }, { type: 'integer' }], items: false };
  assert.deepEqual(keywords(tuple, ['a', 1]), []);
  assert.deepEqual(keywords(tuple, ['a', 'b']), ['/1:type']);
  assert.deepEqual(keywords(tuple, ['a', 1, 2]), ['/2:items']);
  assert.deepEqual(keywords({ type: 'array', prefixItems: [{ type: 'string' }], items: { type: 'integer' } }, ['a', 1, 'x']), ['/2:type']);
});

test('arrays: a sparse array, or one with other properties, is not a JSON value, reported once at the array', () => {
  // Regression: forEach skipped holes; then walking every index made `length = 1e9` exhaust memory.
  const list = { type: 'array', items: { type: 'integer' }, minItems: 1, maxItems: 3 };
  const SPARSE = 'is not a JSON value (a sparse array, an array with other properties, or an array that is not a plain Array)';
  assert.deepEqual(validate(list, new Array(1)).errors, [{ path: '', keyword: 'type', message: SPARSE }]);
  assert.deepEqual(keywords(list, [, 1]), [':type']);
  assert.deepEqual(keywords(list, [1, , 3]), [':type']);
  assert.deepEqual(keywords({ type: 'array', prefixItems: [{ type: 'string' }], items: false }, new Array(1)), [':type']);
  assert.deepEqual(keywords({ type: 'array', items: { type: 'integer' }, uniqueItems: true }, [, , 1]), [':type']);
  const extra = [1];
  extra.foo = NaN;
  assert.deepEqual(keywords(list, extra), [':type']);
  const huge = [];
  huge.length = 1e9;
  const started = process.hrtime.bigint();
  assert.deepEqual(keywords(list, huge), [':type']);
  assert.ok(process.hrtime.bigint() - started < 1_000_000_000n, 'answered without walking the length');
  // Nested under an enum or a uniqueItems list, it neither matches nor throws.
  assert.deepEqual(keywords({ type: 'array', items: { type: 'array', items: { type: 'integer' } }, enum: [[[1]]] }, [new Array(1)]), [':enum', '/0:type']);
  assert.deepEqual(keywords({ type: 'array', items: { type: 'array', items: { type: 'integer' } }, uniqueItems: true }, [new Array(1), new Array(1)]), ['/0:type', '/1:type']);
  assert.throws(() => canonicalJson([, 1]), /sparse array/);
  assert.throws(() => canonicalJson(extra), /other properties/);
  // Regression: a subclass or a changed prototype supplied its own map or Symbol.species.
  class Sub extends Array {}
  const sub = new Sub();
  sub[0] = 1;
  assert.deepEqual(keywords(list, sub), [':type']);
  const swapped = [1];
  Object.setPrototypeOf(swapped, Object.assign(Object.create(Array.prototype), { map() { throw new Error('boom'); } }));
  assert.deepEqual(keywords(list, swapped), [':type']);
  assert.throws(() => canonicalJson(sub), /plain Array/);
  // Regression: a Proxy or a getter could show the validator one value and the digest another, or grow while walked.
  assert.deepEqual(keywords(list, new Proxy([1], {})), [':type']);
  const getter = [1];
  Object.defineProperty(getter, 0, { get: () => 1, enumerable: true });
  assert.deepEqual(keywords(list, getter), [':type']);
  assert.deepEqual(keywords({ type: 'object', additionalProperties: false, properties: { a: { type: 'integer' } } }, new Proxy({ a: 1 }, {})), [':type']);
  const objGetter = {};
  Object.defineProperty(objGetter, 'a', { get: () => 1, enumerable: true });
  assert.deepEqual(keywords({ type: 'object', additionalProperties: false, properties: { a: { type: 'integer' } } }, objGetter), [':type']);
  assert.throws(() => canonicalJson(getter), /plain Array/);
  // Regression: a non-enumerable or symbol-keyed property was seen by `required` and the semantic phase but not checked or digested.
  const hidden = Object.defineProperty({}, 'a', { value: 5 });
  assert.deepEqual(keywords({ type: 'object', additionalProperties: false, required: ['a'], properties: { a: { type: 'string' } } }, hidden), [':type']);
  assert.deepEqual(keywords({ type: 'object', additionalProperties: false, properties: {} }, { [Symbol('s')]: 1 }), [':type']);
  const hiddenIndex = [1];
  Object.defineProperty(hiddenIndex, 0, { value: 1, enumerable: false });
  assert.deepEqual(keywords(list, hiddenIndex), [':type']);
  // An explicit undefined is reported at its index.
  assert.deepEqual(keywords(list, [undefined]), ['/0:type']);
});

test('strings and numbers: pattern, lengths in code points, minimum, maximum', () => {
  const sha = { type: 'string', pattern: '^[0-9a-f]{40}$' };
  assert.deepEqual(keywords(sha, 'a'.repeat(40)), []);
  assert.deepEqual(keywords(sha, 'A'.repeat(40)), [':pattern']);
  assert.deepEqual(keywords({ type: 'string', minLength: 2, maxLength: 2 }, '\u{1F600}\u{1F600}'), []);
  assert.deepEqual(keywords({ type: 'string', minLength: 2 }, 'a'), [':minLength']);
  assert.deepEqual(keywords({ type: 'string', maxLength: 1 }, 'ab'), [':maxLength']);
  assert.deepEqual(keywords({ type: 'number', minimum: 0, maximum: 10 }, 10), []);
  assert.deepEqual(keywords({ type: 'number', minimum: 0, maximum: 10 }, -1), [':minimum']);
  assert.deepEqual(keywords({ type: 'number', minimum: 0, maximum: 10 }, 11), [':maximum']);
  // A keyword for another type does not apply (JSON Schema semantics).
  assert.deepEqual(keywords({ type: ['string', 'integer'], minLength: 3 }, 1), []);
});

test('oneOf needs exactly one match, anyOf at least one', () => {
  const one = { oneOf: [{ type: 'integer' }, { type: 'number', minimum: 10 }] };
  assert.deepEqual(keywords(one, 3), []);
  assert.deepEqual(keywords(one, 10.5), []);
  assert.deepEqual(keywords(one, 12), [':oneOf']);
  assert.deepEqual(keywords(one, 'x'), [':oneOf']);
  const any = { anyOf: [{ type: 'integer' }, { type: 'number', minimum: 10 }] };
  assert.deepEqual(keywords(any, 12), []);
  assert.deepEqual(keywords(any, 'x'), [':anyOf']);
});

test('$ref: local definitions, the root, and recursion', () => {
  const tree = { $defs: { node: closed({ name: { type: 'string' }, children: { type: 'array', items: { $ref: '#/$defs/node' } } }, ['name']) }, $ref: '#/$defs/node' };
  assert.deepEqual(keywords(tree, { name: 'a', children: [{ name: 'b', children: [] }] }), []);
  assert.deepEqual(keywords(tree, { name: 'a', children: [{ name: 'b', children: [{ nome: 'c' }] }] }), ['/children/0/children/0:required', '/children/0/children/0:additionalProperties']);
  const self = { type: 'array', items: { $ref: '#' } };
  assert.deepEqual(keywords(self, [[], [[]]]), []);
  assert.deepEqual(keywords(self, [[1]]), ['/0/0:type']);
});

test('fail closed: an unimplemented keyword is refused by name, wherever it sits', () => {
  for (const keyword of ['format', 'patternProperties', 'allOf', 'not', 'if', 'then', 'else', 'dependentRequired', 'exclusiveMaximum', 'multipleOf', 'contains', 'propertyNames', 'minProperties', 'maxProperties', 'unevaluatedProperties', 'default', 'examples', 'definitions', 'nullable', '$anchor', '$dynamicRef']) {
    const error = (() => {
      try {
        checkSchema({ type: 'string', [keyword]: true });
      } catch (e) {
        return e;
      }
      return null;
    })();
    assert.ok(error instanceof SchemaError && error.code === 'UNSUPPORTED_KEYWORD' && error.message.includes(JSON.stringify(keyword)), keyword);
  }
  refused(closed({ a: { type: 'string', format: 'date-time' } }), 'UNSUPPORTED_KEYWORD');
  refused({ type: 'array', items: { type: 'string', format: 'uri' } }, 'UNSUPPORTED_KEYWORD');
  refused({ oneOf: [{ type: 'null' }, { type: 'string', contentEncoding: 'base64' }] }, 'UNSUPPORTED_KEYWORD');
  refused({ $ref: '#/$defs/a', $defs: { a: { type: 'string', deprecated: true } } }, 'UNSUPPORTED_KEYWORD');
  // validate and assertValid refuse the schema too, before looking at the value.
  assert.throws(() => validate({ type: 'string', format: 'email' }, 'not checked'), { code: 'UNSUPPORTED_KEYWORD' });
  assert.throws(() => assertValid({ type: 'string', format: 'email' }, 'not checked'), { code: 'UNSUPPORTED_KEYWORD' });
});

test('fail closed: an object schema that is not closed is refused', () => {
  refused({ type: 'object' }, 'OPEN_OBJECT');
  refused({ type: 'object', properties: { a: { type: 'string' } } }, 'OPEN_OBJECT');
  refused({ type: 'object', additionalProperties: true, properties: {} }, 'OPEN_OBJECT');
  refused({ type: 'object', additionalProperties: { type: 'string' } }, 'OPEN_OBJECT');
  refused({ type: ['object', 'null'] }, 'OPEN_OBJECT');
  refused(closed({ inner: { type: 'object', properties: {} } }), 'OPEN_OBJECT');
  refused({ type: 'array', items: { type: 'object' } }, 'OPEN_OBJECT');
  refused({ $ref: '#/$defs/a', $defs: { a: { type: 'object' } } }, 'OPEN_OBJECT');
  // Object keywords without the type would never be applied by a standard validator to a non-object, and would let objects through here.
  refused({ properties: { a: { type: 'string' } }, additionalProperties: false, type: 'string' }, 'BAD_SCHEMA');
  refused({ required: ['a'], enum: [1] }, 'OPEN_OBJECT');
  checkSchema(closed({}));
});

test('fail closed: schemas that constrain nothing, bad keyword values and bad references', () => {
  for (const schema of [{}, true, false, null, 'string', [], { title: 'anything' }, { minLength: 3 }, { items: { type: 'string' } }]) refused(schema, 'UNCONSTRAINED_SCHEMA');
  refused(closed({ a: {} }), 'UNCONSTRAINED_SCHEMA');
  refused({ type: 'array', items: true }, 'UNCONSTRAINED_SCHEMA');
  for (const schema of [
    { type: 'text' }, { type: [] }, { type: ['string', 'string'] }, { enum: [] }, { enum: 'a' }, { type: 'string', pattern: '(' }, { type: 'string', pattern: 3 },
    { type: 'string', minLength: -1 }, { type: 'array', minItems: 1.5 }, { type: 'number', minimum: '0' }, { type: 'array', uniqueItems: 'yes' }, { type: 'array', items: false },
    { type: 'array', prefixItems: [] }, { oneOf: [] }, { anyOf: { type: 'string' } }, closed({ a: { type: 'string' } }, ['b']), closed({ a: { type: 'string' } }, ['a', 'a']),
    { type: 'object', additionalProperties: false, properties: [] }, closed({ a: { type: 'string', $defs: {} } }),
  ]) refused(schema, 'BAD_SCHEMA');
  refused({ $ref: 'https://example.invalid/other.json' }, 'UNSUPPORTED_REF');
  refused({ $ref: '#/properties/a' }, 'UNSUPPORTED_REF');
  refused({ $ref: '#/$defs/missing', $defs: {} }, 'UNRESOLVED_REF');
});

test('fail closed: an array schema must say what its items may be (regression: items-less arrays let anything nest)', () => {
  // Each of these accepted [{ evil: 1 }] before: an array with no items schema is open at every depth below it.
  refused({ type: 'array' }, 'OPEN_ARRAY');
  refused({ type: ['array', 'null'] }, 'OPEN_ARRAY');
  refused({ type: 'array', minItems: 1, uniqueItems: true }, 'OPEN_ARRAY');
  refused({ type: 'array', prefixItems: [{ type: 'string' }] }, 'OPEN_ARRAY');
  refused(closed({ list: { type: 'array' } }), 'OPEN_ARRAY');
  refused({ type: 'array', items: { type: 'array' } }, 'OPEN_ARRAY');
  refused({ oneOf: [{ type: 'null' }, { type: 'array' }] }, 'OPEN_ARRAY');
  refused({ $ref: '#/$defs/a', $defs: { a: { type: 'array' } } }, 'OPEN_ARRAY');
  refused({ $defs: { unused: { type: 'array' } }, type: 'string' }, 'OPEN_ARRAY');
  // items or prefixItems on a schema that does not allow arrays is a mistake, not a constraint.
  refused({ type: 'string', items: { type: 'string' } }, 'BAD_SCHEMA');
  // Closed forms are accepted, and enforce their items.
  checkSchema({ type: 'array', items: { type: 'string' } });
  checkSchema({ type: 'array', prefixItems: [{ type: 'string' }], items: false });
  checkSchema({ type: 'array', prefixItems: [{ type: 'string' }], items: { type: 'integer' } });
  assert.deepEqual(keywords({ type: ['array', 'null'], items: closed({}) }, [{ evil: 1 }]), ['/0:additionalProperties']);
  assert.deepEqual(keywords({ type: 'array', prefixItems: [{ type: 'string' }], items: false }, ['a', { evil: 1 }]), ['/1:items']);
});

test('fail closed: a $ref cycle that reads nothing is refused by name, not by stack overflow', () => {
  refused({ $defs: { a: { $ref: '#/$defs/a' } }, $ref: '#/$defs/a' }, 'REF_CYCLE');
  refused({ $defs: { a: { $ref: '#/$defs/b' }, b: { anyOf: [{ type: 'null' }, { $ref: '#/$defs/a' }] } }, type: 'string' }, 'REF_CYCLE');
  refused({ oneOf: [{ type: 'null' }, { $ref: '#' }] }, 'REF_CYCLE');
  assert.throws(() => validate({ $defs: { a: { $ref: '#/$defs/a' } }, $ref: '#/$defs/a' }, 1), { name: 'SchemaError', code: 'REF_CYCLE' });
  // Recursion that reads into the value (an item, a property) ends, and is accepted.
  checkSchema({ type: 'array', items: { $ref: '#' } });
  checkSchema({ $defs: { node: closed({ next: { anyOf: [{ type: 'null' }, { $ref: '#/$defs/node' }] } }) }, $ref: '#/$defs/node' });
});

test('exclusiveMinimum: a number strictly above the bound', () => {
  const positive = { type: 'number', exclusiveMinimum: 0 };
  assert.deepEqual(keywords(positive, 0.5), []);
  assert.deepEqual(keywords(positive, 0), [':exclusiveMinimum']);
  assert.deepEqual(keywords(positive, -5), [':exclusiveMinimum']);
  refused({ type: 'number', exclusiveMinimum: '0' }, 'BAD_SCHEMA');
});

test('assertValid names the label and carries every error; canonicalJson sorts keys at every depth', () => {
  const schema = closed({ a: { type: 'integer' } });
  assert.deepEqual(assertValid(schema, { a: 1 }), { a: 1 });
  assert.throws(() => assertValid(schema, { a: 'x', b: 1 }, 'sample'), (error) => error instanceof ValidationError && error.code === 'SCHEMA_VIOLATION' && error.errors.length === 2 && error.message.includes('sample'));
  assert.equal(canonicalJson({ b: 1, a: { d: [{ z: 1, y: 2 }], c: null } }), '{"a":{"c":null,"d":[{"y":2,"z":1}]},"b":1}');
  assert.equal(canonicalJson({ b: 1, a: 2 }, 2), '{\n  "a": 2,\n  "b": 1\n}');
});
