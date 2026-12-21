#!/usr/bin/env node
// Artifact manifest and trusted digest binding (SCENO-INT-06, #586).
//
// build:  list every file of an artifact directory (path, size, SHA-256) and
//         bind the list to the repository, tested commit, workflow, run,
//         attempt, job and artifact name. Writes <dir>/manifest.json and prints
//         the manifest digest.
// verify: check an artifact directory against that manifest AND against
//         expectations that come from trusted metadata, never from the
//         artifact. The expected digest, identity and artifact name are
//         arguments supplied by the verifier (for example a producing job's
//         output read by a later job, or a collector's own record of what it
//         requested). The manifest inside the artifact is evidence to be
//         checked, not a source of truth: a manifest that agrees with itself
//         but not with the trusted digest is refused.
//
// The digest is SHA-256 over the canonical JSON of the whole manifest (object
// keys sorted, no whitespace, members sorted by path). It is not stored in
// the manifest.
//
// The closed schema is schemas/intelligence/manifest.v1.schema.json (#583);
// validateManifest() runs its shared validator, then this module's
// consistency checks. canonical() and manifestDigest() are the shared ones.
//
// Usage:
//   node scripts/intelligence/manifest.mjs build <dir> --name <artifact> --sha <40-hex>
//     [--repository owner/name] [--workflow .github/workflows/ci.yml]
//   node scripts/intelligence/manifest.mjs verify <dir> --digest <64-hex> --name <artifact>
//     --sha <40-hex> --run <id> --attempt <n> --job <job> [--repository owner/name]
//     [--workflow .github/workflows/ci.yml]
// build takes the run from GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT and GITHUB_JOB
// and refuses to run without them: a manifest always names its run.
// Exit: 0 built, or verified; 1 not verified; 2 nothing usable (arguments,
// identity, unreadable directory or manifest).
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { canonicalJson, manifestDigest, validate } from './schemas.mjs';

export { manifestDigest };

export const SCHEMA = 'sceno.intelligence.manifest/v1';
export const MANIFEST_FILE = 'manifest.json';
export const LIMITS = { members: 10_000, bytes: 2 * 1024 ** 3, depth: 16, path: 512 };
const SHA = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const REPOSITORY = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const RUN_ID = /^\d{1,20}$/;
const JOB = /^[A-Za-z0-9_-]{1,100}$/;
const WORKFLOW = /^\.github\/workflows\/[A-Za-z0-9_.-]{1,100}\.ya?ml$/;
// upload-artifact names: no path separators or characters it rejects.
const ARTIFACT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
// No "." or "..", no leading "-" (a CLI would read it as an option), no
// Windows reserved device name before the first "." (CON, PRN, AUX, NUL,
// COM1-9, LPT1-9, any case). Shared rule with bounded-input.mjs (#587).
const SEGMENT = /^(?!\.{1,2}$)(?!-)(?!(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$))[A-Za-z0-9._@+-]{1,128}$/i;

/** A safe repository-style relative path: "/"-separated segments of plain characters, no "." or "..". */
export function safePath(path) {
  if (typeof path !== 'string' || !path || path.length > LIMITS.path) return false;
  const segments = path.split('/');
  return segments.length <= LIMITS.depth && segments.every((s) => SEGMENT.test(s));
}

function closedKeys(obj, keys) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const k = Object.keys(obj);
  return k.length === keys.length && keys.every((key) => k.includes(key));
}

/** JSON with object keys sorted at every level and no whitespace (the shared canonicalJson). */
export const canonical = canonicalJson;

/**
 * Reasons a document is not a valid manifest/v1. Empty when valid.
 * The shared closed schema and validator (scripts/intelligence/schemas.mjs,
 * #583) run first, as "CODE at /path"; this module's own consistency checks
 * (counts, check.ok, identities) run after them.
 */
export function validateManifest(m) {
  const shared = validate('manifest', m).map((e) => `${e.code} at ${e.path || '/'}`);
  return [...shared, ...validateManifestLocal(m)];
}

function validateManifestLocal(m) {
  const errors = [];
  const err = (e) => errors.push(e);
  if (!closedKeys(m, ['schema', 'repository', 'testedSha', 'workflow', 'artifact', 'members'])) return ['top-level fields are not exactly the manifest/v1 fields'];
  if (m.schema !== SCHEMA) err('schema');
  if (!REPOSITORY.test(m.repository ?? '')) err('repository');
  if (!SHA.test(m.testedSha ?? '')) err('testedSha');
  const w = m.workflow;
  if (!closedKeys(w, ['path', 'runId', 'runAttempt', 'job']) || !WORKFLOW.test(w.path ?? '') || !RUN_ID.test(w.runId ?? '') || !Number.isSafeInteger(w.runAttempt) || w.runAttempt < 1 || !JOB.test(w.job ?? ''))
    err('workflow');
  if (!closedKeys(m.artifact, ['name']) || !ARTIFACT.test(m.artifact.name ?? '')) err('artifact');
  if (!Array.isArray(m.members) || m.members.length > LIMITS.members) return [...errors, 'members'];
  let total = 0;
  m.members.forEach((x, i) => {
    if (!closedKeys(x, ['path', 'size', 'sha256']) || !safePath(x.path) || x.path === MANIFEST_FILE || !Number.isSafeInteger(x.size) || x.size < 0 || !HEX64.test(x.sha256 ?? ''))
      return err(`member ${i + 1}`);
    total += x.size;
    // Sorted and unique; a case-only difference would collide on some file systems.
    if (i > 0 && !(m.members[i - 1].path < x.path)) err(`member ${i + 1} is out of order or repeated`);
  });
  const lower = new Set(m.members.map((x) => String(x?.path).toLowerCase()));
  if (lower.size !== m.members.length) err('two members differ only in case');
  if (total > LIMITS.bytes) err('members exceed the size limit');
  return errors;
}

