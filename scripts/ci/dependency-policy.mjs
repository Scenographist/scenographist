import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const registerPath = 'policy/dependency-register.json';
export const quarantinePath = 'policy/quarantine-candidate.json';

const classes = ['BUILD', 'SELF-HOST', 'RENT', 'FORBIDDEN'];
const statuses = ['verified', 'unverified', 'restricted'];
// Approved by the owner on 22 December 2026: https://github.com/Scenographist/scenographist/issues/441#issuecomment-7968671689
const safeLicense = /^(?:0BSD|Apache-2\.0|BlueOak-1\.0\.0|BSD-[23]-Clause|CC0-1\.0|ISC|MIT|Unlicense|Zlib)$/;
// Every identifier must be on the list, so 'MIT OR GPL-3.0-only' still needs review.
const passes = license => typeof license === 'string'
  && license.replace(/[()]/g, ' ').trim().split(/\s+(?:AND|OR)\s+/).every(id => safeLicense.test(id.trim()));
const https = /^https:\/\/[^\s/]+/;
const date = /^\d{4}-\d{2}-\d{2}$/;
const sha = /^[a-f0-9]{64}$/;

export function validateRegister(register) {
  if (register.schema !== 1 || !Array.isArray(register.entries) || !Array.isArray(register.pendingLockEntries)
    || !Array.isArray(register.workflowRequirements)
    || !(register.lockEvidence === undefined || Array.isArray(register.lockEvidence))
    || !(register.devExceptions === undefined || Array.isArray(register.devExceptions))) {
    throw new Error('Invalid dependency register schema');
  }
  const ids = new Set();
  for (const entry of register.entries) {
    if (!entry.id || ids.has(entry.id) || !entry.version || !classes.includes(entry.class)
      || !entry.runsIn || !statuses.includes(entry.status)
      || !(entry.license === null || typeof entry.license === 'string')
      || !https.test(entry.source ?? '')
      || (entry.status === 'verified' && (!entry.license || !date.test(entry.checkedOn ?? '')))
      || (entry.ownerDecision && !https.test(entry.ownerDecision))
      || (entry.status === 'restricted' && !entry.ownerDecision)) {
      throw new Error(`Invalid dependency entry: ${entry.id}`);
    }
    ids.add(entry.id);
  }
  for (const row of register.pendingLockEntries) {
    if (!Array.isArray(row) || row.length !== 4 || !row[0].startsWith('node_modules/')
      || typeof row[1] !== 'string' || !(row[2] === null || typeof row[2] === 'string')
      || !(row[3] === null || typeof row[3] === 'string')) throw new Error('Invalid pending lock entry');
  }
  const evidenced = new Set();
  for (const row of register.lockEvidence ?? []) {
    if (!row.path?.startsWith('node_modules/') || evidenced.has(row.path) || !row.version || !row.license
      || !/^sha512-/.test(row.integrity ?? '') || !https.test(row.source ?? '') || !date.test(row.checkedOn ?? '')
      || !(row.licenseFile === null ? row.licenseFileSha256 === null : row.licenseFile && sha.test(row.licenseFileSha256 ?? ''))) {
      throw new Error(`Invalid lock evidence: ${row.path}`);
    }
    evidenced.add(row.path);
  }
  const excepted = new Set();
  for (const row of register.devExceptions ?? []) {
    if (!row.path?.startsWith('node_modules/') || excepted.has(row.path) || !row.version || !row.license
      || !/^sha512-/.test(row.integrity ?? '') || !https.test(row.ownerDecision ?? '') || !date.test(row.decidedOn ?? '')) {
      throw new Error(`Invalid development exception: ${row.path}`);
    }
    excepted.add(row.path);
  }
}

// An owner exception for one exact package, valid only while the lockfile marks
// it as a development dependency.
const devException = (path, pkg, exceptions) => {
  const row = exceptions.get(path);
  return Boolean(row) && pkg.dev === true && row.version === pkg.version
    && row.license === pkg.license && row.integrity === pkg.integrity;
};

