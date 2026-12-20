import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const registerPath = 'policy/dependency-register.json';
export const quarantinePath = 'policy/quarantine-candidate.json';

const classes = ['BUILD', 'SELF-HOST', 'RENT', 'FORBIDDEN'];
const statuses = ['verified', 'unverified', 'restricted'];
const safeLicense = /^(?:0BSD|Apache-2\.0|BSD-[23]-Clause|ISC|MIT)$/;
const https = /^https:\/\/[^\s/]+/;
const date = /^\d{4}-\d{2}-\d{2}$/;
const sha = /^[a-f0-9]{64}$/;

export function validateRegister(register) {
  if (register.schema !== 1 || !Array.isArray(register.entries) || !Array.isArray(register.pendingLockEntries)
    || !Array.isArray(register.workflowRequirements)) {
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
}

export function lockFindings(lock, register) {
  if (lock.lockfileVersion !== 3 || !lock.packages || !lock.packages['']) throw new Error('Expected npm lockfile v3');
  const flagged = new Set(register.entries.filter(entry => entry.reviewIssue).map(entry => entry.id));
  const accepted = new Set(register.entries.filter(entry => entry.status !== 'unverified'
    && entry.ownerDecision && entry.license && entry.class !== 'FORBIDDEN')
    .map(entry => JSON.stringify([entry.id, entry.version, entry.license])));
  return Object.entries(lock.packages).filter(([path, pkg]) => {
    if (!path) return false;
    const id = pkg.name ?? path.split('node_modules/').at(-1);
    return (!safeLicense.test(pkg.license ?? '') || flagged.has(id))
      && !accepted.has(JSON.stringify([id, pkg.version, pkg.license]));
  }).map(([path, pkg]) => [path, pkg.version ?? '', pkg.license ?? null, pkg.integrity ?? null]);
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
    if ((!safeLicense.test(license) || entry.reviewIssue) && !entry.ownerDecision) return [`${id}: needs recorded owner decision`];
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
  if (!['ci', 'strict'].includes(mode) || args.length > 1) throw new Error('Usage: dependency-policy.mjs ci|strict [git-base], or bundle <inventory.json>');
  const base = args[0];
  const lock = readJson('package-lock.json');
  const pending = lockFindings(lock, register);
  const baseline = new Set(register.pendingLockEntries.map(row => JSON.stringify(row)));
  // Compare against the base on later changes so editing the snapshot cannot
  // approve a new unresolved entry. The introducing PR establishes it.
  if (base && git('ls-tree', '--name-only', base, registerPath).trim()) {
    const previous = new Set(JSON.parse(git('show', `${base}:${registerPath}`)).pendingLockEntries.map(row => JSON.stringify(row)));
    for (const row of baseline) if (!previous.has(row)) throw new Error(`Unresolved dependency snapshot grew: ${row}`);
  }
  const fresh = pending.filter(row => !baseline.has(JSON.stringify(row)));
  console.log(`npm lock: ${Object.keys(lock.packages).length - 1 - pending.length} candidate SPDX matches, ${pending.length} unresolved; ${fresh.length} new or changed`);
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
