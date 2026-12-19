// The YAML subset reader: what it reads, and that it stops by name on the rest.
// Run with `node --test scripts/intelligence/*.test.mjs` (no npm install needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { YamlSubsetError, parseYaml } from './yaml-subset.mjs';

const y = (...lines) => parseYaml(lines.join('\n'));
const stops = (lines, code, line) =>
  assert.throws(() => parseYaml(lines.join('\n')), (error) => error instanceof YamlSubsetError && error.code === code && (line === undefined || error.line === line), `${JSON.stringify(lines)} must stop with ${code}${line ? ` at line ${line}` : ''}`);

test('mappings, nested mappings and scalars of the core schema', () => {
  assert.deepEqual(y('name: CI', 'on:', '  pull_request:', '  push:', '    branches: [main]', 'n: 22', 'f: 1.5', 'neg: -3', "s: '3.13'", 't: true', 'no: false', 'nil: null', 'tilde: ~', 'empty:'), {
    name: 'CI', on: { pull_request: null, push: { branches: ['main'] } }, n: 22, f: 1.5, neg: -3, s: '3.13', t: true, no: false, nil: null, tilde: null, empty: null,
  });
  // YAML 1.2: `on`, `yes`, `no` and `off` are strings, as keys and as values.
  assert.deepEqual(y('on: push', 'a: yes', 'b: off', 'c: On'), { on: 'push', a: 'yes', b: 'off', c: 'On' });
  assert.deepEqual(y('"quoted key": 1', "'it''s': 2", 'with.dot-and_dash: 3'), { 'quoted key': 1, "it's": 2, 'with.dot-and_dash': 3 });
});

test('comments, blank lines and expressions', () => {
  assert.deepEqual(y('# head', '', 'a: b # trailing', '  # indented comment', 'c: ${{ github.ref }} # why', "d: 'kept # inside'", 'e: "kept # inside"', 'f: a#b', 'g: #only a comment', 'h: 1'), {
    a: 'b', c: '${{ github.ref }}', d: 'kept # inside', e: 'kept # inside', f: 'a#b', g: null, h: 1,
  });
  assert.deepEqual(y("if: needs.changes.outputs.full == 'true'", 'x: ${{ steps.route.outputs.full || \'true\' }}', 'run: node x.mjs --shard=${{ matrix.shard }}/${{ strategy.job-total }} "a b"', 'url: https://example.invalid/a:b'), {
    if: "needs.changes.outputs.full == 'true'", x: "${{ steps.route.outputs.full || 'true' }}", run: 'node x.mjs --shard=${{ matrix.shard }}/${{ strategy.job-total }} "a b"', url: 'https://example.invalid/a:b',
  });
});

test('sequences: block, at the key indent, of mappings, nested, and flow', () => {
  assert.deepEqual(y('a:', '  - x', "  - 'y z'", '  - 3', 'b:', '- p', '- q', 'c: 1'), { a: ['x', 'y z', 3], b: ['p', 'q'], c: 1 });
  assert.deepEqual(y('steps:', '  - uses: actions/checkout@abc # v1', '    with:', '      persist-credentials: false', '  - id: route', '    run: node a.mjs', '  - run: echo', '    if: always()', '  - name: Named', '    env:', '      A: 1', '    run: x'), {
    steps: [{ uses: 'actions/checkout@abc', with: { 'persist-credentials': false } }, { id: 'route', run: 'node a.mjs' }, { run: 'echo', if: 'always()' }, { name: 'Named', env: { A: 1 }, run: 'x' }],
  });
  assert.deepEqual(y('m:', '  - - a', '    - b', '  - - c', 'n:', '  -', '    k: v', '  - cron: \'32 4 * * 2\''), { m: [['a', 'b'], ['c']], n: [{ k: 'v' }, { cron: '32 4 * * 2' }] });
  assert.deepEqual(y('a: []', 'b: [1, 2]', "c: [changes, 'studio e2e', \"x,y\"]  # note", 'd: [ spaced , out ]'), { a: [], b: [1, 2], c: ['changes', 'studio e2e', 'x,y'], d: ['spaced', 'out'] });
  assert.deepEqual(y('paths:', "  - 'client/**'", '  # why', '  - tests/e2e/a.spec.ts', "  - '!docs/**'"), { paths: ['client/**', 'tests/e2e/a.spec.ts', '!docs/**'] });
});

