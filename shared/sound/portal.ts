/**
 * Bounded two-room approximation (#417): one source and one listener on
 * opposite sides of one wall with one doorway. It answers only "is the
 * direct path open, through a closed leaf, or through the wall?", and the
 * relative gain and onset that follow from authored coefficients.
 *
 * Gated: it is a numeric fixture. No panel exposes it until #417's
 * prerequisites hold (a real frozen take wired to S1/T1, and the first
 * listening evidence), see `portalGate`. Reverberation, diffraction around the
 * opening's edges and multi-room paths are deferred, as the issue says.
 *
 * Conventions: metres, Y up, right handed (as the sound layout). The wall is
 * the vertical plane x = wall.x; room A is x < wall.x and room B x > wall.x.
 * The opening is the rectangle z ∈ [z0, z1], y ∈ [y0, y1] in that plane.
 * Coefficients are transmission loss in dB (positive = quieter). An authored
 * value is never reported as measured, and an unknown material never gets a
 * coefficient: the prediction falls back to distance only and says why.
 */
import { canonicalJson, sha256Hex } from "../export/take-publication";
type Vec3 = { x: number; y: number; z: number };
import { DEFAULT_DISTANCE, type DistanceModel } from "./layout";
import { distanceGain, dbToGain } from "./listener";

export const PORTAL_ALGORITHM = "direct-portal/1" as const;
/** Authored speed of sound for onset, m/s (dry air near 20 °C). Not measured. */
export const SPEED_OF_SOUND_MPS = 343;
/** A crossing within this distance of the opening's edge counts as inside it. */
export const EDGE_TOLERANCE_M = 1e-6;
/** Declared tolerance when comparing a predicted gain to an observed one. */
export const GAIN_TOLERANCE_DB = 0.01;
/** Largest transmission loss a coefficient may declare. */
export const MAX_TRANSMISSION_LOSS_DB = 120;

export interface MaterialCoefficient {
  id: string;
  /** Transmission loss through this surface, dB. */
  transmissionLossDb: number;
  units: "dB transmission loss";
  /** "authored" is a designer's stated value; "measured" needs a measurement reference. */
  status: "authored" | "measured";
  basis: string;
  measurementRef?: string;
}

export interface PortalInput {
  projectId: string;
  /** Revision of the geometry the opening and wall come from. */
  geometryRevision: number;
  wall: { id: string; x: number; materialId: string };
  /** Null when the take has no portal on this wall. */
  portal: {
    id: string;
    wallId: string;
    z0: number;
    z1: number;
    y0: number;
    y1: number;
    open: boolean;
    /** The material of the closed leaf. */
    leafMaterialId: string;
  } | null;
  materials: Record<string, MaterialCoefficient | undefined>;
  source: Vec3;
  listener: Vec3;
  distance?: DistanceModel;
}

export type PathState =
  | "same_room"
  | "through_opening"
  | "through_closed_leaf"
  | "through_wall";

export interface Prediction {
  algorithm: typeof PORTAL_ALGORITHM;
  /** Digest of every input the result depends on, the algorithm version included. */
  key: string;
  projectId: string;
  geometryRevision: number;
  state: "predicted" | "distance_only";
  path: PathState | "unknown";
  /** Where the straight path meets the wall plane; null in one room. */
  crossing: { y: number; z: number } | null;
  distanceM: number;
  distanceGain: number;
  transmissionLossDb: number;
  /** Linear gain at the listener, in [0, 1]. */
  gain: number;
  /** Onset delay after the cue, in samples at `sampleRate`, rounded to nearest. */
  onsetSamples: number;
  sampleRate: number;
  /** Where each number came from. */
  basis: {
    surfaceId: string | null;
    coefficient: MaterialCoefficient["status"] | "none";
    note: string;
  };
  missing: { what: string; action: string }[];
}

export type PortalProblem = { field: string; message: string };

const finite = (v: Vec3) => [v.x, v.y, v.z].every(Number.isFinite);

/** Input problems, or an empty list. Nothing with a problem is predicted. */
export function checkPortalInput(input: PortalInput): PortalProblem[] {
  const out: PortalProblem[] = [];
  if (!finite(input.source))
    out.push({
      field: "source",
      message: "Source position must be finite numbers.",
    });
  if (!finite(input.listener))
    out.push({
      field: "listener",
      message: "Listener position must be finite numbers.",
    });
  if (!Number.isFinite(input.wall.x))
    out.push({
      field: "wall.x",
      message: "Wall position must be a finite number.",
    });
  const p = input.portal;
  if (p) {
    if (p.wallId !== input.wall.id)
      out.push({
        field: "portal.wallId",
        message: `Portal ${p.id} is not on wall ${input.wall.id}.`,
      });
    if (
      ![p.z0, p.z1, p.y0, p.y1].every(Number.isFinite) ||
      p.z1 <= p.z0 ||
      p.y1 <= p.y0
    )
      out.push({
        field: "portal.opening",
        message: "The opening needs a positive width and height.",
      });
  }
  for (const [id, m] of Object.entries(input.materials)) {
    if (!m) continue;
    if (
      !Number.isFinite(m.transmissionLossDb) ||
      m.transmissionLossDb < 0 ||
      m.transmissionLossDb > MAX_TRANSMISSION_LOSS_DB
    )
      out.push({
        field: `materials.${id}`,
        message: `Transmission loss must be 0–${MAX_TRANSMISSION_LOSS_DB} dB.`,
      });
    if (m.status === "measured" && !m.measurementRef)
      out.push({
        field: `materials.${id}`,
        message: "A measured coefficient needs its measurement reference.",
      });
  }
  return out;
}

