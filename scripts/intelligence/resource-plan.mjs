// Private resource plan and cost review (SCENO-INT-18, #598): a typed plan
// for an intelligence stack that is separate from production, and a checker
// that names every way a plan could leak into production, run unbounded,
// expose itself, hold a secret value, spend without a ceiling or be
// provisioned without the owner's recorded approval.
//
// The plan is docs/intelligence/resource-plan.json, schema
// schemas/intelligence/resource-plan.schema.json. The non-deployable example
// configuration is deployment/intelligence/wrangler.intelligence.example.toml,
// and wrangler.intelligence-dlq-metrics.example.toml for the metrics Worker.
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

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { canonicalJson, validate } from './json-schema.mjs';
import { lintMatrix } from './authority.mjs';

export const PLAN_PATH = 'docs/intelligence/resource-plan.json';
export const PLAN_SCHEMA_PATH = 'schemas/intelligence/resource-plan.schema.json';
export const PLAN_SCHEMA_ID = 'https://scenographist.invalid/intelligence/resource-plan-v1';
export const PLAN_CONTRACT = 'scenographist.intelligence.resource-plan/1';
export const MATRIX_PATH = 'docs/intelligence/authority-matrix.json';
/**
 * The production files the names are read from. Fixed here, not chosen by the
 * plan under test: a plan that names other files is a finding, and the check
 * reads these files whatever the plan says. Every Wrangler config found in the
 * tree must be one of them (findWranglerConfigs).
 */
export const PRODUCTION_SOURCES = Object.freeze(['wrangler.toml', 'cloudflare-pages/wrangler.toml', 'worker/env.ts', '.dev.vars.example']);
/** The non-deployable example configuration, also fixed here. */
export const EXAMPLE_PATH = 'deployment/intelligence/wrangler.intelligence.example.toml';
/** The same for the metrics-only Worker of the dead-letter queue (#601). */
export const METRICS_EXAMPLE_PATH = 'deployment/intelligence/wrangler.intelligence-dlq-metrics.example.toml';
/** An estimate must cite a committed price record in this directory. */
export const PRICE_SOURCE_DIR = 'docs/intelligence/prices/';

/** Bounds the checker enforces. Changing one is a code change with tests. */
export const MAX_RETRIES = 10;
export const MAX_CRONS = 4;
export const BINDING_PREFIX = 'INTEL_';
export const PLACEHOLDER = /^REPLACE_WITH_[A-Z0-9_]{3,}$/;
/** The longest run of hexadecimal characters a placeholder may contain. */
export const MAX_PLACEHOLDER_HEX_RUN = 7;
/** The most characters a placeholder may have in `_`-separated segments made only of 0-9 and A-F. */
export const MAX_PLACEHOLDER_HEX_TOTAL = 8;
/** The most decimal digits a placeholder may contain. */
export const MAX_PLACEHOLDER_DIGITS = 4;
export const KILL_SWITCH_MUST_DISABLE = ['ingestion-endpoint', 'queue-consumer', 'cron-triggers', 'gpu-consumption', 'local-install'];
/** The ingestion kind of the reviewer's signed, engage-only kill switch request. */
export const KILL_SWITCH_KIND = 'kill-switch';
/** The authority resource of the public key registry, and the longest the Worker may cache it. */
export const KEY_REGISTRY_RESOURCE = 'public-key-registry';
export const MAX_KEY_CACHE_SECONDS = 60;
/** Cloudflare Queues keeps a message at most 14 days (4 by default). */
export const MAX_DLQ_RETENTION_DAYS = 14;
/** The only value the owner alert's destination address may have in the repository. */
export const OWNER_ALERT_PLACEHOLDER = 'REPLACE_WITH_OWNER_ALERT_ADDRESS';
export const OWNER_ALERT_USES = ['dlq-near-expiry', 'kill-switch-engaged'];
/** The only cron task that keeps running while the kill switch is engaged (owner decision), and all it may do. */
export const KILL_SWITCH_EXEMPT_TASK = 'dlq-monitor';
export const KILL_SWITCH_EXEMPT_ALLOWS = ['dlq-metrics-read', 'dlq-status-write', 'owner-alert-dlq-near-expiry'];
/** The Worker variables that hold the owner alert's sender and recipient; set at provisioning, never committed. */
export const OWNER_ALERT_ADDRESS_VARIABLES = { from: 'INTEL_ALERT_FROM', to: 'INTEL_ALERT_TO' };

/** Every finding checkPlan can return. */
export const FINDING_CODES = [
  'schema-violation',
  'production-sources-mismatch',
  'name-collides-with-production', 'name-outside-prefix', 'shared-resource-id',
  'duplicate-resource-id', 'duplicate-binding',
  'authority-resource-mismatch',
  'queue-without-dlq', 'unbounded-retries',
  'key-registry-missing', 'key-registry-database-unknown', 'key-registry-writer-not-owner', 'key-registry-cache-unbounded', 'key-registry-writable-binding',
  'dlq-retention-invalid', 'dlq-metrics-binding-invalid', 'dlq-unmonitored',
  'owner-alert-invalid',
  'secret-value-present', 'unknown-identity', 'secret-holder-not-permitted',
  'access-public', 'access-identity-not-permitted', 'access-owner-path-missing', 'worker-public-url', 'bucket-public',
  'cron-missing', 'cron-unbounded', 'cron-ignores-kill-switch',
  'budget-ceiling-missing', 'budget-currency-mismatch', 'budget-exceeded', 'budget-line-mismatch', 'budget-unknowns-unlisted', 'estimate-basis-missing', 'owner-value-without-approval',
  'kill-switch-missing', 'kill-switch-incomplete', 'kill-switch-initially-released', 'kill-switch-engage-not-authorized', 'kill-switch-release-not-owner',
  'approval-without-record', 'approval-inconsistent', 'approval-step-missing', 'approval-step-invalid',
  'placeholder-real-looking',
  'storage-recovery-drift', 'example-config-drift',
];

/** Errors that stop a check: the inputs could not be read completely. */
export const ERROR_CODES = ['PLAN_UNREADABLE', 'MATRIX_INVALID', 'PRODUCTION_SOURCE_UNREADABLE', 'PRODUCTION_SOURCE_UNSUPPORTED', 'PRODUCTION_SOURCE_UNLISTED', 'EXAMPLE_UNREADABLE', 'USAGE'];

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

/** True for a relative repository path with no empty, `.` or `..` segment. */
export function isRepositoryPath(path) {
  return typeof path === 'string' && path !== '' && !path.startsWith('/') && !path.includes('\\') && path.split('/').every((s) => s !== '' && s !== '.' && s !== '..');
}

/**
 * File names the config search treats as a Wrangler config: the default names
 * (wrangler.toml, wrangler.json, wrangler.jsonc) and any name Wrangler can be
 * pointed at with --config that starts with `wrangler` and ends in .toml, .json
 * or .jsonc (wrangler.production.toml, wrangler-staging.json).
 */
const WRANGLER_CONFIG = /^wrangler(?:[._-][A-Za-z0-9_.-]*)?\.(?:toml|json|jsonc)$/;
/** Directories the config search does not enter at any depth: installed packages. */
const SEARCH_SKIP_DIRS = new Set(['node_modules']);
/** Repository paths the config search does not enter: build output at the root, and the synthetic fixtures. */
const SEARCH_SKIP_PATHS = new Set(['dist', 'scripts/intelligence/fixtures']);