async function sha256File(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

/**
 * Every regular file under dir except the root manifest.json, as
 * { files: [{ path, size, abs }], unsafe: [{ code, path? }] }. Symlinks,
 * devices and unsafe names are reported, never followed or read.
 */
export async function listDirectory(dir) {
  const files = [];
  const unsafe = [];
  let bytes = 0;
  const visit = async (abs, rel, depth) => {
    const entries = await readdir(abs, { withFileTypes: true });
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = rel ? `${rel}/${e.name}` : e.name;
      if (!rel && e.name === MANIFEST_FILE && e.isFile()) continue;
      if (!SEGMENT.test(e.name) || depth >= LIMITS.depth || path.length > LIMITS.path) {
        unsafe.push({ code: 'unsafe-member' });
        continue;
      }
      if (e.isDirectory()) await visit(join(abs, e.name), path, depth + 1);
      else if (e.isFile()) {
        if (files.length >= LIMITS.members) {
          unsafe.push({ code: 'too-many-members' });
          return;
        }
        const size = (await lstat(join(abs, e.name))).size;
        bytes += size;
        files.push({ path, size, abs: join(abs, e.name) });
      } else unsafe.push({ code: 'unsafe-member', path });
    }
  };
  await visit(dir, '', 0);
  if (bytes > LIMITS.bytes) unsafe.push({ code: 'too-large' });
  return { files, unsafe };
}

function checkIdentity({ repository, testedSha, workflow, artifact }) {
  if (!REPOSITORY.test(repository ?? '')) throw new Error('repository must be owner/name');
  if (!SHA.test(testedSha ?? '')) throw new Error('tested commit must be 40 lowercase hex characters');
  if (!WORKFLOW.test(workflow?.path ?? '') || !RUN_ID.test(workflow?.runId ?? '') || !Number.isSafeInteger(workflow?.runAttempt) || workflow.runAttempt < 1 || !JOB.test(workflow?.job ?? ''))
    throw new Error('workflow must be { path, runId, runAttempt, job } from a workflow run');
  if (!ARTIFACT.test(artifact?.name ?? '')) throw new Error('artifact name is not a valid upload-artifact name');
}

/** Builds the manifest for dir. Throws on an invalid identity or an unsafe directory. */
export async function buildManifest(dir, identity) {
  checkIdentity(identity);
  const { files, unsafe } = await listDirectory(dir);
  if (unsafe.length) throw new Error(`refusing to build: ${[...new Set(unsafe.map((u) => u.code))].join(', ')}`);
  const members = [];
  for (const f of files.sort((a, b) => (a.path < b.path ? -1 : 1))) members.push({ path: f.path, size: f.size, sha256: await sha256File(f.abs) });
  const manifest = {
    schema: SCHEMA,
    repository: identity.repository,
    testedSha: identity.testedSha,
    workflow: { path: identity.workflow.path, runId: identity.workflow.runId, runAttempt: identity.workflow.runAttempt, job: identity.workflow.job },
    artifact: { name: identity.artifact.name },
    members,
  };
  const invalid = validateManifest(manifest);
  if (invalid.length) throw new Error(`refusing to build: ${invalid.join('; ')}`);
  return { manifest, digest: manifestDigest(manifest) };
}

/**
 * Verifies dir and its manifest against trusted expectations:
 * { digest, repository, testedSha, workflow: { path, runId, runAttempt, job }, artifact: { name } }.
 * `manifest` is the parsed manifest (normally <dir>/manifest.json), or null.
 * Returns { ok, problems: [{ code, path? }] }.
 */
