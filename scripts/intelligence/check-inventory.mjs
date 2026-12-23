#!/usr/bin/env node
// Check inventory (SCENO-INT-01, #581): a read-only, revision-bound record of
// what the repository tree says about its own checks. See
// docs/intelligence/check-inventory.md.
//
// It reads a repository tree and writes one JSON document: every workflow
// (triggers, jobs, action pins), the ci-gate table and the jobs outside it,
// the required-check candidates of #457, which test files a workflow command
// runs, the D1 migration files and Durable Object migration tags, and the
// claims given as input. Nothing is fetched. Rulesets, branch protection and
// required checks are not in the tree, so their status is the literal
// "unknown" unless the owner supplies an export with `--settings`.
//
// Deterministic: the same tree and inputs give the same bytes. No clock, no
// randomness, no network. Object keys are sorted; arrays are sorted unless
// their order carries meaning (trigger filters, Durable Object migrations).
//
// Fail-closed: a workflow this reader cannot parse, an unreadable gate table,
// a bad revision or a bad input file stops the run with a named error
// (InventoryError.code) instead of an inventory with a hole in it.
//
// Usage:
//   node scripts/intelligence/check-inventory.mjs <tree> --revision <40-hex sha>
//     [--git-objects | --asserted-revision] [--claims <file>] [--settings <file>]
//     [--generated-at <ISO time>] [--out <file>] [--import | --no-import] [--strict]
// Exit status: 0 written; 1 `--strict` and there are findings; 2 an error.
//
// No npm dependencies: workflow-lint runs the tests without `npm ci`.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkAll } from '../ci/action-pins.mjs';
import { invokedScripts, runCommands, shellCalls, testFiles, trackedFiles, unrun } from '../ci/test-discovery.mjs';
import { assertValid, canonicalJson } from './json-schema.mjs';
import { YamlSubsetError, parseYaml } from './yaml-subset.mjs';

export const SCHEMA_ID = 'https://scenographist.invalid/intelligence/check-inventory-v1';
export const SCHEMA_VERSION = 1;
export const SCHEMA_PATH = 'schemas/intelligence/check-inventory.schema.json';
export const CLAIMS_SCHEMA_PATH = 'schemas/intelligence/check-inventory-claims.schema.json';
export const SETTINGS_SCHEMA_PATH = 'schemas/intelligence/check-inventory-settings.schema.json';

export const WORKFLOW_DIR = '.github/workflows';
export const GATE_WORKFLOW = '.github/workflows/ci.yml';
export const GATE_JOB = 'ci-gate';
export const GATE_MODULE = 'scripts/ci/gate.mjs';
export const DISCOVERY_MODULE = 'scripts/ci/test-discovery.mjs';
export const WRANGLER = 'wrangler.toml';
/** Wrangler configuration files this reader does not read. One in the tree stops the run. */
export const WRANGLER_UNREAD = ['wrangler.json', 'wrangler.jsonc'];
/** The branch #457 proposes to protect. An owner export for another branch decides nothing about it. */
export const PROTECTED_BRANCH = 'main';
/** The checks #457 proposes to require on main. Whether they are required is not in the tree. */
export const REQUIRED_CHECK_CANDIDATES = ['ci-gate', 'design-coverage', 'experience-geometry'];
export const UNKNOWN_SETTINGS_REASON = 'Rulesets, branch protection and required checks are repository settings. They are not in the repository tree and no --settings export was given.';
export const UNKNOWN_CLAIMS_REASON = 'No --claims input was given. Claims are never fetched.';

/** Every finding code the inventory can carry. A finding is data: the inventory is still written. */
export const FINDING_CODES = [
  'ACTION_NOT_PINNED',
  'ACTION_PIN_PROBLEM',
  'D1_DIR_UNEXPECTED_FILE',
  'GATE_JOB_ABSENT',
  'GATE_JOB_NOT_IN_TABLE',
  'GATE_NEEDS_MISMATCH',
  'GATE_TABLE_ABSENT',
  'GATE_TABLE_JOB_MISSING',
  'GATE_WORKFLOW_ABSENT',
  'JOB_TIMEOUT_MISSING',
  'REQUIRED_CHECK_CANDIDATE_ABSENT',
  'REQUIRED_CHECK_NAME_AMBIGUOUS',
  'REQUIRED_CHECK_NAME_MISMATCH',
  'REQUIRED_CHECK_PATH_FILTERED',
  'TEST_GAP_STALE',
  'TEST_NOT_RUN',
];

/** Every error code that stops the run. */
export const ERROR_CODES = [
  'BAD_GENERATED_AT',
  'BAD_REVISION',
  'CLAIMS_INVALID',
  'CLAIMS_UNREADABLE',
  'CLAIM_DUPLICATE_ISSUE',
  'GATE_TABLE_MISMATCH',
  'GATE_TABLE_UNREADABLE',
  'NO_WORKFLOWS',
  'OUTPUT_INVALID',
  'PACKAGE_JSON_UNREADABLE',
  'REVISION_MISMATCH',
  'SETTINGS_INVALID',
  'SETTINGS_PROVENANCE_MISSING',
  'SETTINGS_UNREADABLE',
  'TEST_GAP_UNREADABLE',
  'TREE_UNREADABLE',
  'USAGE',
  'WORKFLOW_SHAPE',
  'WORKFLOW_UNPARSEABLE',
  'WRANGLER_UNREADABLE',
];

/** An error that stops the inventory. `code` is one of ERROR_CODES. */
export class InventoryError extends Error {
  constructor(code, message, detail = {}) {
    super(`${code}: ${message}`);
    this.name = 'InventoryError';
    this.code = code;
    this.detail = detail;
  }
}

