// SCENO-INT-24 (#604). The collector receives a package from a reviewer and
// verifies it against a separate, trusted admission snapshot on every use.
import { sign, verify } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, mkdirSync, mkdtempSync, openSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { checkRegistry, PURPOSES, signingBytes, verifyAdmission } from './admission.mjs';
import { authorize, committedMatrix } from './authority.mjs';
import { decodeUtf8, parseJson } from './bounded-input.mjs';
import { canonicalJson, recordDigest, validate } from './schemas.mjs';

const GENERATION = 'sceno.intelligence.generation/v1';
const MANIFEST = 'sceno.intelligence.generation-manifest/v1';
const STORE = 'sceno.intelligence.generation-store/v1';
const CHECKPOINT = 'sceno.intelligence.generation-checkpoint/v1';
const DIGEST = /^[0-9a-f]{64}$/;
const MAX_STORE_BYTES = 16 * 1024 * 1024;
const MAX_CHECKPOINT_BYTES = 4096;
const KEEP = 4;

export class GenerationError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function requireThat(ok, code) {
  if (!ok) throw new GenerationError(code);
}

const object = (value) => Boolean(value && Object.getPrototypeOf(value) === Object.prototype);
const fields = (value, names) => object(value) && Object.keys(value).length === names.length && names.every((k) => Object.hasOwn(value, k));
const uint = (value) => Number.isSafeInteger(value) && value >= 0;
const exactTime = (at) => typeof at === 'string' && Number.isFinite(Date.parse(at)) && new Date(at).toISOString() === at;

function reviewerKey(publicKeys, keyId, matrix) {
  const key = checkRegistry(publicKeys, matrix).get(keyId);
  requireThat(key?.status === 'active' && key.identity === 'reviewer', 'untrusted-reviewer');
  return key.key;
}

function verifySignature(g, key) {
  const signature = Buffer.from(g.signature.value, 'base64url');
  requireThat(signature.length === 64 && signature.toString('base64url') === g.signature.value &&
    verify(null, signingBytes(g), key, signature), 'bad-generation-signature');
}

function shape(generation) {
  requireThat(validate('generation', generation).length === 0, 'invalid-generation');
}

function authoritySnapshot(readAuthority) {
  const snapshot = readAuthority();
  requireThat(object(snapshot) && uint(snapshot.epoch) && object(snapshot.records), 'authority-unavailable');
  return snapshot;
}

function scopeContext(g, epoch, killSwitchEngaged) {
  const digest = `sha256:${g.manifestDigest}`;
  return {
    item: { kind: 'generation', digest, state: 'approved', revoked: false, producedBy: 'collector', revocationEpoch: g.revocationEpoch, tags: [], executable: false },
    receipt: { signer: 'reviewer', subjectDigest: digest },
    killSwitch: { engaged: killSwitchEngaged !== false },
    revocationEpoch: epoch,
  };
}

function validatePackage(bundle, options, snapshot) {
  const { publicKeys, repository, now, maxApprovalAgeMs, matrix = committedMatrix() } = options;
  requireThat(uint(now) && Number.isSafeInteger(maxApprovalAgeMs) && maxApprovalAgeMs > 0, 'invalid-policy');
  requireThat(fields(bundle, ['generation', 'manifest', 'evidence']), 'invalid-package');
  const { generation: g, manifest, evidence } = bundle;
  shape(g);
  requireThat(g.repository === repository, 'wrong-repository');
  requireThat(g.revocationEpoch === snapshot.epoch, 'stale-epoch');
  requireThat(Date.parse(g.createdAt) <= now, 'future-generation');
  verifySignature(g, reviewerKey(publicKeys, g.signature.keyId, matrix));

  requireThat(fields(manifest, ['schema', 'entries']) && manifest.schema === MANIFEST &&
    Array.isArray(manifest.entries) && manifest.entries.length === g.admissions.length &&
    Array.isArray(evidence) && evidence.length === g.admissions.length, 'invalid-manifest');
  requireThat(manifest.entries.every((entry, i) => fields(entry, ['admissionId', 'decisionDigest', 'expiresAt']) &&
    entry.admissionId === g.admissions[i] && typeof entry.decisionDigest === 'string' && DIGEST.test(entry.decisionDigest) &&
    exactTime(entry.expiresAt)), 'invalid-manifest');
  requireThat(recordDigest(manifest) === g.manifestDigest, 'tampered-manifest');

  // A withdrawal is about the evidence. Another approval of the same evidence doesn't outlive it.
  const withdrawn = new Set(Object.values(snapshot.records).filter((record) => record?.state === 'revoked').map((record) => record.subject?.digest));
  const used = new Set();
  for (const [i, entry] of manifest.entries.entries()) {
    const decision = snapshot.records[entry.admissionId];
    requireThat(decision?.state === 'approved' && decision.id === entry.admissionId && decision.repository === repository &&
      verifyAdmission(decision, publicKeys, matrix).ok, 'unapproved-admission');
    requireThat(decision.producer.principal !== g.signature.keyId, 'self-approval');
    requireThat(recordDigest(decision) === entry.decisionDigest, 'stale-admission');
    const decidedAt = Date.parse(decision.history.at(-1).at);
    const expiresAt = Date.parse(entry.expiresAt);
    requireThat(decidedAt <= Date.parse(g.createdAt) && Date.parse(g.createdAt) < expiresAt &&
      now < expiresAt && now - decidedAt < maxApprovalAgeMs, 'approval-expired');
    requireThat(PURPOSES.every((purpose) => g.rights[purpose] !== 'granted' || decision.rights[purpose] === 'granted'), 'rights-exceeded');
    const record = evidence[i];
    const { kind, digest } = decision.subject;
    requireThat(!withdrawn.has(digest), 'revoked-evidence');
    requireThat(record?.repository === repository && record.testedSha === decision.testedSha &&
      validate(kind, record).length === 0 && recordDigest(record) === digest && !used.has(digest), 'evidence-mismatch');
    used.add(digest);
  }
  return g;
}

