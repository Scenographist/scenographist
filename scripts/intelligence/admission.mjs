// Independent knowledge admission authority (SCENO-INT-35, #615).
//
// The reviewer's side of admission/v1 (#583): a producer or collector asks
// for review, a reviewer that is not the producer approves or rejects with
// per-purpose rights and an Ed25519 signature, and the reviewer or the owner
// revokes under a monotonic revocation epoch. Every step is checked against
// the closed schema (schemas.mjs), the authority matrix (authority.mjs,
// rules R-08, R-10, R-17, prohibitions P-01, P-02, P-05, P-06) and the public
// key registry of #582.
//
// Runs on the reviewer's trusted machine. It reads no network, holds no key
// of its own (the caller passes the private key in memory) and writes only
// to the store it is given. Every refusal is an AdmissionError with a stable
// code; nothing is partially written.

import { createPublicKey, createPrivateKey, sign as edSign, verify as edVerify } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, sep } from 'node:path';
import { authorize, committedMatrix, encodePublicKey, signIngestionRequest, KILL_SWITCH_KIND, PUBLIC_KEYS_SCHEMA_PATH } from './authority.mjs';
import { admissionId, canonicalJson, recordDigest, unsignedDigest, validate } from './schemas.mjs';
import { validate as validateJson } from './json-schema.mjs';

export const ADMISSION_SCHEMA = 'sceno.intelligence.admission/v1';
export const KILL_SWITCH_SCHEMA = 'sceno.intelligence.kill-switch/v1';
export const PURPOSES = ['retrieval', 'evaluation', 'repair-guidance', 'training'];
export const REVOCATION_REASONS = ['superseded', 'incorrect', 'rights-withdrawn', 'security'];
const DENIED = Object.freeze({ retrieval: 'denied', evaluation: 'denied', 'repair-guidance': 'denied', training: 'denied' });

/** Every refusal code, with its meaning. Codes are stable: never renamed or given another meaning. */
export const ADMISSION_CODES = Object.freeze({
  'invalid-record': 'The input or output record fails admission/v1 (schema or semantic rules).',
  'invalid-registry': 'The public key registry fails its schema, repeats a key id or public key, or has too many active keys for one identity.',
  'invalid-argument': 'A caller argument is missing or malformed.',
  'role-not-permitted': 'The actor\'s role may not take this step (only a producer or collector requests, only a reviewer decides, only the reviewer or owner revokes).',
  'self-approval': 'The reviewer, the deciding actor or the signing key is the producer, or the producer\'s key belongs to a reviewer.',
  'principal-role-mismatch': 'A principal is registered under a different identity than the role it is listed with.',
  'unknown-key': 'The signing key id is not in the registry.',
  'revoked-key': 'The signing key is revoked.',
  'key-not-reviewer': 'The signing key is not a reviewer key, or is not the reviewer principal of the record.',
  'key-mismatch': 'The private key does not match the registry\'s public key for that key id.',
  'bad-signature': 'The signature does not verify over unsignedDigest(record).',
  'not-authorized': 'The authority matrix denies the action (see .detail for its reason, rule or prohibition).',
  'invalid-transition': 'The admission state machine does not allow this step from the current state.',
  'not-own-decision': 'A reviewer may revoke only decisions it signed; the owner may revoke any.',
  'rights-invalid': 'Rights are not exactly the four purposes with granted/denied values, or training is not denied.',
  'rights-conflict': 'A rejected decision was given granted rights.',
  'time-order': 'The step is dated before the previous transition.',
  'stale-record': 'The caller decided on a version of the record that is no longer the stored one.',
  'conflict': 'A different record is already stored under this admission id.',
  'not-found': 'No record with this admission id is stored.',
  'store-conflict': 'The store changed between read and write; nothing was written.',
  'store-busy': 'Another writer is at work, or one was killed and left its lock directory behind.',
  'store-restored': 'The ledger is not the one its checkpoint names: an older copy was put back, or it was deleted.',
  'checkpoint-missing': 'The ledger holds records but its checkpoint is gone, or was never made (adoptCheckpoint).',
  'invalid-checkpoint': 'The checkpoint is not a closed admission-checkpoint/v1 document.',
  'checkpoint-inside-store': 'The checkpoint file is in the ledger\'s directory, where one restore would cover both.',
});

