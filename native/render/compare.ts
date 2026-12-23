/** CPU parity metric for digest-pinned, display-referred stills. */
import { createHash } from 'node:crypto';
import { inspectPng } from './png';
import type { StillMetadata } from './still';

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

export interface Decoded { width: number; height: number; rgb: Uint8Array; decoder: string }

/** The project reader is separately verified against hand-stated fixture bytes. */
export function decodeComparisonPng(png: Uint8Array): Decoded {
  const { width, height, rgb } = inspectPng(png);
  return { width, height, rgb, decoder: 'scenographist.rgb8-png/1' };
}

/** Foreground: any channel differs from the background colour by more than `threshold` levels. */
export function foregroundMask(img: Decoded, background: [number, number, number], threshold = 3): Uint8Array {
  const m = new Uint8Array(img.width * img.height);
  for (let i = 0; i < m.length; i++) {
    const d = Math.max(Math.abs(img.rgb[i * 3] - background[0]), Math.abs(img.rgb[i * 3 + 1] - background[1]), Math.abs(img.rgb[i * 3 + 2] - background[2]));
    m[i] = d > threshold ? 1 : 0;
  }
  return m;
}

/** Pixels within `radius` (Chebyshev) of a mask boundary. */
export function edgeBand(mask: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  const edge = new Uint8Array(mask.length), band = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const v = mask[y * width + x];
    if ((x > 0 && mask[y * width + x - 1] !== v) || (x + 1 < width && mask[y * width + x + 1] !== v) || (y > 0 && mask[(y - 1) * width + x] !== v) || (y + 1 < height && mask[(y + 1) * width + x] !== v)) edge[y * width + x] = 1;
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!edge[y * width + x]) continue;
    for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy >= 0 && yy < height && xx >= 0 && xx < width) band[yy * width + xx] = 1;
    }
  }
  return band;
}

export interface Tolerances {
  /** Silhouette intersection-over-union, at least. */
  silhouetteIoU: number;
  /** Mask disagreements outside the edge band, as a fraction of reference foreground, at most. */
  disagreementOutsideBand: number;
  /** Edge band half-width in pixels. */
  bandRadius: number;
  /** Mean absolute difference (8-bit levels, all channels) over interior foreground, at most. */
  materialMeanAbs: number;
}
export const DEFAULT_TOLERANCES: Tolerances = { silhouetteIoU: 0.98, disagreementOutsideBand: 0.001, bandRadius: 1, materialMeanAbs: 2 };

type Meta = Pick<StillMetadata, 'take' | 'camera' | 'width' | 'height' | 'profile' | 'color' | 'frameIndex' | 'samples' | 'seed' | 'backend' | 'evidence' | 'output'>;
export interface Metric { name: string; value: number; tolerance: number; comparator: '>=' | '<='; pass: boolean }
export interface ComparisonRecord {
  schema: 'scenographist.still-comparison/1';
  status: 'accepted' | 'rejected' | 'blocked';
  blockers: string[];
  reference: { sha256: string; takeDigest: string; camera: string; width: number; height: number; backend: string; evidence: string };
  candidate: { sha256: string; takeDigest: string; camera: string; width: number; height: number; backend: string; evidence: string };
  decoder: string | null;
  tolerances: Tolerances;
  sampleSet: { pixels: number; referenceForeground: number; interior: number; band: number; backgroundRgb: [number, number, number]; maskThreshold: number } | null;
  metrics: Metric[];
  /** Recorded separately; never alters status or metrics. */
  review: { state: 'pending' } | { state: 'reviewed'; reviewer: string; verdict: 'looks-equivalent' | 'visible-difference'; notes: string; at: string };
}

const side = (png: Uint8Array, m: Meta) => ({ sha256: sha(png), takeDigest: m.take.takeDigest, camera: `${m.camera.id}@${m.camera.revision}`, width: m.width, height: m.height, backend: m.backend.kind, evidence: m.evidence });