test('block scalars: literal and folded, with clip, strip and keep', () => {
  assert.deepEqual(y('run: |', '  a', '    b', '', '  c # not a comment', 'next: 1'), { run: 'a\n  b\n\nc # not a comment\n', next: 1 });
  assert.deepEqual(y('run: |-', '  a', '  b', '', 'next: 1'), { run: 'a\nb', next: 1 });
  assert.deepEqual(y('run: |+', '  a', '', '', 'next: 1'), { run: 'a\n\n\n', next: 1 });
  assert.deepEqual(y('run: >', '  a', '  b', '', '  c', 'next: 1'), { run: 'a b\nc\n', next: 1 });
  assert.deepEqual(y('run: >-', '  a', '  b', '', '', '  c'), { run: 'a b\n\nc' });
  assert.deepEqual(y('steps:', '  - run: |', '      one', '      two: not a key', '    if: always()'), { steps: [{ run: 'one\ntwo: not a key\n', if: 'always()' }] });
  assert.deepEqual(y('steps:', '  - name: x', '    run: | # comment after the header', '      one'), { steps: [{ name: 'x', run: 'one\n' }] });
  assert.deepEqual(y('a: |', 'b: 1'), { a: '', b: 1 });
});

test('double-quoted escapes and single-quote doubling', () => {
  assert.deepEqual(y('a: "tab\\there \\"q\\" back\\\\slash\\nline"', "b: 'it''s'", 'c: ""', "d: ''"), { a: 'tab\there "q" back\\slash\nline', b: "it's", c: '', d: '' });
});

test('CRLF line ends and a byte-order mark are read', () => {
  assert.deepEqual(parseYaml('\uFEFFa: 1\r\nb:\r\n  - x\r\n'), { a: 1, b: ['x'] });
});