export class AdmissionError extends Error {
  constructor(code, detail) {
    super(`${code}: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`);
    this.name = 'AdmissionError';
    this.code = code;
    this.detail = detail;
  }
}
const fail = (code, detail = ADMISSION_CODES[code]) => {
  throw new AdmissionError(code, detail);
};
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const actor = (a) => ({ role: a.role, principal: a.principal });
const sameActor = (a, b) => a.role === b.role && a.principal === b.principal;

function checkRecord(doc) {
  const errors = validate('admission', doc);
  if (errors.length) fail('invalid-record', errors.map((e) => `${e.code} ${e.path}`).slice(0, 10));
  return doc;
}

// ------------------------------------------------------------------ registry

let publicKeysSchema;
/**
 * Checks the public key registry as the ingestion verifier does (#582 N-33,
 * N-34) and returns it as a Map by key id. Throws invalid-registry.
 */
export function checkRegistry(publicKeys, matrix = committedMatrix()) {
  publicKeysSchema ??= JSON.parse(readFileSync(new URL(`../../${PUBLIC_KEYS_SCHEMA_PATH}`, import.meta.url), 'utf8'));
  if (!validateJson(publicKeysSchema, publicKeys).valid) fail('invalid-registry', 'schema');
  if (new Set(publicKeys.map((k) => k.keyId)).size !== publicKeys.length) fail('invalid-registry', 'duplicate key id');
  if (new Set(publicKeys.map((k) => k.publicKey)).size !== publicKeys.length) fail('invalid-registry', 'one public key under two key ids');
  const max = matrix.ingestion.authentication.keyManagement.maxActiveKeysPerIdentity;
  const active = publicKeys.filter((k) => k.status === 'active').map((k) => k.identity);
  if (active.some((id) => active.filter((x) => x === id).length > max)) fail('invalid-registry', `more than ${max} active keys for one identity`);
  const keys = new Map();
  for (const k of publicKeys) {
    let key;
    try {
      key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: k.publicKey }, format: 'jwk' });
    } catch {
      fail('invalid-registry', `key ${k.keyId} is not an Ed25519 public key`);
    }
    if (encodePublicKey(key) !== k.publicKey) fail('invalid-registry', `key ${k.keyId} is not canonical`);
    keys.set(k.keyId, { ...k, key });
  }
  return keys;
}

/** A principal listed with a role must not be registered under another identity. */
function checkPrincipal(keys, who, label) {
  const entry = keys.get(who.principal);
  if (entry && entry.identity !== who.role) fail('principal-role-mismatch', `${label} ${who.principal} is registered as ${entry.identity}, listed as ${who.role}`);
}

/** The active reviewer key for a record's reviewer principal. */
function reviewerKey(keys, keyId, reviewer) {
  const entry = keys.get(keyId);
  if (!entry) fail('unknown-key', keyId);
  if (entry.status !== 'active') fail('revoked-key', keyId);
  if (entry.identity !== 'reviewer' || keyId !== reviewer.principal) fail('key-not-reviewer', keyId);
  return entry;
}

// ----------------------------------------------------------------- signing

/** The bytes a decision signature covers: the UTF-8 of the 64-hex unsignedDigest(record). */
export const signingBytes = (doc) => Buffer.from(unsignedDigest(doc), 'utf8');

function signRecord(doc, keyId, privateKey, entry) {
  let priv;
  try {
    priv = typeof privateKey === 'string' || Buffer.isBuffer(privateKey) ? createPrivateKey(privateKey) : privateKey;
    if (priv?.asymmetricKeyType !== 'ed25519') throw new Error('not ed25519');
  } catch {
    fail('invalid-argument', 'privateKey must be an Ed25519 private key');
  }
  if (encodePublicKey(createPublicKey(priv)) !== entry.publicKey) fail('key-mismatch', keyId);
  const unsigned = { ...doc, signature: null };
  return { ...unsigned, signature: { keyId, algorithm: 'Ed25519', value: edSign(null, signingBytes(unsigned), priv).toString('base64url') } };
}

/**
 * Verifies a stored or received admission record: schema and semantic rules,
 * the reviewer's active registry key, the producer not holding a reviewer key,
 * and the Ed25519 signature. Never throws.
 * @returns {{ ok: true } | { ok: false, code: string, detail?: unknown }}
 */