/** Build the generation from current decisions, never from catalogue rights claims. */
export function signGeneration({ repository, testedSha, predecessor = null, rights, entries, keyId, privateKey }, options) {
  const { readAuthority, now, publicKeys, matrix = committedMatrix(), killSwitchEngaged } = options;
  const snapshot = authoritySnapshot(readAuthority);
  requireThat(uint(now) && Array.isArray(entries) && entries.length >= 1 && entries.length <= 10_000, 'invalid-generation');
  if (predecessor) shape(predecessor);
  const sorted = [...entries].sort((a, b) => a.admissionId === b.admissionId ? 0 : a.admissionId < b.admissionId ? -1 : 1);
  const manifest = {
    schema: MANIFEST,
    entries: sorted.map(({ admissionId, expiresAt }) => {
      requireThat(typeof admissionId === 'string' && Object.hasOwn(snapshot.records, admissionId), 'unapproved-admission');
      return { admissionId, decisionDigest: recordDigest(snapshot.records[admissionId]), expiresAt };
    }),
  };
  const generation = {
    schema: GENERATION, repository, testedSha, run: null, number: predecessor ? predecessor.number + 1 : 1,
    predecessor: predecessor && { number: predecessor.number, digest: recordDigest(predecessor), revocationEpoch: predecessor.revocationEpoch },
    manifestDigest: recordDigest(manifest), admissions: manifest.entries.map((entry) => entry.admissionId), rights,
    revocationEpoch: snapshot.epoch, createdAt: new Date(now).toISOString(), signature: null,
  };
  requireThat(authorize({ identity: 'reviewer', action: 'sign', resource: 'generation',
    context: scopeContext(generation, snapshot.epoch, killSwitchEngaged) }, matrix).allow, 'signing-denied');
  const value = sign(null, signingBytes(generation), privateKey).toString('base64url');
  generation.signature = { keyId, algorithm: 'Ed25519', value };
  const package_ = { generation, manifest, evidence: sorted.map((entry) => entry.evidence) };
  validatePackage(package_, { ...options, repository, publicKeys }, snapshot);
  if (predecessor) requireThat(validate('generation', generation, { predecessor }).length === 0, 'stale-generation');
  return package_;
}

/** The parsed JSON of a small regular file, or null when it does not exist. */
function readDocument(path, maxBytes, code) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return null;
  }
  try {
    const stat = fstatSync(fd);
    requireThat(stat.isFile() && stat.size <= maxBytes, code);
    const bytes = Buffer.alloc(stat.size + 1);
    let count = 0;
    while (count < bytes.length) {
      const read = readSync(fd, bytes, count, bytes.length - count, null);
      if (read === 0) break;
      count += read;
    }
    requireThat(count === stat.size, code);
    return parseJson(decodeUtf8(bytes.subarray(0, count)));
  } finally {
    closeSync(fd);
  }
}

function readStore(path) {
  const state = readDocument(path, MAX_STORE_BYTES, 'invalid-store') ?? { schema: STORE, active: null, history: [] };
  requireThat(fields(state, ['schema', 'active', 'history']) && state.schema === STORE && Array.isArray(state.history) &&
    state.history.length <= KEEP && (state.active === null || (typeof state.active === 'string' && DIGEST.test(state.active))), 'invalid-store');
  for (let i = 0; i < state.history.length; i++) {
    const bundle = state.history[i];
    requireThat(fields(bundle, ['generation', 'manifest', 'evidence']), 'invalid-store');
    shape(bundle.generation);
    if (i > 0) requireThat(validate('generation', bundle.generation, { predecessor: state.history[i - 1].generation }).length === 0, 'invalid-store');
  }
  requireThat(state.active === null || state.history.some((b) => recordDigest(b.generation) === state.active), 'invalid-store');
  return state;
}