/**
 * Every Wrangler configuration file in the tree (see WRANGLER_CONFIG), as
 * sorted repository paths. Skips node_modules at any depth, dist at the root
 * only, directories whose name starts with a dot (.git, .wrangler) and the
 * synthetic fixtures under scripts/intelligence/fixtures.
 * @param {string} root
 * @param {(dir: string) => { name: string, isDirectory: () => boolean, isFile: () => boolean }[]} [readDir] lists a repository directory ('' is the root)
 */
export function findWranglerConfigs(root, readDir = (dir) => readdirSync(join(root, dir), { withFileTypes: true })) {
  const found = [];
  const walk = (dir) => {
    const entries = [...readDir(dir)].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const path = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!e.name.startsWith('.') && !SEARCH_SKIP_DIRS.has(e.name) && !SEARCH_SKIP_PATHS.has(path)) walk(path);
      } else if (e.isFile() && WRANGLER_CONFIG.test(e.name)) found.push(path);
    }
  };
  walk('');
  return found.sort();
}

/** wrangler keys whose string values name a resource or binding. */
const NAME_KEYS = new Set(['name', 'binding', 'database_name', 'bucket_name', 'preview_bucket_name', 'queue', 'dead_letter_queue', 'class_name', 'service', 'script_name', 'index_name', 'pattern', 'zone_name', 'custom_domain', 'route', 'pipeline', 'namespace', 'secret_name', 'dataset']);
/** wrangler keys whose string values are lists of names. */
const NAME_LIST_KEYS = new Set(['new_classes', 'new_sqlite_classes', 'deleted_classes', 'routes']);
/** wrangler keys whose values identify an account or a resource. */
const ID_KEYS = new Set(['account_id', 'database_id', 'preview_database_id', 'namespace_id', 'id', 'preview_id', 'store_id', 'certificate_id', 'service_id']);
/** send_email keys that name an email address; read so that none hides in an inline table. allowed_* are lists. */
const ADDRESS_KEYS = new Set(['destination_address']);
const ADDRESS_LIST_KEYS = new Set(['allowed_destination_addresses', 'allowed_sender_addresses']);
const LIST_KEYS = new Set([...NAME_LIST_KEYS, ...ADDRESS_LIST_KEYS]);
const TRACKED = new Set([...NAME_KEYS, ...NAME_LIST_KEYS, ...ID_KEYS, ...ADDRESS_KEYS, ...ADDRESS_LIST_KEYS]);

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

const TOML_ESCAPES = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', e: '\x1b', '"': '"', '\\': '\\' };

/** The text a one-line TOML string stands for, escapes read; an escape TOML does not define is refused (`code`). */
function decodeTomlQuoted(literal, where, code) {
  if (literal.startsWith("'")) return literal.slice(1, -1);
  return literal.slice(1, -1).replace(/\\(x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|[\s\S])/g, (escape, body) => {
    if (body.length === 1) {
      if (!(body in TOML_ESCAPES)) throw new ResourcePlanError(code, `${where}: the escape ${escape} is not one wrangler's TOML parser reads`);
      return TOML_ESCAPES[body];
    }
    const point = Number.parseInt(body.slice(1), 16);
    if (point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) throw new ResourcePlanError(code, `${where}: the escape ${escape} is not a Unicode scalar value`);
    return String.fromCodePoint(point);
  });
}

/** Keys that open an environment, a vars table or a secrets table. */
const SCOPE_KEYS = new Set(['env', 'vars', 'secrets']);

/** True when an inline value sets one of `keys` at any depth, bare, quoted, escaped or as part of a dotted key. */
function setsInlineKey(value, keys, where, code = 'PRODUCTION_SOURCE_UNREADABLE') {
  const unquoted = value.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, (literal) => {
    const inner = decodeTomlQuoted(literal, where, code);
    return keys.has(inner) ? inner : '""';
  });
  return [...keys].some((k) => new RegExp(`(?:^|[{,.\\s])${k}\\s*[.=]`).test(unquoted));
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
  return readWranglerEntries(source, label, code).flatMap((e) => e.pairs);
}

/**
 * The same file as a list of table entries, each { table, line, pairs }: the
 * top level first (table ''), then one entry per `[table]` or `[[table]]`
 * header in file order, so a key is always read together with the table it is in.
 * @param {string} source @param {string} label @param {string} [code]
 */