export function verifyAdmission(doc, publicKeys, matrix = committedMatrix()) {
  try {
    checkRecord(doc);
    const keys = checkRegistry(publicKeys, matrix);
    checkPrincipal(keys, doc.producer, 'producer');
    if (doc.state === 'pending-review') return { ok: true };
    checkPrincipal(keys, doc.reviewer, 'reviewer');
    const entry = reviewerKey(keys, doc.signature.keyId, doc.reviewer);
    const sig = Buffer.from(doc.signature.value, 'base64url');
    if (sig.length !== 64 || sig.toString('base64url') !== doc.signature.value || !edVerify(null, signingBytes(doc), entry.key, sig)) fail('bad-signature');
    return { ok: true };
  } catch (e) {
    return e instanceof AdmissionError ? { ok: false, code: e.code, detail: e.detail } : { ok: false, code: 'invalid-record', detail: String(e?.message ?? e) };
  }
}

// ------------------------------------------------------------------- steps

function itemContext(doc) {
  return {
    id: doc.id,
    kind: 'admission',
    digest: `sha256:${doc.subject.digest}`,
    producedBy: doc.producer.role,
    state: doc.state === 'revoked' ? 'approved' : doc.state,
    revoked: doc.state === 'revoked',
    tags: [],
    executable: false,
  };
}

function allow(input, matrix) {
  const r = authorize(input, matrix);
  if (!r.allow) fail('not-authorized', r);
  return r;
}

function checkTime(at, previous) {
  if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) fail('invalid-argument', 'at must be a UTC time');
  if (Date.parse(at) < Date.parse(previous.at)) fail('time-order', `${at} is before ${previous.at}`);
}

function checkRights(rights) {
  if (!isObject(rights) || Object.keys(rights).sort().join() !== [...PURPOSES].sort().join()) fail('rights-invalid');
  for (const p of PURPOSES) if (rights[p] !== 'granted' && rights[p] !== 'denied') fail('rights-invalid', p);
  if (rights.training !== 'denied') fail('rights-invalid', 'training is always denied in v1');
  return { retrieval: rights.retrieval, evaluation: rights.evaluation, 'repair-guidance': rights['repair-guidance'], training: 'denied' };
}

/** A producer or collector asks for review of one evidence record. Returns the pending-review record. */
export function requestReview({ repository, testedSha, subject, producer, at }) {
  if (!isObject(subject) || !isObject(producer)) fail('invalid-argument', 'subject and producer are objects');
  if (!['producer', 'collector'].includes(producer.role)) fail('role-not-permitted', 'a review is requested by the producer or the collector');
  const base = { repository, testedSha, subject: { kind: subject.kind, digest: subject.digest }, producer: actor(producer) };
  let id;
  try {
    id = admissionId(base);
  } catch {
    fail('invalid-argument', 'repository, testedSha, subject and producer must be well-formed strings');
  }
  return checkRecord({
    schema: ADMISSION_SCHEMA, ...base, run: null, id, reviewer: null, state: 'pending-review', rights: { ...DENIED },
    history: [{ from: null, to: 'pending-review', at, by: actor(producer) }], revocation: null, signature: null,
  });
}

/**
 * The reviewer approves or rejects a pending record and signs it.
 * `killSwitchEngaged` must be passed as false explicitly: missing counts as
 * engaged (P-05), and a decision is never signed while the switch is engaged.
 */