/** The lookup identity: every input the result depends on, and the algorithm version. */
export function predictionIdentity(input: PortalInput, sampleRate: number) {
  const used = [input.wall.materialId, input.portal?.leafMaterialId]
    .filter((x): x is string => !!x)
    .sort();
  return {
    algorithm: PORTAL_ALGORITHM,
    projectId: input.projectId,
    geometryRevision: input.geometryRevision,
    wall: input.wall,
    portal: input.portal,
    materials: Object.fromEntries(
      used.map((id) => [id, input.materials[id] ?? null]),
    ),
    source: input.source,
    listener: input.listener,
    distance: input.distance ?? DEFAULT_DISTANCE,
    sampleRate,
    speedOfSound: SPEED_OF_SOUND_MPS,
    edgeTolerance: EDGE_TOLERANCE_M,
  };
}

/** SHA-256 of the canonical lookup identity. */
export async function predictionKey(
  input: PortalInput,
  sampleRate: number,
): Promise<string> {
  return sha256Hex(canonicalJson(predictionIdentity(input, sampleRate)));
}

/** Where the straight segment from a to b meets the plane x = wx, or null if it does not cross. */
export function crossing(
  a: Vec3,
  b: Vec3,
  wx: number,
): { y: number; z: number } | null {
  const da = a.x - wx;
  const db = b.x - wx;
  if (da === 0 || db === 0 || Math.sign(da) === Math.sign(db)) return null;
  const t = da / (da - db);
  return { y: a.y + t * (b.y - a.y), z: a.z + t * (b.z - a.z) };
}

export function insideOpening(
  c: { y: number; z: number },
  p: NonNullable<PortalInput["portal"]>,
) {
  const e = EDGE_TOLERANCE_M;
  return (
    c.z >= p.z0 - e && c.z <= p.z1 + e && c.y >= p.y0 - e && c.y <= p.y1 + e
  );
}

/** Predicts one source-listener pair. Throws on invalid input; check it first for messages. */
export async function predict(
  input: PortalInput,
  sampleRate = 48000,
): Promise<Prediction> {
  const problems = checkPortalInput(input);
  if (problems.length)
    throw new RangeError(
      problems.map((p) => `${p.field}: ${p.message}`).join("; "),
    );
  const model = input.distance ?? DEFAULT_DISTANCE;
  const d = Math.hypot(
    input.listener.x - input.source.x,
    input.listener.y - input.source.y,
    input.listener.z - input.source.z,
  );
  const dg = distanceGain(d, model);
  const onsetSamples = Math.round((d * sampleRate) / SPEED_OF_SOUND_MPS);
  const base = {
    algorithm: PORTAL_ALGORITHM,
    key: await predictionKey(input, sampleRate),
    projectId: input.projectId,
    geometryRevision: input.geometryRevision,
    distanceM: d,
    distanceGain: dg,
    onsetSamples,
    sampleRate,
  };
  const c = crossing(input.source, input.listener, input.wall.x);
  if (!c)
    return {
      ...base,
      state: "predicted",
      path: "same_room",
      crossing: null,
      transmissionLossDb: 0,
      gain: dg,
      basis: {
        surfaceId: null,
        coefficient: "none",
        note: "Source and listener are on the same side of the wall.",
      },
      missing: [],
    };

  const p = input.portal;
  if (!p)
    return {
      ...base,
      state: "distance_only",
      path: "unknown",
      crossing: c,
      transmissionLossDb: 0,
      gain: dg,
      basis: {
        surfaceId: null,
        coefficient: "none",
        note: "Distance only: the take has no portal on this wall, so no path through it is assumed.",
      },
      missing: [
        {
          what: `No portal on wall ${input.wall.id}`,
          action:
            "Add the doorway to the wall in the take, or keep the distance-only preview.",
        },
      ],
    };
  let path: PathState;
  let surfaceId: string | null;
  let materialId: string | null;
  if (insideOpening(c, p)) {
    path = p.open ? "through_opening" : "through_closed_leaf";
    surfaceId = p.open ? null : p.id;
    materialId = p.open ? null : p.leafMaterialId;
  } else {
    path = "through_wall";
    surfaceId = input.wall.id;
    materialId = input.wall.materialId;
  }
  const missing: Prediction["missing"] = [];
  if (path === "through_opening")
    return {
      ...base,
      state: "predicted",
      path,
      crossing: c,
      transmissionLossDb: 0,
      gain: dg,
      basis: {
        surfaceId: p.id,
        coefficient: "none",
        note: "Direct path passes through the open doorway.",
      },
      missing,
    };
  const m = materialId ? input.materials[materialId] : undefined;
  if (!m) {
    missing.push({
      what: `No coefficient for material ${materialId}`,
      action: `Author a transmission loss for ${materialId}, with its basis, before comparing.`,
    });
    return {
      ...base,
      state: "distance_only",
      path,
      crossing: c,
      transmissionLossDb: 0,
      gain: dg,
      basis: {
        surfaceId,
        coefficient: "none",
        note: "Distance only: the surface's coefficient is unknown, so none is assumed.",
      },
      missing,
    };
  }
  const gain = Math.min(1, Math.max(0, dg * dbToGain(-m.transmissionLossDb)));
  return {
    ...base,
    state: "predicted",
    path,
    crossing: c,
    transmissionLossDb: m.transmissionLossDb,
    gain,
    basis: {
      surfaceId,
      coefficient: m.status,
      note: `${m.transmissionLossDb} dB ${m.status} transmission loss for ${m.id}: ${m.basis}`,
    },
    missing,
  };
}

