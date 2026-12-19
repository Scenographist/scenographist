// Private resource plan and cost review (SCENO-INT-18, #598): a typed plan
// for an intelligence stack that is separate from production, and a checker
// that names every way a plan could leak into production, run unbounded,
// expose itself, hold a secret value, spend without a ceiling or be
// provisioned without the owner's recorded approval.
//
// The plan is docs/intelligence/resource-plan.json, schema
// schemas/intelligence/resource-plan.schema.json. The non-deployable example
// configuration is deployment/intelligence/wrangler.intelligence.example.toml.
// The prose and the cost review are docs/intelligence/resource-plan.md.
//
// Nothing here provisions, deploys or calls a network. Production names are
// read from the repository tree at check time (wrangler.toml,
// cloudflare-pages/wrangler.toml, worker/env.ts, .dev.vars.example), never
// copied into this file. Identities come from the authority matrix of
// SCENO-INT-02 (docs/intelligence/authority-matrix.json).
//
// checkPlan() never throws on a bad plan: it returns findings with names.
// Reading the tree fails closed with a ResourcePlanError: a production source
// the reader cannot fully read stops the check instead of being skipped.
//
// No npm packages: node: built-ins and repository files only.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { canonicalJson, validate } from './json-schema.mjs';
import { lintMatrix } from './authority.mjs';

export const PLAN_PATH = 'docs/intelligence/resource-plan.json';
export const PLAN_SCHEMA_PATH = 'schemas/intelligence/resource-plan.schema.json';
export const PLAN_SCHEMA_ID = 'https://scenographist.invalid/intelligence/resource-plan-v1';
export const PLAN_CONTRACT = 'scenographist.intelligence.resource-plan/1';
export const MATRIX_PATH = 'docs/intelligence/authority-matrix.json';

/** Bounds the checker enforces. Changing one is a code change with tests. */
export const MAX_RETRIES = 10;
export const MAX_CRONS = 4;
export const BINDING_PREFIX = 'INTEL_';
export const PLACEHOLDER = /^REPLACE_WITH_[A-Z0-9_]{3,}$/;
export const KILL_SWITCH_MUST_DISABLE = ['ingestion-endpoint', 'queue-consumer', 'cron-triggers', 'gpu-consumption'];

/** Every finding checkPlan can return. */
export const FINDING_CODES = [
  'schema-violation',
  'name-collides-with-production', 'name-outside-prefix', 'shared-resource-id',
  'authority-resource-mismatch',
  'queue-without-dlq', 'unbounded-retries',
  'secret-value-present', 'unknown-identity', 'secret-holder-not-permitted',
  'access-public', 'access-identity-not-permitted', 'worker-public-url', 'bucket-public',
  'cron-missing', 'cron-unbounded', 'cron-ignores-kill-switch',
  'budget-ceiling-missing', 'budget-currency-mismatch', 'budget-exceeded', 'budget-line-mismatch', 'budget-unknowns-unlisted', 'estimate-basis-missing',
  'kill-switch-missing', 'kill-switch-incomplete', 'kill-switch-initially-released', 'kill-switch-engage-not-authorized', 'kill-switch-release-not-owner',
  'approval-without-record', 'approval-inconsistent', 'approval-step-missing', 'approval-step-invalid',
  'placeholder-real-looking',
  'example-config-drift',
];

/** Errors that stop a check: the inputs could not be read completely. */
export const ERROR_CODES = ['PLAN_UNREADABLE', 'MATRIX_INVALID', 'PRODUCTION_SOURCE_UNREADABLE', 'PRODUCTION_SOURCE_UNSUPPORTED', 'EXAMPLE_UNREADABLE', 'USAGE'];

export class ResourcePlanError extends Error {
  /** @param {string} code one of ERROR_CODES @param {string} message */
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'ResourcePlanError';
    this.code = code;
  }
}

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const PLAN_SCHEMA = JSON.parse(readFileSync(join(repoRoot, PLAN_SCHEMA_PATH), 'utf8'));

// ---------------------------------------------------------------------------
// Reading production names from the tree.

/** wrangler keys whose string values name a resource or binding. */
const NAME_KEYS = new Set(['name', 'binding', 'database_name', 'bucket_name', 'preview_bucket_name', 'queue', 'dead_letter_queue', 'class_name', 'service', 'script_name', 'index_name', 'pattern', 'zone_name', 'custom_domain']);
/** wrangler keys whose string values are lists of names. */
const NAME_LIST_KEYS = new Set(['new_classes', 'new_sqlite_classes', 'deleted_classes']);
/** wrangler keys whose values identify an account or a resource. */
const ID_KEYS = new Set(['account_id', 'database_id', 'preview_database_id', 'namespace_id', 'id', 'preview_id']);
const TRACKED = new Set([...NAME_KEYS, ...NAME_LIST_KEYS, ...ID_KEYS]);

/** Removes a trailing comment and reports the bracket depth change, reading quotes. */
function scanLine(text) {
  let depth = 0;
  let quote = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\' && quote === '"') i++;
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '#') return { text: text.slice(0, i).trimEnd(), depth, open: false };
    else if (ch === '[' || ch === '{') depth++;
    else if (ch === ']' || ch === '}') depth--;
  }
  return { text: text.trimEnd(), depth, open: quote !== null };
}

