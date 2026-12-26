/**
 * Versioned image/build manifest and node readiness for the #415 cloud pilot.
 *
 * The manifest pins what a disposable GPU node boots: base OS, packages,
 * runtimes, the GPU driver/runtime pair it expects, the agent install digest
 * and the recipes it serves. A node is ready only when what it probed matches
 * the manifest and its render backend passed a self-check. Anything that
 * cannot be observed is reported unavailable, never assumed.
 *
 * Provider image IDs, accounts and credentials are deliberately absent: the
 * operator keeps them in the private run template (operator.ts).
 */
import { deviceNameKind } from '../../shared/device-class';
import type { Capabilities } from '../agent/protocol';
import { digestOf } from './canonical';

export const BUILD_SCHEMA = 'scenographist.cloud-build/1' as const;

export interface BuildManifest {
  schema: typeof BUILD_SCHEMA;
  revision: string;
  base: { os: string; version: string };
  /** Exact package versions installed on top of the base image, sorted by name. */
  packages: { name: string; version: string }[];
  runtimes: { node: string; tsx: string };
  /**
   * The driver/runtime pair the image expects. 'expected-unverified' until a
   * real node reports it; then the operator records the observation separately.
   */
  gpu: { driver: string; runtime: { name: 'cuda' | 'vulkan' | 'none'; version: string }; status: 'expected-unverified' | 'observed' };
  /** Backend the render recipes must select on this image, and on which device class. */
  backend: { name: string; device: 'gpu' | 'cpu' };
  agent: { version: string; digest: string };
  engine: { name: string; version: string; digest: string } | null;
  recipes: { id: string; version: string }[];
}

const ID = /^[a-z0-9][a-z0-9.-]{0,62}$/;
const VERSION = /^[A-Za-z0-9.:+~_-]{1,64}$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;

export function manifestProblems(raw: unknown): string[] {
  const m = (raw ?? {}) as Partial<BuildManifest>, errors: string[] = [];
  if (m.schema !== BUILD_SCHEMA) errors.push(`schema must be ${BUILD_SCHEMA}`);
  if (typeof m.revision !== 'string' || !ID.test(m.revision)) errors.push('revision must be a lowercase identifier');
  if (!m.base || !ID.test(String(m.base.os)) || !VERSION.test(String(m.base.version))) errors.push('base needs os and version');
  if (!Array.isArray(m.packages) || !m.packages.length) errors.push('packages must list at least one pinned package');
  else {
    const names = m.packages.map(p => p?.name);
    for (const p of m.packages) if (!p || !ID.test(String(p.name)) || !VERSION.test(String(p.version)) || /[*^<>]|latest/i.test(String(p.version))) errors.push(`package ${p?.name ?? '?'} needs an exact version`);
    if (names.join('\n') !== [...new Set(names)].sort().join('\n')) errors.push('packages must be unique and sorted by name');
  }
  if (!m.runtimes || !VERSION.test(String(m.runtimes.node)) || !VERSION.test(String(m.runtimes.tsx))) errors.push('runtimes need exact node and tsx versions');
  if (!m.gpu || !VERSION.test(String(m.gpu.driver)) || !['cuda', 'vulkan', 'none'].includes(String(m.gpu.runtime?.name)) || !VERSION.test(String(m.gpu.runtime?.version)) || !['expected-unverified', 'observed'].includes(String(m.gpu.status)))
    errors.push('gpu needs driver, runtime {name, version} and status');
  if (!m.backend || !ID.test(String(m.backend.name)) || !['gpu', 'cpu'].includes(String(m.backend.device))) errors.push('backend needs a name and device gpu|cpu');
  if (m.backend?.device === 'gpu' && m.gpu?.runtime?.name === 'none') errors.push('a gpu backend needs a GPU runtime');
  if (!m.agent || !VERSION.test(String(m.agent.version)) || !DIGEST.test(String(m.agent.digest))) errors.push('agent needs version and sha256: digest');
  if (m.engine !== null && (!m.engine || !ID.test(String(m.engine.name)) || !VERSION.test(String(m.engine.version)) || !DIGEST.test(String(m.engine.digest)))) errors.push('engine must be null or name, version and sha256: digest');
  if (!Array.isArray(m.recipes) || !m.recipes.length || m.recipes.some(r => !r || !ID.test(String(r.id)) || !VERSION.test(String(r.version)))) errors.push('recipes must list id@version entries');
  return errors;
}

export const manifestDigest = (m: BuildManifest) => digestOf(m);

export type Readiness = { ready: true } | { ready: false; reasons: string[] };

