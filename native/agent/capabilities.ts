/** Capability report with injectable probes (#388). Missing data is reported as unavailable, never guessed. */
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { lstat, readdir, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildBundle, bundleProblems, type BundleManifest } from '../cloud/bundle';
import { sha256 } from '../cloud/canonical';
import type { AgentConfig } from './config';
import { AGENT_VERSION } from './config';
import type { BackendInfo, Capabilities, GpuInfo, Probed } from './protocol';
import { AGENT_ROOT, RECIPES, type RecipeEntry } from './recipes';

export interface Probes {
  gpus(): Promise<Probed<GpuInfo[]>>;
  runtimes(): Promise<Probed<{ name: string; version: string }[]>>;
  digest(): Promise<Probed<string>>;
  /** Optional: probe and self-check the render backend. Absent on hosts without one. */
  backend?(): Promise<Probed<BackendInfo>>;
}

const MIB = 1024 * 1024;
/** Parses `nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv,noheader,nounits` (memory in MiB). */
export function parseNvidiaSmi(stdout: string): Probed<GpuInfo[]> {
  const rows = stdout.split('\n').map(l => l.trim()).filter(Boolean);
  if (!rows.length) return { state: 'unavailable', reason: 'nvidia-smi listed no GPUs' };
  const gpus: GpuInfo[] = [];
  for (const row of rows) {
    const [model, driver, mib] = row.split(',').map(s => s.trim());
    if (!model || !driver) return { state: 'unavailable', reason: `Unrecognised nvidia-smi row: ${row.slice(0, 80)}` };
    const n = Number(mib);
    gpus.push({ model, driver, memoryBytes: Number.isFinite(n) && n > 0 ? Math.round(n * MIB) : null });
  }
  return { state: 'available', value: gpus };
}

export function nvidiaSmiProbe(run: (file: string, args: string[]) => Promise<string> = (file, args) => new Promise((resolve, reject) =>
  execFile(file, args, { timeout: 5000, env: { PATH: process.env.PATH ?? '/usr/bin:/bin' } }, (error, stdout) => error ? reject(error) : resolve(stdout)))): Probes['gpus'] {
  return async () => {
    try { return parseNvidiaSmi(await run('nvidia-smi', ['--query-gpu=name,driver_version,memory.total', '--format=csv,noheader,nounits'])); }
    catch (e) { return { state: 'unavailable', reason: `nvidia-smi not usable: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}` }; }
  };
}

/**
 * A bundle's own digest, worked out again from the files on disk: the value that was reviewed, signed and approved.
 * A changed, missing or added file gives no digest at all, so the node cannot enrol.
 */
export async function bundleDigest(root: string): Promise<Probed<string>> {
  try {
    const manifest = JSON.parse(await readFile(path.join(root, 'bundle.json'), 'utf8')) as BundleManifest;
    const problems = bundleProblems(manifest);
    if (problems.length) throw new Error(problems[0]);
    const missing = new Map(manifest.files.map(f => [f.path, f])), contents = new Map<string, Uint8Array>();
    for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
      const file = path.relative(root, path.join(entry.parentPath, entry.name));
      if (entry.isDirectory() || file === 'bundle.json') continue;
      const expected = entry.isFile() ? missing.get(file) : undefined;
      if (!expected) throw new Error(`${file} is not part of the bundle`);
      const bytes = await readFile(path.join(root, file));
      if (sha256(bytes) !== expected.sha256) throw new Error(`${file} was changed`);
      contents.set(expected.sha256, bytes);
      missing.delete(file);
    }
    if (missing.size) throw new Error(`${[...missing.keys()][0]} is missing`);
    const bundle = await buildBundle(manifest, async digest => contents.get(digest) ?? null);
    return { state: 'available', value: `sha256:${bundle.sha256}` };
  } catch (e) { return { state: 'unavailable', reason: `Installed bundle: ${(e as Error).message}` }; }
}

/** An installed bundle's digest. For a source checkout: sha256 over "relative-path NUL file-sha256 LF" for every installed source file, sorted. Tests are excluded. The install is
 *  `native/` and the `shared/` code it imports; packages in node_modules are covered by the worker bundle's digest instead. */
export async function installedDigest(only?: string): Promise<Probed<string>> {
  if (!only && await lstat(path.join(path.dirname(AGENT_ROOT), 'bundle.json')).catch(() => null)) return bundleDigest(path.dirname(AGENT_ROOT));
  const root = only ?? path.dirname(AGENT_ROOT), folders = only ? [only] : [AGENT_ROOT, path.join(root, 'shared')];
  const files: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && /\.(ts|mjs|sh|json)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) files.push(full);
    }
  };
  try { for (const folder of folders) await walk(folder); } catch (e) { return { state: 'unavailable', reason: `Install root unreadable: ${(e as Error).message}` }; }
  if (!files.length) return { state: 'unavailable', reason: 'No installed files found' };
  const hash = createHash('sha256');
  for (const file of files.map(f => path.relative(root, f).split(path.sep).join('/')).sort())
    hash.update(`${file}\0${createHash('sha256').update(await readFile(path.join(root, file))).digest('hex')}\n`);
  return { state: 'available', value: `sha256:${hash.digest('hex')}` };
}

export const defaultProbes: Probes = {
  gpus: nvidiaSmiProbe(),
  runtimes: async () => ({ state: 'available', value: [{ name: 'node', version: process.versions.node }] }),
  digest: () => installedDigest(),
};

export async function probeCapabilities(config: Pick<AgentConfig, 'mode' | 'slots'> & Partial<Pick<AgentConfig, 'host'>>, probes: Probes = defaultProbes, recipes: readonly RecipeEntry[] = RECIPES): Promise<Capabilities> {
  const [gpus, runtimes, runtimeDigest, backend] = await Promise.all([probes.gpus(), probes.runtimes(), probes.digest(), probes.backend?.()]);
  const slots = Array.from({ length: config.slots }, (_, slot) => {
    if (gpus.state === 'unavailable') return { slot, gpuIndex: null, memory: { state: 'unavailable' as const, reason: `No GPU data: ${gpus.reason}` } };
    const gpuIndex = slot % gpus.value.length, bytes = gpus.value[gpuIndex].memoryBytes;
    // Slots sharing one GPU split its memory; the unit is always stated.
    const sharing = Array.from({ length: config.slots }, (_, s) => s % gpus.value.length === gpuIndex).filter(Boolean).length;
    return { slot, gpuIndex, memory: bytes === null ? { state: 'unavailable' as const, reason: `GPU ${gpuIndex} reported no memory total` } : { state: 'available' as const, value: { bytes: Math.floor(bytes / sharing), unit: 'bytes' as const } } };
  });
  return {
    agentVersion: AGENT_VERSION, mode: config.mode,
    os: { platform: os.platform(), release: os.release(), arch: os.arch() },
    gpus, slots, runtimes, runtimeDigest,
    recipes: recipes.map(r => ({ id: r.id, version: r.version, runtime: r.runtime })),
    ...(config.host ? { host: { class: config.host.class, displayName: config.host.displayName, region: config.host.region, expiresAt: config.host.expiresAt, image: { ...config.host.image } } } : {}),
    ...(backend ? { backend } : {}),
  };
}
