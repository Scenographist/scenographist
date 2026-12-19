// Authority matrix (SCENO-INT-02, #582): who may do what in the intelligence
// system, as data, with a pure decision function, an invariant lint and the
// verifier for signed ingestion requests.
//
// The matrix is docs/intelligence/authority-matrix.json, schema
// schemas/intelligence/authority-matrix.schema.json. The threat model is
// docs/intelligence/threat-model.md; the interface for the ingestion API
// (#599) is docs/intelligence/authority.md.
//
// Everything here fails closed. authorize() never throws and the async
// verifyIngestionRequest() never rejects: a matrix that fails its schema or its lint, an input that is
// not exactly the expected shape, an unknown name or a missing context field
// gives a deny with a named reason. Default deny: only an allow rule whose
// conditions all hold allows, and a matching prohibition denies first.
//
// No npm packages: node: built-ins and repository files only. The signature
// check uses node:crypto; the same Ed25519 check is available in Workers
// through WebCrypto (crypto.subtle.verify with { name: 'Ed25519' }).

import { createHash, createPublicKey, sign as edSign, verify as edVerify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { validate } from './json-schema.mjs';

export const MATRIX_PATH = 'docs/intelligence/authority-matrix.json';
export const MATRIX_SCHEMA_PATH = 'schemas/intelligence/authority-matrix.schema.json';
export const REQUEST_SCHEMA_PATH = 'schemas/intelligence/authority-request.schema.json';
export const PUBLIC_KEYS_SCHEMA_PATH = 'schemas/intelligence/ingestion-public-keys.schema.json';
export const MATRIX_SCHEMA_ID = 'https://scenographist.invalid/intelligence/authority-matrix-v1';
export const REQUEST_SCHEMA_ID = 'https://scenographist.invalid/intelligence/authority-request-v1';
export const PUBLIC_KEYS_SCHEMA_ID = 'https://scenographist.invalid/intelligence/ingestion-public-keys-v1';

const root = fileURLToPath(new URL('../../', import.meta.url));
const readJson = (path) => JSON.parse(readFileSync(root + path, 'utf8'));
const MATRIX_SCHEMA = readJson(MATRIX_SCHEMA_PATH);
const REQUEST_SCHEMA = readJson(REQUEST_SCHEMA_PATH);
const PUBLIC_KEYS_SCHEMA = readJson(PUBLIC_KEYS_SCHEMA_PATH);

/** The closed lists the matrix must declare exactly. Adding one is a code change with tests. */
export const IDENTITIES = ['producer', 'collector', 'reviewer', 'local-agent', 'owner'];
export const RESOURCES = [
  'ci-artifact', 'sidecar-event', 'manifest', 'github-actions-metadata', 'repository-content', 'ingestion-endpoint', 'quarantine', 'metadata-store', 'object-store', 'queue', 'dlq',
  'admission-decision', 'generation', 'local-install', 'production-secrets', 'production-data', 'gpu-budget', 'kill-switch', 'provisioning', 'spending', 'authority-matrix', 'external-network',
  'unredacted-input', 'public-key-registry',
];
export const ACTIONS = ['read', 'upload', 'write', 'post', 'sign', 'approve', 'revoke', 'install', 'execute', 'consume', 'engage', 'release', 'change', 'egress'];
export const INVARIANT_IDS = ['I-01', 'I-02', 'I-03', 'I-04', 'I-05', 'I-06', 'I-07', 'I-08', 'I-09', 'I-10', 'I-11'];
export const EVIDENCE_KINDS = ['test-events', 'browser-receipt', 'manifest', 'domain-receipt', 'repair'];
export const DECISION_KINDS = ['admission', 'generation'];
/** Control kinds: requests that change a control, not records of evidence or decisions. `kill-switch` only engages, never releases. */
export const CONTROL_KINDS = ['kill-switch'];
/** The kinds the reviewer may post: its decisions, and the engage-only kill switch request. */
export const REVIEWER_KINDS = [...DECISION_KINDS, ...CONTROL_KINDS];
export const INGESTION_KINDS = [...EVIDENCE_KINDS, ...DECISION_KINDS, ...CONTROL_KINDS];
/** The kind whose request is accepted while the kill switch is engaged: engaging is always safe. */
export const KILL_SWITCH_KIND = 'kill-switch';

/** Reasons authorize() can deny with. */
export const DENY_REASONS = ['invalid-matrix', 'malformed-input', 'unknown-identity', 'unknown-action', 'unknown-resource', 'prohibited', 'no-matching-rule', 'condition-failed'];

/** Reasons verifyIngestionRequest() can return, in the order it checks them; `accepted` allows. */
export const INGESTION_REASONS = [
  'accepted', 'invalid-configuration', 'nonce-store-unavailable', 'malformed-request', 'method-not-allowed', 'unknown-path', 'body-too-large', 'unknown-key', 'revoked-key',
  'identity-not-ingestion-writer', 'expired', 'future-dated', 'body-digest-mismatch', 'bad-signature', 'wrong-scope', 'replayed-nonce',
];

const GITHUB_RESOURCES = ['ci-artifact', 'sidecar-event', 'manifest', 'github-actions-metadata', 'repository-content'];
const DECISION_RESOURCES = ['admission-decision', 'generation'];
const PRODUCTION_RESOURCES = ['production-secrets', 'production-data', 'external-network'];
/** Actions on an admission decision or generation that create or change it (I-01). */
const DECISION_MUTATING_ACTIONS = ACTIONS.filter((a) => a !== 'read' && a !== 'revoke');
/** Owner-controlled resources (I-06, I-07): the only actions any other identity may hold on each. */
const OWNER_CONTROLLED = { 'kill-switch': ['read', 'engage'], dlq: ['read'], 'gpu-budget': ['read', 'consume'], provisioning: [], spending: [], 'authority-matrix': [], 'public-key-registry': [] };
/**
 * The public key registry (D1 table ingestion_public_keys in its own database
 * sceno-intel-keys, bound read-only by declaration; #598, #599): only
 * the owner adds (write) or revokes key rows, in person (I-06). No machine
 * identity holds anything on it; the ingestion service reads it.
 */
const KEY_REGISTRY_RESOURCE = 'public-key-registry';
/** The actions the owner holds; `write` only on the public key registry. */
const OWNER_ACTIONS = ['approve', 'engage', 'release', 'change', 'revoke'];
/** Stores written only by the ingestion service as the effect of an allowed post; no identity writes them directly. */
const SERVICE_WRITTEN_STORES = ['metadata-store', 'object-store', 'queue'];
/**
 * Unredacted input (I-11, Refs #587): the only identity that may read it, and
 * only with in-memory-before-redaction. No action but read is ever granted on
 * it, so nothing unredacted is written, uploaded, posted or sent anywhere.
 */
const UNREDACTED_RESOURCE = 'unredacted-input';
const UNREDACTED_READER = 'collector';
const UNREDACTED_READ_CONDITION = 'in-memory-before-redaction';
/** Where the reader of unredacted input persists what it collected: every action but read there needs redaction-applied (I-11). */
const REDACTED_ONLY_TARGETS = ['quarantine', 'ingestion-endpoint', ...SERVICE_WRITTEN_STORES, 'dlq'];
/** Actions that persist or send data; P-06 must deny each of them on unredacted input (I-11). */
const PERSISTING_ACTIONS = ['upload', 'write', 'post', 'install', 'egress'];
/** Actions that decide on or change what was collected; P-06 must deny each of them on unredacted input too, so nothing is admitted, approved, changed or revoked on the strength of unredacted bytes (I-11). */
const DECIDING_ACTIONS = ['sign', 'approve', 'change', 'revoke'];
/** Identities other than the reader of unredacted input; P-07 must deny each of them read while the data is unredacted (I-11). */
const NON_UNREDACTED_READERS = IDENTITIES.filter((i) => i !== 'collector');
const GENERATION_USE_CONDITIONS = ['item-approved', 'item-not-revoked', 'reviewer-signed'];
const DECISION_CONDITIONS = ['not-producer-of-item', 'receipt-bound'];
/** Resources whose content is evidence before review: any action on them but read produces evidence (I-01). */
const EVIDENCE_RESOURCES = ['ci-artifact', 'sidecar-event', 'manifest', 'quarantine'];
/**
 * Guarded resources: judged by resource, not by verb. For each, the only
 * (identity, action) pairs any rule may grant, with the conditions that rule
 * must carry. Every other action on the resource, by any identity, is a lint
 * violation of the named invariant. A new verb therefore cannot slip past a
 * check that looked only at 'write' or 'post'.
 */
const RESOURCE_GUARDS = {
  'ingestion-endpoint': {
    invariant: 'I-09',
    allowed: [
      { identity: 'collector', action: 'post', conditions: ['kind-in-scope'] },
      { identity: 'reviewer', action: 'post', conditions: ['kind-in-scope'] },
    ],
  },
  quarantine: {
    invariant: 'I-03',
    allowed: [
      { identity: 'collector', action: 'write', conditions: ['path-within-quarantine'] },
      { identity: 'reviewer', action: 'read', conditions: [] },
    ],
  },
  'local-install': {
    invariant: 'I-03',
    allowed: [
      { identity: 'collector', action: 'install', conditions: GENERATION_USE_CONDITIONS },
      { identity: 'local-agent', action: 'read', conditions: GENERATION_USE_CONDITIONS },
    ],
  },
  'admission-decision': {
    invariant: 'I-01',
    allowed: [
      { identity: 'reviewer', action: 'sign', conditions: DECISION_CONDITIONS },
      { identity: 'reviewer', action: 'revoke', conditions: [] },
      { identity: 'owner', action: 'revoke', conditions: ['human-interactive'] },
    ],
  },
  'public-key-registry': {
    invariant: 'I-06',
    allowed: [
      { identity: 'owner', action: 'write', conditions: ['human-interactive'] },
      { identity: 'owner', action: 'revoke', conditions: ['human-interactive'] },
    ],
  },
  generation: {
    invariant: 'I-01',
    allowed: [
      { identity: 'reviewer', action: 'sign', conditions: DECISION_CONDITIONS },
      { identity: 'reviewer', action: 'revoke', conditions: [] },
      { identity: 'owner', action: 'revoke', conditions: ['human-interactive'] },
      { identity: 'collector', action: 'read', conditions: GENERATION_USE_CONDITIONS },
      { identity: 'local-agent', action: 'read', conditions: GENERATION_USE_CONDITIONS },
    ],
  },
};
const SAFE_SEGMENT = /^[A-Za-z0-9._-]+$/;

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v));

