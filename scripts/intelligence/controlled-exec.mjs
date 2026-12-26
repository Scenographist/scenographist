#!/usr/bin/env node
// Controlled local execution and patch verification (SCENO-INT-36, #616).
//
// Three stages, three identities (provisional roles until the SCENO-INT-02
// authority matrix, #582, defines them):
//   agent     works in a sandboxed worktree through a tool broker. Every read,
//             write, list and command is a request the broker allows or denies
//             against a policy, and every decision is appended to a hash-chained
//             audit log. Commands are named in the policy (argv fixed, no shell),
//             run with a scrubbed environment, a timeout, bounded output and, where
//             the host allows unprivileged user namespaces, no network.
//   verifier  takes the agent's exact patch bytes and their SHA-256, applies them
//             to a fresh worktree at the immutable starting SHA, adds the sealed
//             oracle files the agent never saw, runs the oracle command and
//             writes a receipt binding start SHA, patch digest, result tree and
//             oracle digest.
//   approver  a human. A submission request is ready only with an unexpired
//             human approval of that exact patch digest and receipt. This module
//             never pushes, opens a pull request or uses a token: it returns the
//             commands for the person to run.
//
// Schema sceno.intelligence.controlled-exec/v1, provisional until #583.
// CI24 qualification (SCENO-INT-17, #597) is not implemented here.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { canonical, digest, samePerson } from './sealed-eval.mjs';
import { runStrictCommand } from './isolated-command.mjs';

export const SCHEMA = 'sceno.intelligence.controlled-exec/v1';
export const LIMITS = { file: 1_048_576, path: 512, depth: 32, output: 262_144, patch: 4_194_304, timeoutMs: 600_000, approvalDays: 7, listEntries: 1000 };
/** Always denied, whatever a policy says: repository internals, CI, secrets and dependency manifests. */
export const ALWAYS_DENY = ['**/.git', '**/.git/**', '.github/**', '**/.env', '**/.env.*', '**/.dev.vars', '**/.dev.vars.*', '**/*.pem', '**/*.key', '**/id_rsa*', 'node_modules/**', '**/node_modules/**', 'package.json', 'package-lock.json', '**/package.json', '**/package-lock.json'];
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const SHA = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const SEGMENT = /^(?!\.{1,2}$)[^/\\\0]{1,255}$/;
const BRANCH = /^agent\/[a-z0-9][a-z0-9._-]{0,80}$/;
const sha256 = (b) => createHash('sha256').update(b).digest('hex');

// ---- Paths and policy -------------------------------------------------------

