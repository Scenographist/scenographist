/**
 * Assembles the CPU worker bundle (#447) from pinned inputs: this revision's
 * agent and recipes, the packages package-lock.json names, and one official
 * Node build. Two steps, so the build itself never needs the network:
 *
 *   node --import tsx native/cloud/bundle-pack.ts fill <mirror folder>
 *   node --import tsx native/cloud/bundle-pack.ts build <mirror folder> <bundle.tar> <revision>
 *
 * It stores nothing outside the folder it is given and signs nothing. There is
 * no GPU backend and nothing from NVIDIA inside (D5, D24).
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { BUNDLE_SCHEMA, buildBundle, type BundleManifest } from './bundle';
import { sha256 } from './canonical';

/** From https://nodejs.org/dist/v22.23.5/SHASUMS256.txt, read on 24 December 2026. */
export const NODE = { version: '22.23.5', url: 'https://nodejs.org/dist/v22.23.5/node-v22.23.5-linux-x64.tar.xz',
  sha256: 'cdeb8670a0c81f51b4dc4ac61919f9b1ad917b304bf8221eb939570663d240f8' } as const;
const DIRECT = ['tsx', 'zod'], PLATFORM = { os: 'linux', cpu: 'x64' };
const REPO = path.resolve(import.meta.dirname, '../..');

export interface PackageInput { name: string; version: string; license: string; integrity: string; url: string }
interface LockEntry { version: string; license?: string; integrity: string; resolved: string; os?: string[]; cpu?: string[]; dependencies?: Record<string, string>; optionalDependencies?: Record<string, string> }

/** The packages the agent needs at run time, with everything they need on a Linux x64 node. */
export function lockedPackages(lock: { packages: Record<string, LockEntry> }): PackageInput[] {
  const found = new Map<string, PackageInput>();
  const visit = (name: string, optional: boolean) => {
    if (found.has(name)) return;
    const entry = lock.packages[`node_modules/${name}`];
    if (!entry?.integrity?.startsWith('sha512-')) { if (optional) return; throw new Error(`${name} is not pinned in the lockfile`); }
    if ((entry.os && !entry.os.includes(PLATFORM.os)) || (entry.cpu && !entry.cpu.includes(PLATFORM.cpu))) return;
    found.set(name, { name, version: entry.version, license: entry.license ?? 'unknown', integrity: entry.integrity, url: entry.resolved });
    for (const key of Object.keys(entry.dependencies ?? {})) visit(key, false);
    for (const key of Object.keys(entry.optionalDependencies ?? {})) visit(key, true);
  };
  for (const name of DIRECT) visit(name, false);
  return [...found.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
}

async function walk(root: string, keep: (file: string) => boolean): Promise<Map<string, Uint8Array>> {
  const files = new Map<string, Uint8Array>();
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
    const full = path.join(entry.parentPath, entry.name), name = path.relative(root, full).split(path.sep).join('/');
    if (entry.isFile() && keep(name)) files.set(name, await readFile(full));
  }
  return files;
}
/** What Node loads from a package, and its licence. Types, maps and sources only add size; an install script would reach a registry. */
export const packageFiles = (folder: string) => walk(folder, name => !/(?:\.d\.[cm]?ts|\.map|\.md)$|^src\/|^install\.js$/.test(name) || /licen[cs]e/i.test(name));

