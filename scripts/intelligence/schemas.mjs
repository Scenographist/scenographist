// Closed record schemas and their semantic checks (SCENO-INT-03, #583).
//
// The shared interfaces of the intelligence records. Eight kinds, one schema
// file each at schemas/intelligence/<kind>.v1.schema.json:
//
//   test-events      structured Vitest events of one suite (#584)
//   browser-receipt  one Playwright shard's safe summary (#585)
//   manifest         the members of one CI artifact and their digests (#586)
//   domain-receipt   one measured domain check with units (#589-#594)
//   repair           a failure linked to a verified or rejected fix (#605)
//   admission        the reviewer's decision on one record (#615)
//   generation       one approved, signed set of admitted knowledge (#604)
//   kill-switch      the reviewer's signed, engage-only kill switch request (#599, #615)
//
// validate(kind, document, options) runs the closed JSON Schema (through
// json-schema.mjs, which refuses any keyword it does not implement and any
// open object) and then the rules a schema cannot say: ids that must equal a
// digest, duplicates, order, unit per quantity kind, counts, state machines,
// revision and epoch chains, calendar-valid UTC times. It returns a list of
// named errors; an empty list means valid. The error codes are ERROR_CODES.
//
// Semantic checks run only on a document that passed the schema: a document
// with a structural error gets its structural errors only.
//
// validate takes a parsed value and never parses text; callers parse with
// parseJsonl of #587 (bounded-input.mjs). A redaction marker
// `[REDACTED:<kind>]` is allowed in FREE_TEXT_FIELDS only; anywhere else it
// is REDACTED_STRUCTURED_FIELD and the record is quarantined.
//
// docs/intelligence/schemas.md documents every field, error and rule.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkSchema, isDenseArray, isPlainObject, validate as validateSchema } from './json-schema.mjs';

/** The record kinds, in the order of docs/intelligence/schemas.md. Same list as the ingestion kinds of the authority matrix. */
export const KINDS = Object.freeze(['test-events', 'browser-receipt', 'manifest', 'domain-receipt', 'repair', 'admission', 'generation', 'kill-switch']);

/** Control kinds: requests that change a control, not records about a revision. They carry no repository or testedSha. */
export const CONTROL_KINDS = Object.freeze(['kill-switch']);

/** The `schema` discriminator of each kind's first version. */
export const SCHEMA_NAMES = Object.freeze(Object.fromEntries(KINDS.map((k) => [k, `sceno.intelligence.${k}/v1`])));

/** The `$id` of each kind's schema file. */
export const SCHEMA_IDS = Object.freeze(Object.fromEntries(KINDS.map((k) => [k, `https://scenographist.invalid/intelligence/${k}-v1`])));

/** Repository-relative path of each kind's schema file. */
export const SCHEMA_PATHS = Object.freeze(Object.fromEntries(KINDS.map((k) => [k, `schemas/intelligence/${k}.v1.schema.json`])));

/**
 * Later versions that validate() reads beside v1: discriminator to schema file. A record is judged by the version it
 * names, so a v1 record keeps its meaning and digest. domain-receipt/v2 adds the domains render and simulation (#619).
 */
export const LATER_VERSIONS = Object.freeze({
  'domain-receipt': Object.freeze({ 'sceno.intelligence.domain-receipt/v2': 'schemas/intelligence/domain-receipt.v2.schema.json' }),
});

/** Repository-relative schema file of one version of a kind, or null when validate() does not read that version. */
export function schemaPath(kind, name = SCHEMA_NAMES[kind]) {
  if (name === SCHEMA_NAMES[kind]) return SCHEMA_PATHS[kind];
  const later = Object.hasOwn(LATER_VERSIONS, kind) ? LATER_VERSIONS[kind] : {};
  return typeof name === 'string' && Object.hasOwn(later, name) ? later[name] : null;
}

/**
 * Every error code validate() can return, with what it means. Stable: a code
 * is never renamed or reused for another meaning; new codes may be added.
 */