/** True when `path` is a relative path of safe segments: no traversal, no absolute path, no backslash, colon or NUL. */
export function isSafeRelativePath(path) {
  if (typeof path !== 'string' || path.length === 0 || path.length > 512) return false;
  // A segment that ends with a dot ('.', '..', '...', 'name.') is refused: Windows strips trailing dots, so its meaning depends on the OS.
  return path.split('/').every((seg) => SAFE_SEGMENT.test(seg) && !seg.endsWith('.'));
}

/** Conditions of allow rules. Each reads the request context; a missing field makes it false. */
const CONDITIONS = {
  'path-within-quarantine': (ctx) => ctx.target?.root === 'quarantine' && isSafeRelativePath(ctx.target.path),
  'kind-in-scope': (ctx, identity, matrix) => {
    const writer = matrix.ingestion.writers.find((w) => w.identity === identity);
    return Boolean(writer) && writer.kinds.includes(ctx.kind) && !writer.neverKinds.includes(ctx.kind);
  },
  'not-producer-of-item': (ctx, identity) => typeof ctx.item?.producedBy === 'string' && ctx.item.producedBy !== identity,
  'receipt-bound': (ctx, identity) => Boolean(ctx.receipt && ctx.item?.digest) && ctx.receipt.signer === identity && ctx.receipt.subjectDigest === ctx.item.digest,
  'reviewer-signed': (ctx) => Boolean(ctx.receipt && ctx.item?.digest) && ctx.receipt.signer === 'reviewer' && ctx.receipt.subjectDigest === ctx.item.digest,
  'item-approved': (ctx) => ctx.item?.state === 'approved',
  'item-not-revoked': (ctx) => ctx.item?.revoked === false && Number.isInteger(ctx.item.revocationEpoch) && Number.isInteger(ctx.revocationEpoch) && ctx.item.revocationEpoch >= ctx.revocationEpoch,
  'within-gpu-budget': (ctx, _identity, matrix) => {
    const gpu = ctx.gpu;
    if (!gpu) return false;
    const { perRequestMaxSeconds, perWindowMaxSeconds } = matrix.gpuBudget;
    return gpu.requestedSeconds <= perRequestMaxSeconds && gpu.usedSeconds + gpu.requestedSeconds <= perWindowMaxSeconds;
  },
  'kill-switch-released': (ctx) => ctx.killSwitch?.engaged === false,
  'human-interactive': (ctx) => ctx.actor?.interactive === true,
  'in-memory-before-redaction': (ctx) => ctx.handling?.storage === 'memory' && ctx.handling.redaction === 'pending',
  'redaction-applied': (ctx) => ctx.handling?.redaction === 'applied',
};
export const CONDITION_IDS = Object.keys(CONDITIONS);