export async function verifyArtifact(dir, manifest, trusted) {
  const problems = [];
  const add = (code, path) => problems.length < 200 && problems.push(path === undefined ? { code } : { code, path });
  try {
    checkIdentity(trusted ?? {});
  } catch {
    return { ok: false, problems: [{ code: 'no-trusted-identity' }] };
  }
  if (!HEX64.test(trusted.digest ?? '')) return { ok: false, problems: [{ code: 'no-trusted-digest' }] };
  if (manifest === null) return { ok: false, problems: [{ code: 'missing-manifest' }] };
  if (validateManifest(manifest).length) return { ok: false, problems: [{ code: 'invalid-manifest' }] };

  // 1. The manifest is the one the trusted side recorded.
  if (manifestDigest(manifest) !== trusted.digest) add('digest-mismatch');
  // 2. It names what the verifier expected (a valid digest of the wrong run is still wrong).
  if (manifest.repository !== trusted.repository) add('repository-mismatch');
  if (manifest.testedSha !== trusted.testedSha) add('commit-mismatch');
  for (const k of ['path', 'runId', 'runAttempt', 'job']) if (manifest.workflow[k] !== trusted.workflow[k]) add(`${k === 'path' ? 'workflow' : k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}-mismatch`);
  if (manifest.artifact.name !== trusted.artifact.name) add('artifact-mismatch');

  // 3. The directory holds exactly the members, byte for byte.
  let listing;
  try {
    listing = await listDirectory(dir);
  } catch {
    return { ok: false, problems: [...problems, { code: 'unreadable-artifact' }] };
  }
  for (const u of listing.unsafe) add(u.code, u.path !== undefined && safePath(u.path) ? u.path : undefined);
  const present = new Map(listing.files.map((f) => [f.path, f]));
  for (const m of manifest.members) {
    const f = present.get(m.path);
    if (!f) add('missing-member', m.path);
    else if (f.size !== m.size || (await sha256File(f.abs)) !== m.sha256) add('member-mismatch', m.path);
  }
  const listed = new Set(manifest.members.map((m) => m.path));
  for (const f of listing.files) if (!listed.has(f.path)) add('extra-member', f.path);
  return { ok: problems.length === 0, problems };
}

// ---- CLI ----

function parse(args, known) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      const key = args[i].slice(2);
      if (!known.includes(key) || args[i + 1] === undefined) throw new Error(`unknown or empty option ${args[i]}`);
      flags[key] = args[++i];
    } else positional.push(args[i]);
  }
  return { positional, flags };
}

async function main(argv, env) {
  const [command, ...rest] = argv;
  if (command === 'build') {
    const { positional, flags } = parse(rest, ['name', 'sha', 'repository', 'workflow']);
    if (positional.length !== 1 || !flags.name || !flags.sha) throw new Error('Usage: manifest.mjs build <dir> --name <artifact> --sha <commit> [--repository owner/name] [--workflow <path>]');
    const dir = resolve(positional[0]);
    const attempt = /^\d{1,6}$/.test(env.GITHUB_RUN_ATTEMPT ?? '') ? Number(env.GITHUB_RUN_ATTEMPT) : NaN;
    const { manifest, digest } = await buildManifest(dir, {
      repository: flags.repository ?? env.GITHUB_REPOSITORY,
      testedSha: flags.sha,
      workflow: { path: flags.workflow ?? '.github/workflows/ci.yml', runId: env.GITHUB_RUN_ID, runAttempt: attempt, job: env.GITHUB_JOB },
      artifact: { name: flags.name },
    });
    await writeFile(join(dir, MANIFEST_FILE), JSON.stringify(manifest, null, 2) + '\n');
    console.log(`manifest-digest=${digest}`);
    console.error(`manifest: ${manifest.members.length} member(s) bound to ${manifest.workflow.runId}/${manifest.workflow.runAttempt}/${manifest.workflow.job}`);
    return 0;
  }
  if (command === 'verify') {
    const { positional, flags } = parse(rest, ['digest', 'name', 'sha', 'run', 'attempt', 'job', 'repository', 'workflow']);
    if (positional.length !== 1 || ['digest', 'name', 'sha', 'run', 'attempt', 'job'].some((k) => !flags[k]))
      throw new Error('Usage: manifest.mjs verify <dir> --digest <hex> --name <artifact> --sha <commit> --run <id> --attempt <n> --job <job> [--repository owner/name] [--workflow <path>]');
    const dir = resolve(positional[0]);
    let manifest = null;
    try {
      manifest = JSON.parse(await readFile(join(dir, MANIFEST_FILE), 'utf8'));
    } catch {
      manifest = null;
    }
    const result = await verifyArtifact(dir, manifest, {
      digest: flags.digest,
      repository: flags.repository ?? env.GITHUB_REPOSITORY,
      testedSha: flags.sha,
      workflow: { path: flags.workflow ?? '.github/workflows/ci.yml', runId: flags.run, runAttempt: /^\d{1,6}$/.test(flags.attempt) ? Number(flags.attempt) : NaN, job: flags.job },
      artifact: { name: flags.name },
    });
    for (const p of result.problems) console.error(`manifest: ${p.code}${p.path ? ` [${p.path}]` : ''}`);
    console.log(`manifest: ${result.ok ? 'verified' : 'not verified'}`);
    return result.ok ? 0 : 1;
  }
  throw new Error('Usage: manifest.mjs build|verify ...');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2), process.env).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`manifest: ${e instanceof Error ? e.message : 'failed'}`);
      process.exit(2);
    },
  );
}
