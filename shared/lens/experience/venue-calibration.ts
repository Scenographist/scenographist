import { z } from "zod";
import type { Scene, SceneOp } from "../../scene";
import type { Vec2 } from "../geometry";
import { toMetres } from "../../xr/calibration";
import { distance } from "./geometry";
import { checkPoint, checkPolygon, PLAN_EPSILON_M, pointLocation, segmentZones } from "./planar";

const point = z.object({ x: z.number().finite(), z: z.number().finite() }).strict();
const id = z.string().trim().min(1).max(160);
const sourceSchema = z.object({
  id,
  revision: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  surveyedOn: z.iso.date(),
}).strict();
const observation = z.object({ id, plan: point, site: point }).strict();
const regionFields = {
  id,
  outline: z.array(point).min(3).max(64),
};
const region = z.discriminatedUnion("confidence", [
  z.object({ ...regionFields, confidence: z.literal("measured"), observationIds: z.array(id).min(1).max(3) }).strict(),
  z.object({ ...regionFields, confidence: z.enum(["inferred", "unobserved"]) }).strict(),
]);
const inputSchema = z.object({
  source: sourceSchema,
  visuallyAccepted: z.boolean(),
  purpose: id,
  toleranceM: z.number().finite().positive(),
  siteUnit: z.enum(["m", "cm", "mm", "ft", "in"]),
  controls: z.tuple([observation, observation]),
  holdout: observation,
  regions: z.array(region).max(64),
}).strict();

export const VENUE_CALIBRATION_KEY = "lens-venue-calibration";
export const venueCalibrationSchema = inputSchema.superRefine((input, context) => {
  try {
    calibrateVenue(input);
  } catch (error) {
    context.addIssue({ code: "custom", message: error instanceof Error ? error.message : "Invalid venue calibration" });
  }
}).nullable();

export type VenuePlanSource = z.infer<typeof sourceSchema>;
export type VenueCalibrationInput = z.input<typeof inputSchema>;
export const VENUE_CALIBRATION_FORMAT = "scenographist.venue-calibration/1" as const;

/** Orientation-preserving 2D similarity transform from the plan frame to site XZ metres. */
function transformPoint(transform: { a: number; b: number; translateM: Vec2 }, plan: Vec2): Vec2 {
  const { a, b, translateM } = transform;
  return { x: a * plan.x - b * plan.z + translateM.x, z: b * plan.x + a * plan.z + translateM.z };
}

export function calibrateVenue(raw: unknown) {
  const input = inputSchema.parse(raw);
  const [start, end] = input.controls;
  const references = [start, end, input.holdout];
  const referenceIds = references.map(ref => ref.id);
  if (new Set(referenceIds).size !== 3) throw new Error("The checkpoint must be independent of both controls");
  if (new Set(input.regions.map(row => row.id)).size !== input.regions.length) throw new Error("Repeated venue region ID");
  const [u, v, test] = references.map(row => {
    checkPoint(row.plan);
    const siteM = toMetres({ x: row.site.x, y: 0, z: row.site.z }, input.siteUnit);
    checkPoint(siteM);
    return { plan: row.plan, site: siteM };
  });
  const byId = new Map(references.map(ref => [ref.id, ref.plan]));
  for (const row of input.regions) {
    checkPolygon(row.outline);
    if (row.confidence === "measured" && (new Set(row.observationIds).size !== row.observationIds.length ||
      row.observationIds.some(id => {
        const p = byId.get(id);
        return !p || pointLocation(p, row.outline) === "outside";
      }))) throw new Error(`Measured region ${row.id} needs distinct observations from this capture within its outline`);
  }
  const px = v.plan.x - u.plan.x, pz = v.plan.z - u.plan.z;
  const sx = v.site.x - u.site.x, sz = v.site.z - u.site.z;
  const planLength = Math.hypot(px, pz), siteLength = Math.hypot(sx, sz);
  if (planLength <= PLAN_EPSILON_M || siteLength <= PLAN_EPSILON_M) throw new Error("Controls must mark two distinct points in both frames");
  const crossTrack = Math.abs(px * (test.plan.z - u.plan.z) - pz * (test.plan.x - u.plan.x)) / planLength;
  if (crossTrack <= PLAN_EPSILON_M) throw new Error("The checkpoint must also test scale away from the control baseline");
  const a = (px * sx + pz * sz) / planLength ** 2;
  const b = (px * sz - pz * sx) / planLength ** 2;
  const transform = {
    a, b, scaleMPerPlanUnit: siteLength / planLength,
    translateM: { x: u.site.x - a * u.plan.x + b * u.plan.z, z: u.site.z - b * u.plan.x - a * u.plan.z },
  };
  const predictedM = transformPoint(transform, test.plan);
  const errorM = distance(predictedM, test.site);
  return {
    format: VENUE_CALIBRATION_FORMAT, ...input, transform, units: "m" as const,
    controlResiduals: [u, v].map((p, i) => ({ id: referenceIds[i], errorM: distance(transformPoint(transform, p.plan), p.site) })),
    checkpoint: { id: input.holdout.id, predictedM, observedM: { x: test.site.x, z: test.site.z }, errorM },
    registration: errorM <= input.toleranceM ? "within-tolerance" as const : "rejected" as const,
  };
}

export type VenueCalibration = ReturnType<typeof calibrateVenue>;

export function venueCalibrationOf(scene: Pick<Scene, "settings">): VenueCalibration | null {
  const input = scene.settings[VENUE_CALIBRATION_KEY];
  return input == null ? null : calibrateVenue(input);
}

/** Persist observations alone. Registration, residuals and eligibility are always recomputed. */
export function venueCalibrationOp(input: VenueCalibrationInput | null): SceneOp {
  return { type: "set scene setting", key: VENUE_CALIBRATION_KEY, value: venueCalibrationSchema.parse(input) };
}

/**
 * A capture revision invalidates only measurements pinned to it. The earlier
 * calibration still evaluates against its exact source and intended purpose.
 */
export function measureCalibratedVenue(
  calibration: VenueCalibration,
  source: VenuePlanSource,
  input: { purpose: string; from: Vec2; to: Vec2 },
) {
  const pinned = calibration.source;
  const blocked = (reason: "source-changed" | "purpose-mismatch" | "holdout-rejected" | "unmeasured-region") => ({
    eligible: false as const, metres: null, reason,
  });
  if (source.id !== pinned.id || source.revision !== pinned.revision || source.sha256 !== pinned.sha256) return blocked("source-changed");
  if (input.purpose !== calibration.purpose) return blocked("purpose-mismatch");
  if (calibration.registration !== "within-tolerance") return blocked("holdout-rejected");
  checkPoint(input.from);
  checkPoint(input.to);
  const planLength = distance(input.from, input.to);
  if (planLength <= PLAN_EPSILON_M) throw new Error("Measurement endpoints must be distinct");
  const coverage = calibration.regions.map(row => ({
    row,
    length: segmentZones(input.from, input.to, row.outline).reduce((sum, interval) => sum + (interval.end - interval.start) * planLength, 0),
  }));
  const measured = coverage.find(({ row, length }) => row.confidence === "measured" && planLength - length <= PLAN_EPSILON_M);
  if (!measured || coverage.some(({ row, length }) => row.confidence !== "measured" && length > PLAN_EPSILON_M)) {
    return blocked("unmeasured-region");
  }
  return {
    eligible: true as const, metres: planLength * calibration.transform.scaleMPerPlanUnit,
    reason: null, regionId: measured.row.id, source: { ...pinned }, purpose: calibration.purpose,
  };
}