export function decide(pending, { decision, reviewer, rights, at, keyId, privateKey, publicKeys, killSwitchEngaged, matrix = committedMatrix() } = {}) {
  checkRecord(pending);
  if (pending.state !== 'pending-review') fail('invalid-transition', `${pending.state} -> ${decision}`);
  if (decision !== 'approved' && decision !== 'rejected') fail('invalid-argument', 'decision is approved or rejected');
  if (!isObject(reviewer) || reviewer.role !== 'reviewer') fail('role-not-permitted', 'only the reviewer decides');
  const by = actor(reviewer);
  if (by.principal === pending.producer.principal || keyId === pending.producer.principal) fail('self-approval', 'the reviewer is the producer');
  const keys = checkRegistry(publicKeys, matrix);
  checkPrincipal(keys, pending.producer, 'producer');
  checkPrincipal(keys, by, 'reviewer');
  const entry = reviewerKey(keys, keyId, by);
  checkTime(at, pending.history.at(-1));
  const granted = checkRights(rights ?? DENIED);
  if (decision === 'rejected' && PURPOSES.some((p) => granted[p] === 'granted')) fail('rights-conflict');
  allow({
    identity: 'reviewer', action: 'sign', resource: 'admission-decision',
    context: { item: itemContext(pending), receipt: { signer: 'reviewer', subjectDigest: `sha256:${pending.subject.digest}` }, killSwitch: { engaged: killSwitchEngaged !== false } },
  }, matrix);
  const next = {
    ...pending, reviewer: by, state: decision, rights: decision === 'approved' ? granted : { ...DENIED },
    history: [...pending.history, { from: 'pending-review', to: decision, at, by }],
  };
  return checkRecord(signRecord(next, keyId, privateKey, entry));
}

/**
 * Revokes an approved record under `epoch`, the authority's next revocation
 * epoch. A reviewer may revoke only its own decision (R-10); the owner may
 * revoke any, in an interactive session (R-17). The revoked record is signed
 * by the record's reviewer key, as admission/v1 requires; for an owner
 * revocation the reviewer's machine signs on the owner's interactive
 * instruction. Revocation only withdraws rights, so it is not blocked by an
 * engaged kill switch (P-05 covers sign, post, install and consume; the matrix
 * checks the revoke action here).
 */
export function revoke(approved, { by, reason, at, epoch, interactive = false, keyId, privateKey, publicKeys, matrix = committedMatrix() } = {}) {
  checkRecord(approved);
  if (approved.state !== 'approved') fail('invalid-transition', `${approved.state} -> revoked`);
  if (!isObject(by) || !['reviewer', 'owner'].includes(by.role)) fail('role-not-permitted', 'only the reviewer or the owner revokes');
  if (by.role === 'reviewer' && !sameActor(by, approved.reviewer)) fail('not-own-decision', `${by.principal} did not sign ${approved.id}`);
  if (!REVOCATION_REASONS.includes(reason)) fail('invalid-argument', `reason is one of ${REVOCATION_REASONS.join(', ')}`);
  if (!Number.isSafeInteger(epoch) || epoch < 1) fail('invalid-argument', 'epoch is an integer >= 1');
  const keys = checkRegistry(publicKeys, matrix);
  checkPrincipal(keys, actor(by), 'revoker');
  const entry = reviewerKey(keys, keyId, approved.reviewer);
  checkTime(at, approved.history.at(-1));
  allow({
    identity: by.role, action: 'revoke', resource: 'admission-decision',
    context: { item: itemContext(approved), actor: { interactive: interactive === true } },
  }, matrix);
  const who = actor(by);
  const next = { ...approved, state: 'revoked', history: [...approved.history, { from: 'approved', to: 'revoked', at, by: who }], revocation: { epoch, reason, at, by: who } };
  return checkRecord(signRecord(next, keyId, privateKey, entry));
}

/** What a consumer may use a record for: the rights only while approved, nothing otherwise. */
export function effectiveRights(doc) {
  return doc?.state === 'approved' ? { ...doc.rights, training: 'denied' } : { ...DENIED };
}

// -------------------------------------------------------- ingestion requests

/** One signed POST /v1/batches/admission request carrying records as strict JSONL. */
export function admissionBatchRequest(records, { keyId, privateKey, timestamp, nonce, matrix = committedMatrix() }) {
  if (!Array.isArray(records) || records.length === 0) fail('invalid-argument', 'at least one record');
  for (const r of records) checkRecord(r);
  const body = records.map((r) => canonicalJson(r)).join('\n') + '\n';
  if (Buffer.byteLength(body) > matrix.ingestion.maxBodyBytes) fail('invalid-argument', 'batch over maxBodyBytes; split it');
  return signIngestionRequest({ path: `${matrix.ingestion.endpoint.pathPrefix}admission`, body, keyId, privateKey, timestamp, nonce });
}

