// SCENO-INT-14 (#594): check a GPU and visual receipt against the images themselves.
//
// The closed check (validate.mjs) sees only numbers. This decodes the two PNGs
// again with native/render/compare.ts, recomputes every metric, and compares
// checker digests, kernels and the commit with what the caller trusts. It uses
// the same comparator that wrote the record, so it catches altered records and
// swapped images, not a mistake inside the comparator.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { KERNELS } from '../../../../native/render/backend';
import { compareStills } from '../../../../native/render/compare';
import { CHECKER_FILES, ROOT } from './receipt';
import { validateGpuVisualReceipt } from './validate.mjs';

type Comparison = Parameters<typeof compareStills>[0];
export interface TrustedInputs extends Omit<Comparison, 'tolerances' | 'maskThreshold'> {
  /** The commit the caller trusts. */
  revision: string;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function verifyGpuVisualReceipt(doc: any, t: TrustedInputs): { code: string; where: string }[] {
  const problems: { code: string; where: string }[] = validateGpuVisualReceipt(doc);
  const p = (code: string, where: string) => problems.push({ code, where });
  if (!/^[0-9a-f]{40}$/.test(t.revision) || doc?.revision !== t.revision) p('revision-mismatch', 'revision');
  if (!Array.isArray(doc?.dirtyFiles) || doc.dirtyFiles.length) p('dirty-evidence', 'dirtyFiles');
  const checker = CHECKER_FILES.map((path) => ({ path, sha256: createHash('sha256').update(readFileSync(resolve(ROOT, path))).digest('hex') }));
  if (!same(doc?.checker, checker)) p('checker-mismatch', 'checker');
  if (!same(doc?.workload?.kernels, KERNELS.map((k) => k.id))) p('kernel-set', 'workload.kernels');
  if (doc?.workload?.takeDigest !== t.expectedTakeDigest) p('take-digest-mismatch', 'workload.takeDigest');
  const m = t.candidateMeta;
  if (doc?.workload?.width !== m.width || doc?.workload?.height !== m.height || doc?.workload?.profile !== m.profile || doc?.workload?.camera !== `${m.camera.id}@${m.camera.revision}`) p('workload-mismatch', 'workload');
  if ((m.backend.kind as string) !== doc?.execution?.executed) p('execution-mismatch', 'execution.executed');
  if (!doc?.comparison) { p('no-comparison', 'comparison'); return problems; }
  const c = compareStills(t);
  if (doc.comparison.status !== c.status || !same(doc.comparison.blockers, c.blockers)) p('comparison-mismatch', 'comparison.status');
  if (doc.comparison.referenceSha256 !== c.reference.sha256 || doc.comparison.candidateSha256 !== c.candidate.sha256) p('image-mismatch', 'comparison');
  if (!same(doc.comparison.metrics, c.metrics)) p('metric-mismatch', 'comparison.metrics');
  return problems;
}
