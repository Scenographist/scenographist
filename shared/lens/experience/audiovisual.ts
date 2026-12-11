/** Explicit-input flat-surface geometry. No equipment catalogue or performance recommendations. */
import { z } from "zod";
import { rotate, unrotate, type Vec3 } from "../geometry";
const finite = z.number().finite();
const coordinate = finite.min(-10000).max(10000);
const angle = finite.min(-360000).max(360000);
const dimension = finite.min(1e-6).max(20000);
const point = z
  .object({ x: coordinate, y: coordinate, z: coordinate })
  .strict();
const rotation = z.object({ x: angle, y: angle, z: angle }).strict();
const surfaceSchema = z
  .object({
    widthM: dimension,
    heightM: dimension,
    position: point,
    rotationDegrees: rotation,
  })
  .strict();
export type FlatSurface = z.infer<typeof surfaceSchema>;
export interface InputEvidence {
  kind: "explicit-input" | "manufacturer";
  reference: string;
}
export interface ProjectionInput {
  surface: FlatSurface;
  throwRatio: { min: number; max: number; evidence: InputEvidence };
  lensPosition: Vec3;
}
export interface LedCabinetLayout {
  columns: number;
  rows: number;
  cabinetWidthM: number;
  cabinetHeightM: number;
  pixelsPerCabinet: { width: number; height: number } | null;
  evidence: InputEvidence;
}
const evidenceSchema = z
  .object({
    kind: z.enum(["explicit-input", "manufacturer"]),
    reference: z.string().trim().min(1).max(1000),
  })
  .strict();
const toWorld = (p: Vec3, s: FlatSurface) => {
  const v = rotate(p, s.rotationDegrees);
  return {
    x: s.position.x + v.x,
    y: s.position.y + v.y,
    z: s.position.z + v.z,
  };
};
const toLocal = (p: Vec3, s: FlatSurface) =>
  unrotate(
    { x: p.x - s.position.x, y: p.y - s.position.y, z: p.z - s.position.z },
    s.rotationDegrees,
  );