/** The reviewer's signed request to engage the kill switch (R-11). It can only engage. */
export function killSwitchRequest({ reasonCode, requestedAt, requester, keyId, privateKey, timestamp, nonce, matrix = committedMatrix() }) {
  if (!isObject(requester) || requester.role !== 'reviewer') fail('role-not-permitted', 'only the reviewer requests the kill switch');
  if (keyId !== requester.principal) fail('key-not-reviewer', 'the request is signed with the requester\'s own key');
  allow({ identity: 'reviewer', action: 'engage', resource: 'kill-switch', context: {} }, matrix);
  const doc = { schema: KILL_SWITCH_SCHEMA, action: 'engage', reasonCode, requestedAt, requester: actor(requester) };
  const errors = validate(KILL_SWITCH_KIND, doc);
  if (errors.length) fail('invalid-record', errors.map((e) => `${e.code} ${e.path}`));
  return signIngestionRequest({ path: `${matrix.ingestion.endpoint.pathPrefix}${KILL_SWITCH_KIND}`, body: canonicalJson(doc) + '\n', keyId, privateKey, timestamp, nonce });
}

// ------------------------------------------------------------------- store

/**
 * The authority's local state: the latest record per admission id and the
 * revocation epoch, with a version for compare-and-swap. A store implements
 * read() -> { version, epoch, records } and write(next, expectedVersion),
 * which must fail with store-conflict when the stored version differs.
 */
export class MemoryStore {
  #state = { version: 0, epoch: 0, records: {} };
  read() {
    return structuredClone(this.#state);
  }
  write(next, expectedVersion) {
    if (this.#state.version !== expectedVersion) fail('store-conflict');
    this.#state = structuredClone({ ...next, version: expectedVersion + 1 });
  }
}

const CHECKPOINT_SCHEMA = 'sceno.intelligence.admission-checkpoint/v1';
const HEX64 = /^[0-9a-f]{64}$/;
const flush = (path) => {
  const fd = openSync(path, 'r');
  try { fsyncSync(fd); } finally { closeSync(fd); }
};

/**
 * A JSON file written atomically (temp file, fsync, rename). One writer at a time, held by a lock directory.
 * `checkpoint` has read() and write(), such as FileCheckpoint or a CheckpointAuthority's, and names the ledger that
 * the file must hold. Without it, a copy from before a revocation that is put back makes the approval count again.
 */
export class FileStore {
  #checkpoint;
  constructor(path, { checkpoint = null } = {}) {
    this.path = path;
    this.#checkpoint = checkpoint;
    if (typeof checkpoint?.path === 'string') {
      const from = relative(realpathSync(dirname(path)), checkpoint.path);
      if (from !== '..' && !from.startsWith(`..${sep}`) && !isAbsolute(from)) fail('checkpoint-inside-store');
    }
  }
  read() {
    return this.#load();
  }
  /**
   * The ledger, if the checkpoint agrees with it. A write that was cut short leaves both sides open. Whoever reads
   * first settles it on the side that the file holds, so what was once read as revoked can't be put back.
   */
  #load({ locked = false } = {}) {
    // A reader can see the file and the checkpoint on either side of one write, so it looks again before refusing.
    for (let attempt = 0; ; attempt++) {
      const state = this.#file();
      if (!this.#checkpoint) return state;
      const mark = this.#checkpoint.read();
      if (mark === null) {
        if (state.version !== 0) fail('checkpoint-missing');
        return state;
      }
      if (!isObject(mark) || Object.keys(mark).sort().join() !== 'current,pending,schema' || mark.schema !== CHECKPOINT_SCHEMA || !HEX64.test(mark.current) || !(mark.pending === null || HEX64.test(mark.pending))) fail('invalid-checkpoint');
      const digest = recordDigest(state);
      if (digest === mark.current && mark.pending === null) return state;
      if (digest === mark.current || digest === mark.pending) {
        if (!locked) return this.#locked(() => this.#load({ locked: true }), 2_000); // a writer may be at work
        this.#mark(digest, null);
        return state;
      }
      if (locked || attempt === 2) fail('store-restored');
    }
  }
  /** One writer at a time. A process that was killed leaves its lock behind, and a person removes it. */
  #locked(work, waitMs = 0) {
    const lock = `${this.path}.lock`;
    for (const until = Date.now() + waitMs; ;) {
      try { mkdirSync(lock, { mode: 0o700 }); break; } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        if (Date.now() >= until) fail('store-busy', `another writer holds ${lock}`);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    try { return work(); } finally { rmdirSync(lock); }
  }
  /** Owner only: accept the present ledger, named by the digest of its content that the owner reviewed. */
  adoptCheckpoint(expectedDigest) {
    this.#locked(() => {
      const digest = recordDigest(this.#file());
      if (digest !== expectedDigest) fail('stale-record');
      this.#mark(digest, null);
    });
  }
  #mark(current, pending) {
    this.#checkpoint?.write({ schema: CHECKPOINT_SCHEMA, current, pending });
  }
  #file() {
    if (!existsSync(this.path)) return { version: 0, epoch: 0, records: {} };
    const state = JSON.parse(readFileSync(this.path, 'utf8'));
    if (!isObject(state) || Object.keys(state).sort().join() !== 'epoch,records,version' || !Number.isSafeInteger(state.version) || !Number.isSafeInteger(state.epoch) || !isObject(state.records))
      fail('invalid-record', `${this.path} is not an admission store`);
    return state;
  }
  write(next, expectedVersion) {
    this.#locked(() => this.#write(next, expectedVersion));
  }
  #write(next, expectedVersion) {
    const now = this.#load({ locked: true });
    if (now.version !== expectedVersion) fail('store-conflict');
    const state = { ...next, version: expectedVersion + 1 };
    this.#mark(recordDigest(now), recordDigest(state));
    const tmp = `${this.path}.tmp-${process.pid}`;
    writeFileSync(tmp, canonicalJson(state) + '\n');
    flush(tmp);
    renameSync(tmp, this.path);
    flush(dirname(this.path)); // a revocation that was reported done must survive a power cut
    this.#mark(recordDigest(state), null);
  }
}