/** Write a document through a flushed staging file and an atomic rename. `recheck` runs last before the rename. */
function replaceDocument(directory, path, bytes, recheck) {
  const staging = mkdtempSync(join(directory, '.generation-'));
  try {
    const staged = join(staging, 'state.json');
    const fd = openSync(staged, 'wx', 0o600);
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    recheck?.();
    renameSync(staged, path);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  const dir = openSync(directory, 'r');
  try {
    fsyncSync(dir);
  } finally {
    closeSync(dir);
  }
}

/**
 * What the store must currently contain, kept outside the store directory.
 * `current` and `pending` are digests of the whole store state. `pending` is
 * set only while one update is in flight, so either side of a crash is known.
 */
export class FileCheckpoint {
  #path;

  constructor(path) {
    this.#path = join(realpathSync(dirname(path)), basename(path));
  }

  get path() {
    return this.#path;
  }

  read() {
    return readDocument(this.#path, MAX_CHECKPOINT_BYTES, 'invalid-checkpoint');
  }

  write(value) {
    replaceDocument(dirname(this.#path), this.#path, Buffer.from(canonicalJson(value)));
  }
}

/** Local collector store. The directory and trust callbacks belong to the collector, not the input package. */
export class GenerationStore {
  #root;
  #file;
  #options;
  #maxBytes;
  #observedEpoch = 0;
  #observedTime = 0;

  constructor(root, options) {
    this.#root = realpathSync(root);
    this.#file = join(this.#root, 'generations.json');
    this.#options = options;
    // A caller may ask for less room, never for more. It counts for installs only: turning a package off always fits.
    const { maxStoreBytes = MAX_STORE_BYTES } = options;
    requireThat(Number.isSafeInteger(maxStoreBytes) && maxStoreBytes > 0, 'invalid-policy');
    this.#maxBytes = Math.min(maxStoreBytes, MAX_STORE_BYTES);
    const { checkpoint } = options;
    if (checkpoint instanceof FileCheckpoint) {
      // A checkpoint inside the store would be restored together with it.
      const from = relative(this.#root, checkpoint.path);
      requireThat(from === '..' || from.startsWith(`..${sep}`) || isAbsolute(from), 'checkpoint-inside-store');
    }
  }

  #setCheckpoint(current, pending = null) {
    this.#options.checkpoint?.write({ schema: CHECKPOINT, current, pending });
  }

  /**
   * The store state, once the separate checkpoint (if configured) agrees with it. `settle` is for whoever holds the
   * lock. Anyone else who meets an update that was cut short takes the lock and settles it before using the state:
   * otherwise the state before a withdrawal could be put back after the withdrawal had been read.
   */
  #load({ settle = false } = {}) {
    const { checkpoint } = this.#options;
    // A reader can see the store and the checkpoint on either side of one update, so it looks again before refusing.
    for (let attempt = 0; ; attempt++) {
      const state = readStore(this.#file);
      if (!checkpoint) return state;
      const mark = checkpoint.read();
      if (mark === null) {
        requireThat(state.active === null && state.history.length === 0, 'checkpoint-missing');
        return state;
      }
      requireThat(fields(mark, ['schema', 'current', 'pending']) && mark.schema === CHECKPOINT && typeof mark.current === 'string' && DIGEST.test(mark.current) &&
        (mark.pending === null || (typeof mark.pending === 'string' && DIGEST.test(mark.pending))), 'invalid-checkpoint');
      const digest = recordDigest(state);
      if (digest === mark.current || digest === mark.pending) {
        if (mark.pending === null) return state;
        if (!settle) return this.#locked(() => this.#load({ settle: true }), 2_000); // a writer may be at work
        this.#setCheckpoint(digest);
        return state;
      }
      requireThat(!settle && attempt < 2, 'store-restored');
    }
  }

  #locked(work, waitMs = 0) {
    const lock = join(this.#root, 'generation.lock');
    for (const until = Date.now() + waitMs; ;) {
      try {
        mkdirSync(lock, { mode: 0o700 });
        break;
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
        if (Date.now() >= until) throw new GenerationError('store-busy');
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
    try {
      return work();
    } finally {
      rmSync(lock, { recursive: true });
    }
  }

  #update(change) {
    return this.#locked(() => {
      const state = this.#load({ settle: true });
      const result = change(state);
      if (!result.next) return result.value;
      const bytes = Buffer.from(canonicalJson(result.next));
      requireThat(bytes.length <= MAX_STORE_BYTES, 'store-full');
      // Check the exact persisted representation before activation.
      parseJson(decodeUtf8(bytes));
      const before = recordDigest(state);
      const after = recordDigest(result.next);
      this.#setCheckpoint(before, after);
      let activated = false;
      try {
        replaceDocument(this.#root, this.#file, bytes, result.recheck);
        activated = true;
      } finally {
        // On failure the rename may or may not have happened; the store itself says which.
        if (this.#options.checkpoint) this.#setCheckpoint(activated || recordDigest(readStore(this.#file)) === after ? after : before);
      }
      return result.value;
    });
  }

  #verify(bundle, state, action, identity) {
    const control = this.#options.controls();
    // Time, current decisions and key status come from collector-owned sources.
    const snapshot = authoritySnapshot(this.#options.readAuthority);
    const floor = Math.max(this.#observedEpoch, state.history.at(-1)?.generation.revocationEpoch ?? 0);
    requireThat(snapshot.epoch >= floor, 'stale-epoch');
    this.#observedEpoch = snapshot.epoch;
    const now = this.#options.clock();
    requireThat(uint(now) && now >= this.#observedTime, 'clock-regressed');
    this.#observedTime = now;
    const options = { ...this.#options, now, publicKeys: control.publicKeys };
    const g = validatePackage(bundle, options, snapshot);
    requireThat(authorize({ identity, action, resource: 'local-install',
      context: scopeContext(g, snapshot.epoch, control.killSwitchEngaged) }, options.matrix).allow, 'access-denied');
    return g;
  }

  /**
   * Start checking a store that already existed before it had a checkpoint, or
   * accept a deliberate restore. The caller passes the state digest it reviewed.
   */
  adoptCheckpoint(expectedDigest) {
    requireThat(this.#options.checkpoint, 'checkpoint-missing');
    return this.#locked(() => {
      const digest = recordDigest(readStore(this.#file));
      requireThat(digest === expectedDigest, 'store-changed');
      this.#setCheckpoint(digest);
      return digest;
    });
  }

  install(bundle) {
    return this.#update((state) => {
      const g = this.#verify(bundle, state, 'install', 'collector');
      const digest = recordDigest(g);
      const head = state.history.at(-1)?.generation;
      if (head) {
        const keys = checkRegistry(this.#options.controls().publicKeys, this.#options.matrix);
        const key = keys.get(head.signature.keyId);
        requireThat(key?.identity === 'reviewer', 'untrusted-reviewer');
        verifySignature(head, key.key);
      }
      if (head && digest === recordDigest(head) && state.active === digest) return { value: { digest, duplicate: true } };
      if (head) {
        requireThat(g.number === head.number + 1 && validate('generation', g, { predecessor: head }).length === 0, 'stale-generation');
      } else requireThat(g.number === 1, 'stale-generation');
      let history = [...state.history, bundle].slice(-KEEP);
      // Large packages: keep fewer earlier ones, rather than refuse every new one from here on.
      const fits = () => Buffer.byteLength(canonicalJson({ ...state, active: digest, history })) <= this.#maxBytes;
      while (history.length > 1 && !fits()) history = history.slice(1);
      requireThat(fits(), 'store-full');
      return {
        next: { ...state, active: digest, history },
        value: { digest, duplicate: false },
        recheck: () => this.#verify(bundle, state, 'install', 'collector'),
      };
    });
  }

  /** Earlier retained ancestors must still pass current approvals, expiry and epoch. The head never moves back. */
  rollback(digest) {
    return this.#update((state) => {
      if (digest !== null) {
        const index = state.history.findIndex((b) => recordDigest(b.generation) === digest);
        const active = state.active === null ? state.history.length - 1 : state.history.findIndex((b) => recordDigest(b.generation) === state.active);
        requireThat(index >= 0 && index < active, 'not-an-ancestor');
        this.#verify(state.history[index], state, 'install', 'collector');
      }
      return {
        next: { ...state, active: digest }, value: digest,
        recheck: digest === null ? undefined : () => {
          const bundle = state.history.find((b) => recordDigest(b.generation) === digest);
          this.#verify(bundle, state, 'install', 'collector');
        },
      };
    });
  }

  /** Purpose is explicit on every read; a past result is never a current authorization. */
  read(purpose, testedSha) {
    requireThat(PURPOSES.includes(purpose) && purpose !== 'training', 'purpose-denied');
    const state = this.#load();
    if (state.active === null) return null;
    const bundle = state.history.find((b) => recordDigest(b.generation) === state.active);
    const g = this.#verify(bundle, state, 'read', 'local-agent');
    requireThat(g.testedSha === testedSha, 'wrong-revision');
    requireThat(g.rights[purpose] === 'granted', 'purpose-denied');
    return { generation: g, evidence: bundle.evidence };
  }
}
