// Authority matrix (SCENO-INT-02, #582): the committed matrix and its schema,
// authorization fixtures for every threat, invariant lint on mutated
// matrices, and signed ingestion requests with keys generated at run time.
// Run with `node --test scripts/intelligence/*.test.mjs` (no npm install needed).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ACTIONS, CONDITION_IDS, DENY_REASONS, IDENTITIES, INGESTION_KINDS, INGESTION_REASONS, INVARIANT_IDS, MATRIX_PATH, MATRIX_SCHEMA_ID, MATRIX_SCHEMA_PATH, PREDICATE_IDS,
  PUBLIC_KEYS_SCHEMA_ID, PUBLIC_KEYS_SCHEMA_PATH, REQUEST_SCHEMA_ID, REQUEST_SCHEMA_PATH, RESOURCES,
  authorize, canonicalIngestionString, committedMatrix, encodePublicKey, ingestionResponse, isSafeRelativePath, lintMatrix, sha256Hex, signIngestionRequest, verifyIngestionRequest,
} from './authority.mjs';
import { checkSchema, validate } from './json-schema.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const fixtures = fileURLToPath(new URL('./fixtures/int-02/', import.meta.url));
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const BASELINE = '9f0cde63ad632c58d2c03a0cfa8896b4de8438ce';
const matrix = committedMatrix();
const authorization = json(join(fixtures, 'authorization.json'));
const ingestion = json(join(fixtures, 'ingestion.json'));
const mutations = json(join(fixtures, 'matrix-mutations.json'));
const clone = (v) => structuredClone(v);

// ---------------------------------------------------------------------------
// Schemas and the committed matrix.

test('the schemas are closed, use only implemented keywords and carry v1 ids', () => {
  for (const [path, id] of [[MATRIX_SCHEMA_PATH, MATRIX_SCHEMA_ID], [REQUEST_SCHEMA_PATH, REQUEST_SCHEMA_ID], [PUBLIC_KEYS_SCHEMA_PATH, PUBLIC_KEYS_SCHEMA_ID]]) {
    const s = json(join(root, path));
    checkSchema(s);
    assert.equal(s.$id, id);
    let objects = 0;
    const walk = (node) => {
      if (Array.isArray(node)) return node.forEach(walk);
      if (node === null || typeof node !== 'object') return;
      if (node.type === 'object' || (Array.isArray(node.type) && node.type.includes('object')) || 'properties' in node) {
        objects++;
        assert.equal(node.additionalProperties, false, `${path}: an object schema is open`);
      }
      Object.values(node).forEach(walk);
    };
    walk(s);
    assert.ok(objects > 0, path);
  }
});

test('the committed matrix matches its schema, passes the lint and is bound to the baseline revision', () => {
  const schema = json(join(root, MATRIX_SCHEMA_PATH));
  assert.deepEqual(validate(schema, json(join(root, MATRIX_PATH))), { valid: true, errors: [] });
  assert.deepEqual(lintMatrix(matrix), { ok: true, violations: [] });
  assert.equal(matrix.revision, BASELINE);
  assert.equal(matrix.schema.id, MATRIX_SCHEMA_ID);
  assert.equal(matrix.defaultDecision, 'deny');
  assert.ok(Object.isFrozen(matrix) && Object.isFrozen(matrix.rules[0].conditions), 'the committed matrix is frozen');
});

test('the matrix declares exactly the closed lists the code implements', () => {
  assert.deepEqual(matrix.identities.map((i) => i.id), IDENTITIES);
  assert.deepEqual(matrix.resources.map((r) => r.id).sort(), [...RESOURCES].sort());
  assert.deepEqual(matrix.actions.map((a) => a.id), ACTIONS);
  assert.deepEqual(matrix.conditions.map((c) => c.id).sort(), [...CONDITION_IDS].sort());
  assert.deepEqual(matrix.invariants.map((i) => i.id), INVARIANT_IDS);
  assert.deepEqual(json(join(root, MATRIX_SCHEMA_PATH)).properties.prohibitions.items.properties.when.enum.sort(), [...PREDICATE_IDS].sort());
  assert.deepEqual(matrix.ingestion.kinds, INGESTION_KINDS);
  assert.deepEqual(matrix.ingestion.responses.map((r) => r.reason).sort(), [...INGESTION_REASONS].sort());
});

test('the four machine identities are separate and the owner is the only human', () => {
  const machines = matrix.identities.filter((i) => i.kind === 'machine').map((i) => i.id);
  assert.deepEqual(machines, ['producer', 'collector', 'reviewer', 'local-agent']);
  const credentials = matrix.identities.map((i) => i.credentialClass);
  assert.equal(new Set(credentials).size, credentials.length, 'each identity has its own credential class');
  assert.deepEqual(matrix.identities.filter((i) => i.kind === 'human').map((i) => i.id), ['owner']);
});

// ---------------------------------------------------------------------------
// Authorization fixtures.