export const ERROR_CODES = Object.freeze({
  UNKNOWN_KIND: 'The kind is not one of KINDS.',
  UNKNOWN_SCHEMA_VERSION: 'The document\'s "schema" is not the discriminator of a known version of this kind.',
  UNKNOWN_FIELD: 'An object has a property its schema does not declare.',
  MISSING_FIELD: 'A required property is absent.',
  WRONG_TYPE: 'A value has the wrong JSON type, or is not a JSON value.',
  INVALID_VALUE: 'A value breaks a const, enum, pattern, length, range or size rule of the schema.',
  NON_FINITE_NUMBER: 'A number is NaN or infinite (JSON text such as 1e999 parses to Infinity).',
  MALFORMED_STRING: 'A string or property name is not well-formed Unicode (it holds a lone UTF-16 surrogate), so it has no UTF-8 form, no canonical JSON and no digest.',
  REDACTED_STRUCTURED_FIELD: 'A structured field (id, digest, revision, path, name, run, repository, enum, time; any field not in FREE_TEXT_FIELDS) holds "[REDACTED:". A redacted value cannot be matched or joined, so the record is quarantined.',
  MALFORMED_REDACTION: 'A free-text field holds "[REDACTED:" that is not a whole marker [REDACTED:<kind>] with kind [a-z0-9-]{1,32}.',
  TIME_NOT_UTC: 'A time has an offset or a lowercase z; times are RFC 3339 in UTC with an upper-case Z.',
  INVALID_TIME: 'A time is not a real calendar time in the allowed form (YYYY-MM-DDTHH:MM:SS[.fff]Z, no leap second).',
  TIME_ORDER: 'Times that must not go backwards do.',
  DUPLICATE_ID: 'An id, path, name or commit that must be unique appears twice.',
  CONFLICTING_ID: 'One id appears with two contradicting meanings (both passed and failed, or one receipt as both failure and regression evidence).',
  ID_DIGEST_MISMATCH: 'An id whose embedded digest is defined by other fields does not match them.',
  UNSORTED: 'A list that must be sorted is not.',
  DANGLING_REFERENCE: 'A reference names nothing in the document (an event of a file that is not listed).',
  OCCURRENCE_GAP: 'The occurrences of one title path in one file are not exactly 1..n.',
  COUNT_MISMATCH: 'A count does not equal the tally of what the document lists.',
  CHECK_MISMATCH: 'check.ok is not exactly "no problems".',
  OUTCOME_MISMATCH: 'An outcome or status contradicts the values it summarises.',
  NOT_PLANNED: 'A completed browser test id is not in planned.',
  SLOT_OUT_OF_RANGE: 'A shard slot is larger than its total.',
  CASE_COLLISION: 'Two manifest member paths differ only in letter case, or a root member is manifest.json in another case.',
  SIZE_LIMIT: 'The manifest members add up to more than 2 GiB.',
  DIGEST_MISMATCH: 'A digest does not equal the digest of the document it names (expected manifest digest, predecessor generation).',
  UNIT_NOT_ALLOWED: 'The unit is not one of the units of the measurement\'s quantity kind.',
  NEGATIVE_TOLERANCE: 'A tolerance is below zero.',
  REVISION_CONFLICT: 'Revisions contradict each other (fix equal to the failing revision, last fix commit not testedSha).',
  SELF_APPROVAL: 'The reviewer, the actor of a decision, or the signing key, is the producer.',
  ACTOR_MISMATCH: 'An actor or key is not the one the record binds (review requested by someone other than the producer, a signature key that is not the reviewer\'s).',
  ROLE_NOT_PERMITTED: 'An actor\'s role may not do what the record says it did.',
  INVALID_TRANSITION: 'A state transition is not allowed by the admission state machine.',
  STATE_MISMATCH: 'A field that depends on the state (reviewer, revocation, signature, last transition) contradicts it.',
  RIGHTS_CONFLICT: 'A right is granted by a record that cannot grant rights (pending or rejected admission).',
  PREDECESSOR_MISMATCH: 'A generation\'s predecessor is missing, extra, or does not match generation number - 1.',
  EPOCH_REGRESSION: 'A generation\'s revocation epoch is lower than its predecessor\'s.',
});

/** Units allowed per quantity kind of a domain-receipt measurement. Closed: a new unit or kind is a new schema version. */
export const UNITS = Object.freeze({
  length: ['m', 'cm', 'mm', 'um', 'in', 'ft'],
  area: ['m2', 'cm2', 'mm2'],
  volume: ['m3', 'cm3', 'mm3', 'L', 'mL'],
  angle: ['rad', 'deg'],
  mass: ['kg', 'g'],
  time: ['s', 'ms', 'us', 'ns'],
  frequency: ['Hz', 'kHz'],
  'sample-offset': ['samples'],
  level: ['dB'],
  ratio: ['ratio', 'percent'],
  count: ['count'],
  'data-size': ['B', 'KiB', 'MiB'],
  'luminous-flux': ['lm'],
  illuminance: ['lx'],
  'luminous-intensity': ['cd'],
  'color-difference': ['deltaE2000'],
  'image-distance': ['px'],
  'frame-rate': ['fps'],
  power: ['W'],
});
for (const list of Object.values(UNITS)) Object.freeze(list);

/** Admission states and the transitions allowed between them; null is "no record yet". */
export const ADMISSION_TRANSITIONS = Object.freeze({
  null: Object.freeze(['pending-review']),
  'pending-review': Object.freeze(['approved', 'rejected']),
  approved: Object.freeze(['revoked']),
  rejected: Object.freeze([]),
  revoked: Object.freeze([]),
});

/**
 * The redaction marker of #587 (bounded-input.mjs): `[REDACTED:<kind>]`, kind
 * [a-z0-9-]{1,32}. Redaction counts live in #587's sidecar, never in a record.
 */
export const REDACTION_MARKER = /\[REDACTED:[a-z0-9-]{1,32}\]/;
const REDACTION_START = '[REDACTED:';
/** A "[REDACTED:" that does not start a whole marker. */
const NOT_A_WHOLE_MARKER = /\[REDACTED:(?![a-z0-9-]{1,32}\])/;

/**
 * The free-text fields of each kind: JSON pointers into the document, `*`
 * standing for any array index. Only these may hold a redaction marker. Every
 * other string is structured, and "[REDACTED:" in it is
 * REDACTED_STRUCTURED_FIELD. The test derives this list from the schemas
 * (the strings whose pattern admits a marker) and compares.
 */
export const FREE_TEXT_FIELDS = Object.freeze({
  'test-events': Object.freeze(['/events/*/titlePath/*']),
  'browser-receipt': Object.freeze([]),
  manifest: Object.freeze([]),
  'domain-receipt': Object.freeze([]),
  repair: Object.freeze([]),
  admission: Object.freeze([]),
  generation: Object.freeze([]),
  'kill-switch': Object.freeze([]),
});

/** The manifest member byte limit (2 GiB), from the agreed manifest/v1 interface. */
export const MANIFEST_MAX_BYTES = 2 * 1024 ** 3;

const UTC_TIME = '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\\.[0-9]{1,3})?Z$';
const RFC3339_ANY = /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:[Zz]|[+-]\d{2}:\d{2})$/;
const SAFE_NAME = /^[A-Za-z0-9_$-]{1,64}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const PRE_WALK_DEPTH = 32;