// Licence evidence stands in only for a missing lockfile licence, and only for
// the exact published bytes it was read from. A changed version, tarball or
// integrity hash makes the package unresolved again.
function lockLicense(path, pkg, evidence) {
  if (pkg.license) return pkg.license;
  const row = evidence.get(path);
  return row && row.version === pkg.version && row.integrity === pkg.integrity && row.source === pkg.resolved
    ? row.license : null;
}

export function lockReport(lock, register) {
  if (lock.lockfileVersion !== 3 || !lock.packages || !lock.packages['']) throw new Error('Expected npm lockfile v3');
  const flagged = new Set(register.entries.filter(entry => entry.reviewIssue).map(entry => entry.id));
  const accepted = new Set(register.entries.filter(entry => entry.status !== 'unverified'
    && entry.ownerDecision && entry.license && entry.class !== 'FORBIDDEN')
    .map(entry => JSON.stringify([entry.id, entry.version, entry.license])));
  const evidence = new Map((register.lockEvidence ?? []).map(row => [row.path, row]));
  const exceptions = new Map((register.devExceptions ?? []).map(row => [row.path, row]));
  const report = { lockfile: 0, evidence: 0, accepted: 0, unresolved: [] };
  for (const [path, pkg] of Object.entries(lock.packages)) {
    if (!path) continue;
    const id = pkg.name ?? path.split('node_modules/').at(-1);
    const license = lockLicense(path, pkg, evidence);
    if (accepted.has(JSON.stringify([id, pkg.version, license]))
      || (devException(path, pkg, exceptions) && !flagged.has(id))) report.accepted++;
    else if (passes(license) && !flagged.has(id)) report[pkg.license ? 'lockfile' : 'evidence']++;
    else report.unresolved.push([path, pkg.version ?? '', pkg.license ?? null, pkg.integrity ?? null]);
  }
  return report;
}

export const lockFindings = (lock, register) => lockReport(lock, register).unresolved;

// Older packages use `licenses: [{ type }]`. Only a single stated licence counts.
function statedLicense({ license, licenses }) {
  if (typeof license === 'string') return license;
  return Array.isArray(licenses) && licenses.length === 1 && typeof licenses[0]?.type === 'string' ? licenses[0].type : null;
}

const licenseFileName = /^(?:licen[cs]e|copying)(?:[.-].*)?$/i;

// Reads the licence that an installed package states about itself. `npm ci` has
// already checked each tarball against the lockfile's integrity hash, so in CI
// these are the published bytes. Needs no network.
export function installedLicense(path, root = '.') {
  const dir = join(root, path);
  const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  const licenseFile = readdirSync(dir).filter(name => licenseFileName.test(name)).sort()[0] ?? null;
  return {
    version: manifest.version,
    license: statedLicense(manifest),
    licenseFile,
    licenseFileSha256: licenseFile && createHash('sha256').update(readFileSync(join(dir, licenseFile))).digest('hex'),
  };
}

export function installedFindings(register, read = installedLicense) {
  return (register.lockEvidence ?? []).flatMap(row => {
    let seen;
    try { seen = read(row.path); }
    catch (error) { return [`${row.path}: cannot read the installed package (${error.code ?? error.message})`]; }
    return ['version', 'license', 'licenseFile', 'licenseFileSha256'].filter(field => seen[field] !== row[field])
      .map(field => `${row.path}: ${field} is ${seen[field]}, recorded as ${row[field]}`);
  });
}

export function bundleFindings(bundle, register) {
  if (bundle.schema !== 1 || !Array.isArray(bundle.components) || !bundle.components.length) {
    throw new Error('Expected a nonempty bundle component inventory');
  }
  return bundle.components.flatMap(component => {
    const { id, version, license, kind } = component;
    const entry = register.entries.find(row => row.id === id && row.version === version && row.license === license);
    if (kind !== 'linked' && kind !== 'separate-process') return [`${id}: invalid linkage`];
    if (!entry || entry.status === 'unverified' || entry.class === 'FORBIDDEN' || !license) return [`${id}@${version}: needs verified licence evidence`];
    if (kind === 'linked' && /\b(?:A?GPL|LGPL|MPL)(?:[-v\d]|\b)/i.test(license)) return [`${id}: copyleft-linked component`];
    if ((!passes(license) || entry.reviewIssue) && !entry.ownerDecision) return [`${id}: needs recorded owner decision`];
    return [];
  });
}