/** The agent, the recipes and the shared code. Tests and test helpers stay out. */
async function sourceFiles(repo: string) {
  const files = new Map<string, Uint8Array>();
  for (const [folder, only] of [['native/agent'], ['native/render'], ['native/compute'], ['native/cloud', /^(?:bundle|canonical)\.ts$/], ['shared']] as [string, RegExp?][])
    for (const [name, bytes] of await walk(path.join(repo, folder), n => /\.(?:ts|mjs|sh|json)$/.test(n) && !/\.test\.\w+$|(?:^|\/)(?:testing|kernels)\//.test(n) && (!only || only.test(n)))) files.set(`${folder}/${name}`, bytes);
  return files;
}

const LAUNCHER = `#!/bin/sh
# Only code from this bundle may run. Node and tsx would also take it from these settings and from a shared cache.
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
[ -f "$root/bundle.json" ] || { echo 'agent: bundle.json is missing' >&2; exit 1; }
for name in $(env | sed -n 's/^\\([A-Za-z_][A-Za-z0-9_]*\\)=.*/\\1/p'); do
  case $name in PATH|HOME|TMPDIR|LANG|PWD|SHLVL|_|SCENOGRAPHIST_*|HTTPS_PROXY|https_proxy|NO_PROXY|no_proxy|NODE_EXTRA_CA_CERTS|NODE_USE_ENV_PROXY) ;; *) unset "$name";; esac
done
export TSX_DISABLE_CACHE=1 TSX_TSCONFIG_PATH="$root/native/agent/tsx-config.json"
exec "$root/bin/node" --import "$root/node_modules/tsx/dist/loader.mjs" "$root/native/agent/main.ts" "$@"
`;
/** A CycloneDX list of everything here that Scenographist did not write. */
const components = (packages: PackageInput[]) => JSON.stringify({ bomFormat: 'CycloneDX', specVersion: '1.6', version: 1, components: [
  { type: 'platform', name: 'node', version: NODE.version, purl: `pkg:generic/node@${NODE.version}`, hashes: [{ alg: 'SHA-256', content: NODE.sha256 }], externalReferences: [{ type: 'distribution', url: NODE.url }] },
  ...packages.map(p => ({ type: 'library', name: p.name, version: p.version, purl: `pkg:npm/${p.name.replace(/^@/, '%40')}@${p.version}`, licenses: [{ license: { id: p.license } }],
    hashes: [{ alg: 'SHA-512', content: Buffer.from(p.integrity.slice(7), 'base64').toString('hex') }] })),
] }, null, 1);

/** Puts the inputs in place and builds the tar. The caller answers for where Node and the packages came from. */
export async function assemble(o: { repo?: string; revision: string; node: Uint8Array; nodeLicense: Uint8Array; packages: (PackageInput & { files: Map<string, Uint8Array> })[] }) {
  const files = await sourceFiles(o.repo ?? REPO);
  for (const p of o.packages) for (const [name, bytes] of p.files) files.set(`node_modules/${p.name}/${name}`, bytes);
  files.set('package.json', Buffer.from('{"private":true,"type":"module"}\n'));
  files.set('components.json', Buffer.from(components(o.packages)));
  files.set('bin/agent', Buffer.from(LAUNCHER));
  files.set('bin/node', o.node);
  files.set('licenses/node.txt', o.nodeLicense);
  const executable = (name: string) => /^bin\/|\/bin\/|\.sh$/.test(name);
  const byDigest = new Map([...files.values()].map(bytes => [sha256(bytes), bytes]));
  const manifest: BundleManifest = { schema: BUNDLE_SCHEMA, revision: o.revision, uncontrolled: { bootImage: 'recorded at rental', driver: 'none: CPU recipes only' },
    files: [...files].map(([name, bytes]) => ({ path: name, bytes: bytes.byteLength, sha256: sha256(bytes), executable: executable(name) })).sort((a, b) => (a.path < b.path ? -1 : 1)) };
  return { manifest, ...await buildBundle(manifest, async digest => byDigest.get(digest) ?? null) };
}

const lockfile = async () => JSON.parse(await readFile(path.join(REPO, 'package-lock.json'), 'utf8'));
const stored = (p: { integrity: string }) => `sha512-${Buffer.from(p.integrity.slice(7), 'base64').toString('hex')}.tgz`;
const packageMatches = (p: PackageInput, bytes: Uint8Array) => `sha512-${createHash('sha512').update(bytes).digest('base64')}` === p.integrity;

/** Downloads each input once and keeps it only if it has the pinned digest. */
export async function fillMirror(mirror: string, get: (url: string) => Promise<Uint8Array>) {
  await mkdir(mirror, { recursive: true });
  const keep = async (name: string, url: string, matches: (bytes: Uint8Array) => boolean) => {
    if (matches(await readFile(path.join(mirror, name)).catch(() => Buffer.alloc(0)))) return;
    const bytes = await get(url);
    if (!matches(bytes)) throw new Error(`${url} does not have the pinned digest`);
    await writeFile(path.join(mirror, name), bytes);
  };
  await keep(`sha256-${NODE.sha256}.tar.xz`, NODE.url, bytes => sha256(bytes) === NODE.sha256);
  for (const p of lockedPackages(await lockfile())) await keep(stored(p), p.url, bytes => packageMatches(p, bytes));
}

/** Builds from the mirror alone. A missing or altered input stops it. */
export async function buildFromMirror(mirror: string, revision: string) {
  const work = await mkdtemp(path.join(tmpdir(), 'scn-bundle-')), run = promisify(execFile);
  /** Checks the bytes, then unpacks those same bytes into a new folder. */
  const unpack = async (name: string, matches: (bytes: Uint8Array) => boolean, ...only: string[]) => {
    const bytes = await readFile(path.join(mirror, name)).catch(() => { throw new Error(`${name} is not in the mirror`); });
    if (!matches(bytes)) throw new Error(`${name} does not match its digest`);
    const folder = await mkdtemp(path.join(work, 'input-')), archive = `${folder}.archive`;
    await writeFile(archive, bytes);
    await run('tar', ['-xf', archive, '-C', folder, '--strip-components=1', '--no-same-owner', '--no-same-permissions', ...only]);
    return folder;
  };
  try {
    const node = await unpack(`sha256-${NODE.sha256}.tar.xz`, bytes => sha256(bytes) === NODE.sha256, `node-v${NODE.version}-linux-x64/bin/node`, `node-v${NODE.version}-linux-x64/LICENSE`);
    const packages = [];
    for (const p of lockedPackages(await lockfile())) packages.push({ ...p, files: await packageFiles(await unpack(stored(p), bytes => packageMatches(p, bytes))) });
    return await assemble({ revision, node: await readFile(path.join(node, 'bin/node')), nodeLicense: await readFile(path.join(node, 'LICENSE')), packages });
  } finally { await rm(work, { recursive: true, force: true }); }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [, , step, mirror, out, revision] = process.argv;
  if (step === 'fill' && mirror) await fillMirror(mirror, async url => {
    const response = await fetch(url, { redirect: 'error' });
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  });
  else if (step === 'build' && mirror && out && revision) {
    const built = await buildFromMirror(mirror, revision);
    await writeFile(out, built.tar);
    console.log(JSON.stringify({ sha256: built.sha256, bytes: built.bytes, files: built.manifest.files.length }));
  } else { console.error('usage: bundle-pack.ts fill <mirror> | build <mirror> <bundle.tar> <revision>'); process.exitCode = 2; }
}