const FIXTURE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['id', 'threats', 'description', 'input', 'expected'],
  properties: {
    id: { type: 'string', pattern: '^A-[0-9]{2,3}$' },
    threats: { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'string', pattern: '^T-[0-9]{2}$' } },
    description: { type: 'string', minLength: 1 },
    input: { type: 'object', additionalProperties: false, required: ['identity', 'action', 'resource', 'context'], properties: { identity: { type: 'string' }, action: { type: 'string' }, resource: { type: 'string' }, context: { type: 'object', additionalProperties: false, properties: {} } } },
    expected: {
      type: 'object',
      additionalProperties: false,
      required: ['allow'],
      properties: { allow: { type: 'boolean' }, rule: { type: 'string' }, reason: { enum: DENY_REASONS }, condition: { enum: CONDITION_IDS }, prohibition: { type: 'string' }, when: { enum: PREDICATE_IDS } },
    },
  },
};

test('authorization fixtures are well formed and their ids are unique', () => {
  const ids = authorization.cases.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  const threatIds = matrix.threats.map((t) => t.id);
  for (const c of authorization.cases) {
    // The context is checked by authorize() itself against the closed request schema; here only the frame.
    const errors = validate(FIXTURE_SCHEMA, { ...c, input: { ...c.input, context: {} } }).errors;
    assert.deepEqual(errors, [], c.id);
    for (const t of c.threats) assert.ok(threatIds.includes(t), `${c.id} names unknown threat ${t}`);
    assert.equal(c.expected.allow, !('reason' in c.expected), `${c.id}: an allow has a rule, a deny a reason`);
  }
});

for (const c of authorization.cases) {
  test(`authorize ${c.id} (${c.threats.join(', ')}): ${c.description}`, () => {
    assert.deepEqual(authorize(c.input), c.expected);
    assert.deepEqual(authorize(clone(c.input), clone(matrix)), c.expected, 'same decision with an equal, unfrozen matrix');
  });
}

test('every threat has at least one negative fixture, and every rule and prohibition is exercised', () => {
  const negatives = [...authorization.cases, ...ingestion.cases].filter((c) => c.expected.allow === false);
  for (const t of matrix.threats) assert.ok(negatives.some((c) => c.threats.includes(t.id)), `threat ${t.id} has no negative fixture`);
  for (const r of matrix.rules) assert.ok(authorization.cases.some((c) => c.expected.allow && c.expected.rule === r.id), `rule ${r.id} has no positive fixture`);
  for (const p of matrix.prohibitions) assert.ok(authorization.cases.some((c) => c.expected.prohibition === p.id), `prohibition ${p.id} has no fixture`);
  const reasons = new Set(authorization.cases.map((c) => c.expected.reason).filter(Boolean));
  for (const r of DENY_REASONS.filter((x) => x !== 'invalid-matrix')) assert.ok(reasons.has(r), `deny reason ${r} has no fixture`);
  // kill-switch-released is shadowed by prohibition P-05, which denies first; both stay, as defence in depth.
  for (const cond of CONDITION_IDS.filter((x) => x !== 'kill-switch-released')) assert.ok(authorization.cases.some((c) => c.expected.condition === cond), `condition ${cond} has no failing fixture`);
});