/** Predicates of prohibitions. A prohibition denies when its predicate is true. Missing kill switch state counts as engaged. */
const PREDICATES = {
  'item-tagged-customer-data': (ctx) => Boolean(ctx.item?.tags?.includes('customer-data')),
  'instruction-from-content': (ctx) => ctx.instructionOrigin === 'collected-content',
  // Fail closed: an item whose executable flag is not stated as false counts as executable.
  'item-executable': (ctx) => ctx.item?.executable !== false,
  // A signed kill-switch request (post of kind kill-switch on the ingestion endpoint) only engages, so it is
  // allowed while the switch is engaged or its state is unknown. Every other action stays stopped.
  'kill-switch-not-released': (ctx, { action, resource }) => ctx.killSwitch?.engaged !== false && !(action === 'post' && resource === 'ingestion-endpoint' && ctx.kind === KILL_SWITCH_KIND),
  'input-unredacted': (ctx) => ctx.handling?.redaction === 'pending',
};
export const PREDICATE_IDS = Object.keys(PREDICATES);

/** The prohibitions the lint requires (I-08 unless named): for each predicate, the identities and actions it must cover at least. */
const REQUIRED_PROHIBITIONS = [
  { when: 'item-tagged-customer-data', identities: IDENTITIES, actions: ACTIONS },
  { when: 'instruction-from-content', identities: IDENTITIES, actions: ACTIONS.filter((a) => a !== 'read') },
  { when: 'item-executable', identities: IDENTITIES, actions: ['execute', 'install'] },
  { when: 'item-executable', identities: ['local-agent'], actions: ['read'] },
  { when: 'kill-switch-not-released', identities: ['collector', 'reviewer', 'local-agent'], actions: ['post', 'sign', 'install', 'consume'] },
  { when: 'input-unredacted', identities: IDENTITIES, actions: [...PERSISTING_ACTIONS, ...DECIDING_ACTIONS], invariant: 'I-11' },
  { when: 'input-unredacted', identities: NON_UNREDACTED_READERS, actions: ['read'], invariant: 'I-11' },
];

let committed = null;
/** The committed matrix, parsed once and frozen so no caller can change it. */
export function committedMatrix() {
  if (!committed) {
    const freeze = (v) => {
      if (v && typeof v === 'object') Object.values(Object.freeze(v)).forEach(freeze);
      return v;
    };
    committed = freeze(readJson(MATRIX_PATH));
  }
  return committed;
}

const pairs = (rule) => rule.actions.flatMap((action) => rule.resources.map((resource) => ({ action, resource })));
const grants = (rule, actions, resources) => rule.actions.some((a) => actions.includes(a)) && rule.resources.some((r) => resources.includes(r));
const hasAll = (list, required) => required.every((x) => list.includes(x));
const sameSet = (a, b) => a.length === b.length && hasAll(a, b);

/**
 * Checks the invariants I-01 to I-11 on a matrix. Returns { ok, violations },
 * each violation { invariant, message }; `invariant` is SCHEMA when the matrix
 * does not match its schema (then no invariant is checked).
 */