// Handles the repository's literal apt/pip workflow installs. Requirement
// files carry the Python inventory. Scripted installers need separate evidence.
export function workflowToolFindings(source, register) {
  const aptNames = new Set(register.entries.map(entry => entry.installName).filter(Boolean));
  const pythonNames = new Set(register.entries.map(entry => entry.id.toLowerCase()));
  const requirements = new Set(register.workflowRequirements);
  const problems = [];
  const commands = source.replace(/\\\r?\n\s*/g, ' ').split(/\r?\n/);
  for (const command of commands) {
    if (command.trimStart().startsWith('#')) continue;
    for (const match of command.matchAll(/\b(apt-get|apt|pip3?|pipx) install[ \t]+([^|&;#]+)/g)) {
      const apt = match[1].startsWith('apt');
      const tokens = match[2].trim().split(/\s+/);
      for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        if (!apt && (token === '-r' || token === '--requirement')) {
          const path = tokens[++i];
          if (!requirements.has(path)) problems.push(`undeclared Python requirements: ${path ?? '(missing path)'}`);
        } else if (!(apt ? ['-y', '--no-install-recommends'] : ['--require-hashes']).includes(token)) {
          const name = token.split(/[=<>!~[]/, 1)[0];
          if (!(apt ? aptNames : pythonNames).has(name.toLowerCase())) {
            problems.push(`undeclared workflow tool: ${token}`);
          }
        }
      }
    }
  }
  return problems;
}

const runtimePath = /^(?:(?:worker|server|client\/src|shared|gpu|native|script|intelligence-worker\/src)\/.*\.(?:[cm]?[jt]sx?|py|toml|sh|rs|ya?ml|lock|txt)|(?:.*\/)?wrangler[^/]*\.toml|\.dev\.vars\.example|package\.json|\.replit|gpu\/.*\/Dockerfile)$/;
const hostedReference = /(?:\b(?:api\.(?:meshy\.ai|worldlabs\.ai|runpod\.ai|openai\.com|zoo\.dev)|openapi\.tripo3d\.ai|router\.huggingface\.co|generativelanguage\.googleapis\.com|gateway\.ai\.cloudflare\.com)\b|\b(?:MESHY|TRIPO|WORLD_LABS|WORLDLABS|RUNPOD|OPENAI|HUGGINGFACE|ZOO|GEMINI)_[A-Z_]*(?:KEY|TOKEN)\b|\bAI_GATEWAY_ID\b|\[ai\]|\benv\s*\.\s*AI\b|['"](?:openai|@google\/generative-ai|@huggingface\/inference)['"]|\b(?:dev:legacy|build:legacy|dist\/index\.cjs)\b)/;

export function scanRuntime(paths, read) {
  return paths.filter(path => runtimePath.test(path)).flatMap(path => {
    const source = read(path);
    if (!hostedReference.test(source.toString('utf8'))) return [];
    return [{ path, sha256: createHash('sha256').update(source).digest('hex') }];
  });
}

export function quarantineFindings(baseline, observed, previous = baseline) {
  const issues = [];
  const current = new Map();
  const older = new Map(previous.map(entry => [entry.path, entry.sha256]));
  for (const entry of baseline) {
    if (!entry.path || !sha.test(entry.sha256 ?? '') || !entry.reason || current.has(entry.path)) {
      issues.push(`${entry.path}: invalid quarantine entry`);
    }
    current.set(entry.path, entry.sha256);
    if (older.get(entry.path) !== entry.sha256) issues.push(`${entry.path}: new or changed pinned entry`);
  }
  const found = new Map(observed.map(entry => [entry.path, entry.sha256]));
  for (const [path, digest] of found) {
    if (current.get(path) !== digest) issues.push(`${path}: new reference or changed bytes`);
  }
  for (const path of current.keys()) {
    if (!found.has(path)) issues.push(`${path}: remove obsolete entry`);
  }
  return issues;
}

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' });
}

function main() {
  const args = process.argv.slice(2);
  const mode = args.shift();
  const readJson = path => JSON.parse(readFileSync(path, 'utf8'));
  const register = readJson(registerPath);
  validateRegister(register);
  if (mode === 'bundle' && args.length === 1) {
    const findings = bundleFindings(readJson(args[0]), register);
    for (const finding of findings) console.error(finding);
    return findings.length ? 1 : 0;
  }
  if (mode === 'installed' && !args.length) {
    const findings = installedFindings(register);
    for (const finding of findings) console.error(finding);
    console.log(`Licence evidence: ${(register.lockEvidence ?? []).length} packages checked against node_modules, ${findings.length} differences`);
    return findings.length ? 1 : 0;
  }
  if (!['ci', 'strict'].includes(mode) || args.length > 1) throw new Error('Usage: dependency-policy.mjs ci|strict [git-base], installed, or bundle <inventory.json>');
  const base = args[0];
  const lock = readJson('package-lock.json');
  const report = lockReport(lock, register);
  const pending = report.unresolved;
  const baseline = new Set(register.pendingLockEntries.map(row => JSON.stringify(row)));
  // Compare against the base on later changes so editing the snapshot cannot
  // approve a new unresolved entry. The introducing PR establishes it.
  if (base && git('ls-tree', '--name-only', base, registerPath).trim()) {
    const previous = new Set(JSON.parse(git('show', `${base}:${registerPath}`)).pendingLockEntries.map(row => JSON.stringify(row)));
    for (const row of baseline) if (!previous.has(row)) throw new Error(`Unresolved dependency snapshot grew: ${row}`);
  }
  const fresh = pending.filter(row => !baseline.has(JSON.stringify(row)));
  console.log(`npm lock: ${report.lockfile} pass on the lockfile licence, ${report.evidence} on dated package evidence, ${report.accepted} on an owner decision; ${pending.length} unresolved, ${fresh.length} new or changed`);
  for (const [path, version, license] of mode === 'strict' ? pending : fresh) console.error(`${path}@${version}: ${license ?? 'no licence in lock'} needs review`);
  const quarantine = readJson(quarantinePath);
  if (quarantine.schema !== 1 || !Array.isArray(quarantine.entries)) throw new Error('Invalid quarantine schema');
  const previous = base && git('ls-tree', '--name-only', base, quarantinePath).trim()
    ? JSON.parse(git('show', `${base}:${quarantinePath}`)).entries : quarantine.entries;
  const paths = git('ls-files', '-z').split('\0').filter(Boolean);
  const workflowDrift = paths.filter(path => /^\.github\/workflows\/.*\.ya?ml$/.test(path))
    .flatMap(path => workflowToolFindings(readFileSync(path, 'utf8'), register).map(finding => `${path}: ${finding}`));
  for (const finding of workflowDrift) console.error(finding);
  const tracked = new Set(paths);
  for (const path of register.workflowRequirements) {
    if (!tracked.has(path)) throw new Error(`Declared Python requirements file is missing: ${path}`);
  }
  const observed = scanRuntime(paths, readFileSync);
  const drift = quarantineFindings(quarantine.entries, observed, previous);
  console.log(`Quarantine candidate: ${observed.length} matched paths; ${drift.length} differences`);
  for (const finding of drift) console[mode === 'strict' ? 'error' : 'warn'](finding);
  // Retirement remains advisory until the owner approves the cutover gates.
  return fresh.length || workflowDrift.length || (mode === 'strict' && (pending.length || drift.length || observed.length)) ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { process.exitCode = main(); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