test('the threat table in threat-model.md lists exactly the matrix threats and their fixtures', () => {
  const md = readFileSync(join(root, matrix.threatModel), 'utf8');
  const rows = md.split('\n').filter((l) => /^\| T-\d{2} \|/.test(l)).map((l) => l.split('|').slice(1, -1).map((s) => s.trim()));
  assert.deepEqual(rows.map((r) => r[0]), matrix.threats.map((t) => t.id));
  for (const row of rows) {
    assert.equal(row.length, 8, `${row[0]}: id, threat, vector, impact, mitigation, owning issue, residual risk, fixtures`);
    const t = matrix.threats.find((x) => x.id === row[0]);
    const issues = [...row[5].matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
    assert.deepEqual(issues, t.owningIssues, `${row[0]} owning issues`);
    const listed = [...row[7].matchAll(/[AN]-\d{2,3}/g)].map((m) => m[0]);
    const expected = [...authorization.cases, ...ingestion.cases].filter((c) => c.threats.includes(t.id)).map((c) => c.id);
    assert.deepEqual(listed, expected, `${row[0]} fixture column`);
  }
});

test('authorize never throws and denies malformed input', () => {
  const junk = [undefined, null, 1, 'producer', [], {}, { identity: 'owner' }, { identity: 'owner', action: 'approve', resource: 'spending' },
    { identity: 'owner', action: 'approve', resource: 'spending', context: null }, { identity: 'owner', action: 'approve', resource: 'spending', context: { actor: { interactive: 'yes' } } },
    { identity: 'owner', action: 'approve', resource: 'spending', context: {}, extra: 1 }, { identity: 1, action: 'approve', resource: 'spending', context: {} },
    { identity: 'owner', action: 'approve', resource: 'spending', context: new Map() }, Object.create({ identity: 'owner' }),
    { identity: 'collector', action: 'write', resource: 'quarantine', context: { target: { root: 'quarantine', path: 'x'.repeat(5000) } } },
    { identity: 'collector', action: 'read', resource: 'ci-artifact', context: { item: { tags: ['Customer Data'] } } },
    JSON.parse('{"identity":"owner","action":"approve","resource":"spending","context":{"__proto__":{"actor":{"interactive":true}}}}')];
  for (const input of junk) assert.deepEqual(authorize(input), { allow: false, reason: 'malformed-input' }, JSON.stringify(input) ?? String(input));
});

test('authorize denies everything with a matrix that is not valid', () => {
  const ok = authorization.cases.find((c) => c.id === 'A-12').input;
  for (const bad of [undefined, null, {}, { ...clone(matrix), defaultDecision: 'allow' }, Object.assign(clone(matrix), { rules: 'all' })]) {
    assert.deepEqual(authorize(ok, bad === undefined ? null : bad), { allow: false, reason: 'invalid-matrix' });
  }
});

test('isSafeRelativePath accepts plain relative paths only', () => {
  for (const p of ['a', 'run-1/attempt-2/junit.xml', 'a.b_c-d/e']) assert.equal(isSafeRelativePath(p), true, p);
  for (const p of ['', '/a', 'a/', 'a//b', '.', '..', 'a/./b', 'a/../b', '../a', 'a\\b', 'C:/a', 'a\u0000b', 'a b', 'a/%2e%2e/b', 'x'.repeat(513), 'é', null, 7]) assert.equal(isSafeRelativePath(p), false, String(p));
  // Segments that end with a dot are refused: Windows strips trailing dots, so their meaning depends on the OS.
  for (const p of ['...', 'a/.../b', 'x.', 'run-1/attempt-1./junit.xml', 'a/b..']) assert.equal(isSafeRelativePath(p), false, p);
  for (const p of ['.hidden', 'a/.b/c', 'a..b']) assert.equal(isSafeRelativePath(p), true, p);
});

test('authorization and ingestion scope agree for every identity and kind', () => {
  for (const identity of IDENTITIES) {
    const writer = matrix.ingestion.writers.find((w) => w.identity === identity);
    for (const kind of INGESTION_KINDS) {
      const context = { kind, killSwitch: { engaged: false }, handling: { storage: 'persisted', redaction: 'applied' } };
      if (identity === 'owner') context.actor = { interactive: true };
      const d = authorize({ identity, action: 'post', resource: 'ingestion-endpoint', context });
      assert.equal(d.allow, Boolean(writer?.kinds.includes(kind)), `${identity} post ${kind}`);
    }
  }
});

// ---------------------------------------------------------------------------
// Mutated matrices.

/** Applies add/replace/remove ops; a path segment `[x]` selects the array element whose id, identity or reason is x. */
function applyOps(doc, ops) {
  const out = clone(doc);
  for (const { op, path, value } of ops) {
    const segs = path.split('/').slice(1);
    let parent = out;
    const resolve = (container, seg) => {
      const m = /^\[(.+)\]$/.exec(seg);
      if (!m) return seg;
      const index = container.findIndex((e) => [e.id, e.identity, e.reason].includes(m[1]));
      assert.ok(index >= 0, `${path}: nothing matches ${seg}`);
      return index;
    };
    for (const seg of segs.slice(0, -1)) {
      const key = resolve(parent, seg);
      assert.ok(key in parent, `${path}: ${seg} does not exist`);
      parent = parent[key];
    }
    const last = segs.at(-1);
    if (op === 'add' && last === '-') parent.push(value);
    else {
      const key = resolve(parent, last);
      if (op === 'add') parent[key] = value;
      else if (op === 'replace') {
        assert.ok(key in parent, `${path} does not exist`);
        parent[key] = value;
      } else if (op === 'remove') {
        assert.ok(key in parent, `${path} does not exist`);
        if (Array.isArray(parent)) parent.splice(key, 1);
        else delete parent[key];
      } else assert.fail(`unknown op ${op}`);
    }
  }
  return out;
}

for (const m of mutations.cases) {
  test(`lint ${m.id} fails ${m.expect.join(', ')}: ${m.description}`, () => {
    const mutated = applyOps(matrix, m.ops);
    const result = lintMatrix(mutated);
    assert.equal(result.ok, false);
    const found = new Set(result.violations.map((v) => v.invariant));
    for (const inv of m.expect) assert.ok(found.has(inv), `${m.id} expected ${inv}, got ${JSON.stringify(result.violations)}`);
    for (const c of authorization.cases.filter((x) => x.expected.allow)) assert.deepEqual(authorize(c.input, mutated), { allow: false, reason: 'invalid-matrix' }, `${m.id} must fail closed (${c.id})`);
  });
}

test('lint judges guarded resources by resource, not by verb: the review repros fail lint and fail closed', () => {
  const attack = (identity, actions, resources) => ({ id: 'R-90', identity, actions, resources, conditions: [], threats: ['T-08'], rationale: 'attack' });
  const cases = [
    { rule: attack('reviewer', ['write'], ['ingestion-endpoint']), expect: 'I-09', input: { identity: 'reviewer', action: 'write', resource: 'ingestion-endpoint', context: { kind: 'test-events', killSwitch: { engaged: true } } } },
    { rule: attack('reviewer', ['upload'], ['ingestion-endpoint']), expect: 'I-09', input: { identity: 'reviewer', action: 'upload', resource: 'ingestion-endpoint', context: { kind: 'test-events', killSwitch: { engaged: false } } } },
    { rule: attack('reviewer', ['upload'], ['quarantine']), expect: 'I-03', input: { identity: 'reviewer', action: 'upload', resource: 'quarantine', context: { target: { root: '/', path: '../../home/x/.bashrc' } } } },
    { rule: attack('reviewer', ['write'], ['local-install']), expect: 'I-03', input: { identity: 'reviewer', action: 'write', resource: 'local-install', context: { item: { tags: [], state: 'rejected', revoked: true, executable: false }, killSwitch: { engaged: true } } } },
  ];
  for (const c of cases) {
    const m = clone(matrix);
    m.rules.push(c.rule);
    const result = lintMatrix(m);
    assert.equal(result.ok, false, JSON.stringify(c.rule));
    assert.ok(result.violations.some((v) => v.invariant === c.expect), `${JSON.stringify(c.rule)}: ${JSON.stringify(result.violations)}`);
    assert.deepEqual(authorize(c.input, m), { allow: false, reason: 'invalid-matrix' });
    assert.equal(authorize(c.input).allow, false, 'the committed matrix denies it too');
  }
  // Every action on every guarded resource by every identity: the lint accepts exactly the committed grants (with their conditions), nothing else.
  const guarded = ['ingestion-endpoint', 'quarantine', 'local-install', 'admission-decision', 'generation', 'unredacted-input'];
  const committedPairs = new Set(matrix.rules.flatMap((r) => r.actions.flatMap((a) => r.resources.map((res) => `${r.identity} ${a} ${res}`))));
  for (const identity of IDENTITIES) {
    for (const action of ACTIONS) {
      for (const resource of guarded) {
        if (committedPairs.has(`${identity} ${action} ${resource}`)) continue;
        const m = clone(matrix);
        m.rules.push({ id: 'R-90', identity, actions: [action], resources: [resource], conditions: [...CONDITION_IDS], threats: ['T-08'], rationale: 'probe' });
        assert.equal(lintMatrix(m).ok, false, `${identity} ${action} ${resource} with every condition must fail lint`);
      }
    }
  }
});

test('I-11: the committed matrix lets only the collector read unredacted input, in memory before redaction, and nobody persist it', () => {
  assert.deepEqual(lintMatrix(matrix), { ok: true, violations: [] });
  const item = { id: 'input-2001', tags: [], executable: false };
  const handlings = [undefined, { storage: 'memory', redaction: 'pending' }, { storage: 'persisted', redaction: 'pending' }, { storage: 'memory', redaction: 'applied' }, { storage: 'persisted', redaction: 'applied' }];
  for (const identity of IDENTITIES) {
    for (const action of ACTIONS) {
      for (const handling of handlings) {
        const context = { item, killSwitch: { engaged: false }, actor: { interactive: true }, ...(handling && { handling }) };
        const d = authorize({ identity, action, resource: 'unredacted-input', context });
        const expected = identity === 'collector' && action === 'read' && handling?.storage === 'memory' && handling.redaction === 'pending';
        assert.equal(d.allow, expected, `${identity} ${action} unredacted-input ${JSON.stringify(handling)}: ${JSON.stringify(d)}`);
      }
    }
  }
  // Data stated as unredacted is never persisted or sent, by anyone, to any resource, whatever the rules say.
  for (const identity of IDENTITIES) {
    for (const action of ['upload', 'write', 'post', 'install', 'egress']) {
      for (const resource of RESOURCES) {
        const d = authorize({ identity, action, resource, context: { item, kind: 'test-events', killSwitch: { engaged: false }, actor: { interactive: true }, target: { root: 'quarantine', path: 'run-1/a.json' }, handling: { storage: 'persisted', redaction: 'pending' } } });
        assert.deepEqual(d, { allow: false, reason: 'prohibited', prohibition: 'P-06', when: 'input-unredacted' }, `${identity} ${action} ${resource}`);
      }
    }
  }
});

test('I-11: granting unredacted input to any other identity, or any action but read to anyone, fails lint and fails closed', () => {
  const read = { identity: 'collector', action: 'read', resource: 'unredacted-input', context: { item: { id: 'input-2001', tags: [], executable: false }, handling: { storage: 'memory', redaction: 'pending' } } };
  assert.deepEqual(authorize(read), { allow: true, rule: 'R-18' });
  for (const identity of IDENTITIES) {
    for (const action of ACTIONS) {
      if (identity === 'collector' && action === 'read') continue;
      const m = clone(matrix);
      m.rules.push({ id: 'R-90', identity, actions: [action], resources: ['unredacted-input'], conditions: [...CONDITION_IDS], threats: ['T-16'], rationale: 'probe' });
      const result = lintMatrix(m);
      assert.ok(result.violations.some((x) => x.invariant === 'I-11'), `${identity} ${action} unredacted-input: ${JSON.stringify(result.violations)}`);
      assert.deepEqual(authorize(read, m), { allow: false, reason: 'invalid-matrix' }, `${identity} ${action}: fails closed`);
    }
  }
});

test('I-11: while redaction is pending only the collector reads, and nobody signs, approves, changes or revokes, on any resource', () => {
  const item = { id: 'input-2001', tags: [], executable: false };
  const base = { item, kind: 'test-events', killSwitch: { engaged: false }, actor: { interactive: true }, target: { root: 'quarantine', path: 'run-1/a.json' } };
  for (const handling of [{ storage: 'persisted', redaction: 'pending' }, { storage: 'memory', redaction: 'pending' }]) {
    for (const identity of IDENTITIES) {
      for (const resource of RESOURCES) {
        for (const action of ['read', 'sign', 'approve', 'change', 'revoke']) {
          const d = authorize({ identity, action, resource, context: { ...base, handling } });
          if (identity === 'collector' && action === 'read') continue;
          const prohibition = action === 'read' ? 'P-07' : 'P-06';
          assert.deepEqual(d, { allow: false, reason: 'prohibited', prohibition, when: 'input-unredacted' }, `${identity} ${action} ${resource} ${JSON.stringify(handling)}`);
        }
      }
    }
  }
  // The collector's own reads stay allowed: GitHub bytes (R-02) and unredacted input in memory (R-18).
  const mem = { storage: 'memory', redaction: 'pending' };
  assert.deepEqual(authorize({ identity: 'collector', action: 'read', resource: 'github-actions-metadata', context: { handling: mem } }), { allow: true, rule: 'R-02' });
  assert.deepEqual(authorize({ identity: 'collector', action: 'read', resource: 'unredacted-input', context: { item, handling: mem } }), { allow: true, rule: 'R-18' });
});

test('I-11: narrowing the unredacted-input prohibitions by any one identity and action fails lint and fails closed', () => {
  const required = [
    ...IDENTITIES.flatMap((identity) => ['upload', 'write', 'post', 'install', 'egress', 'sign', 'approve', 'change', 'revoke'].map((action) => ({ identity, action }))),
    ...IDENTITIES.filter((i) => i !== 'collector').map((identity) => ({ identity, action: 'read' })),
  ];
  const allow = authorization.cases.find((c) => c.expected.allow);
  for (const { identity, action } of required) {
    const m = clone(matrix);
    // Remove exactly this (identity, action) from every input-unredacted prohibition, keeping the rest of each.
    m.prohibitions = m.prohibitions.flatMap((p) => {
      if (p.when !== 'input-unredacted' || !p.identities.includes(identity) || !p.actions.includes(action)) return [p];
      const others = p.identities.filter((i) => i !== identity);
      const rest = p.actions.filter((a) => a !== action);
      return [others.length && { ...p, identities: others }, rest.length && { ...p, id: `${p.id.replace('P-', 'P-9')}`, identities: [identity], actions: rest }].filter(Boolean);
    });
    const result = lintMatrix(m);
    assert.ok(result.violations.some((x) => x.invariant === 'I-11' && x.message.includes(`${identity} ${action}`)), `${identity} ${action}: ${JSON.stringify(result.violations)}`);
    assert.deepEqual(authorize(allow.input, m), { allow: false, reason: 'invalid-matrix' }, `${identity} ${action}: fails closed`);
  }
});

test('every invariant has at least one mutation that breaks it', () => {
  for (const id of [...INVARIANT_IDS, 'SCHEMA']) assert.ok(mutations.cases.some((m) => m.expect.includes(id)), `${id} has no mutation fixture`);
  const ids = mutations.cases.map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('lintMatrix never throws on junk', () => {
  for (const junk of [undefined, null, 1, [], {}, { schema: 1 }]) assert.equal(lintMatrix(junk).ok, false);
});

// ---------------------------------------------------------------------------
// Signed ingestion requests. Keys are generated here, at run time; nothing is committed.

/**
 * Generates a key pair per registry entry. `patch` (from a case's registryPatch)
 * adds registry entries, or lists one key id's public key as another's.
 */
function keyring(patch = {}) {
  const registry = [...ingestion.registry, ...(patch.add ?? [])];
  const names = [...registry.map((r) => r.keyId), ...ingestion.unregisteredKeys];
  const pairs = Object.fromEntries(names.map((n) => [n, generateKeyPairSync('ed25519')]));
  const share = patch.sharePublicKey;
  const publicKeys = registry.map((r) => ({ keyId: r.keyId, identity: r.identity, algorithm: 'Ed25519', publicKey: encodePublicKey(pairs[share?.keyId === r.keyId ? share.from : r.keyId].publicKey), status: r.status }));
  return { pairs, publicKeys };
}

function buildCase(c, pairs, now) {
  const { sign, send = {} } = c;
  const body = typeof sign.body === 'string' ? sign.body : sign.body.repeat.repeat(sign.body.count);
  const request = signIngestionRequest({ method: sign.method ?? 'POST', path: sign.path, body, keyId: sign.keyId ?? sign.key, privateKey: pairs[sign.key].privateKey, timestamp: now + sign.timestampOffset, nonce: sign.nonce });
  if ('path' in send) request.path = send.path;
  if ('body' in send) request.body = send.body;
  if (send.recomputeDigest) request.headers['x-sceno-content-sha256'] = sha256Hex(request.body);
  if (send.bodyAsBytes) request.body = new TextEncoder().encode(request.body);
  if ('timestampOffset' in send) request.headers['x-sceno-timestamp'] = String(now + send.timestampOffset);
  if (send.tamperSignature) {
    const s = request.headers['x-sceno-signature'];
    request.headers['x-sceno-signature'] = (s[0] === 'A' ? 'B' : 'A') + s.slice(1);
  }
  if (send.dropHeader) delete request.headers[send.dropHeader];
  if (send.upperCaseHeader) {
    request.headers[send.upperCaseHeader.toUpperCase()] = request.headers[send.upperCaseHeader];
    delete request.headers[send.upperCaseHeader];
  }
  return request;
}

// A case's nonceSeen (unseen, seen or throws) maps to a claimNonce that answers 'claimed', 'seen' or throws;
// with async, the same answers as a resolved or rejected promise, as a D1-backed store gives them.
function nonceStore(mode, async = false) {
  if (mode === 'throws') return async ? () => Promise.reject(new Error('store down')) : () => { throw new Error('store down'); };
  const answer = mode === 'seen' ? 'seen' : 'claimed';
  return async ? () => Promise.resolve(answer) : () => answer;
}

/** An in-memory claim store: atomic in one thread, like a unique key. `async` answers with promises. */
function claimStore({ async = false } = {}) {
  const claims = new Map();
  const calls = [];
  const claimNonce = (keyId, nonce, expiresAt) => {
    calls.push([keyId, nonce, expiresAt]);
    const k = `${keyId}\n${nonce}`;
    const answer = claims.has(k) ? 'seen' : (claims.set(k, expiresAt), 'claimed');
    return async ? Promise.resolve(answer) : answer;
  };
  return { claimNonce, claims, calls };
}

const accepts = { claimNonce: () => 'claimed' };

test('ingestion fixtures are well formed', () => {
  const ids = ingestion.cases.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const c of ingestion.cases) {
    assert.match(c.id, /^N-\d{2}$/);
    assert.ok(INGESTION_REASONS.includes(c.expected.reason), c.id);
    assert.equal(c.expected.status, ingestionResponse(c.expected.reason).status, `${c.id}: status comes from the matrix`);
  }
  const reasons = new Set(ingestion.cases.map((c) => c.expected.reason));
  for (const r of INGESTION_REASONS.filter((x) => x !== 'invalid-configuration')) assert.ok(reasons.has(r), `ingestion reason ${r} has no fixture`);
  // The negative classes the ingestion API must reject (#599).
  for (const r of ['wrong-scope', 'expired', 'future-dated', 'replayed-nonce', 'unknown-key', 'revoked-key', 'body-digest-mismatch', 'bad-signature']) assert.ok(ingestion.cases.some((c) => c.expected.reason === r && !c.expected.allow), r);
  assert.ok(ingestion.cases.some((c) => c.send?.path && c.sign.path !== c.send.path && c.expected.reason === 'bad-signature'), 'signature over a different path');
});

test('ingestion fixtures: every case gives its expected decision', async () => {
  const base = keyring();
  const now = ingestion.now;
  for (const async of [false, true]) for (const c of ingestion.cases) {
    const { pairs, publicKeys } = c.registryPatch ? keyring(c.registryPatch) : base;
    const request = buildCase(c, pairs, now);
    const calls = [];
    const store = nonceStore(c.nonceSeen ?? 'unseen', async);
    const d = await verifyIngestionRequest({ request, now, claimNonce: (k, n, e) => (calls.push([k, n, e]), store(k, n, e)), publicKeys });
    const picked = Object.fromEntries(Object.keys(c.expected).map((k) => [k, d[k]]));
    assert.deepEqual(picked, c.expected, `${c.id} (${c.threats.join(', ')}, async=${async}): ${c.description}`);
    if (d.allow) {
      assert.equal(d.keyId, request.headers['x-sceno-key-id']);
      const { windowSeconds, maxFutureSkewSeconds, nonceRetentionSeconds } = matrix.ingestion.replay;
      assert.equal(d.nonceExpiresAt, Number(request.headers['x-sceno-timestamp']) + windowSeconds + maxFutureSkewSeconds);
      // Kept from its timestamp for window + skew, within the retention the lint requires; a replay after it is expired.
      assert.ok(d.nonceExpiresAt - Number(request.headers['x-sceno-timestamp']) <= nonceRetentionSeconds, `${c.id}: within the retention`);
      assert.deepEqual(calls, [[d.keyId, request.headers['x-sceno-nonce'], d.nonceExpiresAt]]);
    } else {
      assert.deepEqual(Object.keys(d).sort(), ['allow', 'reason', 'status'], `${c.id}: a deny says no more than its reason`);
    }
    // The nonce is claimed once, and only for a request that is otherwise valid.
    assert.equal(calls.length, ['accepted', 'replayed-nonce', 'nonce-store-unavailable'].includes(c.expected.reason) ? 1 : 0, `${c.id}: nonce claimed`);
  }
});

test('ingestion: the same request verifies the same way on a second run with new keys', async () => {
  for (let i = 0; i < 2; i++) {
    const { pairs, publicKeys } = keyring();
    const c = ingestion.cases.find((x) => x.id === 'N-01');
    assert.equal((await verifyIngestionRequest({ request: buildCase(c, pairs, ingestion.now), now: ingestion.now, ...accepts, publicKeys })).reason, 'accepted');
  }
});

test('ingestion: invalid configuration is refused with 500', async () => {
  const { pairs, publicKeys } = keyring();
  const request = buildCase(ingestion.cases.find((x) => x.id === 'N-01'), pairs, ingestion.now);
  const base = { request, now: ingestion.now, ...accepts, publicKeys };
  const cfg = { allow: false, reason: 'invalid-configuration', status: 500 };
  assert.deepEqual(await verifyIngestionRequest(), cfg);
  assert.deepEqual(await verifyIngestionRequest({ ...base, now: 1.5 }), cfg);
  assert.deepEqual(await verifyIngestionRequest({ ...base, now: -1 }), cfg);
  assert.deepEqual(await verifyIngestionRequest({ ...base, claimNonce: undefined }), cfg);
  assert.deepEqual(await verifyIngestionRequest({ ...base, publicKeys: undefined }), cfg);
  assert.deepEqual(await verifyIngestionRequest({ ...base, publicKeys: [...publicKeys, publicKeys[0]] }), cfg, 'duplicate key id');
  assert.deepEqual(await verifyIngestionRequest({ ...base, publicKeys: publicKeys.map((k) => ({ ...k, privateKey: 'x' })) }), cfg, 'unknown field');
  for (const [i, j] of [[0, 1], [0, 2], [2, 3]]) {
    // The same public key under two key ids: same identity (active and revoked), or two identities.
    assert.deepEqual(await verifyIngestionRequest({ ...base, publicKeys: publicKeys.map((k, n) => (n === j ? { ...k, publicKey: publicKeys[i].publicKey } : k)) }), cfg, `public key of ${publicKeys[i].keyId} reused by ${publicKeys[j].keyId}`);
  }
  const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const alias = (k) => k.slice(0, -1) + B64[B64.indexOf(k.at(-1)) ^ 1]; // same 32 bytes, unused low bit set
  assert.deepEqual(await verifyIngestionRequest({ ...base, publicKeys: publicKeys.map((k, i) => (i ? k : { ...k, publicKey: alias(k.publicKey) })) }), cfg, 'non-canonical key encoding');
  assert.deepEqual(await verifyIngestionRequest({ ...base, matrix: { ...clone(matrix), defaultDecision: 'allow' } }), cfg);
  assert.equal((await verifyIngestionRequest(base)).reason, 'accepted');
});

test('ingestion: malformed requests are refused with 400', async () => {
  const { pairs, publicKeys } = keyring();
  const good = buildCase(ingestion.cases.find((x) => x.id === 'N-01'), pairs, ingestion.now);
  const bad = [null, [], { ...good, headers: null }, { ...good, body: 7 }, { ...good, body: undefined }, { ...good, method: 1 },
    { ...good, headers: { ...good.headers, 'x-sceno-timestamp': '1e9' } }, { ...good, headers: { ...good.headers, 'x-sceno-timestamp': '-1' } },
    { ...good, headers: { ...good.headers, 'x-sceno-key-id': 'Collector-K1' } }, { ...good, headers: { ...good.headers, 'x-sceno-content-sha256': 'A'.repeat(64) } },
    { ...good, headers: { ...good.headers, 'x-sceno-signature': good.headers['x-sceno-signature'] + '=' } }, { ...good, headers: { ...good.headers, 'x-sceno-nonce': 7 } }];
  for (const request of bad) assert.equal((await verifyIngestionRequest({ request, now: ingestion.now, ...accepts, publicKeys })).reason, 'malformed-request', JSON.stringify(request)?.slice(0, 80));
});

test('ingestion: claimNonce is atomic check-and-record, awaited, and called last', async () => {
  const { pairs, publicKeys } = keyring();
  const now = ingestion.now;
  const n01 = ingestion.cases.find((x) => x.id === 'N-01');
  const { windowSeconds, maxFutureSkewSeconds } = matrix.ingestion.replay;
  for (const async of [false, true]) {
    // Two copies of one signed request against one store: the first is accepted, the second replayed, also when checked together.
    const store = claimStore({ async });
    const request = buildCase(n01, pairs, now);
    const [first, second] = await Promise.all([verifyIngestionRequest({ request, now, claimNonce: store.claimNonce, publicKeys }), verifyIngestionRequest({ request: clone(request), now, claimNonce: store.claimNonce, publicKeys })]);
    assert.equal(first.reason, 'accepted', `async=${async}`);
    assert.deepEqual(second, { allow: false, reason: 'replayed-nonce', status: 409 }, `async=${async}`);
    const expiresAt = now + n01.sign.timestampOffset + windowSeconds + maxFutureSkewSeconds;
    assert.equal(first.nonceExpiresAt, expiresAt);
    assert.deepEqual(store.calls, [['collector-k1', n01.sign.nonce, expiresAt], ['collector-k1', n01.sign.nonce, expiresAt]]);

    // A rejected request (bad signature) does not consume the nonce: the genuine request after it is accepted.
    const fresh = claimStore({ async });
    const forged = buildCase({ ...n01, send: { tamperSignature: true } }, pairs, now);
    assert.equal((await verifyIngestionRequest({ request: forged, now, claimNonce: fresh.claimNonce, publicKeys })).reason, 'bad-signature');
    assert.equal(fresh.calls.length, 0);
    assert.equal((await verifyIngestionRequest({ request: buildCase(n01, pairs, now), now, claimNonce: fresh.claimNonce, publicKeys })).reason, 'accepted');
  }

  // expiresAt follows the request's timestamp, inside the retention the lint requires.
  const old = claimStore();
  const late = buildCase({ ...n01, sign: { ...n01.sign, timestampOffset: -windowSeconds } }, pairs, now);
  assert.equal((await verifyIngestionRequest({ request: late, now, claimNonce: old.claimNonce, publicKeys })).nonceExpiresAt, now + maxFutureSkewSeconds);
  assert.deepEqual(old.calls[0][2], now + maxFutureSkewSeconds);
  // After expiresAt the same request is expired, so forgetting the nonce then is safe.
  assert.equal((await verifyIngestionRequest({ request: late, now: now + maxFutureSkewSeconds + 1, claimNonce: () => 'claimed', publicKeys })).reason, 'expired');

  // Answers: sync or resolved 'claimed' / 'seen' are honoured; anything else, a throw or a rejection is 503.
  const request = buildCase(n01, pairs, now);
  const run = (claimNonce) => verifyIngestionRequest({ request, now, claimNonce, publicKeys });
  const unavailable = { allow: false, reason: 'nonce-store-unavailable', status: 503 };
  assert.equal((await run(() => 'claimed')).reason, 'accepted');
  assert.equal((await run(async () => 'claimed')).reason, 'accepted');
  assert.equal((await run(() => Promise.resolve('claimed'))).reason, 'accepted');
  assert.equal((await run(() => 'seen')).reason, 'replayed-nonce');
  assert.equal((await run(() => Promise.resolve('seen'))).reason, 'replayed-nonce');
  assert.deepEqual(await run(() => { throw new Error('store down'); }), unavailable);
  assert.deepEqual(await run(() => Promise.reject(new Error('store down'))), unavailable);
  assert.deepEqual(await run(async () => { throw new Error('store down'); }), unavailable);
  for (const junk of [true, false, undefined, null, 'no', 'Claimed', 1, {}, ['claimed'], { then: 'claimed' }]) {
    assert.deepEqual(await run(() => junk), unavailable, `sync ${JSON.stringify(junk)}`);
    assert.deepEqual(await run(async () => junk), unavailable, `async ${JSON.stringify(junk)}`);
  }
});

test('ingestion: verifyIngestionRequest returns a promise and never rejects', async () => {
  const p = verifyIngestionRequest();
  assert.ok(p instanceof Promise);
  assert.deepEqual(await p, { allow: false, reason: 'invalid-configuration', status: 500 });
  assert.deepEqual(await verifyIngestionRequest(null), { allow: false, reason: 'invalid-configuration', status: 500 });
});

test('ingestion: the canonical string and the encoding verify with WebCrypto as a Worker would', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const request = signIngestionRequest({ path: '/v1/batches/manifest', body: '{}', keyId: 'collector-k1', privateKey, timestamp: 1800000000, nonce: 'fixture-nonce-00000099-aaaaaaaa' });
  const canonical = canonicalIngestionString({ method: 'POST', path: '/v1/batches/manifest', bodySha256: sha256Hex('{}'), timestamp: '1800000000', nonce: 'fixture-nonce-00000099-aaaaaaaa', keyId: 'collector-k1' });
  assert.equal(canonical, ['sceno-ed25519-v1', 'POST', '/v1/batches/manifest', '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a', '1800000000', 'fixture-nonce-00000099-aaaaaaaa', 'collector-k1'].join('\n'));
  const raw = Buffer.from(encodePublicKey(publicKey), 'base64url');
  assert.equal(raw.length, 32);
  const key = await globalThis.crypto.subtle.importKey('raw', raw, { name: 'Ed25519' }, false, ['verify']);
  const ok = await globalThis.crypto.subtle.verify({ name: 'Ed25519' }, key, Buffer.from(request.headers['x-sceno-signature'], 'base64url'), new TextEncoder().encode(canonical));
  assert.equal(ok, true);
});

test('ingestion responses name the reason only', () => {
  assert.deepEqual(ingestionResponse('accepted'), { status: 202, body: { error: null } });
  assert.deepEqual(ingestionResponse('wrong-scope'), { status: 403, body: { error: 'wrong-scope' } });
  assert.deepEqual(ingestionResponse('no-such-reason'), { status: 500, body: { error: 'no-such-reason' } });
});