export function compareStills(o: { reference: Uint8Array; referenceMeta: Meta; candidate: Uint8Array; candidateMeta: Meta; expectedTakeDigest: string; publishedCandidateSha256?: string; background: [number, number, number]; tolerances?: Tolerances; maskThreshold?: number }): ComparisonRecord {
  const tol = o.tolerances ?? DEFAULT_TOLERANCES, threshold = o.maskThreshold ?? 3;
  const record: ComparisonRecord = {
    schema: 'scenographist.still-comparison/1', status: 'blocked', blockers: [],
    reference: side(o.reference, o.referenceMeta), candidate: side(o.candidate, o.candidateMeta),
    decoder: null, tolerances: tol, sampleSet: null, metrics: [], review: { state: 'pending' },
  };
  // Blocked before any pixel is read: a mismatched pair has no meaningful score.
  if (o.referenceMeta.take.takeDigest !== o.expectedTakeDigest) record.blockers.push('reference is not from the expected take');
  if (o.candidateMeta.take.takeDigest !== o.expectedTakeDigest) record.blockers.push('candidate is not from the expected take');
  if (record.reference.camera !== record.candidate.camera) record.blockers.push(`camera ${record.candidate.camera} differs from ${record.reference.camera}`);
  if (o.referenceMeta.profile !== o.candidateMeta.profile) record.blockers.push('profiles differ');
  if (o.referenceMeta.frameIndex !== o.candidateMeta.frameIndex || o.referenceMeta.seed !== o.candidateMeta.seed ||
      o.referenceMeta.samples !== o.candidateMeta.samples) record.blockers.push('frame or sampling settings differ');
  const referenceColor = o.referenceMeta.color, candidateColor = o.candidateMeta.color;
  if (!referenceColor || !candidateColor || referenceColor.configDigest !== candidateColor.configDigest ||
      referenceColor.working !== candidateColor.working || referenceColor.display !== candidateColor.display ||
      referenceColor.view !== candidateColor.view) record.blockers.push('color configurations differ');
  if (o.referenceMeta.output.bytes !== o.reference.byteLength || o.candidateMeta.output.bytes !== o.candidate.byteLength)
    record.blockers.push('image sizes do not match their metadata');
  if (o.referenceMeta.output.sha256 !== record.reference.sha256 || o.candidateMeta.output.sha256 !== record.candidate.sha256) record.blockers.push('image bytes do not match their metadata');
  if (record.candidate.width !== record.reference.width || record.candidate.height !== record.reference.height)
    record.blockers.push('declared dimensions differ');
  if (o.publishedCandidateSha256 !== undefined && o.publishedCandidateSha256 !== record.candidate.sha256)
    record.blockers.push('candidate bytes do not match the published artifact digest');
  if (record.blockers.length) return record;
  let ref: Decoded, cand: Decoded;
  try {
    ref = decodeComparisonPng(o.reference);
    cand = decodeComparisonPng(o.candidate);
  } catch {
    record.blockers.push('image cannot be decoded under the RGB8 render contract');
    return record;
  }
  record.decoder = ref.decoder;
  if (ref.width !== o.referenceMeta.width || ref.height !== o.referenceMeta.height) record.blockers.push(`reference decodes to ${ref.width}×${ref.height}`);
  if (cand.width !== ref.width || cand.height !== ref.height) record.blockers.push(`candidate decodes to ${cand.width}×${cand.height}, reference ${ref.width}×${ref.height}`);
  if (record.blockers.length) return record;
  const W = ref.width, H = ref.height, rm = foregroundMask(ref, o.background, threshold), cm = foregroundMask(cand, o.background, threshold);
  const band = edgeBand(rm, W, H, tol.bandRadius);
  let inter = 0, union = 0, fg = 0, outside = 0, interior = 0, bandCount = 0, absSum = 0;
  for (let i = 0; i < rm.length; i++) {
    if (rm[i]) fg++;
    if (band[i]) bandCount++;
    if (rm[i] && cm[i]) inter++;
    if (rm[i] || cm[i]) union++;
    if (rm[i] !== cm[i] && !band[i]) outside++;
    if (rm[i] && cm[i] && !band[i]) {
      interior++;
      for (let c = 0; c < 3; c++) absSum += Math.abs(ref.rgb[i * 3 + c] - cand.rgb[i * 3 + c]);
    }
  }
  const metric = (name: string, value: number, tolerance: number, comparator: '>=' | '<='): Metric => ({ name, value, tolerance, comparator, pass: comparator === '>=' ? value >= tolerance : value <= tolerance });
  record.sampleSet = { pixels: W * H, referenceForeground: fg, interior, band: bandCount, backgroundRgb: o.background, maskThreshold: threshold };
  record.metrics = [
    metric('silhouette-iou', union ? inter / union : 1, tol.silhouetteIoU, '>='),
    metric('mask-disagreement-outside-edge-band', fg ? outside / fg : 0, tol.disagreementOutsideBand, '<='),
    metric('interior-material-mean-abs-levels', interior ? absSum / (interior * 3) : Infinity, tol.materialMeanAbs, '<='),
  ];
  record.status = record.metrics.every(m => m.pass) ? 'accepted' : 'rejected';
  return record;
}

/** Off-node entry point. The released digest is supplied separately from node metadata. */
export function comparePublishedStills(
  input: Parameters<typeof compareStills>[0] & { publishedCandidateSha256: string },
): ComparisonRecord {
  return compareStills({ ...input, publishedCandidateSha256: input.publishedCandidateSha256 ?? '' });
}

export function withReview(record: ComparisonRecord, review: Extract<ComparisonRecord['review'], { state: 'reviewed' }>): ComparisonRecord {
  return { ...record, review };
}

/** #391 task 63: a synthetic swatch chart and its numeric read-back. Cells are `cell` px squares in one row. */
export function swatchChart(colors: [number, number, number][], cell: number) {
  const width = colors.length * cell, height = cell, rgb = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) rgb.set(colors[Math.floor(x / cell)], (y * width + x) * 3);
  return { rgb, width, height };
}
export function readSwatches(img: Decoded, count: number, cell: number, inset = 2) {
  return Array.from({ length: count }, (_, k) => {
    const sum = [0, 0, 0]; let n = 0;
    for (let y = inset; y < cell - inset; y++) for (let x = k * cell + inset; x < (k + 1) * cell - inset; x++) { const i = (y * img.width + x) * 3; sum[0] += img.rgb[i]; sum[1] += img.rgb[i + 1]; sum[2] += img.rgb[i + 2]; n++; }
    return sum.map(s => s / n) as [number, number, number];
  });
}
