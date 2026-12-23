// The owner's offline signing script (#601). Keys are generated here and
// thrown away; nothing reaches a network or an account.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createPrivateKey, createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ApprovalError, approvalSql, approvalText, checkFields, pinnedKey, run, signApproval } from './replay-approval.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const script = fileURLToPath(new URL('./replay-approval.mjs', import.meta.url));
const PASS = 'correct horse battery';
const BATCH = 'ab'.repeat(32);
const approval = { batchId: BATCH, kind: 'test-events', seq: 2, approvedAt: '2027-01-15T09:00:00.000Z', reason: "owner's note" };

/** Answers prompts in order and records them. */
const answers = (...list) => {
  const asked = [];
  return { asked, ask: async (question, o = {}) => (asked.push([question, o.hidden === true]), list.shift() ?? assert.fail(`unexpected prompt: ${question}`)) };
};
const withDir = async (body) => {
  const dir = mkdtempSync(join(tmpdir(), 'replay-approval-'));
  try {
    await body(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
const now = () => new Date('2027-01-15T09:00:00Z');

test('the repository pins no approval key: every replay is refused until the owner sets one', () => {
  assert.equal(pinnedKey(), null);
  const line = (v) => `export const OWNER_APPROVAL_PUBLIC_KEY: string | null = ${v};\n`;
  assert.equal(pinnedKey(line(`'${'A'.repeat(43)}'`)), 'A'.repeat(43));
  for (const bad of ['', line("'short'"), line('process.env.KEY')]) assert.throws(() => pinnedKey(bad), ApprovalError, bad);
});

test('keygen, public and sign: an encrypted key outside the repository, and SQL whose signature verifies', () => withDir(async (dir) => {
  const key = join(dir, 'owner.pem');
  const notes = [];
  const note = (t) => notes.push(t);
  const publicKey = (await run(['keygen', '--key', key], { ask: answers(PASS, PASS).ask, note })).trim();
  assert.match(publicKey, /^[A-Za-z0-9_-]{43}$/);
  const pem = readFileSync(key, 'utf8');
  assert.match(pem, /^-----BEGIN ENCRYPTED PRIVATE KEY-----/);
  if (process.platform !== 'win32') assert.equal(statSync(key).mode & 0o777, 0o600);
  assert.equal((await run(['public', '--key', key], { ask: answers(PASS).ask, note })).trim(), publicKey);
  await assert.rejects(run(['public', '--key', key], { ask: answers('wrong passphrase').ask, note }), /could not be opened/);
  await assert.rejects(run(['keygen', '--key', key], { ask: answers(PASS, PASS).ask, note }), /not overwritten/);
  assert.equal(readFileSync(key, 'utf8'), pem);

  const args = ['sign', '--key', key, '--batch', BATCH, '--kind', 'test-events', '--seq', '2', '--reason', "owner's note"];
  const prompts = answers(PASS, 'approve');
  const sql = await run(args, { ask: prompts.ask, note, now, pinned: () => publicKey });
  assert.deepEqual(prompts.asked.map(([, hidden]) => hidden), [true, false], 'the passphrase is not echoed');
  const signature = /'([A-Za-z0-9_-]{86})'\);\n$/.exec(sql)[1];
  assert.equal(sql, `INSERT INTO dlq_replays (batch_id, kind, seq, approved_by, approved_at, reason, signature) VALUES ('${BATCH}', 'test-events', 2, 'owner', '2027-01-15T09:00:00.000Z', 'owner''s note', '${signature}');\n`);
  const pub = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKey }, format: 'jwk' });
  assert.ok(verify(null, Buffer.from(approvalText(approval)), pub, Buffer.from(signature, 'base64url')));
  // What is approved is shown before the owner agrees; the private key and passphrase are never shown.
  const shown = notes.join('\n') + sql;
  for (const part of [BATCH, 'test-events', "owner's note"]) assert.ok(notes.join('\n').includes(part), part);
  assert.ok(!shown.includes(PASS) && !shown.includes('PRIVATE KEY'));
  const d = createPrivateKey({ key: pem, passphrase: PASS }).export({ format: 'jwk' }).d;
  assert.ok(!shown.includes(d));

  assert.match(await run([...args, '--correct'], { ask: answers(PASS, 'approve').ask, note, now, pinned: () => publicKey }), /^UPDATE dlq_replays SET approved_at = .* AND seq = 2 AND sent_at IS NULL;\n$/);
  await assert.rejects(run(args, { ask: answers(PASS, 'yes').ask, note, now, pinned: () => publicKey }), /not signed/);
  await assert.rejects(run(args, { ask: answers().ask, note, now, pinned: () => null }), /no approval key yet/);
  await assert.rejects(run(args, { ask: answers(PASS).ask, note, now, pinned: () => 'B'.repeat(43) }), /not the key the Worker pins/);
}));