export function lintMatrix(matrix) {
  const violations = [];
  const v = (invariant, message) => violations.push({ invariant, message });
  let schemaResult;
  try {
    schemaResult = validate(MATRIX_SCHEMA, matrix);
  } catch (error) {
    schemaResult = { valid: false, errors: [{ path: '', message: error.message }] };
  }
  if (!schemaResult.valid) {
    for (const e of schemaResult.errors) v('SCHEMA', `${e.path || '/'} ${e.message}`);
    return { ok: false, violations };
  }
  const { rules, prohibitions, ingestion } = matrix;
  const writers = ingestion.writers;
  const writerOf = (id) => writers.find((w) => w.identity === id);
  const rulesOf = (id) => rules.filter((r) => r.identity === id);

  // I-10: unique ids, closed lists, references, mitigations.
  const ids = (list) => list.map((x) => x.id);
  for (const [name, list] of Object.entries({ identities: matrix.identities, resources: matrix.resources, actions: matrix.actions, conditions: matrix.conditions, rules, prohibitions, threats: matrix.threats, invariants: matrix.invariants })) {
    const seen = new Set();
    for (const id of ids(list)) {
      if (seen.has(id)) v('I-10', `${name}: id ${id} is declared twice`);
      seen.add(id);
    }
  }
  const identityIds = ids(matrix.identities);
  const resourceIds = ids(matrix.resources);
  const actionIds = ids(matrix.actions);
  const conditionIds = ids(matrix.conditions);
  const threatIds = ids(matrix.threats);
  if (!sameSet([...new Set(identityIds)], IDENTITIES)) v('I-10', `identities must be exactly ${IDENTITIES.join(', ')}`);
  if (!sameSet([...new Set(resourceIds)], RESOURCES)) v('I-10', `resources must be exactly the closed list (${RESOURCES.length})`);
  if (!sameSet([...new Set(actionIds)], ACTIONS)) v('I-10', `actions must be exactly ${ACTIONS.join(', ')}`);
  if (!sameSet([...new Set(conditionIds)], CONDITION_IDS)) v('I-10', `conditions must be exactly ${CONDITION_IDS.join(', ')}`);
  if (!sameSet([...new Set(ids(matrix.invariants))], INVARIANT_IDS)) v('I-10', `invariants must be exactly ${INVARIANT_IDS.join(', ')}`);
  const ref = (where, kind, known, list) => {
    for (const x of list) if (!known.includes(x)) v('I-10', `${where} names unknown ${kind} ${x}`);
  };
  for (const r of rules) {
    ref(r.id, 'identity', identityIds, [r.identity]);
    ref(r.id, 'action', actionIds, r.actions);
    ref(r.id, 'resource', resourceIds, r.resources);
    ref(r.id, 'condition', conditionIds, r.conditions);
    ref(r.id, 'threat', threatIds, r.threats);
  }
  for (const p of prohibitions) {
    ref(p.id, 'identity', identityIds, p.identities);
    ref(p.id, 'action', actionIds, p.actions);
    ref(p.id, 'threat', threatIds, p.threats);
  }
  for (const i of matrix.invariants) ref(i.id, 'threat', threatIds, i.threats);
  for (const w of writers) ref('ingestion.writers', 'identity', identityIds, [w.identity]);
  for (const n of ingestion.nonWriters) ref('ingestion.nonWriters', 'identity', identityIds, [n.identity]);
  const mitigated = new Set([...rules, ...prohibitions, ...matrix.invariants].flatMap((x) => x.threats));
  for (const t of threatIds) if (!mitigated.has(t)) v('I-10', `threat ${t} has no rule, prohibition or invariant that mitigates it`);

  // Resource guards (I-01, I-03, I-09): judged by resource, whatever the verb.
  for (const r of rules) {
    for (const { action, resource } of pairs(r)) {
      const guard = RESOURCE_GUARDS[resource];
      if (!guard) continue;
      const entry = guard.allowed.find((a) => a.identity === r.identity && a.action === action);
      if (!entry) v(guard.invariant, `${r.id} grants ${r.identity} ${action} on ${resource}; only ${guard.allowed.map((a) => `${a.identity} ${a.action}`).join(', ')} may act on it`);
      else if (!hasAll(r.conditions, entry.conditions)) v(guard.invariant, `${r.id} grants ${r.identity} ${action} on ${resource} without ${entry.conditions.join(', ')}`);
    }
  }

  // I-01: separation of duties. Every action on a decision that can create or
  // change it counts as admitting: anything but read and revoke (withdrawing a
  // decision never admits anything). Every action but read on an evidence
  // resource, and any ingestion scope with an evidence kind, counts as producing.
  const produces = (id) => rulesOf(id).some((r) => grants(r, ACTIONS.filter((a) => a !== 'read'), EVIDENCE_RESOURCES)) || Boolean(writerOf(id)?.kinds.some((k) => EVIDENCE_KINDS.includes(k)));
  const admits = (id) => rulesOf(id).some((r) => grants(r, DECISION_MUTATING_ACTIONS, DECISION_RESOURCES)) || Boolean(writerOf(id)?.kinds.some((k) => DECISION_KINDS.includes(k)));
  for (const id of identityIds) if (produces(id) && admits(id)) v('I-01', `${id} both produces evidence and admits it`);
  for (const r of rules) {
    if (grants(r, DECISION_MUTATING_ACTIONS, DECISION_RESOURCES) && !hasAll(r.conditions, ['not-producer-of-item', 'receipt-bound'])) v('I-01', `${r.id} creates or changes a decision without not-producer-of-item and receipt-bound`);
    const trust = matrix.identities.find((i) => i.id === r.identity)?.trust;
    if (trust === 'untrusted' && grants(r, ['sign', 'approve', 'revoke'], DECISION_RESOURCES)) v('I-01', `${r.id} lets the untrusted identity ${r.identity} decide admission`);
  }

  // I-02: the producer only uploads evidence artifacts.
  for (const r of rulesOf('producer')) {
    for (const { action, resource } of pairs(r)) if (action !== 'upload' || !['ci-artifact', 'sidecar-event', 'manifest'].includes(resource)) v('I-02', `${r.id} grants producer ${action} on ${resource}`);
  }
  if (writerOf('producer')) v('I-02', 'producer is an ingestion writer');
  if (!ingestion.nonWriters.some((n) => n.identity === 'producer')) v('I-02', 'producer is not listed as an ingestion non-writer');

  // I-03: the collector is read-only towards GitHub and never executes.
  const collectorAllowed = ({ action, resource }, conditions) => (action === 'read' && GITHUB_RESOURCES.includes(resource))
    || (action === 'write' && resource === 'quarantine' && conditions.includes('path-within-quarantine'))
    || (action === 'post' && resource === 'ingestion-endpoint' && conditions.includes('kind-in-scope'))
    || (action === 'read' && resource === UNREDACTED_RESOURCE && conditions.includes(UNREDACTED_READ_CONDITION))
    || (((action === 'read' && resource === 'generation') || (action === 'install' && resource === 'local-install')) && hasAll(conditions, ['item-approved', 'item-not-revoked', 'reviewer-signed']));
  for (const r of rulesOf('collector')) for (const p of pairs(r)) if (!collectorAllowed(p, r.conditions)) v('I-03', `${r.id} grants collector ${p.action} on ${p.resource}`);
  for (const r of rules) {
    if (r.actions.includes('execute')) v('I-03', `${r.id} grants execute to ${r.identity}`);
    if (r.identity !== 'producer' && grants(r, ACTIONS.filter((a) => a !== 'read'), GITHUB_RESOURCES)) v('I-03', `${r.id} grants ${r.identity} more than read on a GitHub resource`);
    if (r.actions.includes('install') && r.resources.some((res) => res !== 'local-install')) v('I-03', `${r.id} grants install on a resource other than local-install`);
  }

  // I-04: the local agent only reads approved generations and uses GPU within budget.
  for (const r of rulesOf('local-agent')) {
    for (const { action, resource } of pairs(r)) {
      const ok = (action === 'read' && ['generation', 'local-install'].includes(resource) && hasAll(r.conditions, ['item-approved', 'item-not-revoked', 'reviewer-signed']))
        || (action === 'consume' && resource === 'gpu-budget' && hasAll(r.conditions, ['within-gpu-budget', 'kill-switch-released']));
      if (!ok) v('I-04', `${r.id} grants local-agent ${action} on ${resource}${action === 'read' || action === 'consume' ? ' without its required conditions' : ''}`);
    }
  }
  if (writerOf('local-agent')) v('I-04', 'local-agent is an ingestion writer');
  for (const r of rules) if (r.identity !== 'local-agent' && grants(r, ['consume'], ['gpu-budget']) && !hasAll(r.conditions, ['within-gpu-budget', 'kill-switch-released'])) v('I-04', `${r.id} consumes GPU without within-gpu-budget and kill-switch-released`);
  if (matrix.gpuBudget.perRequestMaxSeconds > matrix.gpuBudget.perWindowMaxSeconds) v('I-04', 'gpuBudget.perRequestMaxSeconds is over perWindowMaxSeconds');

  // I-05: nothing on production secrets, production data or the outside network.
  for (const r of rules) for (const res of r.resources) if (PRODUCTION_RESOURCES.includes(res)) v('I-05', `${r.id} grants ${r.identity} access to ${res}`);
  for (const r of rules) if (r.actions.includes('egress')) v('I-05', `${r.id} grants egress to ${r.identity}`);

  // I-06: the owner alone approves provisioning, spending and dead-letter replay and releases the kill switch.
  const owner = matrix.identities.find((i) => i.id === 'owner');
  if (owner && (owner.kind !== 'human' || owner.trust !== 'root')) v('I-06', 'owner must be kind human with trust root');
  for (const i of matrix.identities) if (i.id !== 'owner' && (i.kind === 'human' || i.trust === 'root')) v('I-06', `${i.id} must be a machine without root trust`);
  for (const r of rules) {
    if (r.identity !== 'owner') {
      for (const { action, resource } of pairs(r)) {
        const allowed = OWNER_CONTROLLED[resource];
        if (allowed && !allowed.includes(action)) v('I-06', `${r.id} grants ${r.identity} ${action} on ${resource}, which only the owner may do`);
      }
    }
    if (r.actions.includes('approve') && r.identity !== 'owner') v('I-06', `${r.id} grants approve to ${r.identity}`);
  }
  for (const r of rulesOf('owner')) {
    if (!r.conditions.includes('human-interactive')) v('I-06', `${r.id} lets owner act without human-interactive`);
    for (const { action, resource } of pairs(r)) {
      if (!OWNER_ACTIONS.includes(action) && !(action === 'write' && resource === KEY_REGISTRY_RESOURCE)) v('I-06', `${r.id} grants owner ${action} on ${resource}; the owner only approves, engages, releases, changes or revokes, and writes only the public key registry`);
    }
  }
  if (writerOf('owner')) v('I-06', 'owner is an ingestion writer');
  for (const action of ['write', 'revoke']) {
    if (!rules.some((r) => r.identity === 'owner' && grants(r, [action], [KEY_REGISTRY_RESOURCE]))) v('I-06', `no rule lets the owner ${action} the public key registry`);
  }

  // I-07: the owner alone changes the matrix.
  for (const r of rules) {
    if (r.actions.includes('change') && (r.identity !== 'owner' || !r.conditions.includes('human-interactive'))) v('I-07', `${r.id} grants change to ${r.identity}${r.identity === 'owner' ? ' without human-interactive' : ''}`);
    if (r.resources.includes('authority-matrix') && r.identity !== 'owner') v('I-07', `${r.id} grants ${r.identity} access to the authority matrix`);
  }
  if (!rules.some((r) => r.identity === 'owner' && grants(r, ['change'], ['authority-matrix']))) v('I-07', 'no rule lets the owner change the authority matrix');

  // I-08: the required prohibitions exist.
  for (const need of REQUIRED_PROHIBITIONS) {
    const covering = prohibitions.filter((p) => p.when === need.when);
    for (const identity of need.identities) {
      for (const action of need.actions) {
        if (!covering.some((p) => p.identities.includes(identity) && p.actions.includes(action))) v(need.invariant ?? 'I-08', `no ${need.when} prohibition covers ${identity} ${action}`);
      }
    }
  }

  // I-09: ingestion scope and replay parameters.
  // Any action but read on the endpoint counts as posting, whatever the verb.
  const posters = [...new Set(rules.filter((r) => grants(r, ACTIONS.filter((a) => a !== 'read'), ['ingestion-endpoint'])).map((r) => r.identity))];
  const writerIds = writers.map((w) => w.identity);
  if (new Set(writerIds).size !== writerIds.length) v('I-09', 'an identity is listed twice as an ingestion writer');
  if (!sameSet(posters, [...new Set(writerIds)])) v('I-09', `identities with a post rule (${posters.join(', ') || 'none'}) differ from ingestion writers (${writerIds.join(', ') || 'none'})`);
  for (const r of rules) if (r.resources.includes('ingestion-endpoint') && !r.conditions.includes('kind-in-scope')) v('I-09', `${r.id} acts on the ingestion endpoint without kind-in-scope`);
  for (const r of rules) if (r.actions.includes('post') && r.resources.some((res) => res !== 'ingestion-endpoint')) v('I-09', `${r.id} grants post on a resource other than the ingestion endpoint`);
  for (const r of rules) for (const { action, resource } of pairs(r)) if (SERVICE_WRITTEN_STORES.includes(resource) && action !== 'read') v('I-09', `${r.id} grants ${r.identity} ${action} on ${resource}; only the ingestion service writes it, as the effect of an allowed post`);
  if (!sameSet(ingestion.kinds, INGESTION_KINDS)) v('I-09', `ingestion kinds must be exactly ${INGESTION_KINDS.join(', ')}`);
  for (const w of writers) {
    if (!['collector', 'reviewer'].includes(w.identity)) v('I-09', `${w.identity} may not be an ingestion writer`);
    const own = w.identity === 'collector' ? EVIDENCE_KINDS : w.identity === 'reviewer' ? REVIEWER_KINDS : [];
    for (const k of w.kinds) if (!own.includes(k)) v('I-09', `${w.identity} may not write ${k}`);
    for (const k of w.kinds) if (w.neverKinds.includes(k)) v('I-09', `${w.identity} lists ${k} as both allowed and never`);
    if (!sameSet([...new Set([...w.kinds, ...w.neverKinds])], INGESTION_KINDS)) v('I-09', `${w.identity}: kinds and neverKinds together must name every kind`);
  }
  for (const id of identityIds) {
    const listed = writerIds.includes(id) + ingestion.nonWriters.some((n) => n.identity === id);
    if (listed !== 1) v('I-09', `${id} must be listed exactly once as an ingestion writer or non-writer`);
  }
  const { windowSeconds, maxFutureSkewSeconds, nonceRetentionSeconds } = ingestion.replay;
  if (windowSeconds > 900) v('I-09', `replay window ${windowSeconds}s is over 900s`);
  if (maxFutureSkewSeconds > 120) v('I-09', `future skew ${maxFutureSkewSeconds}s is over 120s`);
  if (nonceRetentionSeconds < windowSeconds + maxFutureSkewSeconds) v('I-09', 'nonces must be kept at least windowSeconds + maxFutureSkewSeconds');
  const reasons = ingestion.responses.map((r) => r.reason);
  if (reasons.length !== new Set(reasons).size || !sameSet(reasons, INGESTION_REASONS)) v('I-09', `responses must name each of ${INGESTION_REASONS.join(', ')} once`);
  for (const r of ingestion.responses) if ((r.reason === 'accepted') !== (r.status < 300)) v('I-09', `response ${r.reason} has status ${r.status}`);

  // I-11: unredacted input (Refs #587). Only the collector reads it, only in
  // memory before redaction runs; no identity, the collector included, holds
  // any other action on it, and everything the collector persists or posts
  // must be redacted first. Judged by resource, whatever the verb.
  const unredacted = matrix.resources.find((x) => x.id === UNREDACTED_RESOURCE);
  if (unredacted && unredacted.class !== 'transient') v('I-11', `${UNREDACTED_RESOURCE} must have class transient (held in memory only), not ${unredacted.class}`);
  for (const r of rules) {
    for (const { action, resource } of pairs(r)) {
      if (resource !== UNREDACTED_RESOURCE) continue;
      if (r.identity !== UNREDACTED_READER) v('I-11', `${r.id} grants ${r.identity} ${action} on ${UNREDACTED_RESOURCE}; only the ${UNREDACTED_READER} may read unredacted input`);
      if (action !== 'read') v('I-11', `${r.id} grants ${r.identity} ${action} on ${UNREDACTED_RESOURCE}; unredacted input is never persisted or sent`);
      else if (!r.conditions.includes(UNREDACTED_READ_CONDITION)) v('I-11', `${r.id} grants ${r.identity} read on ${UNREDACTED_RESOURCE} without ${UNREDACTED_READ_CONDITION}`);
    }
  }
  // The reader's own read must stay reachable: an input-unredacted prohibition on collector read would deny R-18.
  for (const p of prohibitions) if (p.when === 'input-unredacted' && p.identities.includes(UNREDACTED_READER) && p.actions.includes('read')) v('I-11', `${p.id} denies the ${UNREDACTED_READER} read of unredacted input, which only it may hold`);
  for (const r of rulesOf(UNREDACTED_READER)) {
    if (!r.conditions.includes('redaction-applied') && grants(r, ACTIONS.filter((a) => a !== 'read'), REDACTED_ONLY_TARGETS)) v('I-11', `${r.id} lets the ${UNREDACTED_READER}, which reads unredacted input, persist to ${r.resources.filter((x) => REDACTED_ONLY_TARGETS.includes(x)).join(', ')} without redaction-applied`);
  }

  return { ok: violations.length === 0, violations };
}

