/** Observable lockfile changes between exact repository revisions (#607). */
import { createHash } from 'node:crypto';
import { decodeUtf8, parseJson, safePath } from './bounded-input.mjs';
import { exactCommit, gitEvidence } from './evidence-git.mjs';
import { recordDigest } from './schemas.mjs';

const MAX_LOCK_BYTES = 16 * 1024 * 1024;
const PACKAGE = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function inventory(root, commit) {
  exactCommit(root, commit);
  const bytes = gitEvidence(root, ['show', `${commit}:package-lock.json`]);
  if (bytes.length > MAX_LOCK_BYTES) throw new Error('lockfile too large');
  const lock = parseJson(decodeUtf8(bytes));
  if (![2, 3].includes(lock?.lockfileVersion) || !lock.packages || Array.isArray(lock.packages) || typeof lock.packages !== 'object')
    throw new Error('unsupported lockfile inventory');
  const records = new Map();
  const unknown = [];
  const rootPackage = lock.packages[''];
  if (!rootPackage || typeof rootPackage !== 'object' || Array.isArray(rootPackage)) throw new Error('lockfile root package missing');
  for (const [path, entry] of Object.entries(lock.packages)) {
    if (path === '') continue;
    const parts = path.split('/');
    const last = parts.lastIndexOf('node_modules');
    const name = parts.slice(last + 1).join('/');
    if (!entry || last < 0 || !safePath(path) || !PACKAGE.test(name) || entry.link || !VERSION.test(entry.version ?? '') ||
      (entry.name !== undefined && entry.name !== name)) {
      unknown.push({ path: safePath(path) ? path : null, reason: 'unsupported-package-record' });
      continue;
    }
    const direct = last === 0 && ['dependencies', 'optionalDependencies', 'devDependencies', 'peerDependencies']
      .some((type) => Object.hasOwn(rootPackage[type] ?? {}, name));
    // Raw registry URLs or package metadata are never emitted.
    const artifact = recordDigest([entry.integrity ?? null, entry.resolved ?? null]);
    records.set(path, { name, version: entry.version, direct, artifact });
  }
  return { records, unknown, digest: createHash('sha256').update(bytes).digest('hex') };
}

export function dependencyRevisions(root, before, after) {
  const base = inventory(root, before);
  const head = inventory(root, after);
  const unknownPaths = new Set([...base.unknown, ...head.unknown].map((row) => row.path));
  const add = [];
  const removed = [];
  const changed = [];
  const visible = ({ name, version, direct }) => ({ name, version, direct });
  const paths = [...new Set([...base.records.keys(), ...head.records.keys()])].sort(cmp);
  for (const path of paths) {
    if (unknownPaths.has(path)) continue;
    const a = base.records.get(path);
    const b = head.records.get(path);
    if (!a) add.push({ path, ...visible(b) });
    else if (!b) removed.push({ path, ...visible(a) });
    else if (a.version !== b.version || a.direct !== b.direct || a.artifact !== b.artifact)
      changed.push({ path, before: visible(a), after: visible(b), artifactChanged: a.artifact !== b.artifact });
  }
  const body = {
    schema: 'sceno.intelligence.dependency-revisions/v1',
    before: { commit: before, lockfileDigest: base.digest },
    after: { commit: after, lockfileDigest: head.digest },
    added: add,
    removed,
    changed,
    unknown: {
      before: base.unknown.sort((a, b) => cmp(a.path ?? '', b.path ?? '')),
      after: head.unknown.sort((a, b) => cmp(a.path ?? '', b.path ?? '')),
    },
  };
  return { ...body, digest: recordDigest(body) };
}