test('keygen refuses a weak or mistyped passphrase, and any path that ends inside the repository', () => withDir(async (dir) => {
  const quiet = { note: () => {} };
  const key = join(dir, 'k.pem');
  await assert.rejects(run(['keygen', '--key', key], { ask: answers('short').ask, ...quiet }), /at least 20/);
  await assert.rejects(run(['keygen', '--key', key], { ask: answers(PASS, `${PASS}!`).ask, ...quiet }), /differ/);
  assert.equal(existsSync(key), false);
  symlinkSync(join(root, 'docs'), join(dir, 'link'));
  for (const path of [join(root, 'owner.pem'), join(root, 'docs', 'owner.pem'), join(root, '..owner.pem'), join(root, '..\\owner.pem'), join(root, '...', '..', 'owner.pem'), join(dir, 'link', 'owner.pem')])
    await assert.rejects(run(['keygen', '--key', path], { ask: answers().ask, ...quiet }), /never goes in the repository/, path);
  await assert.rejects(run(['keygen', '--key', join(dir, 'none', 'k.pem')], { ask: answers().ask, ...quiet }), /does not exist/);
  // An unencrypted key is refused.
  writeFileSync(key, generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }));
  await assert.rejects(run(['public', '--key', key], { ask: answers().ask, ...quiet }), /not an encrypted private key/);
}));

test('fields the table, the Worker or a reader could misread are refused', () => {
  assert.equal(checkFields(approval), approval);
  for (const [over, message] of [
    [{ batchId: BATCH.toUpperCase() }, /--batch/], [{ batchId: undefined }, /--batch/], [{ kind: 'kill-switch' }, /--kind/], [{ kind: "x'" }, /--kind/],
    [{ seq: 0 }, /--seq/], [{ seq: 1.5 }, /--seq/], [{ seq: Number.NaN }, /--seq/], [{ reason: '' }, /--reason/], [{ reason: ' ' }, /--reason/], [{ reason: 'x'.repeat(201) }, /--reason/],
    [{ reason: 'a\nb' }, /control/], [{ reason: 'a\u0000b' }, /control/], [{ reason: 'a\u202eb' }, /control/], [{ reason: 'a\ud800b' }, /control/], [{ approvedAt: '2027-01-15' }, /UTC/],
  ]) assert.throws(() => checkFields({ ...approval, ...over }), message, JSON.stringify(over));
  assert.throws(() => signApproval(generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey, approval), /not an Ed25519/);
  assert.match(approvalSql({ ...approval, reason: "'); DROP TABLE x; --" }, 'S'.repeat(86)), /'''\); DROP TABLE x; --'/);
});

test('the command line: bad arguments and a missing terminal stop it with exit 1 and nothing on stdout', () => withDir(async (dir) => {
  for (const [args, message] of [
    [[], /usage/], [['delete'], /usage/], [['sign', '--key'], /needs a value/], [['keygen', '--key', join(dir, 'a'), '--key', join(dir, 'b')], /unexpected --key/], [['keygen', '--passphrase', 'x'], /unexpected --passphrase/],
    [['keygen', '--key', join(dir, 'k.pem')], /at a terminal/],
  ]) {
    const r = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', input: '' });
    assert.equal(r.status, 1, args.join(' '));
    assert.equal(r.stdout, '');
    assert.match(r.stderr, message);
  }
  assert.equal(existsSync(join(dir, 'k.pem')), false);
}));
