// Test-only keys and made-up decisions.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { AdmissionAuthority, FileStore, requestReview } from './admission.mjs';
import { recheck, serverRows } from './admission-recheck.mjs';
import { encodePublicKey } from './authority.mjs';
import { recordDigest } from './schemas.mjs';

const script = fileURLToPath(new URL('./admission-recheck.mjs', import.meta.url));
const key = (seed) => createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.alloc(32, seed)]), format: 'der', type: 'pkcs8' });
const people = { 'reviewer-one': key(1), 'reviewer-two': key(2) };
const registry = (revoked = []) => Object.entries(people).map(([keyId, k]) => ({
  keyId, identity: 'reviewer', algorithm: 'Ed25519', status: revoked.includes(keyId) ? 'revoked' : 'active', publicKey: encodePublicKey(createPublicKey(k)) }));
const RIGHTS = { retrieval: 'granted', evaluation: 'granted', 'repair-guidance': 'denied', training: 'denied' };

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'recheck-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'admissions.json');
  const store = new FileStore(path);
  const authority = new AdmissionAuthority({ store, publicKeys: registry() });
  const signed = (who) => ({ keyId: who, privateKey: people[who] });
  const add = (n, who, decision = 'approved') => {
    const pending = requestReview({ repository: 'Scenographist/scenographist', testedSha: 'a'.repeat(40), subject: { kind: 'repair', digest: String(n).repeat(64) }, producer: { role: 'producer', principal: 'producer-local' }, at: '2026-12-20T10:00:00Z' });
    authority.submit(pending);
    if (!who) return pending;
    return authority.decide(pending.id, recordDigest(pending), { decision, reviewer: { role: 'reviewer', principal: who }, rights: decision === 'approved' ? RIGHTS : undefined, killSwitchEngaged: false, at: '2026-12-20T11:00:00Z', ...signed(who) });
  };
  const withdraw = (doc, who) => authority.revoke(doc.id, recordDigest(doc), { by: { role: 'reviewer', principal: who }, reason: 'incorrect', at: '2026-12-20T12:00:00Z', ...signed(who) });
  return { dir, path, store, add, withdraw };
}
const row = (id, over = {}) => ({ admission_id: id, version: 2, state: 'approved', retrieval: 'granted', evaluation: 'granted', repair_guidance: 'denied', training: 'denied', ...over });

test('revoking a reviewer key lists its approvals and nobody else\'s', (t) => {
  const f = fixture(t);
  const one = f.add(1, 'reviewer-one');
  const two = f.add(2, 'reviewer-two');
  f.add(3, 'reviewer-one', 'rejected');
  f.withdraw(f.add(4, 'reviewer-one'), 'reviewer-one');
  f.add(5);
  assert.deepEqual(recheck(f.store.read(), registry()), { checked: 5, valid: 5, withdrawn: [], damaged: [], server: null, ok: true });
  const after = recheck(f.store.read(), registry(['reviewer-one']), [row(one.id), row(two.id)]);
  assert.deepEqual(after.withdrawn, [{ id: one.id, kind: 'repair', keyId: 'reviewer-one', code: 'revoked-key' }]);
  assert.deepEqual(after.server, [{ id: one.id, purposes: ['retrieval', 'evaluation'], code: 'no-longer-granted' }]);
  assert.equal(after.valid, 2, 'the rejected and withdrawn ones fail too, but had no rights to lose');
  assert.equal(after.ok, false);
  // The documented way back: withdraw with the old key and the earlier registry.
  const withdrawn = f.withdraw(one, 'reviewer-one');
  assert.equal(withdrawn.state, 'revoked');
  assert.deepEqual(recheck(f.store.read(), registry(['reviewer-one']), [row(one.id, { retrieval: 'denied', evaluation: 'denied' }), row(two.id)]).ok, true);
  const removed = recheck({ records: { [one.id]: one } }, registry().filter((k) => k.keyId !== 'reviewer-one'));
  assert.deepEqual(removed.withdrawn.map((w) => w.code), ['unknown-key']);
});

test('a server that grants more than the signed records do is reported', (t) => {
  const f = fixture(t);
  const revoked = f.withdraw(f.add(1, 'reviewer-one'), 'reviewer-one');
  const pending = f.add(2);
  const kept = f.add(3, 'reviewer-two');
  const rows = [row(kept.id, { repair_guidance: 'granted' }), row(revoked.id), row(pending.id, { evaluation: 'denied' }), row('adm_unknown'), row('adm_harmless', { retrieval: 'denied', evaluation: 'denied' })];
  const { server, withdrawn, ok } = recheck(f.store.read(), registry(), rows);
  assert.deepEqual(withdrawn, []);
  assert.equal(ok, false);
  assert.deepEqual(new Map(server.map((s) => [s.id, `${s.code} ${s.purposes}`])), new Map([
    [kept.id, 'no-longer-granted repair-guidance'], [revoked.id, 'no-longer-granted retrieval,evaluation'],
    [pending.id, 'no-longer-granted retrieval'], ['adm_unknown', 'not-in-store retrieval,evaluation'],
  ]));
  assert.equal(recheck(f.store.read(), registry(), [row(kept.id)]).ok, true);
});

test('a changed or misplaced record is damaged, not withdrawn', (t) => {
  const f = fixture(t);
  const doc = f.add(1, 'reviewer-one');
  const state = f.store.read();
  state.records[doc.id].rights['repair-guidance'] = 'granted';
  assert.deepEqual(recheck(state, registry()).damaged, [{ id: doc.id, code: 'bad-signature' }]);
  const moved = f.store.read();
  moved.records.elsewhere = moved.records[doc.id];
  moved.records.empty = null;
  assert.deepEqual(recheck(moved, registry()).damaged.map((d) => d.code), ['invalid-record', 'invalid-record']);
  assert.throws(() => recheck(state, [...registry(), registry()[0]]), { code: 'invalid-registry' });
});

test('the command reads a wrangler export, writes nothing and fails closed', (t) => {
  const f = fixture(t);
  const doc = f.add(1, 'reviewer-one');
  const save = (name, value) => { writeFileSync(join(f.dir, name), JSON.stringify(value)); return join(f.dir, name); };
  const bytes = readFileSync(f.path);
  const run = (...args) => { const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' }); return { code: r.status, out: r.stdout && JSON.parse(r.stdout) }; };
  const rows = save('rows.json', [{ results: [row(doc.id)], success: true, meta: {} }]);
  assert.equal(run(f.path, save('keys.json', registry()), rows).code, 0);
  const after = run(f.path, save('keys2.json', registry(['reviewer-one'])), rows);
  assert.deepEqual([after.code, after.out.withdrawn.length, after.out.server.length], [1, 1, 1]);
  assert.deepEqual(readFileSync(f.path), bytes);
  for (const args of [[], [f.path], [join(f.dir, 'missing.json'), join(f.dir, 'keys.json')], [f.path, join(f.dir, 'missing.json')], [f.path, join(f.dir, 'keys.json'), save('bad.json', [{ admission_id: doc.id }])]])
    assert.equal(run(...args).code, 2, JSON.stringify(args));
  assert.throws(() => serverRows([{ results: [], success: true }, { results: [] }]), TypeError);
  assert.deepEqual(serverRows([{ results: [], success: true }]), []);
});