test('fail closed: each unsupported construct stops with its own code and line', () => {
  stops(['a: &anchor 1'], 'UNSUPPORTED_ANCHOR', 1);
  stops(['a: 1', 'b: *anchor'], 'UNSUPPORTED_ALIAS', 2);
  stops(['a:', '  - *anchor'], 'UNSUPPORTED_ALIAS', 2);
  stops(['a: !!str 1'], 'UNSUPPORTED_TAG', 1);
  stops(['a: { b: 1 }'], 'UNSUPPORTED_FLOW_MAPPING', 1);
  stops(['a: {}'], 'UNSUPPORTED_FLOW_MAPPING', 1);
  stops(['a:', '  - { b: 1 }'], 'UNSUPPORTED_FLOW_MAPPING', 2);
  stops(['a: [b, [c]]'], 'UNSUPPORTED_FLOW_SEQUENCE', 1);
  stops(['a: [b, {c: 1}]'], 'UNSUPPORTED_FLOW_SEQUENCE', 1);
  stops(['a: [b: 1]'], 'UNSUPPORTED_FLOW_SEQUENCE', 1);
  stops(['a: [b,', '  c]'], 'UNSUPPORTED_FLOW_SEQUENCE', 1);
  stops(['a: [b,, c]'], 'UNSUPPORTED_FLOW_SEQUENCE', 1);
  stops(['a: [b] c'], 'UNSUPPORTED_PLAIN_SCALAR', 1);
  stops(['? complex', ': value'], 'UNSUPPORTED_COMPLEX_KEY', 1);
  stops(['a:', '  - ? b'], 'UNSUPPORTED_COMPLEX_KEY', 2);
  stops(['a b: 1'], 'UNSUPPORTED_KEY', 1);
  stops(['just a scalar'], 'UNSUPPORTED_KEY', 1);
  stops(['a: 1', '"esc\\u0061ped": 2'], 'UNSUPPORTED_KEY', 2);
  stops(['a: "\\x41"'], 'UNSUPPORTED_ESCAPE', 1);
  stops(['a: "\\u0041"'], 'UNSUPPORTED_ESCAPE', 1);
  stops(['a: "open'], 'UNTERMINATED_QUOTE', 1);
  stops(["a: 'open", "  still'"], 'UNTERMINATED_QUOTE', 1);
  stops(["a: 'x' y"], 'UNSUPPORTED_PLAIN_SCALAR', 1);
  stops(['a: |2', '    x'], 'UNSUPPORTED_BLOCK_SCALAR', 1);
  stops(['a: >', '  x', '    more indented', '  y'], 'UNSUPPORTED_BLOCK_SCALAR', 1);
  stops(['a: |', '    x', '  y'], 'BAD_INDENT', 3);
  stops(['a: 0x1F'], 'UNSUPPORTED_NUMBER', 1);
  stops(['a: 1e3'], 'UNSUPPORTED_NUMBER', 1);
  stops(['a: .inf'], 'UNSUPPORTED_NUMBER', 1);
  stops(['a: 99999999999999999999'], 'UNSUPPORTED_NUMBER', 1);
  stops(['a: b: c'], 'UNSUPPORTED_PLAIN_SCALAR', 1);
  stops(['a: @x'], 'UNSUPPORTED_PLAIN_SCALAR', 1);
  stops(['a: `x`'], 'UNSUPPORTED_PLAIN_SCALAR', 1);
  stops(['a: one', '  two'], 'UNSUPPORTED_MULTILINE_SCALAR', 2);
  stops(['a:', '  - one', '    two'], 'UNSUPPORTED_MULTILINE_SCALAR', 3);
  stops(['a: [x]', '  b: 1'], 'UNSUPPORTED_MULTILINE_SCALAR', 2);
  stops(['a: 1', 'a: 2'], 'DUPLICATE_KEY', 2);
  stops(['s:', '  - k: 1', '    k: 2'], 'DUPLICATE_KEY', 3);
  stops(['a:', '    b: 1', '  c: 2'], 'BAD_INDENT', 3);
  stops(['a:', '  b: 1', '   c: 2'], 'UNSUPPORTED_MULTILINE_SCALAR', 3);
  stops(['a:', '  b:', '    c: 1', '   d: 2'], 'BAD_INDENT', 4);
  stops(['a:', '  - x', '  y: 1'], 'BAD_INDENT', 3);
  stops(['a:', '  y: 1', '  - x'], 'BAD_INDENT', 3);
  stops([' a: 1'], 'BAD_INDENT', 1);
  stops(['a:', '\tb: 1'], 'UNSUPPORTED_TAB', 2);
  stops(['---', 'a: 1'], 'UNSUPPORTED_DOCUMENT_MARKER', 1);
  stops(['a: 1', '...'], 'UNSUPPORTED_DOCUMENT_MARKER', 2);
  stops(['%YAML 1.2', 'a: 1'], 'UNSUPPORTED_DIRECTIVE', 1);
  stops(['- a', '- b'], 'EXPECTED_MAPPING', 1);
  stops(['', '# only a comment'], 'EMPTY_DOCUMENT', 1);
  stops([''], 'EMPTY_DOCUMENT', 1);
});

test('keys named like object internals are plain data', () => {
  const doc = y('__proto__: 1', 'constructor: 2', 'toString: 3');
  assert.deepEqual(Object.keys(doc), ['__proto__', 'constructor', 'toString']);
  assert.equal(Object.getPrototypeOf(doc), Object.prototype);
  stops(['toString: 1', 'toString: 2'], 'DUPLICATE_KEY', 2);
});