const matrixOk = (matrix) => (matrix === committed ? (committedOk ??= lintMatrix(matrix).ok) : lintMatrix(matrix).ok);
let committedOk;

/**
 * Decides one request against the matrix. Pure: the same input and matrix
 * always give the same decision. Never throws.
 *
 * @param {{ identity: string, action: string, resource: string, context: object }} input
 *   Shape: schemas/intelligence/authority-request.schema.json (closed).
 * @param {object} [matrix] Defaults to the committed matrix.
 * @returns {{ allow: true, rule: string } | { allow: false, reason: string, rule?: string, condition?: string, prohibition?: string, when?: string }}
 */
export function authorize(input, matrix = committedMatrix()) {
  try {
    if (!matrixOk(matrix)) return { allow: false, reason: 'invalid-matrix' };
  } catch {
    return { allow: false, reason: 'invalid-matrix' };
  }
  let shape;
  try {
    shape = validate(REQUEST_SCHEMA, input);
  } catch {
    shape = { valid: false };
  }
  if (!shape.valid) return { allow: false, reason: 'malformed-input' };
  const { identity, action, resource, context } = input;
  if (!matrix.identities.some((i) => i.id === identity)) return { allow: false, reason: 'unknown-identity' };
  if (!matrix.actions.some((a) => a.id === action)) return { allow: false, reason: 'unknown-action' };
  if (!matrix.resources.some((r) => r.id === resource)) return { allow: false, reason: 'unknown-resource' };

  for (const p of matrix.prohibitions) {
    if (p.identities.includes(identity) && p.actions.includes(action) && PREDICATES[p.when](context, { action, resource })) return { allow: false, reason: 'prohibited', prohibition: p.id, when: p.when };
  }
  const candidates = matrix.rules.filter((r) => r.identity === identity && r.actions.includes(action) && r.resources.includes(resource));
  if (!candidates.length) return { allow: false, reason: 'no-matching-rule' };
  let failure = null;
  for (const r of candidates) {
    const failed = r.conditions.find((c) => !CONDITIONS[c](context, identity, matrix));
    if (failed === undefined) return { allow: true, rule: r.id };
    failure ??= { allow: false, reason: 'condition-failed', rule: r.id, condition: failed };
  }
  return failure;
}

