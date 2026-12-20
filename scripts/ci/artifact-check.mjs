#!/usr/bin/env node
// Checks the files an `actions/upload-artifact` step is about to publish
// (#467). Fails when:
//   - a report the artifact must carry is missing;
//   - a file is unexpected: outside the artifact's `only` list where it has
//     one, or of a kind that never belongs in an artifact (a symlink, a
//     non-regular file, an env / credential / key file, anything under .git);
//   - a file holds a sensitive marker: a synthetic canary string, a private
//     key header or a GitHub token shape.
// It writes `safe=true` to GITHUB_OUTPUT only when no unexpected file and no
// marker was found; the upload step runs on that output. A missing report
// fails this step but leaves `safe=true`, so a failed job still uploads what
// it wrote for diagnosis.
//
// Limits: bytes are read as they are on disk. Text inside a compressed
// container (zip, usdz, mvr, deflated PDF streams) or in UTF-16 is not seen.
//
// Usage: node scripts/ci/artifact-check.mjs <artifact> [--root <dir>]
//        <artifact> is a key of ARTIFACTS below; paths are relative to --root
//        (default: the working directory).

import { appendFileSync, closeSync, existsSync, lstatSync, openSync, readSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * One entry per upload in .github/workflows/ci.yml (artifact-check.test.mjs
 * holds the two together). `path` is the upload step's `path`; `require`
 * lists reports that must exist; `only`, where the file set is known exactly,
 * lists everything allowed. Directory artifacts without `only` are still
 * checked for the never-expected kinds and for markers; receiving-evidence
 * also has its own exact manifest (scripts/receiving/stage_evidence.py).
 */
export const ARTIFACTS = {
  'khronos-validation': {
    path: 'test-results/export-validation/*report.json',
    require: ['test-results/export-validation/khronos-report.json'],
    only: ['test-results/export-validation/*report.json'],
  },
  'studio-e2e-results': {
    path: 'test-results/public-summary.json',
    require: ['test-results/public-summary.json'],
    only: ['test-results/public-summary.json'],
  },
  'cad-readback': {
    path: 'test-results/cad/',
    require: ['test-results/cad/custom/readback.json', 'test-results/cad/templates/readback.json'],
  },
  'export-fixtures': { path: 'export-fixtures/', require: ['export-fixtures/expected.json'] },
  'receiving-blender': { path: 'receiving-evidence/', require: ['receiving-evidence/manifest.json'] },
  'publication-readback': { path: 'publication/', require: ['publication/*.json'] },
  // Intelligence sidecars (#588). Nothing is required: the sidecar is advisory,
  // and a missing record must never fail the job. `only` keeps the set exact.
  'intelligence-tests': {
    path: 'test-results/intelligence/',
    require: [],
    only: ['test-results/intelligence/manifest.json', 'test-results/intelligence/test-events-*.json'],
  },
  'intelligence-e2e': {
    path: 'test-results/intelligence/',
    require: [],
    only: ['test-results/intelligence/manifest.json', 'test-results/intelligence/browser-receipt-*.json'],
  },
};

/** Sensitive markers. Only the id is ever printed, never the matched text. */
export const MARKERS = [
  { id: 'synthetic-secret-marker', re: /SYNTHETIC-SECRET-MARKER/ },
  { id: 'canary', re: /PRIVATE-CANARY|TOKEN-CANARY-PRIVATE/ },
  { id: 'private-key', re: /-----BEGIN [A-Z ]{0,30}PRIVATE KEY-----/ },
  { id: 'github-token', re: /(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{22})/ },
];

// File names that never belong in an artifact, whatever the job.
const NEVER = [/^\.env(\..*)?$/, /^\.dev\.vars(\..*)?$/, /^\.npmrc$/, /^\.netrc$/, /^\.pypirc$/, /^id_(rsa|dsa|ecdsa|ed25519)(\..*)?$/, /\.(pem|key|p12|pfx|keystore)$/i, /^credentials(\.json)?$/];

/** `*` matches inside one path segment, `**` across segments. */
export function globToRegExp(glob) {
  const body = glob
    .split(/(\*\*|\*)/)
    .map((part) => (part === '**' ? '.*' : part === '*' ? '[^/]*' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('');
  return new RegExp(`^${body}$`);
}

const matchesAny = (path, globs) => globs.some((g) => globToRegExp(g).test(path));

/** Every entry under a directory, as paths relative to root; never follows a symlink. */
function walk(root, rel, out) {
  for (const entry of readdirSync(join(root, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = `${rel.replace(/\/$/, '')}/${entry.name}`;
    if (entry.isDirectory()) walk(root, path, out);
    else out.push(path);
  }
  return out;
}

/** The files an upload `path` selects: a directory (trailing /), a `*` glob in the last segment, or one file. */
export function listFiles(root, path) {
  if (path.endsWith('/')) return existsSync(join(root, path)) ? walk(root, path.slice(0, -1), []) : [];
  const slash = path.lastIndexOf('/');
  const dir = slash < 0 ? '.' : path.slice(0, slash);
  if (!path.slice(slash + 1).includes('*')) return existsSync(join(root, path)) ? [path] : [];
  if (dir.includes('*')) throw new Error(`unsupported path pattern ${path}`);
  if (!existsSync(join(root, dir))) return [];
  const re = globToRegExp(path);
  return readdirSync(join(root, dir))
    .sort()
    .map((name) => (slash < 0 ? name : `${dir}/${name}`))
    .filter((p) => re.test(p));
}

/** Marker ids found in one file. Read in chunks with an overlap, so size is bounded. */
export function scanFile(file) {
  const found = new Set();
  const fd = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(1 << 20);
    let tail = '';
    for (;;) {
      const n = readSync(fd, buffer, 0, buffer.length, null);
      if (n === 0) break;
      const text = tail + buffer.toString('latin1', 0, n);
      for (const m of MARKERS) if (!found.has(m.id) && m.re.test(text)) found.add(m.id);
      tail = text.slice(-256);
    }
  } finally {
    closeSync(fd);
  }
  return [...found];
}

/**
 * Checks one artifact. Returns { files, missing, unexpected, markers, problems, safe }.
 * `safe` is false when an unexpected file or a marker was found.
 */
export function checkArtifact(name, root = '.', specs = ARTIFACTS) {
  const spec = Object.hasOwn(specs, name) ? specs[name] : undefined;
  if (!spec) throw new Error(`unknown artifact ${JSON.stringify(name)}; known: ${Object.keys(specs).join(', ')}`);
  const files = listFiles(root, spec.path);
  const missing = spec.require.filter((glob) => !files.some((f) => globToRegExp(glob).test(f)));
  const unexpected = [];
  const markers = [];
  const top = spec.path.replace(/\/$/, '');
  if (spec.path.endsWith('/') && existsSync(join(root, top)) && lstatSync(join(root, top)).isSymbolicLink()) unexpected.push(`${top} (symlink)`);
  for (const file of files) {
    const stat = lstatSync(join(root, file));
    const segments = file.split('/');
    const base = segments[segments.length - 1];
    if (stat.isSymbolicLink()) unexpected.push(`${file} (symlink)`);
    else if (!stat.isFile()) unexpected.push(`${file} (not a regular file)`);
    else if (segments.includes('.git')) unexpected.push(`${file} (under .git)`);
    else if (NEVER.some((re) => re.test(base))) unexpected.push(`${file} (env, credential or key file)`);
    else if (spec.only && !matchesAny(file, spec.only)) unexpected.push(`${file} (not in this artifact's file list)`);
    if (stat.isFile()) for (const id of scanFile(join(root, file))) markers.push(`${file} (${id})`);
  }
  const problems = [...missing.map((m) => `missing report: ${m}`), ...unexpected.map((u) => `unexpected file: ${u}`), ...markers.map((m) => `sensitive marker: ${m}`)];
  return { files, missing, unexpected, markers, problems, safe: unexpected.length === 0 && markers.length === 0 };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const args = process.argv.slice(2);
  const rootAt = args.indexOf('--root');
  const root = rootAt >= 0 ? args.splice(rootAt, 2)[1] : '.';
  let result;
  let head;
  try {
    if (args.length !== 1 || !root) throw new Error('usage: artifact-check.mjs <artifact> [--root <dir>]');
    result = checkArtifact(args[0], root);
    head = `artifact ${args[0]}: ${result.files.length} file(s), ${result.problems.length} problem(s)`;
  } catch (error) {
    // No `safe` output is written: the upload step does not run.
    console.error(`artifact-check: ${error.message}`);
    process.exit(1);
  }
  // File names come from the artifact: keep them to one printable line each.
  result.problems = result.problems.map((p) => p.replace(/[^\x20-\x7e]+/g, '?').replace(/[`<>|]/g, '?').slice(0, 300));
  console.log(head);
  for (const p of result.problems) console.error(p);
  if (!result.safe) console.error('artifact-check: the artifact is not uploaded.');
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `safe=${result.safe}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${head}\n\n${result.problems.map((p) => `- ${p}`).join('\n')}\n`);
  process.exit(result.problems.length ? 1 : 0);
}