/**
 * Node readiness against one manifest. Wire it as the agent's `readiness`
 * option: a node that is not ready neither enrolls nor claims.
 */
export function readinessFor(manifest: BuildManifest) {
  const digest = manifestDigest(manifest);
  return (caps: Capabilities): Readiness => {
    const reasons: string[] = [];
    if (!caps.host) reasons.push('not a cloud-ephemeral host: no host profile');
    else {
      if (caps.host.image.revision !== manifest.revision) reasons.push(`image revision ${caps.host.image.revision} is not manifest revision ${manifest.revision}`);
      if (caps.host.image.manifestDigest !== digest) reasons.push('host image digest does not match the build manifest');
    }
    if (caps.runtimeDigest.state !== 'available') reasons.push(`agent install digest unavailable: ${caps.runtimeDigest.reason}`);
    else if (caps.runtimeDigest.value !== manifest.agent.digest) reasons.push('installed agent differs from the image manifest');
    for (const r of manifest.recipes) if (!caps.recipes.some(c => c.id === r.id && c.version === r.version)) reasons.push(`recipe ${r.id}@${r.version} not installed`);
    if (manifest.gpu.runtime.name !== 'none') {
      if (caps.gpus.state !== 'available') reasons.push(`GPU inventory unavailable: ${caps.gpus.reason}`);
      else for (const [i, g] of caps.gpus.value.entries()) if (g.driver !== manifest.gpu.driver) reasons.push(`GPU ${i} driver ${g.driver} is incompatible: image expects ${manifest.gpu.driver}`);
    }
    if (!caps.backend) reasons.push('no backend probe installed: self-check not run');
    else if (caps.backend.state !== 'available') reasons.push(`backend unavailable: ${caps.backend.reason}`);
    else {
      const b = caps.backend.value;
      if (b.name !== manifest.backend.name) reasons.push(`selected backend ${b.name} is not the image's ${manifest.backend.name}`);
      const selectedGpu = deviceNameKind(b.name, b.device) === 'not-software';
      if (manifest.backend.device === 'gpu' && !selectedGpu) reasons.push(`GPU advertised but backend selected device ${b.device}`);
      if (!b.selfCheck.passed) reasons.push(`backend self-check failed: ${b.selfCheck.detail}`);
    }
    return reasons.length ? { ready: false, reasons } : { ready: true };
  };
}

/**
 * Provenance an attempt carries. It names the image, engine and recipe, not the
 * node, so a replacement VM booted from the same manifest yields the same
 * provenance; the node and attempt are recorded beside it.
 */
export function provenanceOf(manifest: BuildManifest, recipe: { id: string; version: string }) {
  if (!manifest.recipes.some(r => r.id === recipe.id && r.version === recipe.version)) throw new Error(`Recipe ${recipe.id}@${recipe.version} is not in image ${manifest.revision}`);
  return { image: { revision: manifest.revision, manifestDigest: manifestDigest(manifest) }, engine: manifest.engine, recipe: { ...recipe }, driverExpected: { ...manifest.gpu, runtime: { ...manifest.gpu.runtime } } };
}

/** Build and boot are timed separately: one build serves many boots. */
export interface BuildTiming { manifestDigest: string; startedAt: string; finishedAt: string }
export interface BootTiming {
  manifestDigest: string;
  nodeId: string | null;
  /** Monotonic milliseconds from the provision request; null when not observed. */
  milestones: { requested: 0; running: number | null; agentStarted: number | null; ready: number | null; enrolled: number | null; firstClaim: number | null };
}
export function timingProblems(build: BuildTiming, boot: BootTiming): string[] {
  const errors: string[] = [];
  if (build.manifestDigest !== boot.manifestDigest) errors.push('boot is for another manifest than the build');
  if (!(Date.parse(build.finishedAt) >= Date.parse(build.startedAt))) errors.push('build finished before it started');
  let last = 0;
  for (const [k, v] of Object.entries(boot.milestones)) {
    if (v === null) continue;
    if (!Number.isFinite(v) || v < last) errors.push(`boot milestone ${k} is not monotonic`);
    else last = v;
  }
  return errors;
}

/** Reads a manifest file's JSON: drops a top-level $comment, then validates. */
export function parseManifest(json: string): BuildManifest {
  const { $comment: _comment, ...rest } = JSON.parse(json) as Record<string, unknown>;
  const problems = manifestProblems(rest);
  if (problems.length) throw new Error(`Invalid build manifest: ${problems.join('; ')}`);
  return rest as unknown as BuildManifest;
}