export function readWranglerEntries(source, label, code = 'PRODUCTION_SOURCE_UNREADABLE') {
  let pairs = [];
  const entries = [{ table: '', line: 0, pairs }];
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
      pairs = [];
      entries.push({ table, line: i + 1, pairs });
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
    // Quoted strings are read with their TOML escapes; one that spells a tracked key is kept as that
    // key, so `{ "database_name" = ... }` and `{ "database\\u005fname" = ... }` are seen like the bare key.
    const unquoted = value.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, (literal) => {
      const inner = decodeTomlQuoted(literal, where, code);
      return TRACKED.has(inner) ? inner : '""';
    });
    // An inline table anywhere in the value (alone, or inside a list such as
    // `d1_databases = [ { database_name = "x" } ]`) that sets a tracked key, bare, quoted or as the
    // last part of a dotted key (`{ x.database_name = ... }`), is not read.
    if (/\{/.test(unquoted) && [...TRACKED].some((k) => new RegExp(`(?:^|[{,.\\s])${k}\\s*=`).test(unquoted)))
      throw new ResourcePlanError(code, `${where}: ${last} is an inline table that sets a resource name or id, which is not read`);
    let parsed;
    try {
      parsed = parseTomlValue(value);
    } catch (error) {
      throw new ResourcePlanError(code, `${where}: ${last} has a value that is not read (${error.message})`);
    }
    if (TRACKED.has(last)) {
      const ok = LIST_KEYS.has(last) ? Array.isArray(parsed) : typeof parsed === 'string';
      if (!ok) throw new ResourcePlanError(code, `${where}: ${last} must be ${LIST_KEYS.has(last) ? 'a list of strings' : 'a plain string'}`);
    }
    pairs.push({ table, key: last, rawKey, raw: value, value: parsed, line: i + 1 });
  }
  return entries;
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
  for (const path of paths) if (!isRepositoryPath(path)) throw new ResourcePlanError('PRODUCTION_SOURCE_UNSUPPORTED', `${JSON.stringify(path)} is not a plain repository path (no absolute path, no . or .. segment)`);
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
      for (const { table, key, rawKey, raw, value, line } of readWranglerPairs(text, path)) {
        // A [vars] key is a binding name in the production Worker's env; so is each [secrets] required name.
        // Only the header forms are read: `vars = { ... }`, `vars.X = ...`, `secrets = { ... }` and
        // `secrets.required = [...]` in the root or an [env.<name>] table stop the check instead of being dropped.
        // Closed side: production files use none of these, and each could hide a var, secret or environment.
        if (/^(?:env\.[^.]+\.)?(?:vars|secrets)\./.test(table)) throw new ResourcePlanError('PRODUCTION_SOURCE_UNREADABLE', `${path}:${line}: [${table}] is a table inside vars or secrets, which is not read`);
        if (table === 'env') throw new ResourcePlanError('PRODUCTION_SOURCE_UNREADABLE', `${path}:${line}: keys directly in [env] are not read; only [env.<name>] tables are`);
        if (rawKey !== key) throw new ResourcePlanError('PRODUCTION_SOURCE_UNREADABLE', `${path}:${line}: the dotted or quoted key ${rawKey} is not read in a production file`);
        if (['vars', 'secrets', 'env'].includes(key) && (table === '' || /^env\.[^.]+$/.test(table)))
          throw new ResourcePlanError('PRODUCTION_SOURCE_UNREADABLE', `${path}:${line}: ${key} written inline is not read; only [${key === 'env' ? 'env.<name>' : `${key}] and [env.<name>.${key}`}] tables are`);
        if (/\{/.test(raw) && setsInlineKey(raw, SCOPE_KEYS, `${path}:${line}`))
          throw new ResourcePlanError('PRODUCTION_SOURCE_UNREADABLE', `${path}:${line}: ${key} is an inline table that sets env, vars or secrets, which is not read`);
        const isVars = table === 'vars' || /^env\.[^.]+\.vars$/.test(table);
        const isSecrets = table === 'secrets' || /^env\.[^.]+\.secrets$/.test(table);
        if (isVars) own.names.add(key);
        else if (isSecrets && key === 'required') {
          if (!Array.isArray(value)) throw new ResourcePlanError('PRODUCTION_SOURCE_UNREADABLE', `${path}:${line}: secrets.required must be a list of strings`);
          value.forEach((v) => own.names.add(v));
        } else if (NAME_KEYS.has(key)) own.names.add(value);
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
const HEX_RUN = new RegExp(`[0-9a-f]{${MAX_PLACEHOLDER_HEX_RUN + 1},}`, 'i');
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/**
 * True for a placeholder that cannot be mistaken for, or carry, a real id: the
 * REPLACE_WITH_... form, no UUID or 32-hex id inside it, and no run of more than
 * MAX_PLACEHOLDER_HEX_RUN hexadecimal characters.
 */
export function isSafePlaceholder(value) {
  if (typeof value !== 'string' || !PLACEHOLDER.test(value) || REAL_LOOKING_ID.test(value) || HEX_RUN.test(value)) return false;
  // An id split into short hexadecimal chunks (REPLACE_WITH_ID_0123456_789ABCD_...) is refused too.
  const segments = value.split('_');
  const hexOnly = segments.filter((s) => /^[0-9A-F]+$/.test(s)).reduce((n, s) => n + s.length, 0);
  const digitCount = (value.match(/[0-9]/g) ?? []).length;
  return hexOnly <= MAX_PLACEHOLDER_HEX_TOTAL && digitCount <= MAX_PLACEHOLDER_DIGITS;
}

/** True for a UTC time YYYY-MM-DDTHH:MM:SSZ that is a real instant (it parses and prints back unchanged). */
export function isUtcTime(value) {
  if (typeof value !== 'string' || !ISO_TIME.test(value)) return false;
  const t = Date.parse(value);
  return Number.isFinite(t) && new Date(t).toISOString() === value.replace('Z', '.000Z');
}

/** The reason a placeholder is refused, for the message. */
const placeholderProblem = (value) => (!PLACEHOLDER.test(value) ? 'is not a REPLACE_WITH_... placeholder' : 'is a placeholder that carries a real-looking id or a long hexadecimal run');

function walkStrings(value, path, visit) {
  if (typeof value === 'string') visit(value, path);
  else if (Array.isArray(value)) value.forEach((v, i) => walkStrings(v, `${path}/${i}`, visit));
  else if (isObject(value)) for (const [k, v] of Object.entries(value)) walkStrings(v, `${path}/${k}`, visit);
}

/** The longest each month can be (February in a leap year). */
const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * True when a cron expression runs at most hourly with a fixed minute and can
 * run at all: `M H|* D M W` with digits or digit lists, minute 0-59, hour 0-23,
 * day of month 1-31, month 1-12, day of week 0-6, and at least one listed day
 * of month that exists in a listed month (`5 3 31 2 *` never runs).
 */
export function isBoundedCron(expression) {
  if (typeof expression !== 'string') return false;
  const fields = expression.split(' ');
  if (fields.length !== 5) return false;
  const [minute, hour, day, month, weekday] = fields;
  const digits = (f, min, max) => /^\d{1,2}$/.test(f) && Number(f) >= min && Number(f) <= max;
  const digitList = (f, min, max) => f === '*' || f.split(',').every((p) => digits(p, min, max));
  if (!(digits(minute, 0, 59) && (hour === '*' || digits(hour, 0, 23)) && digitList(day, 1, 31) && digitList(month, 1, 12) && digitList(weekday, 0, 6))) return false;
  if (day === '*' || month === '*') return true;
  return day.split(',').some((d) => month.split(',').some((m) => Number(d) <= MONTH_DAYS[Number(m) - 1]));
}

/** The interval of a daily cron, in days. */
export const DAILY_CRON_INTERVAL_DAYS = 1;

/**
 * True for a cron that runs exactly once a day: a fixed minute (0-59) and hour
 * (0-23), then `* * *`. Read conservatively: lists, ranges, steps, a named day
 * or any restriction of day, month or weekday count as not daily.
 */
export function isDailyCron(expression) {
  if (typeof expression !== 'string') return false;
  const m = /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(expression);
  return Boolean(m) && Number(m[1]) <= 59 && Number(m[2]) <= 23;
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
  add(plan.metricsWorker, 'metrics-worker', '/metricsWorker');
  list(plan.databases).forEach((d, i) => add(d, 'd1', `/databases/${i}`));
  list(plan.buckets).forEach((b, i) => add(b, 'r2', `/buckets/${i}`));
  list(plan.queues).forEach((q, i) => add(q, 'queue', `/queues/${i}`));
  list(plan.deadLetterQueues).forEach((q, i) => add(q, 'dlq', `/deadLetterQueues/${i}`));
  add(plan.ownerAlert, 'email', '/ownerAlert');
  if (isObject(plan.access)) out.push({ id: str(plan.access.id), kind: 'access', name: str(plan.access.application?.name), path: '/access' });
  return out;
}

const EXPECTED_AUTHORITY = { worker: ['ingestion-endpoint'], 'metrics-worker': ['dlq'], d1: ['metadata-store', KEY_REGISTRY_RESOURCE], r2: ['object-store', 'quarantine'], queue: ['queue'], dlq: ['dlq'] };
const PLAN_STEP_EXTRAS = ['budget', 'secrets', 'crons', 'kill-switch'];

/**
 * Checks a resource plan. Never throws on a bad plan.
 * @param {any} plan the parsed plan
 * @param {{ production: { names: string[], ids: string[] }, matrix: any, exampleSource?: string | null, metricsExampleSource?: string | null, exists?: (path: string) => boolean, priceSourceDir?: string }} context
 *   production names and ids read from the tree; the authority matrix; the text
 *   of each example wrangler file, if it is to be compared; whether a repository
 *   path exists; the directory an estimate's price source must be in (tests point
 *   it at their synthetic fixtures; checkPlanInTree always uses PRICE_SOURCE_DIR).
 * @returns {{ ok: boolean, findings: { code: string, path: string, message: string }[], costs: any }}
 */
export function checkPlan(plan, { production, matrix, exampleSource = null, metricsExampleSource = null, exists = () => true, priceSourceDir = PRICE_SOURCE_DIR }) {
  const findings = [];
  const f = (code, path, message) => findings.push({ code, path, message });
  if (!isObject(plan)) {
    f('schema-violation', '', 'the plan is not an object');
    return finish(findings, null);
  }

  for (const e of validate(PLAN_SCHEMA, plan).errors) f('schema-violation', e.path, `${e.keyword}: ${e.message}`);

  // --- The production files and the example file are fixed by the checker, not by the plan.
  if (canonicalJson(plan.productionSources) !== canonicalJson([...PRODUCTION_SOURCES]))
    f('production-sources-mismatch', '/productionSources', `the production sources are fixed: ${JSON.stringify(PRODUCTION_SOURCES)}`);
  if (plan.exampleConfig !== EXAMPLE_PATH) f('production-sources-mismatch', '/exampleConfig', `the example file is fixed: ${JSON.stringify(EXAMPLE_PATH)}`);
  if (isObject(plan.metricsWorker) && plan.metricsWorker.exampleConfig !== METRICS_EXAMPLE_PATH) f('production-sources-mismatch', '/metricsWorker/exampleConfig', `the metrics Worker's example file is fixed: ${JSON.stringify(METRICS_EXAMPLE_PATH)}`);

  const identities = new Map(list(matrix?.identities).map((i) => [i.id, i]));
  const ruleHolders = (action, resource) => new Set(list(matrix?.rules).filter((r) => list(r.actions).includes(action) && list(r.resources).includes(resource)).map((r) => r.identity));
  const ingestionWriters = new Set(list(matrix?.ingestion?.writers).map((w) => w.identity));
  const matrixResources = new Set(list(matrix?.resources).map((r) => r.id));
  const knownIdentity = (id, path) => {
    if (identities.has(id)) return true;
    f('unknown-identity', path, `${JSON.stringify(id)} is not an identity of the authority matrix`);
    return false;
  };

  // #602 only reports retention. Runtime bindings and the one gated weekly
  // trigger are deliberately fixed by the repository implementation.
  const verifiedStore = list(plan.buckets).filter((bucket) => bucket?.authorityResource === 'object-store');
  const quarantineStore = list(plan.buckets).filter((bucket) => bucket?.authorityResource === 'quarantine');
  if (verifiedStore.length !== 1 || verifiedStore[0].binding !== 'INTEL_OBJECTS' || verifiedStore[0].owningIssue !== 602 ||
      quarantineStore.length !== 1 || quarantineStore[0].binding !== 'INTEL_QUARANTINE')
    f('storage-recovery-drift', '/buckets', 'verified evidence and quarantine must match their separate runtime bindings');
  const retention = list(plan.crons).filter((cron) => cron?.expression === '41 4 * * 0');
  if (retention.length !== 1 || retention[0].stopsWhenKillSwitchEngaged !== true ||
      list(plan.killSwitch?.exemptCrons).includes('41 4 * * 0'))
    f('storage-recovery-drift', '/crons', 'the weekly retention report must stop while the kill switch is engaged');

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
  addNamed(plan.metricsWorker?.name, '/metricsWorker/name', 'resource');
  list(plan.databases).forEach((d, i) => { addNamed(d?.name, `/databases/${i}/name`, 'resource'); addNamed(d?.binding, `/databases/${i}/binding`, 'binding'); });
  list(plan.buckets).forEach((b, i) => { addNamed(b?.name, `/buckets/${i}/name`, 'resource'); addNamed(b?.binding, `/buckets/${i}/binding`, 'binding'); });
  list(plan.queues).forEach((q, i) => { addNamed(q?.name, `/queues/${i}/name`, 'resource'); addNamed(q?.binding, `/queues/${i}/binding`, 'binding'); });
  list(plan.deadLetterQueues).forEach((q, i) => { addNamed(q?.name, `/deadLetterQueues/${i}/name`, 'resource'); addNamed(q?.metricsBinding?.binding, `/deadLetterQueues/${i}/metricsBinding/binding`, 'binding'); addNamed(q?.metricsBinding?.producerBinding, `/deadLetterQueues/${i}/metricsBinding/producerBinding`, 'binding'); });
  if (isObject(plan.ownerAlert)) addNamed(plan.ownerAlert.binding, '/ownerAlert/binding', 'binding');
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
  // Bindings and secret names share the Worker's env: each is used once.
  const bindings = new Map();
  for (const { value, path } of named.filter((n) => n.kind === 'binding')) {
    if (bindings.has(value)) f('duplicate-binding', path, `${JSON.stringify(value)} is also used at ${bindings.get(value)}; a binding or secret name is used once`);
    else bindings.set(value, path);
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
    if (!isSafePlaceholder(value)) f('placeholder-real-looking', path, `${JSON.stringify(value)} ${placeholderProblem(value)}${REAL_LOOKING_ID.test(value) ? ' (it looks like a real id)' : ''}`);
  }

  // --- Resource ids: unique, and not a name the approval steps reserve.
  const resources = planResources(plan);
  const resourceIdSeen = new Map();
  for (const r of resources) {
    if (r.id === '') continue;
    if (resourceIdSeen.has(r.id)) f('duplicate-resource-id', `${r.path}/id`, `${JSON.stringify(r.id)} is also the id of ${resourceIdSeen.get(r.id)}; each resource needs its own budget line and provision step`);
    else resourceIdSeen.set(r.id, r.path);
    if (PLAN_STEP_EXTRAS.includes(r.id)) f('duplicate-resource-id', `${r.path}/id`, `${JSON.stringify(r.id)} is reserved for an approval step`);
  }

  // --- Authority resources.
  for (const r of resources) {
    if (r.kind === 'access' || r.kind === 'email') continue;
    const entry = getPath(plan, r.path);
    const declared = entry?.authorityResource;
    if (!EXPECTED_AUTHORITY[r.kind].includes(declared) || !matrixResources.has(declared))
      f('authority-resource-mismatch', `${r.path}/authorityResource`, `a ${r.kind} must map to ${EXPECTED_AUTHORITY[r.kind].join(' or ')} of the authority matrix, found ${JSON.stringify(declared)}`);
  }

  // --- D1 bindings: read-only is a declaration that must name its enforcement; read-write carries none.
  list(plan.databases).forEach((d, i) => {
    if (!isObject(d)) return;
    if (d.bindingUse === 'read-write' && d.bindingEnforcement !== null && d.bindingEnforcement !== undefined) f('key-registry-writable-binding', `/databases/${i}/bindingEnforcement`, 'a read-write binding declares no read-only enforcement');
    if (d.authorityResource === KEY_REGISTRY_RESOURCE && plan.publicKeyRegistry?.database !== d.id) f('key-registry-writable-binding', `/databases/${i}/authorityResource`, `${JSON.stringify(d.id)} maps to ${KEY_REGISTRY_RESOURCE} but is not the registry's database`);
  });

  // --- Exposure.
  for (const [at, worker] of [['/worker', plan.worker], ['/metricsWorker', plan.metricsWorker]]) {
    if (worker?.workersDev === true) f('worker-public-url', `${at}/workersDev`, 'a workers.dev URL is reachable without Access');
    if (worker?.previewUrls === true) f('worker-public-url', `${at}/previewUrls`, 'preview URLs are reachable without Access');
    if (list(worker?.routes).length > 0) f('worker-public-url', `${at}/routes`, 'routes are chosen by the owner at approval; the plan declares none');
  }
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

  // --- Dead-letter retention, the metrics-only binding and the daily status (#601).
  const d1Ids = new Set(list(plan.databases).map((d) => d?.id).filter((id) => typeof id === 'string'));
  const cronExpressions = new Set(list(plan.crons).map((c) => c?.expression));
  const queueBindings = new Set(list(plan.queues).map((q) => q?.binding));
  const queueNames = new Set(list(plan.queues).map((q) => q?.name));
  const alertId = isObject(plan.ownerAlert) ? plan.ownerAlert.id : undefined;
  list(plan.deadLetterQueues).forEach((q, i) => {
    const path = `/deadLetterQueues/${i}`;
    const days = q?.messageRetentionDays;
    const retentionOk = Number.isInteger(days) && days >= 1 && days <= MAX_DLQ_RETENTION_DAYS;
    if (!retentionOk) f('dlq-retention-invalid', `${path}/messageRetentionDays`, `retention is a whole number of days from 1 to ${MAX_DLQ_RETENTION_DAYS} (the Queues maximum), found ${JSON.stringify(days)}`);
    const mb = q?.metricsBinding;
    if (!isObject(mb)) f('dlq-metrics-binding-invalid', `${path}/metricsBinding`, 'a dead-letter queue with no consumer needs a metrics binding, or its depth cannot be read');
    else {
      // Every queue binding can send, so the ingestion Worker holds none on this queue: it binds the metrics Worker instead.
      if (mb.kind !== 'service') f('dlq-metrics-binding-invalid', `${path}/metricsBinding/kind`, `a producer binding can send to the dead-letter queue; the ingestion Worker reads its metrics through a service binding, found ${JSON.stringify(mb.kind)}`);
      if (!isObject(plan.metricsWorker) || mb.service !== plan.metricsWorker.name) f('dlq-metrics-binding-invalid', `${path}/metricsBinding/service`, `${JSON.stringify(mb.service)} is not the plan's metricsWorker, the one Worker that holds the queue's producer binding`);
      if (mb.use !== 'metrics-only') f('dlq-metrics-binding-invalid', `${path}/metricsBinding/use`, `the dead-letter binding is used for metrics() only, found ${JSON.stringify(mb.use)}`);
      if (mb.sendCalls !== 'forbidden') f('dlq-metrics-binding-invalid', `${path}/metricsBinding/sendCalls`, 'no code sends to the dead-letter queue; send and sendBatch are forbidden on its binding');
      if (queueBindings.has(mb.binding)) f('dlq-metrics-binding-invalid', `${path}/metricsBinding/binding`, `${JSON.stringify(mb.binding)} is a queue producer binding a writer sends with; the metrics binding is separate`);
    }
    if (queueNames.has(q?.name)) f('dlq-metrics-binding-invalid', `${path}/name`, `${JSON.stringify(q?.name)} is also declared as a queue, so a writer would hold a producer that sends to the dead-letter queue`);
    const mon = q?.monitoring;
    if (!isObject(mon)) return f('dlq-unmonitored', `${path}/monitoring`, 'nothing records the depth and oldest-message age of the dead-letter queue, so messages would expire unseen');
    if (!cronExpressions.has(mon.cron)) f('dlq-unmonitored', `${path}/monitoring/cron`, `${JSON.stringify(mon.cron)} is not a cron of the plan`);
    if (!d1Ids.has(mon.database)) f('dlq-unmonitored', `${path}/monitoring/database`, `${JSON.stringify(mon.database)} is not a D1 database of the plan`);
    if (!isDailyCron(mon.cron)) f('dlq-unmonitored', `${path}/monitoring/cron`, `${JSON.stringify(mon.cron)} is not a once-a-day schedule (a fixed minute and hour, then * * *)`);
    for (const need of ['backlog-count', 'oldest-message-age-seconds', 'recorded-at']) if (!list(mon.records).includes(need)) f('dlq-unmonitored', `${path}/monitoring/records`, `the status row records ${need}`);
    const warn = mon.expiryWarningDays;
    // A message first seen just after one daily run is seen again at most one day later: the warning plus that day must come before expiry.
    if (!Number.isInteger(warn) || warn < 1 || (retentionOk && warn + DAILY_CRON_INTERVAL_DAYS >= days)) f('dlq-unmonitored', `${path}/monitoring/expiryWarningDays`, `the expiry warning plus the ${DAILY_CRON_INTERVAL_DAYS}-day cron interval must be below the retention (${JSON.stringify(days)} days), found ${JSON.stringify(warn)}`);
    if (alertId === undefined || mon.alert !== alertId) f('dlq-unmonitored', `${path}/monitoring/alert`, `the expiry warning goes to the owner alert ${JSON.stringify(alertId ?? null)}, found ${JSON.stringify(mon.alert)}`);
  });

  // --- The owner alert: one verified destination, codes and counts only, the address never in the repository.
  const alert = plan.ownerAlert;
  if (!isObject(alert)) f('owner-alert-invalid', '/ownerAlert', 'the plan declares no owner alert, so a dead-letter message near expiry or a reviewer engaging the kill switch would reach nobody');
  else {
    if (alert.destinationAddress !== OWNER_ALERT_PLACEHOLDER)
      f('placeholder-real-looking', '/ownerAlert/destinationAddress', `the destination address stays ${JSON.stringify(OWNER_ALERT_PLACEHOLDER)} in the repository${typeof alert.destinationAddress === 'string' && alert.destinationAddress.includes('@') ? '; found what looks like an email address' : ''}`);
    if (alert.recipients !== 'destination-address-only') f('owner-alert-invalid', '/ownerAlert/recipients', 'the binding sends to its one destination address only');
    if (alert.content !== 'codes-and-counts') f('owner-alert-invalid', '/ownerAlert/content', `alerts carry codes and counts only, found ${JSON.stringify(alert.content)}`);
    const missing = OWNER_ALERT_USES.filter((u) => !list(alert.uses).includes(u));
    if (missing.length) f('owner-alert-invalid', '/ownerAlert/uses', `the owner alert is not used for ${missing.join(', ')}`);
    if (alert.dlqAlertMaxPerDay !== 1) f('owner-alert-invalid', '/ownerAlert/dlqAlertMaxPerDay', `the dead-letter warning is sent at most once a day, found ${JSON.stringify(alert.dlqAlertMaxPerDay)}`);
    const vars = alert.addressVariables;
    if (!isObject(vars) || Object.keys(vars).length !== 2 || vars.from !== OWNER_ALERT_ADDRESS_VARIABLES.from || vars.to !== OWNER_ALERT_ADDRESS_VARIABLES.to)
      f('owner-alert-invalid', '/ownerAlert/addressVariables', `the sender and recipient are the Worker variables ${OWNER_ALERT_ADDRESS_VARIABLES.from} and ${OWNER_ALERT_ADDRESS_VARIABLES.to}, set at provisioning and never committed`);
  }

  // --- The public key registry (#599): a D1 table, written by the owner only, cached briefly.
  const reg = plan.publicKeyRegistry;
  if (!isObject(reg)) f('key-registry-missing', '/publicKeyRegistry', 'the plan does not say where the ingestion public keys live, or who may change them');
  else {
    if (!d1Ids.has(reg.database)) f('key-registry-database-unknown', '/publicKeyRegistry/database', `${JSON.stringify(reg.database)} is not a D1 database of the plan`);
    else {
      // A D1 binding covers the whole database and cannot be made read-only: the registry needs a database of its
      // own, bound only by a binding declared read-only (SELECT only), with a named test that enforces it.
      const i = list(plan.databases).findIndex((d) => d?.id === reg.database);
      const db = plan.databases[i];
      const at = `/databases/${i}`;
      if (db.bindingUse !== 'read-only') f('key-registry-writable-binding', `${at}/bindingUse`, `the registry database is bound ${JSON.stringify(db.bindingUse)}; its only binding is read-only`);
      const e = db.bindingEnforcement;
      if (!isObject(e) || e.allowedStatements !== 'select' || !Number.isInteger(e.enforcedBy) || typeof e.enforcement !== 'string' || e.enforcement.trim() === '')
        f('key-registry-writable-binding', `${at}/bindingEnforcement`, 'the read-only binding of the registry needs a declared SELECT-only enforcement and the issue that tests it');
      if (db.authorityResource !== KEY_REGISTRY_RESOURCE) f('key-registry-writable-binding', `${at}/authorityResource`, `the registry database holds only the registry (${KEY_REGISTRY_RESOURCE}), found ${JSON.stringify(db.authorityResource)}`);
      list(plan.databases).forEach((other, j) => {
        if (j === i || !isObject(other)) return;
        const same = (typeof other.name === 'string' && other.name.toLowerCase() === str(db.name).toLowerCase()) || (typeof other.databaseId === 'string' && other.databaseId === db.databaseId);
        if (same) f('key-registry-writable-binding', `/databases/${j}`, `${JSON.stringify(other.binding)} binds the registry's database too; no other binding reaches it`);
      });
    }
    if (reg.authorityResource !== KEY_REGISTRY_RESOURCE || !matrixResources.has(reg.authorityResource))
      f('authority-resource-mismatch', '/publicKeyRegistry/authorityResource', `the registry maps to ${KEY_REGISTRY_RESOURCE} of the authority matrix, found ${JSON.stringify(reg.authorityResource)}`);
    const writers = list(reg.writers);
    if (writers.length !== 1 || writers[0] !== 'owner') f('key-registry-writer-not-owner', '/publicKeyRegistry/writers', `only the owner writes the registry, found ${JSON.stringify(reg.writers)}`);
    writers.forEach((id, i) => {
      if (knownIdentity(id, `/publicKeyRegistry/writers/${i}`) && (id !== 'owner' || identities.get(id).kind !== 'human')) f('key-registry-writer-not-owner', `/publicKeyRegistry/writers/${i}`, `${id} may not write the registry; no machine identity can`);
    });
    for (const action of ['write', 'revoke']) {
      const holders = [...ruleHolders(action, KEY_REGISTRY_RESOURCE)].sort();
      if (canonicalJson(holders) !== canonicalJson(['owner'])) f('key-registry-writer-not-owner', '/publicKeyRegistry/writers', `the authority matrix grants ${action} on ${KEY_REGISTRY_RESOURCE} to ${JSON.stringify(holders)}; it must be the owner alone`);
    }
    const ttl = reg.maxCacheSeconds;
    const matrixTtl = matrix?.ingestion?.authentication?.keyManagement?.maxRegistryCacheSeconds;
    const bound = Number.isInteger(matrixTtl) ? Math.min(matrixTtl, MAX_KEY_CACHE_SECONDS) : MAX_KEY_CACHE_SECONDS;
    if (!Number.isInteger(ttl) || ttl < 1 || ttl > bound) f('key-registry-cache-unbounded', '/publicKeyRegistry/maxCacheSeconds', `the registry is cached for a whole number of seconds from 1 to ${bound}, so a revoked key is refused within that, found ${JSON.stringify(ttl)}`);
  }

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
    const ownerPath = list(plan.access.policies).some((p) => p?.action === 'allow' && list(p.include).some((inc) => inc?.kind === 'owner-login' && inc.identity === 'owner'));
    if (!ownerPath) f('access-owner-path-missing', '/access/policies', 'no allow policy lets the owner sign in, so nobody could release the kill switch or approve a replay');
  }

  // --- Crons.
  const crons = list(plan.crons);
  if (crons.length === 0) f('cron-missing', '/crons', 'the plan declares no cron trigger');
  if (crons.length > MAX_CRONS) f('cron-unbounded', '/crons', `at most ${MAX_CRONS} cron triggers, found ${crons.length}`);
  const expressionCount = new Map();
  for (const c of crons) expressionCount.set(c?.expression, (expressionCount.get(c?.expression) ?? 0) + 1);
  const monitorCrons = new Set(list(plan.deadLetterQueues).map((q) => q?.monitoring?.cron));
  const exemptCrons = [];
  crons.forEach((c, i) => {
    if (!isBoundedCron(c?.expression)) f('cron-unbounded', `/crons/${i}/expression`, `${JSON.stringify(c?.expression)} is not a fixed-minute schedule of at most one run an hour`);
    if (c?.stopsWhenKillSwitchEngaged === true) {
      if (c.killSwitchExemption !== undefined) f('cron-ignores-kill-switch', `/crons/${i}/killSwitchExemption`, 'a cron that stops for the kill switch carries no exemption');
      return;
    }
    // The one exception the owner approved: the read-only dead-letter check keeps running while
    // the switch is engaged, so dead-letter messages near expiry are still reported. It reads the
    // queue's metrics, writes the status row and may send the once-a-day expiry alert; nothing else.
    const at = `/crons/${i}`;
    const ex = c?.killSwitchExemption;
    if (c?.stopsWhenKillSwitchEngaged !== false || !isObject(ex)) return f('cron-ignores-kill-switch', `${at}/stopsWhenKillSwitchEngaged`, 'every cron run checks the kill switch first, unless it carries the owner-approved dead-letter check exemption');
    exemptCrons.push(c.expression);
    if (ex.task !== KILL_SWITCH_EXEMPT_TASK) f('cron-ignores-kill-switch', `${at}/killSwitchExemption/task`, `only the ${KILL_SWITCH_EXEMPT_TASK} task may run while the kill switch is engaged, found ${JSON.stringify(ex.task)}`);
    const allows = list(ex.allows);
    const extra = allows.filter((a) => !KILL_SWITCH_EXEMPT_ALLOWS.includes(a));
    if (!Array.isArray(ex.allows) || allows.length === 0 || extra.length || new Set(allows).size !== allows.length)
      f('cron-ignores-kill-switch', `${at}/killSwitchExemption/allows`, `the exempt run may do only ${KILL_SWITCH_EXEMPT_ALLOWS.join(', ')}${extra.length ? `; found ${extra.map((a) => JSON.stringify(a)).join(', ')}` : ''}`);
    const d = ex.decision;
    if (!(isObject(d) && d.by === 'owner' && identities.get('owner')?.kind === 'human' && isUtcTime(d.at) && typeof d.reference === 'string' && d.reference.trim().length > 0))
      f('cron-ignores-kill-switch', `${at}/killSwitchExemption/decision`, 'the exemption records the owner\'s decision: by "owner", a UTC time and a reference');
    if (!monitorCrons.has(c.expression)) f('cron-ignores-kill-switch', `${at}/expression`, `${JSON.stringify(c.expression)} is not the cron of any dead-letter queue's monitoring, so nothing ties the exempt run to the dead-letter check`);
    if (!isDailyCron(c.expression)) f('cron-ignores-kill-switch', `${at}/expression`, `the exempt run is once a day, found ${JSON.stringify(c.expression)}`);
    if (expressionCount.get(c.expression) > 1) f('cron-ignores-kill-switch', `${at}/expression`, `${JSON.stringify(c.expression)} is shared with another cron; the Worker tells runs apart by expression, so the exempt run needs its own`);
  });
  if (isObject(plan.killSwitch)) {
  const declared = list(plan.killSwitch.exemptCrons);
  if (plan.killSwitch.exemptCrons !== undefined && !Array.isArray(plan.killSwitch.exemptCrons)) f('cron-ignores-kill-switch', '/killSwitch/exemptCrons', 'the kill switch lists its exempt crons as an array');
  const sortedDeclared = [...declared].sort();
  const sortedExempt = [...exemptCrons].sort();
  if (JSON.stringify(sortedDeclared) !== JSON.stringify(sortedExempt))
    f('cron-ignores-kill-switch', '/killSwitch/exemptCrons', `the kill switch lists ${JSON.stringify(sortedDeclared)} as exempt crons, but the crons that keep running are ${JSON.stringify(sortedExempt)}`);
  }

  // --- Approval records, used by the budget and the approvals checks.
  const steps = list(plan.approvals?.steps);
  const hasRecord = (a) => isObject(a) && a.by === 'owner' && identities.get('owner')?.kind === 'human' && isUtcTime(a.at) && typeof a.reference === 'string' && a.reference.trim().length > 0;
  const approvedFor = (action, resource) => steps.some((s) => s?.action === action && list(s.resources).includes(resource) && s.status === 'approved' && hasRecord(s.approval));

  // --- Budget.
  const budget = isObject(plan.budget) ? plan.budget : {};
  const currency = budget.currency;
  const ceiling = budget.monthlyCeiling;
  const ceilingOk = isObject(ceiling) && typeof ceiling.amount === 'number' && Number.isFinite(ceiling.amount) && ceiling.amount >= 0;
  if (!ceilingOk) f('budget-ceiling-missing', '/budget/monthlyCeiling', 'a monthly ceiling with an amount is required');
  else if (ceiling.currency !== currency) f('budget-currency-mismatch', '/budget/monthlyCeiling/currency', `the ceiling is in ${ceiling.currency}, the budget in ${currency}`);
  if (ceilingOk) {
    // Only the owner sets a ceiling: a placeholder is 0, and an owner-set amount needs the owner's recorded spend approval.
    if (ceiling.status === 'placeholder' && ceiling.amount !== 0) f('owner-value-without-approval', '/budget/monthlyCeiling/amount', `a placeholder ceiling is 0, found ${ceiling.amount}`);
    if (ceiling.status !== 'placeholder' && !approvedFor('spend', 'budget'))
      f('owner-value-without-approval', '/budget/monthlyCeiling/status', `the ceiling is ${JSON.stringify(ceiling.status)} but no spend step for budget is approved with the owner's record`);
  }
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
      if (typeof source !== 'string' || !isRepositoryPath(source) || !source.startsWith(priceSourceDir) || !exists(source))
        f('estimate-basis-missing', `${path}/basis/source`, `an estimate cites a committed price record under ${priceSourceDir}; ${JSON.stringify(source)} is not one`);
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
    // A machine that engages needs a signed route: the engage-only ingestion kind, in its writer scope.
    const engageKind = ks.engageRequestKind;
    for (const id of list(ks.engage)) {
      if (identities.get(id)?.kind !== 'machine') continue;
      const writer = list(matrix?.ingestion?.writers).find((w) => w.identity === id);
      if (engageKind !== KILL_SWITCH_KIND || !list(matrix?.ingestion?.kinds).includes(engageKind) || !list(writer?.kinds).includes(engageKind))
        f('kill-switch-engage-not-authorized', '/killSwitch/engageRequestKind', `${id} engages with a signed ${KILL_SWITCH_KIND} request, but ${JSON.stringify(engageKind)} is not an ingestion kind it may post`);
    }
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
  const known = new Set([...resourceIds, ...PLAN_STEP_EXTRAS]);
  const stepIds = new Map();
  steps.forEach((s, i) => {
    const path = `/approvals/steps/${i}`;
    if (typeof s?.id === 'string') {
      if (stepIds.has(s.id)) f('approval-step-invalid', `${path}/id`, `${JSON.stringify(s.id)} is also the id of ${stepIds.get(s.id)}`);
      else stepIds.set(s.id, path);
    }
    list(s?.resources).forEach((r, j) => !known.has(r) && f('approval-step-invalid', `${path}/resources/${j}`, `${JSON.stringify(r)} is not a resource of the plan`));
    const a = s?.approval;
    if (s?.status === 'approved') {
      if (!hasRecord(a)) f('approval-without-record', path, 'an approved step needs the owner\'s record: by "owner", at (a real UTC time YYYY-MM-DDTHH:MM:SSZ) and a reference');
    } else if (a !== null && a !== undefined) f('approval-inconsistent', `${path}/approval`, 'a step that is not approved carries no approval record');
  });
  for (const id of new Set(resourceIds)) {
    const n = steps.filter((s) => s?.action === 'provision' && list(s.resources).includes(id)).length;
    if (n === 0) f('approval-step-missing', '/approvals/steps', `no provision step covers ${JSON.stringify(id)}`);
    if (n > 1) f('approval-step-invalid', '/approvals/steps', `${n} provision steps cover ${JSON.stringify(id)}; exactly one is required`);
  }
  const deployed = [...[plan.worker, plan.metricsWorker].map((w) => w?.id).filter((id) => typeof id === 'string'), 'crons', 'kill-switch'];
  for (const [action, resource] of [['spend', 'budget'], ['store-secret', 'secrets'], ...deployed.map((id) => ['deploy', id])]) {
    if (resource === 'secrets' && list(plan.secrets).length === 0) continue;
    if (!steps.some((s) => s?.action === action && list(s.resources).includes(resource))) f('approval-step-missing', '/approvals/steps', `no ${action} step covers ${resource}`);
  }

  // --- The example configuration.
  if (exampleSource !== null) checkExample(exampleSource, f, EXAMPLE_PATH, '/exampleConfig', expectedExamplePairs(plan));
  if (metricsExampleSource !== null) checkExample(metricsExampleSource, f, METRICS_EXAMPLE_PATH, '/metricsWorker/exampleConfig', expectedMetricsExamplePairs(plan));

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
const COMPARED_KEYS = new Set(['name', 'main', 'account_id', 'workers_dev', 'preview_urls', 'binding', 'database_name', 'database_id', 'bucket_name', 'queue', 'max_batch_size', 'max_batch_timeout', 'max_retries', 'dead_letter_queue', 'crons', 'destination_address', 'service']);
const EXTRA_KEYS = new Set(['compatibility_date', 'compatibility_flags', 'migrations_dir', 'routes']);
/** Where wrangler reads each extra key, and the shape its value must have. */
const EXTRA_KEY_RULES = {
  compatibility_date: { tables: [''], ok: (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && isUtcTime(`${v}T00:00:00Z`), shape: 'a real date YYYY-MM-DD' },
  compatibility_flags: { tables: [''], ok: (v) => Array.isArray(v) && v.length <= 16 && v.every((x) => /^[a-z][a-z0-9_]{0,63}$/.test(x)), shape: 'a list of at most 16 flag names (a-z, 0-9, _)' },
  migrations_dir: { tables: ['d1_databases'], ok: (v) => typeof v === 'string' && v.length <= 200 && isRepositoryPath(v) && /^[A-Za-z0-9_][A-Za-z0-9_./-]*$/.test(v), shape: 'a relative repository path' },
  routes: { tables: [''], ok: (v) => Array.isArray(v) && v.length === 0, shape: 'empty: the example has no routes' },
};

/** One table entry as text: its table and its compared keys, sorted, so a key is matched only inside the table it belongs to. */
function entryText(table, pairs) {
  const body = pairs.map(([k, v]) => `${k}=${JSON.stringify(v)}`).sort().join(', ');
  return `[${table}] ${body}`;
}

/**
 * The table entries the example file must hold for this plan, as sorted text:
 * the top level, [triggers], and one [[d1_databases]], [[r2_buckets]],
 * [[queues.producers]] and [[queues.consumers]] entry per plan resource, a
 * [[services]] entry per dead-letter metrics binding and a
 * [[send_email]] entry for the owner alert.
 */
export function expectedExamplePairs(plan) {
  const out = [];
  const entry = (table, pairs) => {
    const kept = pairs.filter(([, v]) => v !== undefined && v !== null);
    if (kept.length) out.push(entryText(table, kept));
  };
  entry('', [['name', plan.worker?.name], ['main', plan.worker?.main], ['account_id', plan.account?.id], ['workers_dev', plan.worker?.workersDev], ['preview_urls', plan.worker?.previewUrls]]);
  entry('triggers', [['crons', list(plan.crons).map((c) => c?.expression).filter((e) => typeof e === 'string').sort()]]);
  for (const d of list(plan.databases)) entry('d1_databases', [['binding', d?.binding], ['database_name', d?.name], ['database_id', d?.databaseId]]);
  for (const b of list(plan.buckets)) entry('r2_buckets', [['binding', b?.binding], ['bucket_name', b?.name]]);
  for (const q of list(plan.queues)) {
    entry('queues.producers', [['binding', q?.binding], ['queue', q?.name]]);
    entry('queues.consumers', [['queue', q?.name], ['max_batch_size', q?.maxBatchSize], ['max_batch_timeout', q?.maxBatchTimeoutSeconds], ['max_retries', q?.maxRetries], ['dead_letter_queue', q?.deadLetterQueue]]);
  }
  for (const q of list(plan.deadLetterQueues)) if (isObject(q?.metricsBinding)) entry('services', [['binding', q.metricsBinding.binding], ['service', q.metricsBinding.service]]);
  if (isObject(plan.ownerAlert)) entry('send_email', [['name', plan.ownerAlert.binding], ['destination_address', plan.ownerAlert.destinationAddress]]);
  return out.sort();
}

/**
 * The same for the metrics Worker's example file: its top level and one
 * [[queues.producers]] entry per dead-letter queue. Nothing else: no trigger,
 * database, bucket, consumer or service.
 */
export function expectedMetricsExamplePairs(plan) {
  const w = plan.metricsWorker;
  const kept = (pairs) => pairs.filter(([, v]) => v !== undefined && v !== null);
  return [
    entryText('', kept([['name', w?.name], ['main', w?.main], ['account_id', plan.account?.id], ['workers_dev', w?.workersDev], ['preview_urls', w?.previewUrls]])),
    ...list(plan.deadLetterQueues).filter((q) => isObject(q?.metricsBinding)).map((q) => entryText('queues.producers', kept([['binding', q.metricsBinding.producerBinding], ['queue', q?.name]]))),
  ].sort();
}

function checkExample(source, f, label, pointer, expected) {
  let entries;
  try {
    entries = readWranglerEntries(source, label, 'EXAMPLE_UNREADABLE');
  } catch (error) {
    if (!(error instanceof ResourcePlanError)) throw error;
    return f('example-config-drift', pointer, error.message);
  }
  const actual = [];
  for (const { table, line, pairs } of entries) {
    if (table.startsWith('env.')) f('example-config-drift', `${pointer}#L${line}`, `the example declares an environment table [${table}]; it has none`);
    const compared = [];
    for (const { key, value, line: at } of pairs) {
      const where = `${pointer}#L${at}`;
      if (COMPARED_KEYS.has(key)) {
        compared.push([key, key === 'crons' && Array.isArray(value) ? [...value].sort() : value]);
        if ((key === 'account_id' || key === 'database_id') && typeof value === 'string' && !isSafePlaceholder(value)) f('placeholder-real-looking', where, `${key} ${JSON.stringify(value)} ${placeholderProblem(value)}`);
        if (key === 'destination_address' && value !== OWNER_ALERT_PLACEHOLDER) f('placeholder-real-looking', where, `destination_address stays ${JSON.stringify(OWNER_ALERT_PLACEHOLDER)}; the owner's address never enters the repository`);
      } else if (EXTRA_KEYS.has(key)) {
        const rule = EXTRA_KEY_RULES[key];
        if (!rule.tables.includes(table)) f('example-config-drift', where, `${key} is read by wrangler only in ${rule.tables.map((t) => (t ? `[[${t}]]` : 'the top level')).join(', ')}, not in [${table}]`);
        else if (!rule.ok(value)) f('example-config-drift', where, `${key} must be ${rule.shape}`);
      } else f('example-config-drift', where, `the example sets ${key}, which the plan does not describe`);
    }
    if (table === 'send_email') {
      if (!pairs.some((p) => p.key === 'destination_address')) f('owner-alert-invalid', `${pointer}#L${line}`, 'a send_email binding without destination_address can send to any verified address');
      for (const p of pairs) if (ADDRESS_LIST_KEYS.has(p.key)) f('owner-alert-invalid', `${pointer}#L${p.line}`, `${p.key} widens the owner alert beyond its one destination address`);
    }
    if (compared.length) actual.push(entryText(table, compared));
    else if (table !== '' && !pairs.some((p) => EXTRA_KEYS.has(p.key))) f('example-config-drift', `${pointer}#L${line}`, `the table [${table}] holds nothing the plan describes`);
  }
  actual.sort();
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
  if (missing.length) f('example-config-drift', pointer, `the example lacks ${missing.join('; ')}`);
  if (extra.length) f('example-config-drift', pointer, `the example has ${extra.join('; ')}, which the plan does not`);
}

// ---------------------------------------------------------------------------
// The committed plan.

/**
 * Checks a plan against the tree at `root`: production names from the fixed
 * PRODUCTION_SOURCES (never from the plan), the committed authority matrix
 * (which must pass its own lint) and the example file at EXAMPLE_PATH. Fails
 * closed if the tree holds a Wrangler config that is not a listed source.
 * @param {any} plan @param {string} [root]
 * @param {{ listConfigs?: (root: string) => string[] }} [options] the config search (tests replace it)
 */
export function checkPlanInTree(plan, root = repoRoot, { listConfigs = findWranglerConfigs } = {}) {
  const readText = (path) => readFileSync(join(root, path), 'utf8');
  const matrix = JSON.parse(readText(MATRIX_PATH));
  const lint = lintMatrix(matrix);
  if (!lint.ok) throw new ResourcePlanError('MATRIX_INVALID', `${MATRIX_PATH} fails its lint: ${lint.violations.map((v) => v.invariant).join(', ')}`);
  const unlisted = listConfigs(root).filter((path) => !PRODUCTION_SOURCES.includes(path) && path !== EXAMPLE_PATH && path !== METRICS_EXAMPLE_PATH);
  if (unlisted.length) throw new ResourcePlanError('PRODUCTION_SOURCE_UNLISTED', `${unlisted.join(', ')}: a Wrangler config that is not in PRODUCTION_SOURCES; add it there (with a test) before checking`);
  const production = readProductionSources(readText, PRODUCTION_SOURCES);
  const readExample = (path) => {
    try {
      return readText(path);
    } catch (error) {
      throw new ResourcePlanError('EXAMPLE_UNREADABLE', `${path}: ${error.code ?? error.message}`);
    }
  };
  const exampleSource = readExample(EXAMPLE_PATH);
  const metricsExampleSource = readExample(METRICS_EXAMPLE_PATH);
  const exists = (path) => isRepositoryPath(path) && existsSync(join(root, path));
  return { plan, production, ...checkPlan(plan, { production, matrix, exampleSource, metricsExampleSource, exists }) };
}

/**
 * Reads the plan at `planPath` (relative to `root`) and checks it with checkPlanInTree.
 * @param {string} [root] @param {string} [planPath]
 */
export function checkCommittedPlan(root = repoRoot, planPath = PLAN_PATH) {
  let plan;
  try {
    plan = JSON.parse(readFileSync(join(root, planPath), 'utf8'));
  } catch (error) {
    throw new ResourcePlanError('PLAN_UNREADABLE', `${planPath}: ${error.code ?? error.message}`);
  }
  return checkPlanInTree(plan, root);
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
