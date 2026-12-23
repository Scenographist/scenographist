// The #605-#607 documents against the shared contract of #583: a document may
// use a shared schema name only if it is that shared record, and every digest
// is the shared recordDigest.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as coverage from './coverage.mjs';
import * as dependency from './dependency-findings.mjs';
import * as mutation from './mutation.mjs';
import * as repair from './repair.mjs';
import { SCHEMA_NAMES, canonicalJson, kindOf, recordDigest, validate } from './schemas.mjs';

const fixture = (path) => JSON.parse(readFileSync(new URL(`./fixtures/${path}`, import.meta.url), 'utf8'));

test('module-owned documents do not claim a shared record name', () => {
  for (const schema of [repair.SCHEMA, coverage.SCHEMA, mutation.SCHEMA, dependency.SCHEMA, dependency.DELTA_SCHEMA]) {
    assert.match(schema, /^sceno\.intelligence\.[a-z-]+\/v\d+$/);
    assert.equal(kindOf({ schema }), null, schema);
  }
});

test('an assessment and a shared repair record are never taken for each other', () => {
  const assessment = fixture('repair/verified.repair.json');
  const shared = fixture('int-03/repair/golden-verified.json');
  assert.deepEqual(repair.validateRepair(assessment), []);
  assert.deepEqual(validate('repair', shared), []);
  assert.deepEqual(validate('repair', assessment).map((e) => e.code), ['UNKNOWN_SCHEMA_VERSION']);
  assert.ok(repair.validateRepair(shared).includes('schema'));
  // The name assessments had before #583 is refused by both, even with a matching digest.
  const { digest: _d, ...body } = { ...assessment, schema: SCHEMA_NAMES.repair };
  const old = { ...body, digest: recordDigest(body) };
  assert.deepEqual(repair.validateRepair(old), ['schema']);
  assert.notDeepEqual(validate('repair', old), []);
});

test('digests are the shared recordDigest', () => {
  for (const path of ['repair/verified.repair.json', 'dependency-findings/npm-audit.findings.json']) {
    const { digest, ...body } = fixture(path);
    assert.equal(digest, recordDigest(body), path);
  }
  const value = { b: [1, 'é', null, { z: true, a: '"\n' }], a: {}, A: 0.5 };
  for (const [name, { canonical }] of Object.entries({ coverage, dependency, mutation, repair })) assert.equal(canonical(value), canonicalJson(value), name);
});