function parseTomlValue(raw) {
  const v = raw.trim();
  let m = /^"((?:[^"\\]|\\.)*)"$/.exec(v);
  if (m) return JSON.parse(`"${m[1]}"`);
  m = /^'([^']*)'$/.exec(v);
  if (m) return m[1];
  if (/^-?\d+$/.test(v)) return Number(v);
  if (v === 'true' || v === 'false') return v === 'true';
  m = /^\[([\s\S]*)\]$/.exec(v);
  if (m) {
    const items = m[1].split(',').map((s) => s.trim()).filter(Boolean);
    const parsed = items.map(parseTomlValue);
    if (parsed.every((p) => typeof p === 'string')) return parsed;
  }
  return undefined;
}

/**
 * The `key = value` pairs of a wrangler TOML file, each { table, key, value, line }.
 * `value` is a string, integer, boolean or list of strings, or undefined for
 * anything else (an inline table, a mixed list). Refuses (`code`) what it cannot
 * read completely: multi-line strings, unclosed lists, dotted or quoted keys that
 * end in a tracked key, and tracked keys inside inline tables or with an
 * unreadable value.
 * @param {string} source @param {string} label @param {string} [code]
 */
export function readWranglerPairs(source, label, code = 'PRODUCTION_SOURCE_UNREADABLE') {
  const pairs = [];
  let table = '';
  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const where = `${label}:${i + 1}`;
    if (/"""|'''/.test(lines[i])) throw new ResourcePlanError(code, `${where}: multi-line strings are not read`);
    let { text, depth, open } = scanLine(lines[i]);
    if (open) throw new ResourcePlanError(code, `${where}: a string does not close on its line`);
    if (text.trim() === '') continue;
    const header = /^\s*(\[\[?)\s*([A-Za-z0-9_.-]+)\s*(\]\]?)$/.exec(text);
    if (header && header[1].length === header[3].length) {
      table = header[2];
      continue;
    }
    const pair = /^\s*([A-Za-z0-9_.-]+|"[^"\\]*"|'[^']*')\s*=\s*(.*)$/.exec(text);
    if (!pair) throw new ResourcePlanError(code, `${where}: neither a table header nor \`key = value\``);
    let value = pair[2];
    while (depth > 0) {
      if (++i >= lines.length) throw new ResourcePlanError(code, `${where}: a list or inline table does not close`);
      const next = scanLine(lines[i]);
      if (next.open || /"""|'''/.test(lines[i])) throw new ResourcePlanError(code, `${label}:${i + 1}: multi-line strings are not read`);
      value += ` ${next.text.trim()}`;
      depth += next.depth;
    }
    if (depth < 0) throw new ResourcePlanError(code, `${where}: unbalanced brackets`);
    const rawKey = pair[1];
    const last = rawKey.replace(/^["']|["']$/g, '').split('.').at(-1);
    if (rawKey !== last && TRACKED.has(last)) throw new ResourcePlanError(code, `${where}: the key ${rawKey} is a dotted or quoted form of ${last}, which is not read`);
    const unquoted = value.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""');
    if (/^\s*\{/.test(value) && [...TRACKED].some((k) => new RegExp(`(?:^|[{,\\s])${k}\\s*=`).test(unquoted)))
      throw new ResourcePlanError(code, `${where}: ${last} is an inline table that sets a resource name or id, which is not read`);
    const parsed = parseTomlValue(value);
    if (TRACKED.has(last)) {
      const ok = NAME_LIST_KEYS.has(last) ? Array.isArray(parsed) : typeof parsed === 'string';
      if (!ok) throw new ResourcePlanError(code, `${where}: ${last} must be ${NAME_LIST_KEYS.has(last) ? 'a list of strings' : 'a plain string'}`);
    }
    pairs.push({ table, key: last, value: parsed, line: i + 1 });
  }
  return pairs;
}

/** The field names of `export interface Env { ... }` in worker/env.ts: the production bindings, vars and secrets. */
export function readEnvInterface(source, label) {
  const start = source.indexOf('export interface Env {');
  if (start < 0) throw new ResourcePlanError('PRODUCTION_SOURCE_UNREADABLE', `${label}: no \`export interface Env {\``);
  const end = source.indexOf('\n}', start);
  if (end < 0) throw new ResourcePlanError('PRODUCTION_SOURCE_UNREADABLE', `${label}: the Env interface does not close`);
  const names = [...source.slice(start, end).matchAll(/^\s+([A-Za-z_][A-Za-z0-9_]*)\??\s*:/gm)].map((m) => m[1]);
  if (names.length === 0) throw new ResourcePlanError('PRODUCTION_SOURCE_UNREADABLE', `${label}: the Env interface declares no field`);
  return names;
}

/** The keys of a dotenv example file (values are ignored). */
export function readDotenvKeys(source, label) {
  const keys = [];
  source.split(/\r?\n/).forEach((line, i) => {
    if (/^\s*(#.*)?$/.test(line)) return;
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (!m) throw new ResourcePlanError('PRODUCTION_SOURCE_UNREADABLE', `${label}:${i + 1}: not \`KEY=value\``);
    keys.push(m[1]);
  });
  return keys;
}

/**
 * Production names and ids from the given repository files.
 * Returns { names, ids, sources: [{ path, kind, names, ids }] }; names and ids sorted, unique.
 * @param {(path: string) => string} readText reads a repository path
 * @param {string[]} paths
 */
export function readProductionSources(readText, paths) {
  const names = new Set();
  const ids = new Set();
  const sources = [];
  for (const path of paths) {
    let text;
    try {
      text = readText(path);
    } catch (error) {
      throw new ResourcePlanError('PRODUCTION_SOURCE_UNREADABLE', `cannot read ${path} (${error.code ?? error.message})`);
    }
    let kind;
    const own = { names: new Set(), ids: new Set() };
    if (/(^|\/)wrangler\.toml$/.test(path)) {
      kind = 'wrangler';
      for (const { key, value } of readWranglerPairs(text, path)) {
        if (NAME_KEYS.has(key)) own.names.add(value);
        else if (NAME_LIST_KEYS.has(key)) value.forEach((v) => own.names.add(v));
        else if (ID_KEYS.has(key)) own.ids.add(value);
      }
    } else if (path === 'worker/env.ts') {
      kind = 'env-interface';
      readEnvInterface(text, path).forEach((n) => own.names.add(n));
    } else if (/(^|\/)\.dev\.vars\.example$/.test(path)) {
      kind = 'dotenv-example';
      readDotenvKeys(text, path).forEach((n) => own.names.add(n));
    } else throw new ResourcePlanError('PRODUCTION_SOURCE_UNSUPPORTED', `${path}: no reader for this kind of file (wrangler.toml, worker/env.ts and .dev.vars.example are read)`);
    own.names.forEach((n) => names.add(n));
    own.ids.forEach((n) => ids.add(n));
    sources.push({ path, kind, names: own.names.size, ids: own.ids.size });
  }
  const sorted = (set) => [...set].sort();
  return { names: sorted(names), ids: sorted(ids), sources };
}

// ---------------------------------------------------------------------------
// The checker.

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === 'string' ? v : '');

/** Strings that look like a credential value rather than a name or prose. */
const CREDENTIAL_PATTERNS = [
  /-----BEGIN [A-Z ]*(PRIVATE KEY|CERTIFICATE)-----/,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/,
  /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{10,}/,
  /\bxox[abpors]-[A-Za-z0-9-]{10,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
];
/** A long unbroken run of key-like characters inside a secret entry. */
const LONG_TOKEN = /(?:^|[\s:=])([A-Za-z0-9+/_=-]{32,})(?=$|[\s.,;])/;
/** Property names that would carry a value. */
const VALUE_FIELD = /value|secret|token|password|passphrase|credential|private|^key$/i;
/** Ids that look like real Cloudflare ids: a UUID or 32 hex characters. */
const REAL_LOOKING_ID = /[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}|\b[0-9a-f]{32}\b/i;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

function walkStrings(value, path, visit) {
  if (typeof value === 'string') visit(value, path);
  else if (Array.isArray(value)) value.forEach((v, i) => walkStrings(v, `${path}/${i}`, visit));
  else if (isObject(value)) for (const [k, v] of Object.entries(value)) walkStrings(v, `${path}/${k}`, visit);
}

/** True when a cron expression runs at most hourly with a fixed minute: `M H|* D M W` with digits or digit lists. */
export function isBoundedCron(expression) {
  if (typeof expression !== 'string') return false;
  const fields = expression.split(' ');
  if (fields.length !== 5) return false;
  const [minute, hour, ...rest] = fields;
  const digits = (f, max) => /^\d{1,2}$/.test(f) && Number(f) <= max;
  const digitList = (f, max) => f.split(',').every((p) => digits(p, max));
  return digits(minute, 59) && (hour === '*' || digits(hour, 23)) && rest.every((f, i) => f === '*' || digitList(f, [31, 12, 6][i]));
}

/** Integer micro-units, so sums do not depend on floating-point order. */
const micros = (amount) => Math.round(amount * 1e6);

/**
 * The resources of a plan, each { id, kind, name, path }.
 * @param {any} plan
 */
export function planResources(plan) {
  const out = [];
  const add = (entry, kind, path) => isObject(entry) && out.push({ id: str(entry.id), kind, name: str(entry.name), path });
  add(plan.worker, 'worker', '/worker');
  list(plan.databases).forEach((d, i) => add(d, 'd1', `/databases/${i}`));
  list(plan.buckets).forEach((b, i) => add(b, 'r2', `/buckets/${i}`));
  list(plan.queues).forEach((q, i) => add(q, 'queue', `/queues/${i}`));
  list(plan.deadLetterQueues).forEach((q, i) => add(q, 'dlq', `/deadLetterQueues/${i}`));
  if (isObject(plan.access)) out.push({ id: str(plan.access.id), kind: 'access', name: str(plan.access.application?.name), path: '/access' });
  return out;
}

const EXPECTED_AUTHORITY = { worker: ['ingestion-endpoint'], d1: ['metadata-store'], r2: ['object-store', 'quarantine'], queue: ['queue'], dlq: ['dlq'] };
const PLAN_STEP_EXTRAS = ['budget', 'secrets', 'crons', 'kill-switch'];

/**
 * Checks a resource plan. Never throws on a bad plan.
 * @param {any} plan the parsed plan
 * @param {{ production: { names: string[], ids: string[] }, matrix: any, exampleSource?: string | null, exists?: (path: string) => boolean }} context
 *   production names and ids read from the tree; the authority matrix; the text
 *   of the example wrangler file, if it is to be compared; whether a repository path exists.
 * @returns {{ ok: boolean, findings: { code: string, path: string, message: string }[], costs: any }}
 */
export function checkPlan(plan, { production, matrix, exampleSource = null, exists = () => true }) {
  const findings = [];
  const f = (code, path, message) => findings.push({ code, path, message });
  if (!isObject(plan)) {
    f('schema-violation', '', 'the plan is not an object');
    return finish(findings, null);
  }

  for (const e of validate(PLAN_SCHEMA, plan).errors) f('schema-violation', e.path, `${e.keyword}: ${e.message}`);

  const identities = new Map(list(matrix?.identities).map((i) => [i.id, i]));
  const ruleHolders = (action, resource) => new Set(list(matrix?.rules).filter((r) => list(r.actions).includes(action) && list(r.resources).includes(resource)).map((r) => r.identity));
  const ingestionWriters = new Set(list(matrix?.ingestion?.writers).map((w) => w.identity));
  const matrixResources = new Set(list(matrix?.resources).map((r) => r.id));
  const knownIdentity = (id, path) => {
    if (identities.has(id)) return true;
    f('unknown-identity', path, `${JSON.stringify(id)} is not an identity of the authority matrix`);
    return false;
  };

  // --- Isolation: names, prefixes and ids.
  const prodNames = new Map(list(production?.names).map((n) => [String(n).toLowerCase(), n]));
  const prodIds = new Set(list(production?.ids).map((n) => String(n).toLowerCase()));
  const prefix = str(plan.namePrefix);
  if (prefix) {
    for (const n of prodNames.values()) {
      const low = n.toLowerCase();
      if (low.startsWith(prefix.toLowerCase()) || (prefix.toLowerCase().startsWith(low) && low.length > 0 && /[a-z]/.test(low)))
        f('name-collides-with-production', '/namePrefix', `the prefix ${JSON.stringify(prefix)} overlaps the production name ${JSON.stringify(n)}`);
    }
  }
  const named = [];
  const addNamed = (value, path, kind) => typeof value === 'string' && value !== '' && named.push({ value, path, kind });
  addNamed(plan.worker?.name, '/worker/name', 'resource');
  list(plan.databases).forEach((d, i) => { addNamed(d?.name, `/databases/${i}/name`, 'resource'); addNamed(d?.binding, `/databases/${i}/binding`, 'binding'); });
  list(plan.buckets).forEach((b, i) => { addNamed(b?.name, `/buckets/${i}/name`, 'resource'); addNamed(b?.binding, `/buckets/${i}/binding`, 'binding'); });
  list(plan.queues).forEach((q, i) => { addNamed(q?.name, `/queues/${i}/name`, 'resource'); addNamed(q?.binding, `/queues/${i}/binding`, 'binding'); });
  list(plan.deadLetterQueues).forEach((q, i) => addNamed(q?.name, `/deadLetterQueues/${i}/name`, 'resource'));
  if (isObject(plan.access)) {
    addNamed(plan.access.application?.name, '/access/application/name', 'resource');
    list(plan.access.policies).forEach((p, i) => addNamed(p?.name, `/access/policies/${i}/name`, 'resource'));
  }
  list(plan.secrets).forEach((s, i) => addNamed(s?.name, `/secrets/${i}/name`, 'binding'));
  for (const { value, path, kind } of named) {
    const low = value.toLowerCase();
    if (prodNames.has(low)) f('name-collides-with-production', path, `${JSON.stringify(value)} is also the production name ${JSON.stringify(prodNames.get(low))}`);
    if (prodIds.has(low)) f('shared-resource-id', path, `${JSON.stringify(value)} is a production id`);
    if (kind === 'resource' && prefix && !value.startsWith(prefix)) f('name-outside-prefix', path, `${JSON.stringify(value)} does not start with ${JSON.stringify(prefix)}`);
    if (kind === 'binding' && !value.startsWith(BINDING_PREFIX)) f('name-outside-prefix', path, `${JSON.stringify(value)} does not start with ${BINDING_PREFIX}`);
  }
  // Within the plan: one name per resource (a DLQ that is its own queue, two buckets with one name).
  const seen = new Map();
  for (const { value, path, kind } of named.filter((n) => n.kind === 'resource' && !n.path.startsWith('/access/policies'))) {
    const low = value.toLowerCase();
    if (seen.has(low)) f('shared-resource-id', path, `${JSON.stringify(value)} is also used at ${seen.get(low)}`);
    else seen.set(low, path);
  }
  const ids = [
    { value: plan.account?.id, path: '/account/id' },
    ...list(plan.databases).map((d, i) => ({ value: d?.databaseId, path: `/databases/${i}/databaseId` })),
    { value: plan.access?.application?.hostname, path: '/access/application/hostname' },
  ].filter((x) => typeof x.value === 'string');
  const seenIds = new Map();
  for (const { value, path } of ids) {
    if (prodIds.has(value.toLowerCase())) f('shared-resource-id', path, `${JSON.stringify(value)} is a production id`);
    if (seenIds.has(value)) f('shared-resource-id', path, `${JSON.stringify(value)} is also used at ${seenIds.get(value)}`);
    else seenIds.set(value, path);
    if (!PLACEHOLDER.test(value)) f('placeholder-real-looking', path, `${JSON.stringify(value)} is not a REPLACE_WITH_... placeholder${REAL_LOOKING_ID.test(value) ? ' and looks like a real id' : ''}`);
  }

  // --- Authority resources.
  const resources = planResources(plan);
  for (const r of resources) {
    if (r.kind === 'access') continue;
    const entry = r.kind === 'worker' ? plan.worker : getPath(plan, r.path);
    const declared = entry?.authorityResource;
    if (!EXPECTED_AUTHORITY[r.kind].includes(declared) || !matrixResources.has(declared))
      f('authority-resource-mismatch', `${r.path}/authorityResource`, `a ${r.kind} must map to ${EXPECTED_AUTHORITY[r.kind].join(' or ')} of the authority matrix, found ${JSON.stringify(declared)}`);
  }

  // --- Exposure.
  if (plan.worker?.workersDev === true) f('worker-public-url', '/worker/workersDev', 'a workers.dev URL is reachable without Access');
  if (plan.worker?.previewUrls === true) f('worker-public-url', '/worker/previewUrls', 'preview URLs are reachable without Access');
  if (list(plan.worker?.routes).length > 0) f('worker-public-url', '/worker/routes', 'routes are chosen by the owner at approval; the plan declares none');
  list(plan.buckets).forEach((b, i) => b?.public !== false && f('bucket-public', `/buckets/${i}/public`, 'every bucket is private'));

  // --- Queues and dead-letter queues.
  const dlqNames = new Set(list(plan.deadLetterQueues).map((q) => q?.name));
  list(plan.queues).forEach((q, i) => {
    const dlq = q?.deadLetterQueue;
    if (typeof dlq !== 'string' || dlq === '') f('queue-without-dlq', `/queues/${i}/deadLetterQueue`, `queue ${JSON.stringify(q?.name)} has no dead-letter queue`);
    else if (dlq === q.name) f('queue-without-dlq', `/queues/${i}/deadLetterQueue`, 'a queue cannot be its own dead-letter queue');
    else if (!dlqNames.has(dlq)) f('queue-without-dlq', `/queues/${i}/deadLetterQueue`, `${JSON.stringify(dlq)} is not declared in deadLetterQueues`);
    const retries = q?.maxRetries;
    if (!Number.isInteger(retries) || retries < 0 || retries > MAX_RETRIES) f('unbounded-retries', `/queues/${i}/maxRetries`, `retries must be an integer from 0 to ${MAX_RETRIES}, found ${JSON.stringify(retries)}`);
  });

  // --- Secrets: names only, held by a permitted identity.
  list(plan.secrets).forEach((s, i) => {
    const path = `/secrets/${i}`;
    if (!isObject(s)) return;
    for (const key of Object.keys(s)) if (VALUE_FIELD.test(key)) f('secret-value-present', `${path}/${key}`, `a secret entry has a field ${JSON.stringify(key)} that would carry a value`);
    walkStrings(s, path, (text, at) => {
      if (at === `${path}/name`) return;
      if (LONG_TOKEN.test(text)) f('secret-value-present', at, 'a string looks like a credential value');
    });
    if (knownIdentity(s.holder, `${path}/holder`)) {
      const who = identities.get(s.holder);
      if (who.kind !== 'machine' || who.trust === 'untrusted') f('secret-holder-not-permitted', `${path}/holder`, `${s.holder} (${who.kind}, ${who.trust}) holds no intelligence secret`);
    }
  });
  walkStrings(plan, '', (text, at) => {
    if (CREDENTIAL_PATTERNS.some((p) => p.test(text))) f('secret-value-present', at, 'a string looks like a credential value');
  });

  // --- Access.
  if (!isObject(plan.access)) f('access-public', '/access', 'no Access application stands in front of the Worker');
  else {
    list(plan.access.policies).forEach((p, i) => {
      const path = `/access/policies/${i}`;
      if (p?.action === 'bypass') f('access-public', `${path}/action`, 'a bypass policy lets anyone through');
      if (p?.action !== 'bypass' && list(p?.include).length === 0) f('access-public', `${path}/include`, 'a policy with no include rule');
      if (p?.action === 'bypass') return;
      list(p?.include).forEach((inc, j) => {
        const at = `${path}/include/${j}`;
        if (inc?.kind === 'everyone') return f('access-public', at, 'an include of everyone is public');
        if (!knownIdentity(inc?.identity, `${at}/identity`)) return;
        const who = identities.get(inc.identity);
        if (inc.kind === 'service-token' && !(who.kind === 'machine' && ingestionWriters.has(who.id) && p.action === 'non_identity'))
          f('access-identity-not-permitted', at, `${who.id} may not reach the ingestion Worker with a service token (only ingestion writers, in a non_identity policy)`);
        if (inc.kind === 'owner-login' && !(who.kind === 'human' && p.action === 'allow'))
          f('access-identity-not-permitted', at, `${who.id} is not the human owner, or the policy is not an allow policy`);
      });
    });
  }

  // --- Crons.
  const crons = list(plan.crons);
  if (crons.length === 0) f('cron-missing', '/crons', 'the plan declares no cron trigger');
  if (crons.length > MAX_CRONS) f('cron-unbounded', '/crons', `at most ${MAX_CRONS} cron triggers, found ${crons.length}`);
  crons.forEach((c, i) => {
    if (!isBoundedCron(c?.expression)) f('cron-unbounded', `/crons/${i}/expression`, `${JSON.stringify(c?.expression)} is not a fixed-minute schedule of at most one run an hour`);
    if (c?.stopsWhenKillSwitchEngaged !== true) f('cron-ignores-kill-switch', `/crons/${i}/stopsWhenKillSwitchEngaged`, 'every cron run checks the kill switch first');
  });

  // --- Budget.
  const budget = isObject(plan.budget) ? plan.budget : {};
  const currency = budget.currency;
  const ceiling = budget.monthlyCeiling;
  const ceilingOk = isObject(ceiling) && typeof ceiling.amount === 'number' && Number.isFinite(ceiling.amount) && ceiling.amount >= 0;
  if (!ceilingOk) f('budget-ceiling-missing', '/budget/monthlyCeiling', 'a monthly ceiling with an amount is required');
  else if (ceiling.currency !== currency) f('budget-currency-mismatch', '/budget/monthlyCeiling/currency', `the ceiling is in ${ceiling.currency}, the budget in ${currency}`);
  const lines = list(budget.lines);
  const resourceIds = resources.map((r) => r.id);
  let estimated = 0;
  const estimatedResources = [];
  const unknownResources = [];
  const lineCount = new Map();
  lines.forEach((line, i) => {
    const path = `/budget/lines/${i}`;
    lineCount.set(line?.resource, (lineCount.get(line?.resource) ?? 0) + 1);
    if (!resourceIds.includes(line?.resource)) f('budget-line-mismatch', `${path}/resource`, `${JSON.stringify(line?.resource)} is not a resource of the plan`);
    if (line?.kind === 'estimate') {
      if (line.currency !== currency) f('budget-currency-mismatch', `${path}/currency`, `the estimate is in ${line.currency}, the budget in ${currency}`);
      if (typeof line.amount === 'number' && Number.isFinite(line.amount)) estimated += micros(line.amount);
      estimatedResources.push(line.resource);
      const source = line.basis?.source;
      if (typeof source !== 'string' || !exists(source)) f('estimate-basis-missing', `${path}/basis/source`, 'an estimate cites a price source in the repository; none was found');
    } else if (line?.kind === 'unknown') unknownResources.push(line.resource);
  });
  for (const id of resourceIds) {
    const n = lineCount.get(id) ?? 0;
    if (n !== 1) f('budget-line-mismatch', '/budget/lines', `resource ${JSON.stringify(id)} has ${n} budget lines; exactly one is required`);
  }
  if (ceilingOk && estimated > micros(ceiling.amount)) f('budget-exceeded', '/budget/lines', `estimates total ${estimated / 1e6} ${currency}, above the ceiling of ${ceiling.amount}`);
  const listed = list(budget.unknownResources);
  if (canonicalJson([...listed].sort()) !== canonicalJson([...unknownResources].sort())) f('budget-unknowns-unlisted', '/budget/unknownResources', `unknownResources must be exactly ${JSON.stringify([...unknownResources].sort())}`);

  // --- Kill switch.
  const ks = plan.killSwitch;
  if (!isObject(ks)) f('kill-switch-missing', '/killSwitch', 'the plan declares no kill switch');
  else {
    const missing = KILL_SWITCH_MUST_DISABLE.filter((d) => !list(ks.disables).includes(d));
    if (missing.length) f('kill-switch-incomplete', '/killSwitch/disables', `the kill switch does not stop ${missing.join(', ')}`);
    if (ks.initialState !== 'engaged') f('kill-switch-initially-released', '/killSwitch/initialState', 'the stack starts with the kill switch engaged; the owner releases it');
    const engagers = ruleHolders('engage', 'kill-switch');
    if (list(ks.engage).length === 0) f('kill-switch-engage-not-authorized', '/killSwitch/engage', 'nobody can engage the kill switch');
    list(ks.engage).forEach((id, i) => {
      if (knownIdentity(id, `/killSwitch/engage/${i}`) && !engagers.has(id)) f('kill-switch-engage-not-authorized', `/killSwitch/engage/${i}`, `the authority matrix grants ${id} no engage on kill-switch`);
    });
    const releasers = ruleHolders('release', 'kill-switch');
    const release = list(ks.release);
    if (release.length === 0) f('kill-switch-release-not-owner', '/killSwitch/release', 'only the owner releases the kill switch; nobody is named');
    release.forEach((id, i) => {
      if (!knownIdentity(id, `/killSwitch/release/${i}`)) return;
      const who = identities.get(id);
      if (id !== 'owner' || who.kind !== 'human' || !releasers.has(id)) f('kill-switch-release-not-owner', `/killSwitch/release/${i}`, `${id} may not release the kill switch; only the owner may`);
    });
  }

  // --- Approvals.
  const steps = list(plan.approvals?.steps);
  const known = new Set([...resourceIds, ...PLAN_STEP_EXTRAS]);
  steps.forEach((s, i) => {
    const path = `/approvals/steps/${i}`;
    list(s?.resources).forEach((r, j) => !known.has(r) && f('approval-step-invalid', `${path}/resources/${j}`, `${JSON.stringify(r)} is not a resource of the plan`));
    const a = s?.approval;
    if (s?.status === 'approved') {
      const recorded = isObject(a) && a.by === 'owner' && identities.get('owner')?.kind === 'human' && typeof a.at === 'string' && ISO_TIME.test(a.at) && typeof a.reference === 'string' && a.reference.trim().length > 0;
      if (!recorded) f('approval-without-record', path, 'an approved step needs the owner\'s record: by "owner", at (UTC ISO time) and a reference');
    } else if (a !== null && a !== undefined) f('approval-inconsistent', `${path}/approval`, 'a step that is not approved carries no approval record');
  });
  for (const id of resourceIds) {
    if (!steps.some((s) => s?.action === 'provision' && list(s.resources).includes(id))) f('approval-step-missing', '/approvals/steps', `no provision step covers ${JSON.stringify(id)}`);
  }
  for (const [action, resource] of [['spend', 'budget'], ['store-secret', 'secrets']]) {
    if (resource === 'secrets' && list(plan.secrets).length === 0) continue;
    if (!steps.some((s) => s?.action === action && list(s.resources).includes(resource))) f('approval-step-missing', '/approvals/steps', `no ${action} step covers ${resource}`);
  }

  // --- The example configuration.
  if (exampleSource !== null) checkExample(plan, exampleSource, f);

  const costs = {
    currency: typeof currency === 'string' ? currency : null,
    ceiling: ceilingOk ? ceiling.amount : null,
    estimatedTotal: estimated / 1e6,
    estimatedResources: [...new Set(estimatedResources)].sort(),
    unknownResources: [...new Set(unknownResources)].sort(),
  };
  return finish(findings, costs);
}

function getPath(value, pointer) {
  return pointer.split('/').slice(1).reduce((v, k) => (v == null ? undefined : v[k]), value);
}

function finish(findings, costs) {
  const unique = new Map();
  for (const x of findings) unique.set(`${x.code}\u0000${x.path}\u0000${x.message}`, x);
  const sorted = [...unique.values()].sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : a.path < b.path ? -1 : a.path > b.path ? 1 : a.message < b.message ? -1 : a.message > b.message ? 1 : 0));
  return { ok: sorted.length === 0, findings: sorted, costs };
}

/** Keys of the example file compared with the plan, and keys it may carry besides. */
const COMPARED_KEYS = new Set(['name', 'main', 'account_id', 'workers_dev', 'preview_urls', 'binding', 'database_name', 'database_id', 'bucket_name', 'queue', 'max_batch_size', 'max_batch_timeout', 'max_retries', 'dead_letter_queue', 'crons']);
const EXTRA_KEYS = new Set(['compatibility_date', 'compatibility_flags', 'migrations_dir', 'routes']);

/** The `key=value` multiset the example file must hold for this plan. */
export function expectedExamplePairs(plan) {
  const out = [];
  const add = (key, value) => value !== undefined && value !== null && out.push(`${key}=${JSON.stringify(value)}`);
  add('name', plan.worker?.name);
  add('main', plan.worker?.main);
  add('account_id', plan.account?.id);
  add('workers_dev', plan.worker?.workersDev);
  add('preview_urls', plan.worker?.previewUrls);
  for (const d of list(plan.databases)) ['binding', 'name', 'databaseId'].forEach((k, i) => add(['binding', 'database_name', 'database_id'][i], d?.[k]));
  for (const b of list(plan.buckets)) { add('binding', b?.binding); add('bucket_name', b?.name); }
  for (const q of list(plan.queues)) {
    add('binding', q?.binding);
    add('queue', q?.name);
    add('queue', q?.name);
    add('max_batch_size', q?.maxBatchSize);
    add('max_batch_timeout', q?.maxBatchTimeoutSeconds);
    add('max_retries', q?.maxRetries);
    add('dead_letter_queue', q?.deadLetterQueue);
  }
  for (const c of list(plan.crons)) add('crons', c?.expression);
  return out.sort();
}

function checkExample(plan, source, f) {
  const label = str(plan.exampleConfig) || 'example';
  let pairs;
  try {
    pairs = readWranglerPairs(source, label, 'EXAMPLE_UNREADABLE');
  } catch (error) {
    if (!(error instanceof ResourcePlanError)) throw error;
    return f('example-config-drift', '/exampleConfig', error.message);
  }
  const actual = [];
  for (const { table, key, value, line } of pairs) {
    const at = `/exampleConfig#L${line}`;
    if (table.startsWith('env.')) f('example-config-drift', at, `the example declares an environment table [${table}]; it has none`);
    if (COMPARED_KEYS.has(key)) {
      if (key === 'crons' && Array.isArray(value)) value.forEach((v) => actual.push(`crons=${JSON.stringify(v)}`));
      else actual.push(`${key}=${JSON.stringify(value)}`);
      if ((key === 'account_id' || key === 'database_id') && typeof value === 'string' && !PLACEHOLDER.test(value)) f('placeholder-real-looking', at, `${key} ${JSON.stringify(value)} is not a REPLACE_WITH_... placeholder`);
    } else if (EXTRA_KEYS.has(key)) {
      if (key === 'routes' && !(Array.isArray(value) && value.length === 0)) f('example-config-drift', at, 'the example declares routes; it has none');
    } else f('example-config-drift', at, `the example sets ${key}, which the plan does not describe`);
  }
  actual.sort();
  const expected = expectedExamplePairs(plan);
  const minus = (a, b) => {
    const rest = [...b];
    return a.filter((x) => {
      const i = rest.indexOf(x);
      if (i < 0) return true;
      rest.splice(i, 1);
      return false;
    });
  };
  const missing = minus(expected, actual);
  const extra = minus(actual, expected);
  if (missing.length) f('example-config-drift', '/exampleConfig', `the example lacks ${missing.join(', ')}`);
  if (extra.length) f('example-config-drift', '/exampleConfig', `the example has ${extra.join(', ')}, which the plan does not`);
}

// ---------------------------------------------------------------------------
// The committed plan.

/**
 * Checks the committed plan against the tree at `root`: production names from
 * plan.productionSources, the committed authority matrix (which must pass its
 * own lint) and the example configuration.
 * @param {string} [root] @param {string} [planPath]
 */
export function checkCommittedPlan(root = repoRoot, planPath = PLAN_PATH) {
  const readText = (path) => readFileSync(join(root, path), 'utf8');
  let plan;
  try {
    plan = JSON.parse(readText(planPath));
  } catch (error) {
    throw new ResourcePlanError('PLAN_UNREADABLE', `${planPath}: ${error.code ?? error.message}`);
  }
  const matrix = JSON.parse(readText(MATRIX_PATH));
  const lint = lintMatrix(matrix);
  if (!lint.ok) throw new ResourcePlanError('MATRIX_INVALID', `${MATRIX_PATH} fails its lint: ${lint.violations.map((v) => v.invariant).join(', ')}`);
  const sources = Array.isArray(plan?.productionSources) ? plan.productionSources : [];
  if (sources.length === 0) throw new ResourcePlanError('PRODUCTION_SOURCE_UNREADABLE', 'the plan names no production source');
  const production = readProductionSources(readText, sources);
  let exampleSource;
  try {
    exampleSource = readText(String(plan.exampleConfig));
  } catch (error) {
    throw new ResourcePlanError('EXAMPLE_UNREADABLE', `${plan.exampleConfig}: ${error.code ?? error.message}`);
  }
  const exists = (path) => !path.split('/').includes('..') && existsSync(join(root, path));
  return { plan, production, ...checkPlan(plan, { production, matrix, exampleSource, exists }) };
}

const USAGE = 'usage: node scripts/intelligence/resource-plan.mjs [--root <dir>] [--plan <repository path>]';

/** Runs the command line. Returns { status, stdout, stderr }: 0 no finding, 1 findings, 2 could not check. */
export function run(argv) {
  try {
    const options = { root: repoRoot, plan: PLAN_PATH };
    for (let i = 0; i < argv.length; i++) {
      const arg = argv[i];
      if ((arg === '--root' || arg === '--plan') && i + 1 < argv.length) options[arg.slice(2)] = argv[++i];
      else throw new ResourcePlanError('USAGE', `unexpected argument ${arg}`);
    }
    const { findings, costs, production } = checkCommittedPlan(options.root, options.plan);
    const report = { plan: options.plan, ok: findings.length === 0, findings, costs, productionSources: production.sources };
    const summary = `resource-plan: ${findings.length} finding(s); ${production.names.length} production name(s) read from ${production.sources.length} file(s); estimates ${costs?.estimatedTotal ?? 'n/a'} ${costs?.currency ?? ''} of ceiling ${costs?.ceiling ?? 'missing'}; unknown: ${(costs?.unknownResources ?? []).join(', ') || 'none'}`;
    return { status: findings.length ? 1 : 0, stdout: canonicalJson(report), stderr: `${summary}\n${findings.map((x) => `  ${x.code} ${x.path}: ${x.message}\n`).join('')}` };
  } catch (error) {
    if (!(error instanceof ResourcePlanError)) throw error;
    return { status: 2, stdout: '', stderr: `resource-plan: ${error.message}\n${error.code === 'USAGE' ? `${USAGE}\n` : ''}` };
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { status, stdout, stderr } = run(process.argv.slice(2));
  process.stderr.write(stderr);
  process.stdout.write(stdout);
  process.exitCode = status;
}