// ---------------------------------------------------------------------------
// Signed ingestion requests (interface for #599).

/** Lower-case hex SHA-256 of a body (string as UTF-8, or bytes). */
export function sha256Hex(body) {
  return createHash('sha256').update(typeof body === 'string' ? Buffer.from(body, 'utf8') : body).digest('hex');
}

/**
 * The string an ingestion client signs: the scheme, method, path, body
 * SHA-256 (hex), timestamp (decimal seconds), nonce and key id, joined by "\n".
 */
export function canonicalIngestionString({ method, path, bodySha256, timestamp, nonce, keyId }) {
  return ['sceno-ed25519-v1', method, path, bodySha256, String(timestamp), nonce, keyId].join('\n');
}

/** The public key of a node KeyObject as the registry encodes it: base64url of the 32 raw bytes. */
export function encodePublicKey(publicKey) {
  return publicKey.export({ format: 'jwk' }).x;
}

/**
 * Builds a signed request. For tests and for the collector and reviewer
 * clients; the private key never leaves the caller. `timestamp` and `nonce`
 * are inputs, so the result is deterministic for a given key.
 */
export function signIngestionRequest({ method = 'POST', path, body, keyId, privateKey, timestamp, nonce }) {
  const bodySha256 = sha256Hex(body);
  const signature = edSign(null, Buffer.from(canonicalIngestionString({ method, path, bodySha256, timestamp, nonce, keyId }), 'utf8'), privateKey).toString('base64url');
  return {
    method,
    path,
    body,
    headers: {
      'x-sceno-key-id': keyId,
      'x-sceno-timestamp': String(timestamp),
      'x-sceno-nonce': nonce,
      'x-sceno-content-sha256': bodySha256,
      'x-sceno-signature': signature,
    },
  };
}