const root = fileURLToPath(new URL('../../', import.meta.url));
const schemaCache = new Map();

/** The parsed, checked schema of a kind (cached), v1 unless another known version is named. Throws a SchemaError if the file is not a closed schema json-schema.mjs can enforce. */
export function loadSchema(kind, name = SCHEMA_NAMES[kind]) {
  if (!KINDS.includes(kind)) throw new TypeError(`unknown kind ${JSON.stringify(kind)}`);
  const path = schemaPath(kind, name);
  if (path === null) throw new TypeError(`unknown version of ${kind}`);
  if (!schemaCache.has(path)) {
    const schema = JSON.parse(readFileSync(root + path, 'utf8'));
    checkSchema(schema);
    schemaCache.set(path, schema);
  }
  return schemaCache.get(path);
}

// One definition of a plain object (no Proxy, no getter), shared with the validator.
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
/** Code point order (Python's str order), not UTF-16 code unit order. */
const cmpCodePoints = (a, b) => {
  const x = [...a];
  const y = [...b];
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) return x[i].codePointAt(0) - y[i].codePointAt(0);
  return x.length - y.length;
};

/**
 * Canonical JSON: object keys sorted by code point at every depth, no
 * whitespace, strings escaped as JSON.stringify does. For documents whose
 * numbers are integers (every manifest) this is byte-identical to Python's
 * json.dumps(v, sort_keys=True, separators=(',', ':'), ensure_ascii=False).
 * Throws on a value that is not JSON (NaN, Infinity, undefined, a lone
 * surrogate, a hole in a sparse array, a non-plain object), so a digest is
 * never taken of one.
 */
