// SCENO-INT-14 (#594): GPU device and visual receipt.
//
// Built from the existing evidence: the backend selection and output record
// in native/render/backend.ts and the still comparison in
// native/render/compare.ts. It records hardware, backend, driver and workload,
// classifies the device from its reported names (classify.mjs), and derives
// the only claims the record supports. A CPU or software run can never claim
// GPU hardware evidence, and a fixture can never claim anything.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { KERNELS, type BackendSelection } from '../../../../native/render/backend';
import type { ComparisonRecord } from '../../../../native/render/compare';
import { classifyDevice } from './classify.mjs';
import { claimsOf, SCHEMA } from './validate.mjs';

export const ROOT = resolve(import.meta.dirname, '../../../..');
export const CHECKER_FILES = [
  'scripts/intelligence/domain/gpu/receipt.ts',
  'scripts/intelligence/domain/gpu/classify.mjs',
  'scripts/intelligence/domain/gpu/tolerances.mjs',
  'scripts/intelligence/domain/gpu/validate.mjs',
  'scripts/intelligence/domain/gpu/verify.ts',
  'native/render/compare.ts',
];
const sha256 = (path: string) => createHash('sha256').update(readFileSync(resolve(ROOT, path))).digest('hex');

/** What the render produced, in the terms of StillMetadata (or a frame of a sequence). */
export interface RenderOutput {
  renderer: string;
  backendKind: 'cpu-reference' | 'gpu';
  /** For the CPU reference: StillMetadata.backend fields. */
  cpu?: { platform: string; arch: string; cpu: string };
  profile: string;
  width: number;
  height: number;
  frames: number;
  takeDigest: string;
  camera: string;
  sha256: string;
}

export interface Provenance { runner: string; runId: string; collectedAt: string; collector: string; authorisedBy: string }

export interface BuildOptions {
  selection: BackendSelection;
  output: RenderOutput;
  comparison: ComparisonRecord | null;
  observation: 'fixture' | 'observed';
  provenance?: Provenance | null;
  revision?: string | null;
  dirtyFiles?: string[];
}

export function buildGpuVisualReceipt(o: BuildOptions) {
  const s = o.selection;
  if (!s.observed) throw new Error(`No output can exist: backend ${s.status} (${s.reason})`);
  // Mirrors outputBackendRecord(): selection and output must agree on what executed.
  if ((s.observed.kind === 'gpu') !== (o.output.backendKind === 'gpu')) throw new Error('Selection and output disagree about the backend that executed');
  const execution = {
    requested: s.requested,
    executed: o.output.backendKind,
    label: s.label,
    fallback: s.status === 'fallback',
    renderer: s.observed.kind === 'gpu' ? s.observed.renderer : o.output.renderer,
    reason: s.reason,
  };
  const reported = s.observed.kind === 'gpu'
    ? { adapter: s.observed.device.adapter, device: s.observed.device.device, driver: s.observed.device.driver }
    : { adapter: `${o.output.cpu?.platform ?? 'unknown'}/${o.output.cpu?.arch ?? 'unknown'}`, device: o.output.cpu?.cpu ?? 'unavailable', driver: null };
  const { deviceClass, reasons } = classifyDevice({ executed: execution.executed, ...reported });
  const comparison = o.comparison && {
    status: o.comparison.status,
    blockers: o.comparison.blockers,
    decoder: o.comparison.decoder,
    tolerances: { ...o.comparison.tolerances },
    referenceSha256: o.comparison.reference.sha256,
    candidateSha256: o.comparison.candidate.sha256,
    referenceTakeDigest: o.comparison.reference.takeDigest,
    candidateTakeDigest: o.comparison.candidate.takeDigest,
    metrics: o.comparison.metrics.map((m) => ({ ...m })),
  };
  const claims = claimsOf({ execution, deviceClass, observation: o.observation, comparisonStatus: comparison ? comparison.status : 'not-run' });
  const notRun = [
    { area: 'physical-gpu-execution', reason: claims.gpuExecution
      ? 'The run reports a GPU, but nothing in this record proves it. See device-attestation.'
      : 'No observed GPU run is recorded here. GPU_RENDERERS is empty on this revision.' },
    { area: 'shader-validation', reason: 'No shader or GPU kernel source exists in native/render to validate.' },
    { area: 'driver-compatibility', reason: 'No driver was exercised; any driver string is a probe self-report.' },
    { area: 'vram-and-timing', reason: 'Peak VRAM and GPU timings need a GPU run on authorised hardware (#479, #415), against a stable workload budget (#477).' },
    { area: 'localised-error', reason: 'The colour metric is a mean over the interior, so a small patch with a large error can pass. A maximum or tile limit needs calibrated baselines (#477).' },
    { area: 'device-attestation', reason: 'Device names and provenance are text supplied with the run. No signature or attestation is checked (#584, #586).' },
    { area: 'envelope-binding', reason: 'This payload is not yet written as a sceno.intelligence.domain-receipt/v1 record (#583).' },
  ];
  if (!comparison) notRun.push({ area: 'visual-comparison', reason: 'No comparison record was supplied for this output.' });
  return {
    schema: SCHEMA,
    domain: 'gpu-visual' as const,
    revision: o.revision ?? null,
    dirtyFiles: o.dirtyFiles ?? [],
    checker: CHECKER_FILES.map((path) => ({ path, sha256: sha256(path) })),
    observation: o.observation,
    provenance: o.observation === 'observed' ? o.provenance ?? null : null,
    execution,
    device: { ...reported, deviceClass, reasons, selfReported: true },
    workload: {
      recipe: o.output.frames > 1 ? 'render.sequence@1' : 'render.still@1',
      profile: o.output.profile,
      width: o.output.width,
      height: o.output.height,
      frames: o.output.frames,
      takeDigest: o.output.takeDigest,
      camera: o.output.camera,
      kernels: KERNELS.map((k) => k.id),
      outputSha256: o.output.sha256,
    },
    comparison,
    claims,
    releaseAuthorized: false as const,
    notRun,
  };
}
export type GpuVisualReceipt = ReturnType<typeof buildGpuVisualReceipt>;