/** Relative level of b against a, in dB. */
export const relativeDb = (a: number, b: number) => 20 * Math.log10(b / a);

/**
 * The documented transition when the opening changes while a source sounds:
 * a linear gain ramp of 10 ms starting at the change, never a restart of the
 * source and never a second onset.
 */
export function portalTransition(
  fromGain: number,
  toGain: number,
  atSample: number,
  sampleRate: number,
) {
  const length = Math.round(0.01 * sampleRate);
  return {
    fromGain,
    toGain,
    startSample: atSample,
    endSample: atSample + length,
  };
}

/** Renders a mono impulse response of the approximation: an impulse at the cue, delayed and scaled. */
export function renderPortalImpulse(options: {
  length: number;
  cueSample: number;
  /** Gain per output sample (from predictions and transitions). */
  gainAt: (sample: number) => number;
  onsetSamples: number;
  amplitude?: number;
}): Float32Array {
  const out = new Float32Array(options.length);
  const at = options.cueSample + options.onsetSamples;
  if (at >= 0 && at < out.length)
    out[at] = (options.amplitude ?? 1) * options.gainAt(at);
  return out;
}

export function transitionGain(
  t: ReturnType<typeof portalTransition>,
  sample: number,
) {
  if (sample <= t.startSample) return t.fromGain;
  if (sample >= t.endSample) return t.toGain;
  return (
    t.fromGain +
    ((t.toGain - t.fromGain) * (sample - t.startSample)) /
      (t.endSample - t.startSample)
  );
}

/** A prediction is current only for the exact inputs it was made from. */
export async function freshness(prediction: Prediction, current: PortalInput) {
  const key = await predictionKey(current, prediction.sampleRate);
  return key === prediction.key
    ? ({ label: "current" } as const)
    : ({
        label: "stale",
        message: `Made from geometry revision ${prediction.geometryRevision}; the inputs have changed since.`,
      } as const);
}

/** Predictions by key. A key names its project, so one project's result can never answer another's lookup. */
export class PortalCache {
  private readonly entries = new Map<string, Prediction>();
  computed = 0;
  async get(input: PortalInput, sampleRate = 48000): Promise<Prediction> {
    const key = await predictionKey(input, sampleRate);
    const hit = this.entries.get(key);
    if (hit) return hit;
    this.computed++;
    const p = await predict(input, sampleRate);
    this.entries.set(key, p);
    return p;
  }
  get size() {
    return this.entries.size;
  }
}

/**
 * #417's gate. Exposure needs both prerequisites as recorded evidence, not a
 * flag: a frozen take connected to S1/T1, and the first listening pass.
 */
export function portalGate(evidence: {
  takeIntegrationRef: string | null;
  listeningEvidenceRef: string | null;
}) {
  const missing: string[] = [];
  if (!evidence.takeIntegrationRef)
    missing.push("S1/T1 connected to a real frozen take");
  if (!evidence.listeningEvidenceRef)
    missing.push("the first listening evidence");
  return missing.length
    ? ({
        open: false,
        message: `Doorway acoustics preview is not available yet. Needs ${missing.join(" and ")} (#417).`,
      } as const)
    : ({ open: true } as const);
}