export function canonicalJson(value) {
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('canonicalJson: non-finite number');
    return JSON.stringify(value);
  }
  if (typeof value === 'string') {
    if (!value.isWellFormed()) throw new TypeError('canonicalJson: lone surrogate in a string');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    // map skips holes and join prints them as nothing, so [ , 1] would digest like [1], and other
    // properties would be dropped: refuse both, before anything scales with `length`.
    if (!isDenseArray(value)) throw new TypeError('canonicalJson: hole in a sparse array, an array with other properties, or an array that is not a plain Array');
    const items = [];
    for (let i = 0; i < value.length; i++) items.push(canonicalJson(value[i]));
    return `[${items.join(',')}]`;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort(cmpCodePoints);
    return `{${keys.map((k) => `${canonicalJson(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  throw new TypeError(`canonicalJson: not a JSON value (${typeof value})`);
}

const sha256Hex = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

/** SHA-256 (64 lowercase hex) over canonicalJson(value): the identity of any record. */
export const recordDigest = (value) => sha256Hex(canonicalJson(value));

/** The manifest digest. Not stored in the manifest; the verifier takes the expected value from trusted metadata (#586). */
export const manifestDigest = (manifest) => recordDigest(manifest);

/** The digest an admission or generation signature covers: recordDigest of the document without its `signature` property. */
export function unsignedDigest(document) {
  if (!isPlainObject(document)) throw new TypeError('unsignedDigest: not an object');
  const { signature: _ignored, ...rest } = document;
  return recordDigest(rest);
}

/** Throws on a part that is not a well-formed string: UTF-8 encoding would turn every lone surrogate into U+FFFD, so distinct inputs would share an id. */
function digestId(prefix, parts) {
  for (const part of parts) if (typeof part !== 'string' || !part.isWellFormed()) throw new TypeError(`${prefix}id: every part is a well-formed string`);
  return `${prefix}${sha256Hex(parts.join('\0')).slice(0, 32)}`;
}

/**
 * Stable assertion id of a test event: "a_" + the first 32 hex of SHA-256 over
 * suite, file and title path joined by NUL, plus "#n" as a last part only when
 * the occurrence n is above 1. Same as assertionId() of test-events.mjs (#584).
 */
export const assertionId = (suite, file, titlePath, occurrence = 1) => digestId('a_', [suite, file, ...titlePath, ...(occurrence > 1 ? [`#${occurrence}`] : [])]);

/** Repair id: "r_" + 32 hex over "repair", fingerprint, beforeSha, testedSha and patchSha256. */
export const repairId = ({ fingerprint, beforeSha, testedSha, patchSha256 }) => digestId('r_', ['repair', fingerprint, beforeSha, testedSha, patchSha256]);

/** Admission id: "adm_" + 32 hex over "admission", repository, testedSha, subject kind and digest, producer role and principal. Fixed for the life of the decision. */
export const admissionId = ({ repository, testedSha, subject, producer }) => digestId('adm_', ['admission', repository, testedSha, subject.kind, subject.digest, producer.role, producer.principal]);

/** The kind a document claims by its `schema` value (any known version), or null. */
export function kindOf(document) {
  const m = /^sceno\.intelligence\.([a-z-]+)\/v[0-9]+$/.exec(isPlainObject(document) && typeof document.schema === 'string' ? document.schema : '');
  return m && KINDS.includes(m[1]) ? m[1] : null;
}

// ---------------------------------------------------------------------------
// Structural phase.

/**
 * [key, value] pairs of an array or plain object. A sparse array, or one with
 * properties other than its indexes, yields nothing: the schema phase reports it
 * once as WRONG_TYPE, and nothing here scales with its `length`.
 */
const children = (value) => {
  if (!Array.isArray(value)) return Object.entries(value);
  if (!isDenseArray(value)) return [];
  const out = [];
  for (let i = 0; i < value.length; i++) out.push([String(i), value[i]]);
  return out;
};

function nonFinitePaths(value, path, depth, out) {
  if (typeof value === 'number' && !Number.isFinite(value)) out.push(path);
  else if (depth < PRE_WALK_DEPTH && (Array.isArray(value) || isPlainObject(value))) for (const [k, v] of children(value)) nonFinitePaths(v, `${path}/${k}`, depth + 1, out);
  return out;
}

/**
 * Paths of strings and property names that are not well-formed Unicode. A
 * bad property name is reported at its object's path, and the walk does not
 * enter its value, so no reported path holds a lone surrogate itself.
 */
function malformedStringPaths(value, path, depth, out) {
  if (typeof value === 'string') {
    if (!value.isWellFormed()) out.push(path);
  } else if (depth < PRE_WALK_DEPTH && (Array.isArray(value) || isPlainObject(value))) {
    for (const [k, v] of children(value)) {
      if (k.isWellFormed()) malformedStringPaths(v, `${path}/${k}`, depth + 1, out);
      else out.push(path);
    }
  }
  return out;
}

/**
 * Strings holding "[REDACTED:". `structured` gets the paths outside the free
 * text fields; `malformed` the free-text paths where some "[REDACTED:" is
 * not the start of a whole marker. The walk follows segments, not joined
 * pointers, so a property name with a "/" cannot pose as a free-text path;
 * `*` matches array indexes only.
 */
function redactionPaths(kind, value) {
  const free = FREE_TEXT_FIELDS[kind].map((p) => p.split('/').slice(1));
  const out = { structured: [], malformed: [] };
  const isFree = (segs) => free.some((f) => f.length === segs.length && f.every((part, i) => (part === '*' ? segs[i].index : !segs[i].index && part === segs[i].name)));
  const walk = (v, segs, path) => {
    if (typeof v === 'string') {
      if (!v.includes(REDACTION_START)) return;
      if (!isFree(segs)) return out.structured.push(path);
      // Each occurrence is checked where it stands in the original string. Deleting
      // whole markers first would splice "[REDAC" + "TED:y]" into a false one.
      if (NOT_A_WHOLE_MARKER.test(v)) out.malformed.push(path);
    } else if (segs.length < PRE_WALK_DEPTH && Array.isArray(v)) for (const [i, x] of children(v)) walk(x, [...segs, { name: i, index: true }], `${path}/${i}`);
    else if (segs.length < PRE_WALK_DEPTH && isPlainObject(v)) for (const [k, x] of Object.entries(v)) if (k.isWellFormed()) walk(x, [...segs, { name: k, index: false }], `${path}/${k}`);
  };
  walk(value, [], '');
  return out;
}

/** Calendar check of a value that matched the UTC pattern. */
function realUtcTime(text) {
  const [y, mo, d, h, mi, s] = text.match(/\d+/g).slice(0, 6).map(Number);
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return mo >= 1 && mo <= 12 && d >= 1 && d <= days[mo - 1] && h <= 23 && mi <= 59 && s <= 59;
}

function structuralCode(error, document) {
  switch (error.keyword) {
    case 'additionalProperties':
      return 'UNKNOWN_FIELD';
    case 'required':
      return 'MISSING_FIELD';
    case 'type':
      return 'WRONG_TYPE';
    case 'pattern':
      if (error.message === `must match ${UTC_TIME}`) {
        const value = valueAt(document, error.path);
        return typeof value === 'string' && RFC3339_ANY.test(value) && !/\.\d{4,}/.test(value) ? 'TIME_NOT_UTC' : 'INVALID_TIME';
      }
      return 'INVALID_VALUE';
    default:
      return 'INVALID_VALUE';
  }
}

function valueAt(document, pointer) {
  let v = document;
  for (const part of pointer.split('/').slice(1)) v = v?.[part];
  return v;
}

const FIXED_MESSAGES = { const: 'is not the required value', enum: 'is not one of the allowed values', pattern: 'does not match the required pattern' };

function structuralMessage(error) {
  if (FIXED_MESSAGES[error.keyword]) return FIXED_MESSAGES[error.keyword];
  if (error.keyword !== 'additionalProperties') return error.message;
  const name = /undeclared property "(.*)"$/.exec(error.message)?.[1] ?? '';
  return SAFE_NAME.test(name) ? `undeclared property ${name}` : 'undeclared property (name not shown)';
}

// ---------------------------------------------------------------------------
// Semantic phase. Each check gets a structurally valid document.

/** Sorted-and-unique check of a list of keys; code DUPLICATE_ID for equal neighbours, UNSORTED otherwise. */
function sortedUnique(list, path, add, key = (x) => x) {
  for (let i = 1; i < list.length; i++) {
    const c = cmp(key(list[i - 1]), key(list[i]));
    if (c === 0) add('DUPLICATE_ID', `${path}/${i}`, 'repeats the previous entry');
    else if (c > 0) add('UNSORTED', `${path}/${i}`, 'is out of order');
  }
}

function checkTimes(doc, paths, add) {
  for (const path of paths) {
    const value = valueAt(doc, path);
    if (typeof value === 'string' && !realUtcTime(value)) add('INVALID_TIME', path, 'is not a real calendar time');
  }
}

function checkTestEvents(doc, add) {
  sortedUnique(doc.files, '/files', add, (f) => f.file);
  const outcomeOf = new Map(doc.files.map((f) => [f.file, f.outcome]));
  for (let i = 1; i < doc.events.length; i++) {
    const [a, b] = [doc.events[i - 1], doc.events[i]];
    if ((cmp(a.file, b.file) || cmp(a.id, b.id)) > 0) add('UNSORTED', `/events/${i}`, 'events are sorted by file, then id');
  }
  const ids = new Set();
  const occurrences = new Map();
  const tally = { passed: 0, skipped: 0, todo: 0, 'assertion-failure': 0, 'setup-blocked': 0 };
  doc.events.forEach((e, i) => {
    const p = `/events/${i}`;
    if (ids.has(e.id)) add('DUPLICATE_ID', `${p}/id`, 'two events have one id');
    ids.add(e.id);
    if (e.id !== assertionId(doc.suite, e.file, e.titlePath, e.occurrence)) add('ID_DIGEST_MISMATCH', `${p}/id`, 'is not the digest of suite, file, title path and occurrence');
    tally[e.outcome]++;
    const key = JSON.stringify([e.file, e.titlePath]);
    occurrences.set(key, [...(occurrences.get(key) ?? []), [e.occurrence, p]]);
    if (e.durationMs !== null && e.outcome !== 'passed' && e.outcome !== 'assertion-failure') add('OUTCOME_MISMATCH', `${p}/durationMs`, `a ${e.outcome} event has no duration`);
    const fileOutcome = outcomeOf.get(e.file);
    if (fileOutcome === undefined) return add('DANGLING_REFERENCE', `${p}/file`, 'names a file that is not in files');
    if (e.outcome === 'setup-blocked' && fileOutcome !== 'setup-failure') add('OUTCOME_MISMATCH', `${p}/outcome`, 'setup-blocked only in a setup-failure file');
    if (e.outcome === 'skipped' && fileOutcome === 'setup-failure') add('OUTCOME_MISMATCH', `${p}/outcome`, 'a test of a setup-failure file is setup-blocked, not skipped');
    if (e.outcome === 'assertion-failure' && fileOutcome !== 'failed' && fileOutcome !== 'setup-failure') add('OUTCOME_MISMATCH', `${p}/outcome`, 'assertion-failure only in a failed or setup-failure file');
  });
  for (const list of occurrences.values()) {
    const sorted = list.map(([n]) => n).sort((x, y) => x - y);
    if (sorted.some((n, i) => n !== i + 1)) add('OCCURRENCE_GAP', list[0][1], 'occurrences of this title path are not 1..n');
  }
  const c = doc.counts;
  const expect = {
    files: doc.files.length,
    assertions: doc.events.length,
    passed: tally.passed,
    skipped: tally.skipped,
    todo: tally.todo,
    assertionFailures: tally['assertion-failure'],
    setupBlocked: tally['setup-blocked'],
    setupFailures: doc.files.filter((f) => f.outcome === 'setup-failure').length,
  };
  for (const [k, v] of Object.entries(expect)) if (c[k] !== v) add('COUNT_MISMATCH', `/counts/${k}`, `is ${c[k]}, the document lists ${v}`);
  if (doc.check.ok !== (doc.check.problems.length === 0)) add('CHECK_MISMATCH', '/check/ok', 'must be true exactly when there are no problems');
}

const BROWSER_TALLY = ['passed', 'failed', 'timedOut', 'skipped', 'interrupted', 'unknown', 'notRun', 'expectedFailed'];

function checkBrowserReceipt(doc, add) {
  if (doc.shard && doc.shard.slot > doc.shard.total) add('SLOT_OUT_OF_RANGE', '/shard/slot', 'is larger than total');
  sortedUnique(doc.planned, '/planned', add);
  sortedUnique(doc.completed, '/completed', add);
  const planned = new Set(doc.planned);
  doc.completed.forEach((id, i) => planned.has(id) || add('NOT_PLANNED', `/completed/${i}`, 'was completed but not planned'));
  const unavailable = doc.outcome === 'unavailable';
  if (unavailable !== (doc.counts === null)) add('OUTCOME_MISMATCH', '/counts', 'counts are null exactly when the outcome is unavailable');
  if (unavailable !== (doc.flaky === null)) add('OUTCOME_MISMATCH', '/flaky', 'flaky is null exactly when the outcome is unavailable');
  const c = doc.counts;
  if (c) {
    const sum = BROWSER_TALLY.reduce((n, k) => n + c[k], 0);
    if (sum !== c.tests) add('COUNT_MISMATCH', '/counts/tests', `is ${c.tests}, the per-outcome counts add up to ${sum}`);
    if (c.retries > c.results) add('COUNT_MISMATCH', '/counts/retries', 'is more than results');
    if (doc.outcome === 'passed' && (c.tests === 0 || c.failed + c.timedOut + c.unknown + c.interrupted + c.notRun > 0)) add('OUTCOME_MISMATCH', '/outcome', 'passed with no tests, or with failed, timed out, unknown, interrupted or not-run tests');
    if (doc.outcome === 'empty' && c.tests !== 0) add('OUTCOME_MISMATCH', '/outcome', 'empty with tests');
    if (doc.outcome !== 'failed' && c.failed + c.timedOut + c.unknown > 0) add('OUTCOME_MISMATCH', '/outcome', 'failed, timed out or unknown tests make the outcome failed');
  }
  if (doc.check.ok !== (doc.check.problems.length === 0)) add('CHECK_MISMATCH', '/check/ok', 'must be true exactly when there are no problems');
  if (doc.check.ok && (doc.outcome !== 'passed' || doc.shard === null || doc.completed.length !== doc.planned.length))
    add('OUTCOME_MISMATCH', '/check/ok', 'a verified receipt has outcome passed, a shard, and completed equal to planned');
}

function checkManifest(doc, add, options) {
  sortedUnique(doc.members, '/members', add, (m) => m.path);
  const seen = new Map([['manifest.json', 'manifest.json']]);
  doc.members.forEach((m, i) => {
    const lower = m.path.toLowerCase();
    if (seen.has(lower) && seen.get(lower) !== m.path) add('CASE_COLLISION', `/members/${i}/path`, 'differs from another member only in case');
    seen.set(lower, m.path);
  });
  const total = doc.members.reduce((n, m) => n + m.size, 0);
  if (total > MANIFEST_MAX_BYTES) add('SIZE_LIMIT', '/members', `members add up to ${total} bytes, more than 2 GiB`);
  if (options.expectedDigest !== undefined && manifestDigest(doc) !== options.expectedDigest) add('DIGEST_MISMATCH', '', 'the manifest digest is not the expected digest from trusted metadata');
}

function checkDomainReceipt(doc, add) {
  checkTimes(doc, ['/measuredAt'], add);
  sortedUnique(doc.inputs, '/inputs', add, (x) => x.path);
  sortedUnique(doc.measurements, '/measurements', add, (x) => x.name);
  const outcomes = new Set();
  doc.measurements.forEach((m, i) => {
    const p = `/measurements/${i}`;
    if (!UNITS[m.quantity].includes(m.unit)) add('UNIT_NOT_ALLOWED', `${p}/unit`, `${m.unit} is not a unit of ${m.quantity}`);
    if (m.tolerance !== null && m.tolerance < 0) add('NEGATIVE_TOLERANCE', `${p}/tolerance`, 'is below zero');
    outcomes.add(m.outcome);
    const measured = m.expected !== null && m.actual !== null && m.tolerance !== null;
    if (m.outcome === 'unmeasured' && m.actual !== null) add('OUTCOME_MISMATCH', `${p}/outcome`, 'unmeasured with an actual value');
    // A negative tolerance is its own error; the arithmetic is not judged on it.
    if (m.outcome !== 'unmeasured' && !(m.tolerance < 0)) {
      if (!measured) add('OUTCOME_MISMATCH', `${p}/outcome`, `${m.outcome} needs expected, actual and a tolerance`);
      else if ((Math.abs(m.actual - m.expected) <= m.tolerance) !== (m.outcome === 'pass')) add('OUTCOME_MISMATCH', `${p}/outcome`, `|actual - expected| against tolerance says ${m.outcome === 'pass' ? 'fail' : 'pass'}`);
    }
  });
  const want = outcomes.has('fail') ? ['failed'] : outcomes.has('unmeasured') ? (outcomes.size === 1 ? ['unavailable', 'incomplete'] : ['incomplete']) : ['passed'];
  if (!want.includes(doc.outcome)) add('OUTCOME_MISMATCH', '/outcome', `the measurements make it ${want.join(' or ')}`);
}

function checkRepair(doc, add) {
  checkTimes(doc, ['/recordedAt'], add);
  if (doc.id !== repairId({ fingerprint: doc.failure.fingerprint, beforeSha: doc.failure.beforeSha, testedSha: doc.testedSha, patchSha256: doc.fix.patchSha256 }))
    add('ID_DIGEST_MISMATCH', '/id', 'is not the digest of fingerprint, beforeSha, testedSha and patchSha256');
  if (doc.failure.beforeSha === doc.testedSha) add('REVISION_CONFLICT', '/failure/beforeSha', 'the fix revision equals the failing revision');
  const commits = doc.fix.commits;
  if (commits.at(-1) !== doc.testedSha) add('REVISION_CONFLICT', `/fix/commits/${commits.length - 1}`, 'the last fix commit is not testedSha');
  if (commits.includes(doc.failure.beforeSha)) add('REVISION_CONFLICT', '/fix/commits', 'the failing revision is listed as a fix commit');
  const seenCommits = new Set();
  commits.forEach((c, i) => (seenCommits.has(c) ? add('DUPLICATE_ID', `/fix/commits/${i}`, 'commit listed twice') : seenCommits.add(c)));
  for (const p of ['/failure/assertions', '/failure/evidence', '/verification/passed', '/verification/failed', '/verification/evidence']) sortedUnique(valueAt(doc, p), p, add);
  const passed = new Set(doc.verification.passed);
  doc.verification.failed.forEach((id, i) => passed.has(id) && add('CONFLICTING_ID', `/verification/failed/${i}`, 'listed as both passed and failed'));
  // The failure evidence is bound to beforeSha and the regression evidence to testedSha, which differ: one receipt cannot be both.
  const failureEvidence = new Set(doc.failure.evidence);
  doc.verification.evidence.forEach((d, i) => failureEvidence.has(d) && add('CONFLICTING_ID', `/verification/evidence/${i}`, 'is also failure evidence; the regression receipt must be independent'));
  if (doc.status === 'verified') {
    if (doc.verification.failed.length) add('OUTCOME_MISMATCH', '/status', 'verified with assertions that still fail');
    if (doc.failure.assertions.some((id) => !passed.has(id))) add('OUTCOME_MISMATCH', '/status', 'verified, but a failing assertion is not shown passing');
    if (!doc.verification.evidence.length) add('OUTCOME_MISMATCH', '/status', 'verified without an independent regression receipt');
  } else if (!doc.verification.failed.length) add('OUTCOME_MISMATCH', '/status', 'rejected without a failing assertion');
}

const sameActor = (a, b) => a !== null && b !== null && a.role === b.role && a.principal === b.principal;

function checkAdmission(doc, add) {
  checkTimes(doc, [...doc.history.map((_, i) => `/history/${i}/at`), ...(doc.revocation ? ['/revocation/at'] : [])], add);
  if (doc.id !== admissionId(doc)) add('ID_DIGEST_MISMATCH', '/id', 'is not the digest of repository, testedSha, subject and producer');
  const producerRoleOk = ['producer', 'collector'].includes(doc.producer.role);
  if (!producerRoleOk) add('ROLE_NOT_PERMITTED', '/producer/role', 'evidence is produced by the producer or the collector');
  const isProducer = (a) => a.role === doc.producer.role || a.principal === doc.producer.principal;
  if (doc.reviewer) {
    if (isProducer(doc.reviewer)) add('SELF_APPROVAL', '/reviewer', 'the reviewer is the producer');
    if (doc.reviewer.role !== 'reviewer') add('ROLE_NOT_PERMITTED', '/reviewer/role', 'only the reviewer decides');
  }
  let previous = null;
  let decision = null;
  let revoke = null;
  doc.history.forEach((t, i) => {
    const p = `/history/${i}`;
    if (t.from !== previous || !ADMISSION_TRANSITIONS[String(t.from)].includes(t.to)) add('INVALID_TRANSITION', p, `${t.from} -> ${t.to} after ${previous}`);
    if (i > 0 && Date.parse(t.at) < Date.parse(doc.history[i - 1].at)) add('TIME_ORDER', `${p}/at`, 'is before the previous transition');
    if (t.to === 'pending-review') {
      if (!['producer', 'collector'].includes(t.by.role)) add('ROLE_NOT_PERMITTED', `${p}/by`, 'a review is requested by the producer or the collector');
      else if (producerRoleOk && !sameActor(t.by, doc.producer)) add('ACTOR_MISMATCH', `${p}/by`, 'the review is requested by the producer of the record');
    }
    if (t.to === 'approved' || t.to === 'rejected') {
      decision = t;
      if (isProducer(t.by)) add('SELF_APPROVAL', `${p}/by`, 'the producer decided on its own record');
      if (t.by.role !== 'reviewer') add('ROLE_NOT_PERMITTED', `${p}/by`, 'only the reviewer decides');
    }
    if (t.to === 'revoked') {
      revoke = t;
      if (!['reviewer', 'owner'].includes(t.by.role)) add('ROLE_NOT_PERMITTED', `${p}/by`, 'only the reviewer or the owner revokes');
    }
    previous = t.to;
  });
  if (previous !== doc.state) add('STATE_MISMATCH', '/state', 'is not the state the history ends in');
  if ((doc.state === 'pending-review') !== (doc.reviewer === null)) add('STATE_MISMATCH', '/reviewer', 'the reviewer is null exactly while pending-review');
  else if (decision && !sameActor(decision.by, doc.reviewer)) add('STATE_MISMATCH', '/reviewer', 'is not the actor of the decision in history');
  if ((doc.state === 'pending-review') !== (doc.signature === null)) add('STATE_MISMATCH', '/signature', 'the signature is null exactly while pending-review');
  else if (doc.signature) {
    // Shape only: the key and the signature are verified by #615. But the key named must be the reviewer's, never the producer's.
    if (doc.signature.keyId === doc.producer.principal) add('SELF_APPROVAL', '/signature/keyId', 'the record is signed with the producer\'s key');
    else if (doc.reviewer && doc.signature.keyId !== doc.reviewer.principal) add('ACTOR_MISMATCH', '/signature/keyId', 'is not the reviewer\'s key');
  }
  if ((doc.state === 'revoked') !== (doc.revocation !== null)) add('STATE_MISMATCH', '/revocation', 'revocation is set exactly when revoked');
  else if (doc.revocation && revoke && (Date.parse(doc.revocation.at) !== Date.parse(revoke.at) || !sameActor(doc.revocation.by, revoke.by))) add('STATE_MISMATCH', '/revocation', 'does not match the revoking transition');
  if (doc.state === 'pending-review' || doc.state === 'rejected')
    for (const [purpose, right] of Object.entries(doc.rights)) if (right === 'granted') add('RIGHTS_CONFLICT', `/rights/${purpose}`, `a ${doc.state} admission grants nothing`);
}

function checkGeneration(doc, add, options) {
  checkTimes(doc, ['/createdAt'], add);
  sortedUnique(doc.admissions, '/admissions', add);
  const pred = doc.predecessor;
  if ((doc.number === 1) !== (pred === null)) add('PREDECESSOR_MISMATCH', '/predecessor', 'is null exactly for generation 1');
  else if (pred && pred.number !== doc.number - 1) add('PREDECESSOR_MISMATCH', '/predecessor/number', 'is not number - 1');
  if (pred && doc.revocationEpoch < pred.revocationEpoch) add('EPOCH_REGRESSION', '/revocationEpoch', 'is lower than the predecessor\'s');
  if (options.predecessor !== undefined) {
    const prev = options.predecessor;
    const invalid = validate('generation', prev);
    if (invalid.length) throw new TypeError(`options.predecessor is not a valid generation (${invalid[0].code})`);
    if (!pred) add('PREDECESSOR_MISMATCH', '/predecessor', 'a predecessor was given but the document names none');
    else {
      if (recordDigest(prev) !== pred.digest) add('DIGEST_MISMATCH', '/predecessor/digest', 'is not the recordDigest of the predecessor');
      if (prev.number !== pred.number || prev.revocationEpoch !== pred.revocationEpoch || prev.repository !== doc.repository) add('PREDECESSOR_MISMATCH', '/predecessor', 'does not match the predecessor document');
      if (Date.parse(doc.createdAt) < Date.parse(prev.createdAt)) add('TIME_ORDER', '/createdAt', 'is before the predecessor\'s');
    }
  }
}

function checkKillSwitch(doc, add) {
  checkTimes(doc, ['/requestedAt'], add);
  if (doc.requester.role !== 'reviewer') add('ROLE_NOT_PERMITTED', '/requester/role', 'only the reviewer sends a kill-switch request');
}

const SEMANTIC = {
  'test-events': checkTestEvents,
  'browser-receipt': checkBrowserReceipt,
  manifest: checkManifest,
  'domain-receipt': checkDomainReceipt,
  repair: checkRepair,
  admission: checkAdmission,
  generation: checkGeneration,
  'kill-switch': checkKillSwitch,
};

/**
 * Validates one record. Returns the errors as [{ code, path, message }],
 * sorted by path then code, without repeats; [] means valid. `code` is a key
 * of ERROR_CODES, `path` a JSON pointer into the document ('' is the
 * document). Messages are fixed text and never quote document strings.
 *
 * options (each optional, each a trusted input of the caller):
 *   expectedDigest  manifest only: the 64-hex digest from trusted metadata.
 *   predecessor     generation only: the predecessor generation document.
 * Throws a TypeError for a bad option, and a SchemaError if a schema file is
 * not a closed schema; never for a bad document.
 *
 * `document` is an already-parsed JSON value. validate never parses text: a
 * string (JSON text or not), Buffer or other non-plain object is WRONG_TYPE.
 * Callers parse with parseJsonl of #587 (bounded-input.mjs), which bounds
 * and redacts the input, and validate what it returns.
 *
 * @param {string} kind One of KINDS.
 * @param {unknown} document The parsed record (never JSON text).
 * @param {{ expectedDigest?: string, predecessor?: object }} [options]
 * @returns {{ code: string, path: string, message: string }[]}
 */
export function validate(kind, document, options = {}) {
  if (!isPlainObject(options)) throw new TypeError('options must be an object');
  for (const key of Object.keys(options)) if (!['expectedDigest', 'predecessor'].includes(key)) throw new TypeError(`unknown option ${key}`);
  if (options.expectedDigest !== undefined && (kind !== 'manifest' || !HEX64.test(options.expectedDigest))) throw new TypeError('expectedDigest is a 64-hex digest, for a manifest only');
  if (options.predecessor !== undefined && kind !== 'generation') throw new TypeError('predecessor is for a generation only');
  if (!KINDS.includes(kind)) return [{ code: 'UNKNOWN_KIND', path: '', message: 'not a record kind' }];
  if (typeof document === 'string') return [{ code: 'WRONG_TYPE', path: '', message: 'a record is a parsed JSON object, not JSON text' }];
  if (!isPlainObject(document)) return [{ code: 'WRONG_TYPE', path: '', message: 'a record is a JSON object' }];
  if (!Object.hasOwn(document, 'schema')) return [{ code: 'MISSING_FIELD', path: '/schema', message: 'is missing required property schema' }];
  if (schemaPath(kind, document.schema) === null) return [{ code: 'UNKNOWN_SCHEMA_VERSION', path: '/schema', message: `is not a known version of ${kind}` }];

  const errors = [];
  const add = (code, path, message) => errors.push({ code, path, message });
  const nonFinite = nonFinitePaths(document, '', 0, []);
  for (const path of nonFinite) add('NON_FINITE_NUMBER', path, 'is NaN or infinite');
  for (const path of malformedStringPaths(document, '', 0, [])) add('MALFORMED_STRING', path, 'holds a string or property name with a lone UTF-16 surrogate');
  const redaction = redactionPaths(kind, document);
  for (const path of redaction.structured) add('REDACTED_STRUCTURED_FIELD', path, 'a structured field holds a redaction marker');
  for (const path of redaction.malformed) add('MALFORMED_REDACTION', path, 'holds "[REDACTED:" that is not a whole marker');
  const skip = new Set(nonFinite);
  // A redacted structured value gets its one named error, not also the pattern or enum it breaks.
  const redacted = new Set(redaction.structured);
  for (const e of validateSchema(loadSchema(kind, document.schema), document).errors)
    if (!(skip.has(e.path) && e.keyword === 'type') && !redacted.has(e.path)) add(structuralCode(e, document), e.path, structuralMessage(e));
  if (!errors.length) SEMANTIC[kind](document, add, options);
  const seen = new Set();
  return errors
    .filter((e) => {
      const key = `${e.path}\n${e.code}`;
      return seen.has(key) ? false : seen.add(key);
    })
    .sort((a, b) => cmp(a.path, b.path) || cmp(a.code, b.code));
}

/**
 * The manifest verifier's entry point (#586, #595): validate(manifest) with a
 * required expectedDigest from trusted metadata. Unlike validate, a missing or
 * malformed digest is a TypeError, so a verifier cannot skip the digest by
 * forgetting the option.
 *
 * @param {unknown} manifest The parsed manifest.
 * @param {string} expectedDigest 64 lowercase hex, from trusted metadata.
 * @returns {{ code: string, path: string, message: string }[]}
 */
export function verifyManifest(manifest, expectedDigest) {
  if (typeof expectedDigest !== 'string' || !HEX64.test(expectedDigest)) throw new TypeError('verifyManifest needs the 64-hex expected digest from trusted metadata');
  return validate('manifest', manifest, { expectedDigest });
}

/** A record that failed validate(); `errors` is its list. */
export class RecordError extends Error {
  constructor(kind, errors) {
    super(`invalid ${kind}: ${errors.slice(0, 5).map((e) => `${e.code} at ${e.path || '/'}`).join('; ')}${errors.length > 5 ? `; and ${errors.length - 5} more` : ''}`);
    this.name = 'RecordError';
    this.code = 'INVALID_RECORD';
    this.errors = errors;
  }
}

/** Like validate, but throws a RecordError when there is any error. Returns the document. For writers: refuse to write an invalid record. */
export function assertValidRecord(kind, document, options) {
  const errors = validate(kind, document, options);
  if (errors.length) throw new RecordError(kind, errors);
  return document;
}