/** The HTTP status and body the ingestion API returns for a reason, from the matrix. The body names the reason only. */
export function ingestionResponse(reason, matrix = committedMatrix()) {
  const entry = matrix.ingestion.responses.find((r) => r.reason === reason) ?? { status: 500 };
  return { status: entry.status, body: { error: reason === 'accepted' ? null : reason } };
}

function ingestionDeny(reason, matrix) {
  return { allow: false, reason, status: ingestionResponse(reason, matrix).status };
}

/**
 * Verifies one ingestion request. Async; pure apart from one call to
 * `claimNonce`. Never rejects. Checks, in this order: configuration, request
 * shape, method, path (kind), body size, headers, key id (unknown, revoked),
 * that the key's identity is an ingestion writer, timestamp window, body
 * digest, signature, scope (kind for that identity), and last claims the nonce.
 *
 * `claimNonce` is called exactly once, and only when every other check,
 * the signature included, has passed, so a rejected request never consumes a
 * nonce. It is awaited, so it may return a value or a promise. It MUST check
 * and record (keyId, nonce) in one atomic step (e.g. an insert on a unique
 * key) and give 'claimed' if the pair was new or 'seen' if it was already
 * there. A throw, a rejection or any other value is `nonce-store-unavailable`.
 * `expiresAt` is the Unix second after which the pair may be forgotten
 * (timestamp + window + skew): a replay after it is `expired`. The detailed
 * deny reasons are for logs; see docs/intelligence/authority.md for what the
 * HTTP layer returns.
 *
 * On allow the caller must still validate the body against the schema of
 * `kind` (#583) before acting on the batch.
 *
 * @param {object} args
 * @param {{ method: string, path: string, headers: Record<string,string>, body: string | Uint8Array }} args.request
 * @param {number} args.now Unix seconds; an input, never read from a clock here.
 * @param {(keyId: string, nonce: string, expiresAt: number) => 'claimed' | 'seen' | Promise<'claimed' | 'seen'>} args.claimNonce Atomic check-and-record of (keyId, nonce).
 * @param {object} [args.matrix] Defaults to the committed matrix.
 * @param {object[]} args.publicKeys Registry: schemas/intelligence/ingestion-public-keys.schema.json.
 * @returns {Promise<{ allow: boolean, reason: string, status: number, identity?: string, keyId?: string, kind?: string, nonceExpiresAt?: number }>}
 */