export function surfaceGeometry(raw: FlatSurface) {
  const s = surfaceSchema.parse(raw);
  const corners = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
  ].map(([x, y]) =>
    toWorld({ x: (x * s.widthM) / 2, y: (y * s.heightM) / 2, z: 0 }, s),
  );
  return {
    corners,
    normal: rotate({ x: 0, y: 0, z: 1 }, s.rotationDegrees),
    areaM2: s.widthM * s.heightM,
    aspectRatio: s.widthM / s.heightM,
    diagonalM: Math.hypot(s.widthM, s.heightM),
  };
}
export function viewingAnalysis(viewer: Vec3, raw: FlatSurface) {
  const s = surfaceSchema.parse(raw),
    local = toLocal(point.parse(viewer), s),
    distanceM = Math.hypot(local.x, local.y, local.z);
  const span = (offset: number, half: number) =>
    (Math.abs(
      Math.atan2(half - offset, Math.abs(local.z)) -
        Math.atan2(-half - offset, Math.abs(local.z)),
    ) *
      180) /
    Math.PI;
  return {
    distanceM,
    normalDistanceM: Math.abs(local.z),
    side: local.z > 0 ? "front" : local.z < 0 ? "back" : "coplanar",
    incidenceDegrees: distanceM
      ? (Math.acos(Math.max(-1, Math.min(1, local.z / distanceM))) * 180) /
        Math.PI
      : null,
    horizontalSpanDegrees: local.z === 0 ? null : span(local.x, s.widthM / 2),
    verticalSpanDegrees: local.z === 0 ? null : span(local.y, s.heightM / 2),
    projectedPointOnSurface:
      Math.abs(local.x) <= s.widthM / 2 && Math.abs(local.y) <= s.heightM / 2,
    notice:
      "Angular spans are orthogonal horizontal/vertical projections, not a solid angle, sightline/occlusion test or viewing-quality recommendation.",
  };
}
const RANGE_TOLERANCE_M = 1e-9;
/** Ratio uses lens reference-to-screen distance / image width. No near-field lens offsets are inferred. */
export function projectionGeometry(raw: ProjectionInput) {
  const p = z
    .object({
      surface: surfaceSchema,
      throwRatio: z
        .object({
          min: finite.min(1e-6).max(1000),
          max: finite.min(1e-6).max(1000),
          evidence: evidenceSchema,
        })
        .strict(),
      lensPosition: point,
    })
    .strict()
    .parse(raw);
  if (p.throwRatio.max < p.throwRatio.min)
    throw new Error("Throw-ratio range is reversed");
  const local = toLocal(p.lensPosition, p.surface),
    distanceM = Math.hypot(local.x, local.y, local.z),
    normalDistanceM = Math.abs(local.z);
  const onAxis = Math.hypot(local.x, local.y) <= 1e-8,
    ratio = normalDistanceM / p.surface.widthM;
  return {
    distanceRangeM: {
      min: p.surface.widthM * p.throwRatio.min,
      max: p.surface.widthM * p.throwRatio.max,
    },
    normalDistanceM,
    lensToCentreM: distanceM,
    onAxisLensPositions: {
      front: {
        min: toWorld(
          { x: 0, y: 0, z: p.surface.widthM * p.throwRatio.min },
          p.surface,
        ),
        max: toWorld(
          { x: 0, y: 0, z: p.surface.widthM * p.throwRatio.max },
          p.surface,
        ),
      },
      back: {
        min: toWorld(
          { x: 0, y: 0, z: -p.surface.widthM * p.throwRatio.min },
          p.surface,
        ),
        max: toWorld(
          { x: 0, y: 0, z: -p.surface.widthM * p.throwRatio.max },
          p.surface,
        ),
      },
    },
    impliedOnAxisThrowRatio: onAxis && normalDistanceM > 0 ? ratio : null,
    onAxis,
    side: local.z > 0 ? "front" : local.z < 0 ? "back" : "coplanar",
    // Compare distances, not a divided ratio: a lens measured exactly at width × ratio
    // (3 m × 1.1 = 3.3 m, or 23 ft converted to metres) must not fall one rounding
    // step outside its own range. The tolerance is far below the 0.5 mm reporting step.
    withinInputRatioRange:
      onAxis && normalDistanceM > 0
        ? normalDistanceM >= p.surface.widthM * p.throwRatio.min - RANGE_TOLERANCE_M &&
          normalDistanceM <= p.surface.widthM * p.throwRatio.max + RANGE_TOLERANCE_M
        : null,
    inputEvidence: p.throwRatio.evidence,
    notice:
      "Ideal flat on-axis distance/width geometry only. Manufacturer-labelled evidence is caller-supplied, not verified by this function. Lens offsets, optical zoom/focus, shift, keystone, distortion, mirrors, brightness and real model compatibility are unverified.",
  };
}
/** Cabinet pitch is not assumed. Both physical cabinet size and native pixels are explicit. */
export function ledSurface(raw: LedCabinetLayout) {
  const p = z
    .object({
      columns: z.number().int().min(1).max(10000),
      rows: z.number().int().min(1).max(10000),
      cabinetWidthM: dimension,
      cabinetHeightM: dimension,
      pixelsPerCabinet: z
        .object({
          width: z.number().int().min(1).max(100000),
          height: z.number().int().min(1).max(100000),
        })
        .strict()
        .nullable(),
      evidence: evidenceSchema,
    })
    .strict()
    .parse(raw);
  if (p.columns * p.rows > 1000000)
    throw new Error("LED cabinet count exceeds analysis budget");
  const widthM = p.columns * p.cabinetWidthM,
    heightM = p.rows * p.cabinetHeightM;
  if (widthM > 20000 || heightM > 20000)
    throw new Error("LED dimensions exceed analysis bounds");
  return {
    columns: p.columns,
    rows: p.rows,
    cabinetCount: p.columns * p.rows,
    widthM,
    heightM,
    areaM2: widthM * heightM,
    aspectRatio: widthM / heightM,
    resolution: p.pixelsPerCabinet
      ? {
          width: p.columns * p.pixelsPerCabinet.width,
          height: p.rows * p.pixelsPerCabinet.height,
        }
      : null,
    pixelPitchMm: p.pixelsPerCabinet
      ? {
          x: (p.cabinetWidthM * 1000) / p.pixelsPerCabinet.width,
          y: (p.cabinetHeightM * 1000) / p.pixelsPerCabinet.height,
        }
      : null,
    inputEvidence: p.evidence,
    notice:
      "Rectangular coplanar cabinet tiling only; seams, curvature, processors, electrical demand, rigging and viewing-performance acceptance are not calculated.",
  };
}
/** Aspect-preserving image within a physical rectangle; no crop or native device spec inferred. */
export function fitImage(
  surface: { widthM: number; heightM: number },
  image: { width: number; height: number },
) {
  const s = z
    .object({ widthM: dimension, heightM: dimension })
    .strict()
    .parse(surface);
  const i = z
    .object({
      width: finite.min(1e-6).max(1e9),
      height: finite.min(1e-6).max(1e9),
    })
    .strict()
    .parse(image);
  const scale = Math.min(s.widthM / i.width, s.heightM / i.height),
    widthM = i.width * scale,
    heightM = i.height * scale;
  return {
    widthM,
    heightM,
    horizontalUnusedM: s.widthM - widthM,
    verticalUnusedM: s.heightM - heightM,
    areaM2: widthM * heightM,
  };
}