export function globRe(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      i++;
      if (glob[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*';
    } else if (c === '*') re += '[^/]*';
    else re += c.replace(/[.+^${}()|[\]\\?]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, 's');
}
const matches = (globs, path) => globs.some((g) => globRe(g).test(path));

/** A plain relative path: "/" separators, no "." or "..", no NUL or backslash. Null when fine. */
export function pathProblem(path) {
  if (typeof path !== 'string' || !path || path.length > LIMITS.path) return 'path must be a non-empty string';
  if (path.startsWith('/')) return 'absolute paths are not allowed';
  const segs = path.split('/');
  if (segs.length > LIMITS.depth || !segs.every((s) => SEGMENT.test(s))) return 'path has an empty, ".", ".." or unsafe segment';
  return null;
}

export function validatePolicy(p) {
  const keys = ['schema', 'kind', 'write', 'deny', 'commands', 'network'];
  if (!p || typeof p !== 'object' || Object.keys(p).length !== keys.length || !keys.every((k) => k in p)) return ['policy: fields are not exactly the policy/v1 fields'];
  const e = [];
  if (p.schema !== SCHEMA || p.kind !== 'policy') e.push('policy: schema or kind');
  for (const k of ['write', 'deny']) if (!Array.isArray(p[k]) || !p[k].every((g) => typeof g === 'string' && g.length > 0 && g.length <= 256)) e.push(`policy: ${k}`);
  if (!p.commands || typeof p.commands !== 'object') e.push('policy: commands');
  else for (const [name, c] of Object.entries(p.commands)) {
    if (!ID.test(name) || !c || !Array.isArray(c.argv) || c.argv.length === 0 || !c.argv.every((a) => typeof a === 'string') || !c.argv[0].startsWith('/')
      || !Number.isSafeInteger(c.timeoutMs) || c.timeoutMs < 1 || c.timeoutMs > LIMITS.timeoutMs || Object.keys(c).length !== 2) e.push(`policy: command ${name} needs an absolute argv[0] and a timeout`);
  }
  if (!p.network || p.network.mode !== 'none' || typeof p.network.require !== 'boolean' || Object.keys(p.network).length !== 2) e.push('policy: network must be {mode: "none", require: boolean}');
  return e;
}

/** Whether this host can run a command in a new user and network namespace (no network at all). */
let isolationCache;
export function networkIsolationAvailable() {
  if (isolationCache === undefined) {
    const r = spawnSync('unshare', ['--net', '--map-root-user', '--', '/bin/true'], { env: { PATH: '/usr/bin:/bin' }, timeout: 5000 });
    isolationCache = r.status === 0;
  }
  return isolationCache;
}

/** Only these variables reach a command: no tokens, proxies, credentials or inherited options. */
function cleanEnv(home) {
  return { PATH: '/usr/local/bin:/usr/bin:/bin', HOME: home, LANG: 'C.UTF-8', TZ: 'UTC', CI: '1', NO_COLOR: '1' };
}

/** Run a fixed argv in a directory. Returns { exitCode, signal, timedOut, truncated, stdout, stderr, network }. */
export function runIsolated(argv, { cwd, timeoutMs, network, home, isolation = networkIsolationAvailable }) {
  const isolated = network.mode === 'none' && isolation();
  if (network.require && !isolated) return { refused: 'network isolation is required but this host does not allow an unprivileged network namespace' };
  const full = isolated ? ['unshare', '--net', '--map-root-user', '--', ...argv] : argv;
  const r = spawnSync(full[0], full.slice(1), { cwd, env: cleanEnv(home), timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: LIMITS.output, shell: false });
  const cut = (b) => (b ? b.subarray(0, LIMITS.output).toString('utf8') : '');
  return {
    exitCode: r.status, signal: r.signal, timedOut: r.error?.code === 'ETIMEDOUT', truncated: r.error?.code === 'ENOBUFS',
    stdout: cut(r.stdout), stderr: cut(r.stderr), network: isolated ? 'isolated' : 'not-enforced',
  };
}

// ---- Tool broker --------------------------------------------------------------

/**
 * A broker for one sandbox root. `handle(request)` returns
 * { allowed: true, result } or { allowed: false, reason }; both are audited.
 */
export function createBroker({ root, policy, identity, clock = () => new Date().toISOString(), isolation, publicFiles = [], trustedFixtureCommands = false }) {
  const problems = validatePolicy(policy);
  if (problems.length) throw new Error(problems.join('; '));
  if (!ID.test(identity ?? '')) throw new Error('broker identity');
  root = realpathSync(root);
  const deny = [...ALWAYS_DENY, ...policy.deny];
  const home = mkdtempSync(join(tmpdir(), 'int36-home-'));
  const log = [];
  const audit = (tool, args, allowed, reason) => {
    const prev = log.length ? log[log.length - 1].hash : '0'.repeat(64);
    const entry = { seq: log.length + 1, at: clock(), identity, tool, args, allowed, reason: reason ?? null, prev };
    log.push({ ...entry, hash: digest(entry) });
  };
  /** No component inside the root may be a symlink: nothing is followed. */
  const symlinkOnPath = (path) => {
    let at = root;
    for (const seg of path.split('/')) {
      at = join(at, seg);
      try { if (lstatSync(at).isSymbolicLink()) return true; } catch { return false; }
    }
    return false;
  };
  const check = (path, mode) => {
    const p = pathProblem(path);
    if (p) return p;
    if (matches(deny, path)) return `${path} is denied by policy`;
    if (mode === 'write' && !matches(policy.write, path)) return `${path} is not writable under this policy`;
    if (symlinkOnPath(path)) return `${path} passes through a symlink`;
    if (mode === 'write') {
      const stat = lstatSync(join(root, path), { throwIfNoEntry: false });
      if (stat && (!stat.isFile() || stat.nlink !== 1)) return 'existing file is outside the writable regular-file policy';
    }
    return null;
  };
  const tools = {
    read({ path }) {
      const bad = check(path, 'read');
      if (bad) return { deny: bad };
      const abs = join(root, path);
      const st = lstatSync(abs, { throwIfNoEntry: false });
      if (!st?.isFile() || st.nlink !== 1) return { deny: `${path} is not a regular file` };
      if (st.size > LIMITS.file) return { deny: `${path} is larger than ${LIMITS.file} bytes` };
      return { result: readFileSync(abs, 'utf8'), args: { path } };
    },
    write({ path, content }) {
      const bad = check(path, 'write');
      if (bad) return { deny: bad };
      if (typeof content !== 'string' || Buffer.byteLength(content) > LIMITS.file) return { deny: 'content must be text under the size limit' };
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), content);
      return { result: { bytes: Buffer.byteLength(content) }, args: { path, sha256: sha256(content), bytes: Buffer.byteLength(content) } };
    },
    list({ path = '' }) {
      const bad = path === '' ? null : check(path, 'read');
      if (bad) return { deny: bad };
      const entries = readdirSync(join(root, path), { withFileTypes: true })
        .map((d) => ({ name: d.name, type: d.isSymbolicLink() ? 'symlink' : d.isDirectory() ? 'dir' : d.isFile() ? 'file' : 'other' }))
        .filter((d) => !matches(deny, path ? `${path}/${d.name}` : d.name) && !matches(deny, `${path ? `${path}/` : ''}${d.name}/x`))
        .sort((a, b) => (a.name < b.name ? -1 : 1)).slice(0, LIMITS.listEntries);
      return { result: entries, args: { path } };
    },
    run({ command }) {
      const c = policy.commands[command];
      if (!Object.hasOwn(policy.commands, command) || !c) return { deny: `command ${brief(command)} is not in the policy` };
      if (!trustedFixtureCommands && (!Array.isArray(publicFiles) || publicFiles.some((path) => check(path, 'read'))))
        return { deny: 'unsafe public command input' };
      const r = trustedFixtureCommands
        ? runIsolated(c.argv, { cwd: root, timeoutMs: c.timeoutMs, network: policy.network, home, isolation })
        : runStrictCommand(c.argv, { root, files: publicFiles, timeoutMs: c.timeoutMs });
      if (r.refused) return { deny: r.refused };
      return { result: r, args: { command, exitCode: r.exitCode, timedOut: r.timedOut, network: r.network ?? r.isolation.network, outputSha256: sha256(Buffer.concat([Buffer.from(r.stdout), Buffer.from(r.stderr)])) } };
    },
  };
  /** What the log keeps of something the caller sent: a short text, or only its kind. Anything else could break the log. */
  const brief = (value) => (typeof value !== 'string' ? `(${typeof value})` : value.length <= LIMITS.path ? value : `${value.slice(0, 64)}... (${value.length} characters)`);
  const SHAPES = { read: ['path'], write: ['path', 'content'], list: ['path'], run: ['command'] };
  return {
    log,
    handle(request) {
      const tool = request?.tool;
      const args = request?.args ?? {};
      if (typeof tool !== 'string' || !Object.hasOwn(SHAPES, tool)) { audit(brief(tool), {}, false, 'unknown tool'); return { allowed: false, reason: 'unknown tool' }; }
      const extra = Object.keys(args).filter((k) => !SHAPES[tool].includes(k));
      if (extra.length) { const reason = `unexpected arguments: ${brief(extra.join(', '))}`; audit(tool, {}, false, reason); return { allowed: false, reason }; }
      let out;
      try { out = tools[tool](args); } catch (err) { out = { deny: `failed: ${err.code ?? err.message}` }; }
      const summary = out.args ?? Object.fromEntries(Object.entries(args).filter(([k]) => k !== 'content').map(([k, value]) => [k, brief(value)]));
      audit(tool, summary, !out.deny, out.deny);
      return out.deny ? { allowed: false, reason: out.deny } : { allowed: true, result: out.result };
    },
    close() { rmSync(home, { recursive: true, force: true }); },
  };
}