export async function verifyIngestionRequest(args = {}) {
  try {
    return await verifyIngestion(args ?? {});
  } catch {
    return { allow: false, reason: 'invalid-configuration', status: 500 };
  }
}

async function verifyIngestion({ request, now, claimNonce, matrix = committedMatrix(), publicKeys }) {
  let ok = false;
  try {
    ok = matrixOk(matrix);
  } catch {
    ok = false;
  }
  if (!ok) return { allow: false, reason: 'invalid-configuration', status: 500 };
  const ing = matrix.ingestion;
  const deny = (reason) => ingestionDeny(reason, matrix);

  let keys;
  try {
    if (!Number.isSafeInteger(now) || now < 0 || typeof claimNonce !== 'function' || !validate(PUBLIC_KEYS_SCHEMA, publicKeys).valid) return deny('invalid-configuration');
    if (new Set(publicKeys.map((k) => k.keyId)).size !== publicKeys.length) return deny('invalid-configuration');
    keys = new Map(publicKeys.map((k) => [k.keyId, { ...k, key: createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: k.publicKey }, format: 'jwk' }) }]));
    for (const k of keys.values()) if (encodePublicKey(k.key) !== k.publicKey) return deny('invalid-configuration');
    // One key pair per key id: a public key listed twice (under any key ids or identities, active or revoked) would let one private key act as two identities.
    if (new Set(publicKeys.map((k) => k.publicKey)).size !== publicKeys.length) return deny('invalid-configuration');
    const active = publicKeys.filter((k) => k.status === 'active').map((k) => k.identity);
    if (active.some((id) => active.filter((x) => x === id).length > ing.authentication.keyManagement.maxActiveKeysPerIdentity)) return deny('invalid-configuration');
  } catch {
    return deny('invalid-configuration');
  }

  if (!isPlainObject(request) || typeof request.method !== 'string' || typeof request.path !== 'string' || !isPlainObject(request.headers)) return deny('malformed-request');
  const { method, path, headers, body } = request;
  if (typeof body !== 'string' && !(body instanceof Uint8Array)) return deny('malformed-request');
  if (Object.entries(headers).some(([k, val]) => k !== k.toLowerCase() || typeof val !== 'string')) return deny('malformed-request');
  if (method !== ing.endpoint.method) return deny('method-not-allowed');
  const kind = path.startsWith(ing.endpoint.pathPrefix) ? path.slice(ing.endpoint.pathPrefix.length) : null;
  if (kind === null || !ing.kinds.includes(kind)) return deny('unknown-path');
  const bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  if (bytes.length > ing.maxBodyBytes) return deny('body-too-large');

  const h = ing.authentication.headers;
  const keyId = headers[h.keyId];
  const timestamp = headers[h.timestamp];
  const nonce = headers[h.nonce];
  const contentSha256 = headers[h.contentSha256];
  const signature = headers[h.signature];
  const auth = ing.authentication;
  if (typeof keyId !== 'string' || !new RegExp(auth.keyIdPattern, 'u').test(keyId)) return deny('malformed-request');
  if (typeof timestamp !== 'string' || !new RegExp(auth.timestampPattern, 'u').test(timestamp)) return deny('malformed-request');
  if (typeof nonce !== 'string' || !new RegExp(auth.noncePattern, 'u').test(nonce)) return deny('malformed-request');
  if (typeof contentSha256 !== 'string' || !/^[0-9a-f]{64}$/u.test(contentSha256)) return deny('malformed-request');
  if (typeof signature !== 'string' || !/^[A-Za-z0-9_-]{86}$/u.test(signature)) return deny('malformed-request');
  const sigBytes = Buffer.from(signature, 'base64url');
  if (sigBytes.length !== 64 || sigBytes.toString('base64url') !== signature) return deny('malformed-request');

  const entry = keys.get(keyId);
  if (!entry) return deny('unknown-key');
  if (entry.status !== 'active') return deny('revoked-key');
  const writer = ing.writers.find((w) => w.identity === entry.identity);
  if (!writer) return deny('identity-not-ingestion-writer');

  const ts = Number(timestamp);
  if (ts < now - ing.replay.windowSeconds) return deny('expired');
  if (ts > now + ing.replay.maxFutureSkewSeconds) return deny('future-dated');

  const bodySha256 = sha256Hex(bytes);
  if (bodySha256 !== contentSha256) return deny('body-digest-mismatch');
  const canonical = canonicalIngestionString({ method, path, bodySha256, timestamp, nonce, keyId });
  let valid = false;
  try {
    valid = edVerify(null, Buffer.from(canonical, 'utf8'), entry.key, sigBytes);
  } catch {
    valid = false;
  }
  if (!valid) return deny('bad-signature');

  if (!writer.kinds.includes(kind) || writer.neverKinds.includes(kind)) return deny('wrong-scope');

  // Last step: claim the nonce. Nothing above consumes it.
  const expiresAt = ts + ing.replay.windowSeconds + ing.replay.maxFutureSkewSeconds;
  let claim;
  try {
    claim = await claimNonce(keyId, nonce, expiresAt);
  } catch {
    return deny('nonce-store-unavailable');
  }
  if (claim === 'seen') return deny('replayed-nonce');
  if (claim !== 'claimed') return deny('nonce-store-unavailable');
  return { allow: true, reason: 'accepted', status: ingestionResponse('accepted', matrix).status, identity: entry.identity, keyId, kind, nonceExpiresAt: expiresAt };
}