const REVISION = /^[0-9a-f]{40}$/;
const ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,3})?Z$/;
/** An ISO time in UTC that names a real instant: 2026-13-45T25:61:61Z has the shape but is no time. */
export function isIsoTime(text) {
  const m = typeof text === 'string' ? ISO_TIME.exec(text) : null;
  if (!m) return false;
  const [year, month, day, hour, minute, second] = m.slice(1).map(Number);
  const date = new Date(Date.UTC(2000, 0, 1));
  // Date.UTC maps years 0-99 to 1900-1999; setUTCFullYear does not.
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day && hour < 24 && minute < 60 && second < 60;
}
/** A timeout that is one GitHub expression and nothing else. */
const EXPRESSION = /^\$\{\{\s*(?!\}\})\S(?:(?!\}\})[\s\S])*\}\}$/;
/** A job name with a `${{ }}` expression in it is evaluated by GitHub, so it is not a fixed check name. */
const HAS_EXPRESSION = /\$\{\{/;

/**
 * The check names GitHub reports for a job whose own name is `name ?? id` but whose shape adds to it: a matrix
 * adds ` (<matrix values>)` per leg; a reusable-workflow call reports `<name> / <called job>` for each job of
 * the called workflow (read from the tree when the call is local, `<called job>` otherwise).
 */
function reportedCheckNames(job, workflows, seen = new Set()) {
  // An expression in a name is evaluated at run time, so it is shown as <expression>.
  const label = (j) => { const n = j.name ?? j.id; return n.includes('${{') ? '<expression>' : n; };
  const base = `${label(job)}${job.matrix ? ' (…)' : ''}`;
  if (job.reusableWorkflow === null) return [base];
  const local = job.reusableWorkflow.startsWith('./') ? workflows.find((w) => w.path === job.reusableWorkflow.slice(2)) : null;
  // GitHub chains the names of nested calls: "<caller> / <called> / <leaf>".
  if (!local || !local.jobs.length || seen.has(local.path)) return [`${base} / <called job>`];
  const inner = new Set(seen).add(local.path);
  return local.jobs.flatMap((c) => reportedCheckNames(c, workflows, inner).map((n) => `${base} / ${n}`));
}
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (list) => [...list].sort(byText);
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const readSchema = (path) => JSON.parse(readFileSync(join(repoRoot, path), 'utf8'));

// ---------------------------------------------------------------------------
// Trees: the one way the generator reads a repository.

/**
 * @typedef {object} Tree
 * @property {'directory'|'git-objects'|'memory'} kind
 * @property {string[]} paths repository-relative paths, sorted
 * @property {(path: string) => Buffer | null} read the bytes of a file, or null when it is not in the tree
 */

function git(cwd, args, options = {}) {
  return execFileSync('git', args, { cwd, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'], ...options });
}

/** True when `root` is the top level of a Git work tree. */
export function isGitTopLevel(root) {
  try {
    return realpathSync(git(root, ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()) === realpathSync(root);
  } catch {
    return false;
  }
}

function walk(root, dir = '') {
  const out = [];
  for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const path = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...walk(root, path));
    else if (entry.isFile()) out.push(path);
  }
  return out;
}

/**
 * The files of a directory. At the top level of a Git work tree these are the
 * tracked files (as scripts/ci/test-discovery.mjs lists them); anywhere else,
 * every file under the directory except `.git` and `node_modules`.
 * @returns {Tree}
 */
export function directoryTree(root) {
  if (!existsSync(root)) throw new InventoryError('TREE_UNREADABLE', `${root} does not exist`);
  const listed = isGitTopLevel(root) ? trackedFiles(root).filter((p) => existsSync(join(root, p))) : walk(root);
  const paths = sorted(listed);
  const known = new Set(paths);
  return { kind: 'directory', paths, read: (path) => (known.has(path) ? readFileSync(join(root, path)) : null) };
}

/**
 * The files of one commit, read from the Git objects of the repository at
 * `repo`. The work tree is not read, so the result is bound to the revision.
 * @returns {Tree}
 */
export function gitObjectTree(repo, revision) {
  if (!REVISION.test(revision ?? '')) throw new InventoryError('BAD_REVISION', `revision must be a full 40-character lowercase commit id, found ${JSON.stringify(revision ?? null)}`);
  let listing;
  try {
    const resolved = git(repo, ['rev-parse', '--verify', '--quiet', `${revision}^{commit}`], { encoding: 'utf8' }).trim();
    if (resolved !== revision) throw new Error(`resolves to ${resolved}`);
    listing = git(repo, ['ls-tree', '-r', '-z', '--name-only', revision], { encoding: 'utf8' });
  } catch (error) {
    throw new InventoryError('TREE_UNREADABLE', `commit ${revision} cannot be read from the Git objects of ${repo} (${String(error.message).split('\n')[0]})`);
  }
  const paths = sorted(listing.split('\0').filter(Boolean));
  const known = new Set(paths);
  const cache = new Map();
  return {
    kind: 'git-objects',
    paths,
    read(path) {
      if (!known.has(path)) return null;
      if (!cache.has(path)) cache.set(path, git(repo, ['cat-file', 'blob', `${revision}:${path}`]));
      return cache.get(path);
    },
  };
}

/** A tree held in memory: `files` maps a path to its text or bytes. @returns {Tree} */
export function memoryTree(files) {
  const map = new Map(Object.entries(files).map(([path, body]) => [path, Buffer.from(body)]));
  return { kind: 'memory', paths: sorted(map.keys()), read: (path) => map.get(path) ?? null };
}

/** A tree with some files replaced, added (text or bytes) or removed (null). @returns {Tree} */
export function overlayTree(tree, changes) {
  const map = new Map(Object.entries(changes).map(([path, body]) => [path, body === null ? null : Buffer.from(body)]));
  const paths = sorted(new Set([...tree.paths.filter((p) => map.get(p) !== null), ...[...map].filter(([, body]) => body !== null).map(([p]) => p)]));
  return { kind: 'memory', paths, read: (path) => (map.has(path) ? map.get(path) : tree.read(path)) };
}

/**
 * Checks that the work tree at `root` is the commit `revision` with no
 * change to a tracked file. Throws REVISION_MISMATCH otherwise.
 */
export function verifyWorktreeRevision(root, revision) {
  const head = git(root, ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (head !== revision) throw new InventoryError('REVISION_MISMATCH', `the work tree is at ${head}, not at --revision ${revision}`);
  const dirty = git(root, ['status', '--porcelain', '--untracked-files=no'], { encoding: 'utf8' }).trim();
  if (dirty) throw new InventoryError('REVISION_MISMATCH', `the work tree has ${dirty.split('\n').length} changed tracked file(s), so it is not --revision ${revision}`);
}

/** Wraps a tree so a section can say which bytes it was computed from. */
function recorder(tree) {
  const seen = new Map();
  return {
    read(path) {
      const bytes = tree.read(path);
      seen.set(path, bytes === null ? 'absent' : sha256(bytes));
      return bytes;
    },
    text(path) {
      const bytes = this.read(path);
      return bytes === null ? null : bytes.toString('utf8');
    },
    note(name, value) {
      seen.set(`(${name})`, value);
    },
    digest() {
      return sha256(canonicalJson(sorted(seen.keys()).map((k) => [k, seen.get(k)])));
    },
  };
}

// ---------------------------------------------------------------------------
// Workflows.

const stringList = (value, where) => {
  if (value === null || value === undefined) return [];
  const list = Array.isArray(value) ? value : [value];
  if (list.some((v) => typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean')) throw new InventoryError('WORKFLOW_SHAPE', `${where} must be a scalar or a list of scalars`);
  return list.map(String);
};

const TRIGGER_FILTERS = { branches: 'branches', 'branches-ignore': 'branchesIgnore', paths: 'paths', 'paths-ignore': 'pathsIgnore', tags: 'tags', 'tags-ignore': 'tagsIgnore', types: 'types' };

function triggers(on, file) {
  const blank = (event) => ({ event, branches: [], branchesIgnore: [], paths: [], pathsIgnore: [], tags: [], tagsIgnore: [], types: [], cron: [], otherKeys: [] });
  if (typeof on === 'string') return [blank(on)];
  if (Array.isArray(on)) return stringList(on, `${file}: on`).sort(byText).map(blank);
  if (!isPlainObject(on)) throw new InventoryError('WORKFLOW_SHAPE', `${file}: \`on\` must be an event name, a list of event names or a mapping`);
  return sorted(Object.keys(on)).map((event) => {
    const out = blank(event);
    const body = on[event];
    if (body === null) return out;
    if (event === 'schedule') {
      if (!Array.isArray(body) || body.some((row) => !isPlainObject(row) || typeof row.cron !== 'string' || Object.keys(row).length !== 1)) throw new InventoryError('WORKFLOW_SHAPE', `${file}: on.schedule must be a list of { cron } rows`);
      out.cron = body.map((row) => row.cron);
      return out;
    }
    if (!isPlainObject(body)) throw new InventoryError('WORKFLOW_SHAPE', `${file}: on.${event} must be empty or a mapping`);
    for (const key of sorted(Object.keys(body))) {
      if (Object.hasOwn(TRIGGER_FILTERS, key)) out[TRIGGER_FILTERS[key]] = stringList(body[key], `${file}: on.${event}.${key}`);
      else out.otherKeys.push(key);
    }
    return out;
  });
}

function permissions(value, where) {
  if (value === undefined) return null;
  if (typeof value === 'string') return [`*:${value}`];
  if (value === null) return [];
  if (!isPlainObject(value) || Object.values(value).some((v) => typeof v !== 'string')) throw new InventoryError('WORKFLOW_SHAPE', `${where}: permissions must be a word or a mapping of scope to level`);
  return sorted(Object.entries(value).map(([scope, level]) => `${scope}:${level}`));
}

/** How a `uses:` reference is pinned. */
export function classifyUses(uses) {
  if (uses.startsWith('./')) return { kind: 'local', action: uses, ref: null, pin: 'local' };
  if (uses.startsWith('docker://')) {
    const digest = /^(docker:\/\/[^@]+)@(sha256:[0-9a-f]{64})$/.exec(uses);
    return digest ? { kind: 'docker', action: digest[1], ref: digest[2], pin: 'digest' } : { kind: 'docker', action: uses, ref: null, pin: 'unpinned' };
  }
  const at = uses.lastIndexOf('@');
  if (at < 0) return { kind: 'repository', action: uses, ref: null, pin: 'unpinned' };
  const ref = uses.slice(at + 1);
  const pin = REVISION.test(ref) ? 'sha' : /^v?\d+(?:\.\d+){0,2}(?:[-+][0-9A-Za-z.-]+)?$/.test(ref) ? 'tag' : 'branch-or-other';
  return { kind: 'repository', action: uses.slice(0, at), ref, pin };
}

const PINNED = new Set(['sha', 'local', 'digest']);
const JOB_KEYS = new Set(['name', 'needs', 'if', 'timeout-minutes', 'runs-on', 'steps', 'uses', 'strategy', 'permissions']);

function jobEntry(id, body, file, pathFiltered) {
  const where = `${file}: jobs.${id}`;
  if (!isPlainObject(body)) throw new InventoryError('WORKFLOW_SHAPE', `${where} must be a mapping`);
  const reusable = body.uses ?? null;
  if (reusable !== null && typeof reusable !== 'string') throw new InventoryError('WORKFLOW_SHAPE', `${where}.uses must be a string`);
  const steps = body.steps ?? (reusable !== null ? [] : null);
  if (!Array.isArray(steps)) throw new InventoryError('WORKFLOW_SHAPE', `${where} needs a \`steps\` list or a \`uses\` reference`);
  const used = [];
  let runSteps = 0;
  steps.forEach((step, i) => {
    const hasUses = isPlainObject(step) && typeof step.uses === 'string';
    const hasRun = isPlainObject(step) && typeof step.run === 'string';
    if (hasUses === hasRun) throw new InventoryError('WORKFLOW_SHAPE', `${where}.steps[${i}] must have exactly one of \`uses\` and \`run\`, as a string`);
    if (hasUses) used.push(step.uses);
    else runSteps++;
  });
  if (reusable !== null) used.push(reusable);
  let runsOn = body['runs-on'] ?? null;
  if (isPlainObject(runsOn)) throw new InventoryError('WORKFLOW_SHAPE', `${where}.runs-on as a mapping (group, labels) is not read`);
  runsOn = stringList(runsOn, `${where}.runs-on`);
  if (!runsOn.length && reusable === null) throw new InventoryError('WORKFLOW_SHAPE', `${where} has no runs-on`);
  if (reusable !== null && Object.hasOwn(body, 'steps')) throw new InventoryError('WORKFLOW_SHAPE', `${where} has both \`uses\` (a reusable workflow) and \`steps\``);
  const timeout = body['timeout-minutes'] ?? null;
  // A positive number of minutes, or one ${{ }} expression. "30m", 0, -5 or true is not a timeout GitHub runs with.
  const timeoutOk = (typeof timeout === 'number' && Number.isFinite(timeout) && timeout > 0) || (typeof timeout === 'string' && EXPRESSION.test(timeout));
  if (timeout !== null && !timeoutOk) throw new InventoryError('WORKFLOW_SHAPE', `${where}.timeout-minutes must be a positive number of minutes or one \${{ }} expression, found ${JSON.stringify(timeout)}`);
  const condition = body.if ?? null;
  if (isPlainObject(condition) || Array.isArray(condition)) throw new InventoryError('WORKFLOW_SHAPE', `${where}.if must be a scalar`);
  const strategy = body.strategy ?? null;
  if (strategy !== null && !isPlainObject(strategy)) throw new InventoryError('WORKFLOW_SHAPE', `${where}.strategy must be a mapping`);
  const name = body.name ?? null;
  if (name !== null && typeof name !== 'string') throw new InventoryError('WORKFLOW_SHAPE', `${where}.name must be a string`);
  const counts = new Map();
  for (const uses of used) counts.set(uses, (counts.get(uses) ?? 0) + 1);
  return {
    id,
    name,
    needs: sorted(stringList(body.needs, `${where}.needs`)),
    if: condition === null ? null : String(condition),
    timeoutMinutes: timeout,
    runsOn,
    matrix: strategy !== null && Object.hasOwn(strategy, 'matrix'),
    permissions: permissions(body.permissions, where),
    reusableWorkflow: reusable,
    steps: steps.length,
    runSteps,
    actions: sorted(counts.keys()).map((uses) => ({ uses, pin: classifyUses(uses).pin, references: counts.get(uses) })),
    otherKeys: sorted(Object.keys(body).filter((k) => !JOB_KEYS.has(k))),
    routing: {
      workflowPathFiltered: pathFiltered,
      conditional: condition !== null,
      routed: condition !== null && /\bneeds\.changes\.outputs\.full\b/.test(String(condition)),
      gateClass: 'not-applicable',
    },
  };
}

const WORKFLOW_KEYS = new Set(['name', 'on', 'permissions', 'jobs']);

/** One workflow file as an inventory entry. Throws WORKFLOW_UNPARSEABLE or WORKFLOW_SHAPE. */
export function readWorkflow(path, bytes) {
  let doc;
  try {
    doc = parseYaml(bytes.toString('utf8'));
  } catch (error) {
    if (!(error instanceof YamlSubsetError)) throw error;
    throw new InventoryError('WORKFLOW_UNPARSEABLE', `${path}: ${error.message}`, { path, yamlCode: error.code, line: error.line });
  }
  if (!Object.hasOwn(doc, 'on')) throw new InventoryError('WORKFLOW_SHAPE', `${path}: no \`on\` key`);
  if (!isPlainObject(doc.jobs) || !Object.keys(doc.jobs).length) throw new InventoryError('WORKFLOW_SHAPE', `${path}: \`jobs\` must be a mapping with at least one job`);
  if (doc.name !== undefined && typeof doc.name !== 'string') throw new InventoryError('WORKFLOW_SHAPE', `${path}: \`name\` must be a string`);
  const on = triggers(doc.on, path);
  for (const [id, body] of Object.entries(doc.jobs)) {
    for (const need of isPlainObject(body) ? stringList(body.needs, `${path}: jobs.${id}.needs`) : []) {
      if (!Object.hasOwn(doc.jobs, need)) throw new InventoryError('WORKFLOW_SHAPE', `${path}: jobs.${id}.needs names ${JSON.stringify(need)}, which is not a job of the workflow`);
    }
  }
  // GitHub refuses a job that needs itself, or jobs that need each other through any chain.
  const state = new Map();
  const visit = (id, chain) => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'open') throw new InventoryError('WORKFLOW_SHAPE', `${path}: jobs.needs form a cycle: ${[...chain.slice(chain.indexOf(id)), id].join(' -> ')}`);
    state.set(id, 'open');
    const body = doc.jobs[id];
    for (const need of isPlainObject(body) ? stringList(body.needs, `${path}: jobs.${id}.needs`) : []) visit(need, [...chain, id]);
    state.set(id, 'done');
  };
  for (const id of Object.keys(doc.jobs)) visit(id, []);
  const pathFiltered = on.some((t) => t.paths.length > 0 || t.pathsIgnore.length > 0);
  return {
    path,
    sha256: sha256(bytes),
    name: doc.name ?? null,
    triggers: on,
    pathFiltered,
    permissions: permissions(doc.permissions, path),
    otherKeys: sorted(Object.keys(doc).filter((k) => !WORKFLOW_KEYS.has(k))),
    jobs: sorted(Object.keys(doc.jobs)).map((id) => jobEntry(id, doc.jobs[id], path, pathFiltered)),
  };
}

// ---------------------------------------------------------------------------
// Exported string lists of a module of the inspected tree (the gate table and
// the test gap).

/** Reads `export const NAME = ['a', 'b'];` from source text without running it. Null when the shape differs. */
export function staticStringList(source, name) {
  const m = new RegExp(`^export const ${name} = \\[([\\s\\S]*?)\\];`, 'm').exec(source);
  if (!m) return null;
  const body = m[1].split('\n').map((line) => line.replace(/^\s*\/\/.*$/, '')).join('\n');
  if (!/^\s*(?:'[^'\\\n]*'\s*,\s*)*(?:'[^'\\\n]*'\s*)?$/.test(body)) return null;
  return [...body.matchAll(/'([^'\\\n]*)'/g)].map((x) => x[1]);
}

/**
 * The string lists a module exports. With `importModules`, the module text is
 * imported from a data: URL (so it is the inspected tree's bytes that run,
 * not a file on disk) and compared with the static reading; a module that
 * cannot be imported that way falls back to the static reading alone.
 */
async function exportedLists(source, names, { importModules, mismatch, unreadable, path }) {
  const fixed = Object.fromEntries(names.map((n) => [n, staticStringList(source, n)]));
  let imported = null;
  if (importModules) {
    try {
      const module = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
      imported = Object.fromEntries(names.map((n) => [n, module[n]]));
    } catch {
      imported = null;
    }
  }
  const isList = (v) => Array.isArray(v) && v.every((s) => typeof s === 'string');
  if (imported && names.every((n) => isList(imported[n]))) {
    for (const n of names) {
      if (fixed[n] && canonicalJson(fixed[n]) !== canonicalJson(imported[n])) throw new InventoryError(mismatch, `${path}: importing ${n} gives ${JSON.stringify(imported[n])} but its source text reads ${JSON.stringify(fixed[n])}`);
    }
    return { source: 'import', lists: imported };
  }
  const missing = names.filter((n) => !fixed[n]);
  if (missing.length) throw new InventoryError(unreadable, `${path}: cannot read the exported list(s) ${missing.join(', ')}`);
  return { source: 'static-parse', lists: fixed };
}

// ---------------------------------------------------------------------------
// wrangler.toml: only the tables this inventory needs.

const CLASS_LISTS = new Set(['new_classes', 'new_sqlite_classes', 'deleted_classes']);
/** The keys that declare what this inventory records; any form of them but [[...]] tables is refused. */
const DECLARING_KEYS = new Set(['migrations', 'd1_databases']);

function tomlString(text, where) {
  const m = /^(?:"([^"\\]*)"|'([^']*)')$/.exec(text);
  if (!m) throw new InventoryError('WRANGLER_UNREADABLE', `${where}: expected a plain quoted string, found ${text}`);
  return m[1] ?? m[2];
}

function tomlStringArray(text, where) {
  const m = /^\[([\s\S]*)\]$/.exec(text);
  const items = m ? m[1].split(',').map((s) => s.trim()).filter(Boolean) : null;
  if (!items) throw new InventoryError('WRANGLER_UNREADABLE', `${where}: expected a list of strings, found ${text}`);
  return items.map((item) => tomlString(item, where));
}

const TOML_ESCAPES = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', e: '\x1b', '"': '"', '\\': '\\' };

/**
 * The text a one-line TOML string stands for: a literal '...' as written, a basic "..." with its
 * escapes read (\\uXXXX, \\UXXXXXXXX and the single-letter ones), so `"migr\\u0061tions"` reads as
 * migrations. An escape TOML does not define, or a code point that is not a scalar value, stops the run.
 */
export function decodeTomlQuoted(literal, where = WRANGLER) {
  if (literal.startsWith("'")) return literal.slice(1, -1);
  return literal.slice(1, -1).replace(/\\(x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|[\s\S])/g, (escape, body) => {
    if (body.length === 1) {
      if (!(body in TOML_ESCAPES)) throw new InventoryError('WRANGLER_UNREADABLE', `${where}: the escape ${escape} is not one wrangler's TOML parser reads`);
      return TOML_ESCAPES[body];
    }
    const code = Number.parseInt(body.slice(1), 16);
    if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) throw new InventoryError('WRANGLER_UNREADABLE', `${where}: the escape ${escape} is not a Unicode scalar value`);
    return String.fromCodePoint(code);
  });
}

/**
 * True when a value written inline (an inline table or list) sets `migrations` or
 * `d1_databases` at any depth, as in `env = { staging = { migrations = [ ... ] } }`.
 * Quoted keys count; any other string is blanked first, so `name = "migrations = x"` does not.
 */
function declaresInline(value, where) {
  const unquoted = value.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, (literal) => {
    const inner = decodeTomlQuoted(literal, where);
    return DECLARING_KEYS.has(inner) ? inner : '""';
  });
  return /(?:^|[{,.\s])(?:migrations|d1_databases)\s*=/.test(unquoted);
}

/** A D1 migrations_dir as a tree path, or WRANGLER_UNREADABLE when it leaves the tree. */
function migrationsDir(text, where) {
  const dir = tomlString(text, where).replace(/^\.\//, '').replace(/\/+$/, '');
  if (dir === '' || dir.startsWith('/') || /^[A-Za-z]:/.test(dir) || dir.split('/').some((part) => part === '..' || part === '.' || part === ''))
    throw new InventoryError('WRANGLER_UNREADABLE', `${where}: migrations_dir ${JSON.stringify(text)} is not a path inside the tree`);
  return dir;
}

/** Removes a trailing comment and reports the bracket depth left open, reading quotes. */
function tomlScan(text) {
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

/**
 * The D1 migration directories and Durable Object migrations wrangler.toml
 * declares, for the default environment and each `[env.<name>]`.
 */
export function readWrangler(source) {
  const d1 = [];
  const durable = [];
  let table = '';
  let current = null;
  // TOML refuses a key set twice in one table; wrangler would refuse the file, so this reader does too.
  let keys = new Set();
  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const where = `${WRANGLER}:${i + 1}`;
    if (/"""|'''/.test(lines[i])) throw new InventoryError('WRANGLER_UNREADABLE', `${where}: multi-line strings are not read`);
    let { text, depth, open } = tomlScan(lines[i]);
    if (open) throw new InventoryError('WRANGLER_UNREADABLE', `${where}: a string does not close on its line`);
    if (text.trim() === '') continue;
    const header = /^\s*(\[\[?)\s*([A-Za-z0-9_.-]+)\s*(\]\]?)$/.exec(text);
    if (header && header[1].length === header[3].length) {
      table = header[2];
      keys = new Set();
      const env = /^env\.([A-Za-z0-9_-]+)\./.exec(table)?.[1] ?? 'default';
      const leaf = table.replace(/^env\.[A-Za-z0-9_-]+\./, '');
      current = null;
      if (header[1] === '[' && DECLARING_KEYS.has(leaf)) throw new InventoryError('WRANGLER_UNREADABLE', `${where}: [${table}] as a single table is not read (only [[${leaf}]] tables are)`);
      if (header[1] === '[[' && leaf === 'migrations') {
        current = { kind: 'durable', entry: { environment: env, order: durable.filter((d) => d.environment === env).length + 1, tag: null, classes: [] } };
        durable.push(current.entry);
      } else if (header[1] === '[[' && leaf === 'd1_databases') {
        // wrangler's default when a database names no migrations_dir.
        current = { kind: 'd1', database: { dir: 'migrations' } };
        d1.push(current.database);
      }
      continue;
    }
    const pair = /^\s*([A-Za-z0-9_-]+|"[^"\\]*")\s*=\s*(.*)$/.exec(text);
    if (!pair) throw new InventoryError('WRANGLER_UNREADABLE', `${where}: neither a table header nor \`key = value\``);
    let value = pair[2];
    while (depth > 0) {
      if (++i >= lines.length) throw new InventoryError('WRANGLER_UNREADABLE', `${where}: a list or inline table does not close`);
      const next = tomlScan(lines[i]);
      if (next.open || /"""|'''/.test(lines[i])) throw new InventoryError('WRANGLER_UNREADABLE', `${WRANGLER}:${i + 1}: multi-line strings are not read`);
      value += ` ${next.text.trim()}`;
      depth += next.depth;
    }
    if (depth < 0) throw new InventoryError('WRANGLER_UNREADABLE', `${where}: unbalanced brackets`);
    const key = pair[1].replace(/^"|"$/g, '');
    if (keys.has(key)) throw new InventoryError('WRANGLER_UNREADABLE', `${where}: the key ${JSON.stringify(key)} is set twice in ${table ? `[${table}]` : 'the root table'}`);
    keys.add(key);
    // `migrations = [ { ... } ]` or `d1_databases = [ { ... } ]` in the root or an [env.<name>] table is
    // the inline form of the tables above. It is not read, so it stops the run instead of being dropped.
    if (current === null && DECLARING_KEYS.has(key) && (table === '' || /^env\.[A-Za-z0-9_-]+$/.test(table)))
      throw new InventoryError('WRANGLER_UNREADABLE', `${where}: ${key} written as \`${key} = ...\` is not read (only [[${table ? `${table}.` : ''}${key}]] tables are)`);
    // The same keys nested in an inline table, such as `env = { staging = { migrations = [...] } }` in the root
    // or `staging = { d1_databases = [...] }` under [env], are what wrangler reads as env.staging. Refused too.
    if (current === null && declaresInline(value, where))
      throw new InventoryError('WRANGLER_UNREADABLE', `${where}: ${key} is an inline value that sets migrations or d1_databases; only [[...migrations]] and [[...d1_databases]] tables are read`);
    if (current?.kind === 'durable') {
      if (key === 'tag') current.entry.tag = tomlString(value.trim(), where);
      else if (CLASS_LISTS.has(key)) current.entry.classes.push({ kind: key, names: tomlStringArray(value.trim(), where) });
      else throw new InventoryError('WRANGLER_UNREADABLE', `${where}: migration key ${JSON.stringify(key)} is not read (only tag, new_classes, new_sqlite_classes and deleted_classes are)`);
    } else if (current?.kind === 'd1' && key === 'migrations_dir') {
      current.database.dir = migrationsDir(value.trim(), where);
    }
  }
  for (const entry of durable) {
    if (entry.tag === null) throw new InventoryError('WRANGLER_UNREADABLE', `${WRANGLER}: a [[migrations]] table of environment ${entry.environment} has no tag`);
    entry.classes.sort((a, b) => byText(a.kind, b.kind));
  }
  durable.sort((a, b) => byText(a.environment, b.environment) || a.order - b.order);
  return { directories: sorted(new Set(d1.map((database) => database.dir))), durableObjects: durable };
}

// ---------------------------------------------------------------------------
// Inputs: claims and the owner's settings export.

/**
 * The first object key that occurs twice in one object of a JSON text, or null.
 * JSON.parse keeps the last value silently; an input that says two things is refused instead.
 * Call it only on text JSON.parse accepted.
 */
export function duplicateJsonKey(text) {
  const stack = [];
  let expectKey = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      let j = i + 1;
      while (text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      const top = stack.at(-1);
      if (top instanceof Set && expectKey) {
        const key = JSON.parse(text.slice(i, j + 1));
        if (top.has(key)) return key;
        top.add(key);
        expectKey = false;
      }
      i = j;
    } else if (ch === '{') {
      stack.push(new Set());
      expectKey = true;
    } else if (ch === '[') stack.push(null);
    else if (ch === '}' || ch === ']') stack.pop();
    else if (ch === ',') expectKey = stack.at(-1) instanceof Set;
  }
  return null;
}

function parseInput(raw, schemaPath, codes, label) {
  let data;
  const text = Buffer.from(raw).toString('utf8');
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new InventoryError(codes.unreadable, `${label} is not JSON (${error.message})`);
  }
  const duplicate = duplicateJsonKey(text);
  if (duplicate !== null) throw new InventoryError(codes.invalid, `${label}: the key ${JSON.stringify(duplicate)} occurs twice in one object`);
  return { data, check: () => {
    try {
      assertValid(readSchema(schemaPath), data, label);
    } catch (error) {
      if (error.code !== 'SCHEMA_VIOLATION') throw error;
      throw new InventoryError(codes.invalid, error.message.replace(/^SCHEMA_VIOLATION: /, ''), { errors: error.errors });
    }
  } };
}

/** The claims section from the bytes of a `--claims` file, or the "unknown" form when there is none. */
export function readClaims(raw) {
  if (raw === null || raw === undefined) return { source: 'none', sha256: null, reason: UNKNOWN_CLAIMS_REASON, items: [] };
  const { data, check } = parseInput(raw, CLAIMS_SCHEMA_PATH, { unreadable: 'CLAIMS_UNREADABLE', invalid: 'CLAIMS_INVALID' }, 'claims input');
  check();
  const seen = new Set();
  for (const claim of data.claims) {
    if (seen.has(claim.issue)) throw new InventoryError('CLAIM_DUPLICATE_ISSUE', `issue #${claim.issue} is claimed more than once in the claims input`, { issue: claim.issue });
    seen.add(claim.issue);
  }
  const items = [...data.claims].sort((a, b) => a.issue - b.issue).map(({ issue, session, baseSha, branch, scope }) => ({ issue, session, baseSha, branch, scope }));
  return { source: 'input-file', sha256: sha256(Buffer.from(raw)), reason: null, items };
}

/** The settings section from the bytes of a `--settings` file, or the "unknown" form when there is none. */
export function readSettings(raw) {
  if (raw === null || raw === undefined) return { status: 'unknown', reason: UNKNOWN_SETTINGS_REASON };
  const { data, check } = parseInput(raw, SETTINGS_SCHEMA_PATH, { unreadable: 'SETTINGS_UNREADABLE', invalid: 'SETTINGS_INVALID' }, 'settings input');
  const p = isPlainObject(data) ? data.provenance : null;
  if (!isPlainObject(p) || ['source', 'exportedBy', 'exportedAt', 'method'].some((k) => typeof p[k] !== 'string' || p[k].trim() === ''))
    throw new InventoryError('SETTINGS_PROVENANCE_MISSING', 'the settings input states enforcement without a complete provenance (source, exportedBy, exportedAt, method)');
  check();
  if (!isIsoTime(p.exportedAt)) throw new InventoryError('SETTINGS_INVALID', `settings input: provenance.exportedAt ${JSON.stringify(p.exportedAt)} is not a real UTC time`);
  const seen = new Set();
  for (const row of data.requiredChecks) {
    if (seen.has(row.check)) throw new InventoryError('SETTINGS_INVALID', `settings input: check ${JSON.stringify(row.check)} is listed twice`);
    seen.add(row.check);
    if (row.required !== (row.mechanism !== 'none')) throw new InventoryError('SETTINGS_INVALID', `settings input: check ${JSON.stringify(row.check)} must have a mechanism exactly when it is required`);
  }
  return {
    status: 'owner-supplied',
    sha256: sha256(Buffer.from(raw)),
    provenance: { source: p.source, exportedBy: p.exportedBy, exportedAt: p.exportedAt, method: p.method },
    branch: data.branch,
    requiredChecks: [...data.requiredChecks].sort((a, b) => byText(a.check, b.check)).map(({ check: name, required, mechanism }) => ({ check: name, required, mechanism })),
  };
}

// ---------------------------------------------------------------------------
// The inventory.

/**
 * Builds the inventory.
 * @param {object} input
 * @param {Tree} input.tree
 * @param {string} input.revision full commit id the tree is said to be
 * @param {'git-objects'|'worktree-verified'|'asserted'} [input.binding] how the tree is tied to the revision
 * @param {Buffer|string|null} [input.claims] bytes of the claims file
 * @param {Buffer|string|null} [input.settings] bytes of the owner's settings export
 * @param {string|null} [input.generatedAt] an ISO time to record; never read from the clock
 * @param {boolean} [input.importModules] import the gate and test-discovery modules of the tree (default true)
 */
export async function generateInventory({ tree, revision, binding = 'asserted', claims = null, settings = null, generatedAt = null, importModules = true }) {
  if (!REVISION.test(revision ?? '')) throw new InventoryError('BAD_REVISION', `revision must be a full 40-character lowercase commit id, found ${JSON.stringify(revision ?? null)}`);
  if (generatedAt !== null && !isIsoTime(generatedAt)) throw new InventoryError('BAD_GENERATED_AT', `generatedAt must look like 2026-12-19T00:00:00Z, found ${JSON.stringify(generatedAt)}`);
  const findings = [];
  const finding = (code, subject, message) => findings.push({ code, subject, message });

  // Workflows.
  const workflowPaths = tree.paths.filter((p) => p.startsWith(`${WORKFLOW_DIR}/`) && !p.slice(WORKFLOW_DIR.length + 1).includes('/') && /\.ya?ml$/.test(p));
  if (!workflowPaths.length) throw new InventoryError('NO_WORKFLOWS', `no workflow files under ${WORKFLOW_DIR}`);
  const workflowBytes = new Map(workflowPaths.map((p) => [p, tree.read(p)]));
  const workflows = workflowPaths.map((p) => readWorkflow(p, workflowBytes.get(p)));
  const workflowDigest = sha256(canonicalJson(workflows.map((w) => [w.path, w.sha256])));

  // Action pins: the structured reading of each reference, plus whatever scripts/ci/action-pins.mjs reports.
  const pins = checkAll(workflowPaths.map((p) => ({ file: p, text: workflowBytes.get(p).toString('utf8') })));
  const tagOf = new Map(pins.refs.map((r) => [`${r.action}@${r.sha}`, r.tag]));
  const actionMap = new Map();
  for (const w of workflows) {
    for (const job of w.jobs) {
      for (const a of job.actions) {
        const c = classifyUses(a.uses);
        if (!PINNED.has(c.pin)) finding('ACTION_NOT_PINNED', `${w.path}#${job.id}`, `${a.uses} is not pinned to a full commit SHA (pin: ${c.pin})`);
        const entry = actionMap.get(a.uses) ?? { uses: a.uses, kind: c.kind, action: c.action, ref: c.ref, pin: c.pin, tag: tagOf.get(a.uses) ?? null, references: 0, workflows: new Set() };
        entry.references += a.references;
        entry.workflows.add(w.path);
        actionMap.set(a.uses, entry);
      }
      if (job.timeoutMinutes === null && job.reusableWorkflow === null) finding('JOB_TIMEOUT_MISSING', `${w.path}#${job.id}`, 'the job has no timeout-minutes');
    }
  }
  for (const problem of pins.problems) finding('ACTION_PIN_PROBLEM', problem.replace(/:\s.*$/s, ''), problem.replace(/^[^:]+:\d+:\s/, ''));
  const actions = sorted(actionMap.keys()).map((k) => ({ ...actionMap.get(k), workflows: sorted(actionMap.get(k).workflows) }));

  // The ci-gate table.
  const gateRec = recorder(tree);
  const gateWorkflow = workflows.find((w) => w.path === GATE_WORKFLOW) ?? null;
  gateRec.read(GATE_WORKFLOW);
  const gateSource = gateRec.text(GATE_MODULE);
  let table = null;
  if (gateSource !== null) {
    const { source, lists } = await exportedLists(gateSource, ['ALWAYS', 'ROUTED'], { importModules, mismatch: 'GATE_TABLE_MISMATCH', unreadable: 'GATE_TABLE_UNREADABLE', path: GATE_MODULE });
    table = { path: GATE_MODULE, sha256: sha256(Buffer.from(gateSource)), source, always: sorted(lists.ALWAYS), routed: sorted(lists.ROUTED) };
    const twice = lists.ALWAYS.filter((j) => lists.ROUTED.includes(j));
    if (twice.length || new Set([...lists.ALWAYS, ...lists.ROUTED]).size !== lists.ALWAYS.length + lists.ROUTED.length) throw new InventoryError('GATE_TABLE_UNREADABLE', `${GATE_MODULE}: a job is listed twice in ALWAYS and ROUTED`);
  }
  const gateJob = gateWorkflow?.jobs.find((j) => j.id === GATE_JOB) ?? null;
  const gate = { workflow: GATE_WORKFLOW, workflowPresent: gateWorkflow !== null, job: GATE_JOB, jobPresent: gateJob !== null, table, needs: gateJob?.needs ?? [], jobsNotInTable: [], tableJobsWithoutJob: [], needsNotInTable: [], tableJobsNotNeeded: [], inputDigest: '' };
  if (!gateWorkflow) finding('GATE_WORKFLOW_ABSENT', GATE_WORKFLOW, 'the workflow that carries the gate is not in the tree');
  else {
    if (!gateJob) finding('GATE_JOB_ABSENT', `${GATE_WORKFLOW}#${GATE_JOB}`, 'the gate job is not in the workflow');
    if (!table) finding('GATE_TABLE_ABSENT', GATE_MODULE, 'the gate table module is not in the tree');
    const listed = new Set(table ? [...table.always, ...table.routed] : []);
    const ids = gateWorkflow.jobs.map((j) => j.id);
    for (const job of gateWorkflow.jobs) job.routing.gateClass = job.id === GATE_JOB ? 'gate' : table?.always.includes(job.id) ? 'always' : table?.routed.includes(job.id) ? 'routed' : 'unlisted';
    gate.jobsNotInTable = ids.filter((id) => id !== GATE_JOB && !listed.has(id));
    gate.tableJobsWithoutJob = sorted(listed).filter((id) => !ids.includes(id));
    if (table) {
      for (const id of gate.jobsNotInTable) finding('GATE_JOB_NOT_IN_TABLE', `${GATE_WORKFLOW}#${id}`, `job ${id} is in ${GATE_WORKFLOW} but not in the gate table of ${GATE_MODULE}, so ${GATE_JOB} does not decide on it`);
      for (const id of gate.tableJobsWithoutJob) finding('GATE_TABLE_JOB_MISSING', `${GATE_MODULE}#${id}`, `the gate table names ${id} but ${GATE_WORKFLOW} has no such job`);
      if (gateJob) {
        gate.needsNotInTable = gate.needs.filter((id) => !listed.has(id));
        gate.tableJobsNotNeeded = sorted(listed).filter((id) => !gate.needs.includes(id));
        for (const id of gate.needsNotInTable) finding('GATE_NEEDS_MISMATCH', `${GATE_WORKFLOW}#${GATE_JOB}`, `${GATE_JOB} needs ${id}, which the gate table does not list`);
        for (const id of gate.tableJobsNotNeeded) finding('GATE_NEEDS_MISMATCH', `${GATE_WORKFLOW}#${GATE_JOB}`, `the gate table lists ${id}, which ${GATE_JOB} does not need`);
      }
    }
  }
  gate.inputDigest = gateRec.digest();

  // Required-check candidates (#457). Enforcement is a repository setting.
  const settingsSection = readSettings(settings);
  // An export for another branch says nothing about the branch the candidates would protect.
  const forBranch = settingsSection.status === 'owner-supplied' && settingsSection.branch === PROTECTED_BRANCH;
  const supplied = new Map((forBranch ? settingsSection.requiredChecks : []).map((row) => [row.check, row]));
  const candidates = REQUIRED_CHECK_CANDIDATES.map((check) => {
    // GitHub reports a job's check under its name (its id when it has none); a job whose id matches but whose
    // name differs never reports `check`, so it does not make the candidate present. Nor does a job whose name
    // matches but whose shape changes the reported name: a matrix job reports one check per leg with a suffix,
    // and a reusable-workflow call reports `<name> / <called job>` for each job of the called workflow.
    const matched = [];
    for (const w of workflows) for (const j of w.jobs) {
      const reported = j.name ?? j.id;
      if (reported !== check) {
        if (j.id !== check) continue;
        const why = HAS_EXPRESSION.test(j.name)
          ? `its name ${JSON.stringify(j.name)} is an expression, so the check name is whatever it evaluates to and not a fixed ${check}`
          : `it reports the check name ${JSON.stringify(j.name)}`;
        finding('REQUIRED_CHECK_NAME_MISMATCH', check, `${w.path}#${j.id} has the id ${check} but ${why}, so a required check ${check} would never be reported by it`);
        continue;
      }
      if (j.matrix || j.reusableWorkflow !== null) {
        const shapes = [];
        if (j.matrix) shapes.push('a matrix job');
        if (j.reusableWorkflow !== null) shapes.push(`a call of the reusable workflow ${j.reusableWorkflow}`);
        const names = reportedCheckNames(j, workflows).map((n) => JSON.stringify(n)).join(', ');
        finding('REQUIRED_CHECK_NAME_MISMATCH', check, `${w.path}#${j.id} is named ${check} but is ${shapes.join(' and ')}, so GitHub reports ${names}, never ${check}, and a required check ${check} would never be reported by it`);
        continue;
      }
      matched.push({ w, j });
    }
    const jobs = matched.map(({ w, j }) => ({ workflow: w.path, job: j.id, reportedName: j.name ?? j.id, matrix: j.matrix, workflowPathFiltered: w.pathFiltered, events: w.triggers.map((t) => t.event) }));
    if (!jobs.length) finding('REQUIRED_CHECK_CANDIDATE_ABSENT', check, `no job in the tree reports the check ${check}, which #457 proposes to require`);
    if (jobs.length > 1) finding('REQUIRED_CHECK_NAME_AMBIGUOUS', check, `${jobs.length} jobs report the check name ${check} (${jobs.map((j) => `${j.workflow}#${j.job}`).join(', ')}); a required check of that name is satisfied by whichever reports, so one of them can stand in for the other`);
    for (const j of jobs) if (j.workflowPathFiltered) finding('REQUIRED_CHECK_PATH_FILTERED', check, `${j.workflow} is path-filtered: a required check a path filter skips stays pending`);
    const row = supplied.get(check);
    const enforcement = row
      ? { status: row.required ? 'required' : 'not-required', mechanism: row.mechanism, basis: 'owner-export' }
      : { status: 'unknown', reason: settingsSection.status === 'unknown' ? UNKNOWN_SETTINGS_REASON : !forBranch ? `The owner export is for branch ${settingsSection.branch}, not ${PROTECTED_BRANCH}.` : 'The owner export does not list this check.' };
    return { check, proposedBy: 457, present: jobs.length > 0, jobs, enforcement };
  });
  const requiredChecks = { candidates, settings: settingsSection, inputDigest: workflowDigest };

  // Test coverage, with the functions of scripts/ci/test-discovery.mjs.
  const testRec = recorder(tree);
  for (const p of workflowPaths) testRec.read(p);
  const workflowTexts = workflowPaths.map((p) => workflowBytes.get(p).toString('utf8'));
  let scripts = {};
  const packageJson = testRec.text('package.json');
  if (packageJson !== null) {
    try {
      scripts = JSON.parse(packageJson).scripts ?? {};
      if (!isPlainObject(scripts) || Object.values(scripts).some((v) => typeof v !== 'string')) throw new Error('`scripts` is not a mapping of strings');
    } catch (error) {
      throw new InventoryError('PACKAGE_JSON_UNREADABLE', `package.json: ${error.message}`);
    }
  }
  const vitest = {};
  for (const config of sorted(new Set(['vitest.config.ts', ...Object.values(scripts).flatMap((body) => [...body.matchAll(/--config\s+(\S+)/g)].map((m) => m[1]))]))) {
    const text = testRec.text(config);
    if (text !== null) vitest[config] = text;
  }
  const shell = {};
  const commands = workflowTexts.flatMap(runCommands);
  const queue = shellCalls([...commands, ...invokedScripts(commands, scripts).values(), ...Object.values(scripts)]);
  while (queue.length) {
    const path = queue.shift();
    if (path in shell) continue;
    const text = testRec.text(path);
    if (text === null) continue;
    shell[path] = text;
    queue.push(...shellCalls(text.split('\n')));
  }
  const testPaths = testFiles(tree.paths);
  testRec.note('test-files', sha256(testPaths.join('\0')));
  const notRun = sorted(unrun(testPaths, { workflows: workflowTexts, scripts, vitest, shell }));
  const discoverySource = testRec.text(DISCOVERY_MODULE);
  let gap = { path: DISCOVERY_MODULE, source: 'absent', declared: [] };
  if (discoverySource !== null) {
    const { source, lists } = await exportedLists(discoverySource, ['NOT_RUN_BY_CI'], { importModules, mismatch: 'TEST_GAP_UNREADABLE', unreadable: 'TEST_GAP_UNREADABLE', path: DISCOVERY_MODULE });
    gap = { path: DISCOVERY_MODULE, source, declared: sorted(lists.NOT_RUN_BY_CI) };
  }
  const tests = {
    files: testPaths.map((path) => ({ path, runByCi: !notRun.includes(path), declaredGap: gap.declared.includes(path) })),
    total: testPaths.length,
    run: testPaths.length - notRun.length,
    notRun,
    gap,
    undeclaredNotRun: notRun.filter((p) => !gap.declared.includes(p)),
    staleGap: gap.declared.filter((p) => !notRun.includes(p)),
    inputDigest: testRec.digest(),
  };
  for (const path of tests.undeclaredNotRun) finding('TEST_NOT_RUN', path, 'no command a workflow executes runs this test file, and NOT_RUN_BY_CI does not list it');
  for (const path of tests.staleGap) finding('TEST_GAP_STALE', path, 'NOT_RUN_BY_CI lists this file, but it is run or is not in the tree');

  // Migrations.
  const migrationRec = recorder(tree);
  for (const other of WRANGLER_UNREAD) {
    if (migrationRec.read(other) !== null) throw new InventoryError('WRANGLER_UNREADABLE', `${other} is in the tree; this reader reads only ${WRANGLER}, so its migrations would be missing`);
  }
  const wranglerSource = migrationRec.text(WRANGLER);
  const declared = wranglerSource === null ? { directories: [], durableObjects: [] } : readWrangler(wranglerSource);
  // wrangler applies the .sql files directly in a migrations directory. Anything else there is named, not counted.
  const underDir = tree.paths.filter((p) => declared.directories.some((dir) => p.startsWith(`${dir}/`)));
  const isMigration = (p) => declared.directories.some((dir) => p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/') && p.endsWith('.sql'));
  for (const path of underDir.filter((p) => !isMigration(p))) finding('D1_DIR_UNEXPECTED_FILE', path, 'a file in a D1 migrations directory that is not a .sql file directly in it; wrangler does not apply it and the inventory does not count it');
  const d1Files = underDir.filter(isMigration).map((path) => {
    const bytes = migrationRec.read(path);
    return { path, name: path.slice(path.lastIndexOf('/') + 1), bytes: bytes.length, sha256: sha256(bytes) };
  });
  const migrations = {
    wrangler: { path: WRANGLER, present: wranglerSource !== null, sha256: wranglerSource === null ? null : sha256(Buffer.from(wranglerSource)) },
    d1: { directories: declared.directories, count: d1Files.length, files: d1Files },
    durableObjects: declared.durableObjects,
    inputDigest: migrationRec.digest(),
  };

  const inventory = {
    schema: { id: SCHEMA_ID, version: SCHEMA_VERSION },
    generatedAt,
    revision: { sha: revision, binding },
    workflows,
    actions,
    gate,
    requiredChecks,
    tests,
    migrations,
    claims: readClaims(claims),
    findings: findings.sort((a, b) => byText(a.code, b.code) || byText(a.subject, b.subject) || byText(a.message, b.message)),
  };
  try {
    assertValid(readSchema(SCHEMA_PATH), inventory, 'generated inventory');
  } catch (error) {
    if (error.code !== 'SCHEMA_VIOLATION') throw error;
    throw new InventoryError('OUTPUT_INVALID', error.message.replace(/^SCHEMA_VIOLATION: /, ''), { errors: error.errors });
  }
  return inventory;
}

/** The exact bytes of an inventory file: sorted keys, two-space indent, one trailing newline. */
export function serializeInventory(inventory) {
  return `${canonicalJson(inventory, 2)}\n`;
}

/**
 * Compares a committed inventory with one generated now from the same inputs
 * (revision, claims, settings). A part is compared only when it was computed
 * from the same bytes in both: a workflow entry when its file hash is equal,
 * a section when its inputDigest is equal. Parts whose inputs changed are
 * listed under `skipped`, not compared. Returns { compared, skipped, differences }.
 */
export function compareInventories(committed, current) {
  const compared = [];
  const skipped = [];
  const differences = [];
  const check = (name, same, a, b) => {
    if (!same) return skipped.push(name);
    compared.push(name);
    if (canonicalJson(a) !== canonicalJson(b)) differences.push(name);
  };
  for (const key of ['schema', 'generatedAt', 'claims']) check(key, true, committed[key], current[key]);
  // The binding says how each tree was read, which may differ; the commit may not.
  check('revision.sha', true, committed.revision.sha, current.revision.sha);
  const now = new Map(current.workflows.map((w) => [w.path, w]));
  for (const w of committed.workflows) check(`workflows:${w.path}`, now.get(w.path)?.sha256 === w.sha256, w, now.get(w.path));
  for (const w of current.workflows) if (!committed.workflows.some((c) => c.path === w.path)) skipped.push(`workflows:${w.path}`);
  const sameWorkflows = committed.requiredChecks.inputDigest === current.requiredChecks.inputDigest;
  check('actions', sameWorkflows, committed.actions, current.actions);
  check('requiredChecks', sameWorkflows, committed.requiredChecks, current.requiredChecks);
  for (const key of ['gate', 'tests', 'migrations']) check(key, committed[key].inputDigest === current[key].inputDigest, committed[key], current[key]);
  check('findings', skipped.length === 0, committed.findings, current.findings);
  return { compared, skipped: sorted(skipped), differences };
}

// ---------------------------------------------------------------------------
// Command line.

const USAGE = 'usage: node scripts/intelligence/check-inventory.mjs <tree> --revision <40-hex sha> [--git-objects | --asserted-revision] [--claims <file>] [--settings <file>] [--generated-at <ISO time>] [--out <file>] [--import | --no-import] [--strict]';

/** Parses the command line. Throws USAGE on anything it does not know. */
export function parseArgs(argv) {
  const options = { tree: null, revision: null, gitObjects: false, asserted: false, claims: null, settings: null, generatedAt: null, out: null, importModules: null, strict: false };
  const valued = { '--revision': 'revision', '--claims': 'claims', '--settings': 'settings', '--generated-at': 'generatedAt', '--out': 'out' };
  const flags = { '--git-objects': ['gitObjects', true], '--asserted-revision': ['asserted', true], '--import': ['importModules', true], '--no-import': ['importModules', false], '--strict': ['strict', true] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (Object.hasOwn(valued, arg)) {
      if (i + 1 >= argv.length) throw new InventoryError('USAGE', `${arg} needs a value`);
      options[valued[arg]] = argv[++i];
    } else if (Object.hasOwn(flags, arg)) {
      const [key, value] = flags[arg];
      if (key === 'importModules' && options.importModules !== null && options.importModules !== value) throw new InventoryError('USAGE', '--import and --no-import exclude each other');
      options[key] = value;
    }
    else if (arg.startsWith('-')) throw new InventoryError('USAGE', `unknown option ${arg}`);
    else if (options.tree === null) options.tree = arg;
    else throw new InventoryError('USAGE', `unexpected argument ${arg}`);
  }
  if (options.tree === null) throw new InventoryError('USAGE', 'the tree path is missing');
  if (options.revision === null) throw new InventoryError('BAD_REVISION', '--revision is required');
  if (options.gitObjects && options.asserted) throw new InventoryError('USAGE', '--git-objects and --asserted-revision exclude each other');
  // Importing runs code of the inspected tree. A commit read from Git objects may be anyone's,
  // so with --git-objects nothing is imported unless --import asks for it.
  if (options.importModules === null) options.importModules = !options.gitObjects;
  return options;
}

/** Runs the command line. Returns { status, stdout, stderr } and writes `--out` when given. */
export async function run(argv) {
  try {
    const options = parseArgs(argv);
    if (!REVISION.test(options.revision)) throw new InventoryError('BAD_REVISION', `revision must be a full 40-character lowercase commit id, found ${JSON.stringify(options.revision)}`);
    const input = (path, code) => {
      if (path === null) return null;
      try {
        return readFileSync(path);
      } catch (error) {
        throw new InventoryError(code, `cannot read ${path} (${error.code ?? error.message})`);
      }
    };
    let tree;
    let binding;
    if (options.gitObjects) {
      tree = gitObjectTree(options.tree, options.revision);
      binding = 'git-objects';
    } else {
      tree = directoryTree(options.tree);
      binding = 'asserted';
      if (!options.asserted && isGitTopLevel(options.tree)) {
        verifyWorktreeRevision(options.tree, options.revision);
        binding = 'worktree-verified';
      }
    }
    const inventory = await generateInventory({
      tree,
      revision: options.revision,
      binding,
      claims: input(options.claims, 'CLAIMS_UNREADABLE'),
      settings: input(options.settings, 'SETTINGS_UNREADABLE'),
      generatedAt: options.generatedAt,
      importModules: options.importModules,
    });
    const text = serializeInventory(inventory);
    if (options.out !== null) writeFileSync(options.out, text);
    const summary = `check-inventory: ${inventory.workflows.length} workflow(s), ${inventory.workflows.reduce((n, w) => n + w.jobs.length, 0)} job(s), ${inventory.tests.total} test file(s), ${inventory.findings.length} finding(s) at ${options.revision} (${binding})`;
    const failed = options.strict && inventory.findings.length > 0;
    return { status: failed ? 1 : 0, stdout: options.out === null ? text : '', stderr: `${summary}\n${failed ? inventory.findings.map((f) => `  ${f.code} ${f.subject}: ${f.message}\n`).join('') : ''}` };
  } catch (error) {
    if (!(error instanceof InventoryError)) throw error;
    return { status: 2, stdout: '', stderr: `check-inventory: ${error.message}\n${error.code === 'USAGE' ? `${USAGE}\n` : ''}` };
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { status, stdout, stderr } = await run(process.argv.slice(2));
  process.stderr.write(stderr);
  process.stdout.write(stdout);
  process.exitCode = status;
}