/**
 * The authority: the steps above over a store, with stale-version and replay
 * checks. Every stored record is re-verified when read, so a tampered store
 * is refused rather than trusted.
 */
export class AdmissionAuthority {
  constructor({ store, publicKeys, matrix = committedMatrix() }) {
    this.store = store;
    this.publicKeys = publicKeys;
    this.matrix = matrix;
    checkRegistry(publicKeys, matrix);
  }
  #load(id) {
    const state = this.store.read();
    const doc = state.records[id];
    if (doc) {
      const v = verifyAdmission(doc, this.publicKeys, this.matrix);
      if (!v.ok) fail(v.code, `stored ${id}: ${JSON.stringify(v.detail)}`);
    }
    return { state, doc };
  }
  get(id) {
    return this.#load(id).doc ?? null;
  }
  epoch() {
    return this.store.read().epoch;
  }
  /** Stores a pending record. The same record again is a no-op; a different one under the same id is a conflict. */
  submit(pending) {
    checkRecord(pending);
    if (pending.state !== 'pending-review') fail('invalid-transition', 'only a pending-review record is submitted');
    const { state, doc } = this.#load(pending.id);
    if (doc) {
      if (recordDigest(doc) === recordDigest(pending)) return { record: doc, duplicate: true };
      fail('conflict', pending.id);
    }
    this.store.write({ epoch: state.epoch, records: { ...state.records, [pending.id]: pending } }, state.version);
    return { record: pending, duplicate: false };
  }
  #current(id, expectedDigest) {
    const loaded = this.#load(id);
    if (!loaded.doc) fail('not-found', id);
    if (recordDigest(loaded.doc) !== expectedDigest) fail('stale-record', `${id} changed since it was reviewed`);
    return loaded;
  }
  /** Decide on the stored record whose recordDigest the reviewer looked at. */
  decide(id, expectedDigest, options) {
    const { state, doc } = this.#current(id, expectedDigest);
    const next = decide(doc, { ...options, publicKeys: this.publicKeys, matrix: this.matrix });
    this.store.write({ epoch: state.epoch, records: { ...state.records, [id]: next } }, state.version);
    return next;
  }
  /** Revoke the stored approved record; the revocation epoch increases by one. */
  revoke(id, expectedDigest, options) {
    const { state, doc } = this.#current(id, expectedDigest);
    const next = revoke(doc, { ...options, epoch: state.epoch + 1, publicKeys: this.publicKeys, matrix: this.matrix });
    this.store.write({ epoch: state.epoch + 1, records: { ...state.records, [id]: next } }, state.version);
    return next;
  }
}