/** Index of the first broken audit entry, or -1 when the chain is intact. */
export function verifyAudit(log) {
  let prev = '0'.repeat(64);
  for (let i = 0; i < log.length; i++) {
    const { hash, ...entry } = log[i];
    if (entry.seq !== i + 1 || entry.prev !== prev || digest(entry) !== hash) return i;
    prev = hash;
  }
  return -1;
}

// ---- Git, without user configuration or hooks --------------------------------

function git(cwd, args, input, home) {
  const env = { PATH: '/usr/bin:/bin', HOME: home ?? tmpdir(), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', LANG: 'C' };
  const r = spawnSync('git', ['-c', 'protocol.allow=never', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'diff.external=', ...args], { cwd, env, input, maxBuffer: LIMITS.patch * 2 });
  return { status: r.status, out: r.stdout ?? Buffer.alloc(0), err: (r.stderr ?? Buffer.alloc(0)).toString('utf8') };
}
const gitOk = (cwd, args, input) => {
  const r = git(cwd, args, input);
  if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${r.err.trim().split('\n')[0]}`);
  return r.out;
};

/** A temporary worktree pinned to a commit, detached unless a new agent branch is requested. */
export function worktreeAt(repo, sha, { branch } = {}) {
  if (!SHA.test(sha ?? '') || gitOk(repo, ['cat-file', '-t', sha]).toString().trim() !== 'commit')
    throw new Error('start SHA must be a full 40-hex commit');
  if (branch !== undefined && !/^agent\/[a-z0-9/._-]{1,194}$/.test(branch)) throw new Error('invalid agent branch');
  const dir = mkdtempSync(join(tmpdir(), 'int36-wt-'));
  try {
    const ref = branch === undefined ? ['--detach'] : ['-b', branch];
    gitOk(repo, ['worktree', 'add', ...ref, dir, sha]);
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
  return { dir, remove: () => { git(repo, ['worktree', 'remove', '--force', dir]); rmSync(dir, { recursive: true, force: true }); } };
}

/** The workspace's exact change from the start SHA as binary-safe patch bytes, and their digest. */
export function patchOf(workdir, startSha) {
  // Git leaves ignored files out without a word. The change would then not be the exact one.
  const ignored = gitOk(workdir, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory']).toString('utf8');
  if (ignored) throw new Error(`the workspace holds files that git ignores: ${ignored.trim().split('\n').slice(0, 3).join(', ').slice(0, 300)}`);
  gitOk(workdir, ['add', '-A']);
  const bytes = gitOk(workdir, ['diff', '--cached', '--binary', '--full-index', '--no-color', '--no-ext-diff', '--no-renames', startSha]);
  if (bytes.length === 0) throw Object.assign(new Error('the workspace has no change'), { code: 'no-change' });
  if (bytes.length > LIMITS.patch) throw new Error('the patch is over the size limit');
  return { bytes, digest: sha256(bytes) };
}

/** Paths a patch touches and any symlink or submodule it would create, read by git itself. */
export function patchFiles(workdir, bytes) {
  const r = git(workdir, ['apply', '--numstat', '--summary', '-z', '-'], bytes);
  if (r.status !== 0) return { error: `the patch cannot be read: ${r.err.trim().split('\n')[0]}` };
  const text = r.out.toString('utf8');
  const files = [];
  for (const rec of text.split('\0')) {
    const m = /^(?:-|\d+)\t(?:-|\d+)\t(.+)$/s.exec(rec.replace(/^\n/, ''));
    if (m) files.push(m[1]);
  }
  // A rename is listed under its new name only, so the file it takes away would go unseen. Git has two spellings for it,
  // which is why its own summary is asked as well. patchOf() never writes one. An edit of a link has the mode in `index`.
  const head = bytes.toString('latin1');
  const special = /mode 1[26]0000/.test(text) ? 'the patch creates a symlink or submodule'
    : /(?:^|\n)(?:index \S+|old mode|new mode) "?0*1[26]0000/.test(head) ? 'the patch changes a symlink or submodule'
    : /(?:^|[\n\0]) (?:rename|copy) /.test(text) || /(?:^|\n)(?:rename|copy) (?:from|to|old|new) /.test(head) ? 'the patch renames or copies a file' : null;
  return { files: [...new Set(files)].sort(), special };
}

// ---- Sealed oracle verification ---------------------------------------------

/**
 * Verify exact patch bytes against a sealed oracle in a fresh worktree at the start SHA.
 * Returns a receipt; outcome is pass, fail, timeout or refused (with the reason).
 */
export function verifyPatch({ repo, startSha, patch, expectedDigest, producedBy, verifiedBy, oracle, policy, isolation, trustedFixture = false }) {
  const refuse = (reason, extra = {}) => ({
    schema: SCHEMA, kind: 'verification', startSha, patchDigest: HEX64.test(expectedDigest ?? '') ? expectedDigest : null, producedBy, verifiedBy,
    outcome: 'refused', reason, patchFiles: [], resultTree: null, oracleDigest: oracle ? digest(oracle) : null, command: oracle?.command ?? null,
    exitCode: null, network: null, outputSha256: null, ...extra,
  });
  if (!trustedFixture) return refuse('legacy in-worktree verification is limited to trusted fixtures');
  if (!ID.test(producedBy ?? '') || !ID.test(verifiedBy ?? '')) return refuse('producer and verifier identities are required');
  if (samePerson(producedBy, verifiedBy)) return refuse('the verifier produced this patch; verification must be independent');
  if (!Buffer.isBuffer(patch) || patch.length === 0 || patch.length > LIMITS.patch) return refuse('patch bytes are missing or over the limit');
  if (sha256(patch) !== expectedDigest) return refuse('patch bytes do not match the expected digest');
  const pp = validatePolicy(policy);
  if (pp.length) return refuse(pp.join('; '));
  if (!oracle || typeof oracle.files !== 'object' || !Object.hasOwn(policy.commands, oracle.command)) return refuse('the oracle needs files and a command named in the policy');
  for (const p of Object.keys(oracle.files)) if (pathProblem(p)) return refuse(`oracle path ${p}: ${pathProblem(p)}`);
  let wt;
  try { wt = worktreeAt(repo, startSha); } catch (err) { return refuse(err.message); }
  try {
    const listed = patchFiles(wt.dir, patch);
    if (listed.error) return refuse(listed.error);
    if (listed.special) return refuse(listed.special, { patchFiles: listed.files });
    const deny = [...ALWAYS_DENY, ...policy.deny];
    for (const f of listed.files) {
      if (pathProblem(f)) return refuse(`patch path ${f}: ${pathProblem(f)}`, { patchFiles: listed.files });
      if (matches(deny, f) || !matches(policy.write, f)) return refuse(`patch changes ${f}, which the policy does not allow`, { patchFiles: listed.files });
      if (Object.hasOwn(oracle.files, f)) return refuse(`patch changes sealed oracle path ${f}`, { patchFiles: listed.files });
    }
    const applied = git(wt.dir, ['apply', '--whitespace=nowarn', '-'], patch);
    if (applied.status !== 0) return refuse(`the patch does not apply at ${startSha}: ${applied.err.trim().split('\n')[0]}`, { patchFiles: listed.files });
    gitOk(wt.dir, ['add', '-A']);
    const resultTree = gitOk(wt.dir, ['write-tree']).toString('utf8').trim();
    for (const [p, content] of Object.entries(oracle.files)) {
      mkdirSync(dirname(join(wt.dir, p)), { recursive: true });
      writeFileSync(join(wt.dir, p), content);
    }
    const home = mkdtempSync(join(tmpdir(), 'int36-verify-home-'));
    const c = policy.commands[oracle.command];
    const r = runIsolated(c.argv, { cwd: wt.dir, timeoutMs: c.timeoutMs, network: policy.network, home, isolation });
    rmSync(home, { recursive: true, force: true });
    if (r.refused) return refuse(r.refused, { patchFiles: listed.files, resultTree });
    return {
      schema: SCHEMA, kind: 'verification', startSha, patchDigest: expectedDigest, producedBy, verifiedBy,
      outcome: r.timedOut ? 'timeout' : r.exitCode === 0 ? 'pass' : 'fail', reason: null,
      patchFiles: listed.files, resultTree, oracleDigest: digest(oracle), command: oracle.command,
      exitCode: r.exitCode, network: r.network, outputSha256: sha256(r.stdout + r.stderr),
    };
  } finally { wt.remove(); }
}

// ---- Independent sealed verification -----------------------------------------

/** Patch verification with a separate hash-only oracle and no host fallback. */
export function verifySealedPatch({ repo, startSha, patch, expectedDigest, producedBy, verifiedBy, oracle, policy, command, publicFiles }) {
  const schema = 'sceno.intelligence.isolated-verification/v1';
  const refused = (reason) => ({ schema, outcome: 'refused', reason });
  if (!ID.test(producedBy ?? '') || !ID.test(verifiedBy ?? '') || samePerson(producedBy, verifiedBy))
    return refused('independent producer and verifier are required');
  if (!Buffer.isBuffer(patch) || !patch.length || patch.length > LIMITS.patch || sha256(patch) !== expectedDigest)
    return refused('patch bytes do not match the expected digest or size limit');
  if (!oracle || Object.keys(oracle).length !== 1 || typeof oracle.outputSha256 !== 'string' ||
    !HEX64.test(oracle.outputSha256) || oracle.outputSha256 === sha256(Buffer.alloc(0)))
    return refused('private oracle must commit to nonempty correct output');
  if (validatePolicy(policy).length || !Object.hasOwn(policy.commands, command))
    return refused('verification policy or command invalid');
  const deny = [...ALWAYS_DENY, ...policy.deny];
  if (!Array.isArray(publicFiles) || publicFiles.some((path) => pathProblem(path) || matches(deny, path)))
    return refused('unsafe public command input');
  let worktree;
  try {
    worktree = worktreeAt(repo, startSha);
    const listed = patchFiles(worktree.dir, patch);
    if (listed.error || listed.special || !listed.files.length ||
      listed.files.some((file) => pathProblem(file) || matches(deny, file) || !matches(policy.write, file)))
      return refused('patch is outside the permitted edit scope');
    const visible = new Set(publicFiles);
    if (listed.files.some((file) => !visible.has(file))) return refused('patch includes an unobserved file');
    gitOk(worktree.dir, ['apply', '--index', '--whitespace=nowarn', '-'], patch);
    const actual = gitOk(worktree.dir, ['diff', '--cached', '--name-only', '--no-renames', '-z', '--']).toString('utf8')
      .split('\0').filter(Boolean).sort();
    if (canonical(actual) !== canonical(listed.files)) return refused('applied patch paths do not match its inventory');
    const resultTree = gitOk(worktree.dir, ['write-tree']).toString('utf8').trim();
    const c = policy.commands[command];
    const observed = runStrictCommand(c.argv, { root: worktree.dir, files: publicFiles, timeoutMs: c.timeoutMs });
    if (observed.refused) return refused(observed.refused);
    const outputSha256 = sha256(observed.stdout);
    return {
      schema, outcome: observed.exitCode === 0 && outputSha256 === oracle.outputSha256 ? 'pass' : 'fail',
      startSha, patchDigest: expectedDigest, resultTree, producedBy, verifiedBy,
      patchFiles: listed.files, oracleDigest: digest(oracle), policyDigest: digest(policy),
      outputSha256, projectionDigest: observed.projectionDigest, isolation: observed.isolation,
    };
  } catch {
    return refused('could not verify the pinned patch');
  } finally {
    worktree?.remove();
  }
}

// ---- Human-approved submission handoff ---------------------------------------

/** Prepare inert owner-review data using independently pinned receipt and approval metadata. */
export function submissionRequest({ receipt, approval, trusted, branch, title, now }) {
  const problems = [];
  if (receipt?.schema !== 'sceno.intelligence.isolated-verification/v1' || receipt.outcome !== 'pass' ||
    receipt.isolation?.filesystem !== 'read-only-projection' || receipt.isolation.network !== 'namespace' ||
    !SHA.test(receipt.startSha ?? '') || !SHA.test(receipt.resultTree ?? '') || !HEX64.test(receipt.patchDigest ?? '') ||
    !['oracleDigest', 'policyDigest', 'outputSha256', 'projectionDigest'].every((key) => HEX64.test(receipt[key] ?? '')) ||
    !ID.test(receipt.producedBy ?? '') || !ID.test(receipt.verifiedBy ?? '') || samePerson(receipt.producedBy, receipt.verifiedBy))
    problems.push('passing independent isolated verification is required');
  const a = approval ?? {};
  const keys = ['schema', 'approver', 'role', 'patchDigest', 'receiptDigest', 'approvedAt', 'expiresAt', 'branch', 'title'];
  if (Object.keys(a).length !== keys.length || !keys.every((k) => Object.hasOwn(a, k)) ||
    a.schema !== 'sceno.intelligence.submission-approval/v2') problems.push('closed approval is required');
  if (a.role !== 'human' || !ID.test(a.approver ?? '') || samePerson(a.approver, receipt?.producedBy) || samePerson(a.approver, receipt?.verifiedBy))
    problems.push('an independent human approver is required');
  if (!trusted || trusted.approver !== a.approver || trusted.approvalDigest !== digest(a) ||
    !receipt || trusted.receiptDigest !== digest(receipt) || a.receiptDigest !== trusted.receiptDigest)
    problems.push('separately trusted approval and verification digests are required');
  if (a.patchDigest !== receipt?.patchDigest || a.branch !== branch || a.title !== title)
    problems.push('approval does not cover the exact patch, branch and title');
  const at = Date.parse(a.approvedAt), until = Date.parse(a.expiresAt), t = Date.parse(now);
  if (!(at <= t && t < until && until - at <= LIMITS.approvalDays * 86_400_000)) problems.push('approval is expired or invalid');
  if (!BRANCH.test(branch ?? '') || typeof title !== 'string' || title.length < 1 || title.length > 120 || /[\x00-\x1f\x7f]/.test(title))
    problems.push('invalid handoff branch or title');
  if (problems.length) return { ready: false, problems };
  return { ready: true, problems: [], binding: {
    patchDigest: receipt.patchDigest, receiptDigest: trusted.receiptDigest, approver: a.approver,
    expiresAt: a.expiresAt, startSha: receipt.startSha, resultTree: receipt.resultTree, branch, title,
  } };
}

export { canonical };
