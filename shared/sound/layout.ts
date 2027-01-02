/**
 * Sound layout (#387): emitters placed in the scene. Saved under the scene
 * setting key "sound" (registration is an integration step, see
 * docs/spatial-sound.md); a take without the key simply has no sound.
 *
 * Coordinates follow docs/scene-foundation.md: metres, Y up, right handed,
 * rotation degrees about X then Y then Z. Scene transforms are world space;
 * parentId only organises the outliner. A sound emitter may name an anchor
 * object: its position is then an offset in that object's own frame, so the
 * emitter follows the object when it moves or turns. That is the sound
 * module's own rule, not a change to scene parenting.
 */
import { z } from "zod";
import { rotate, type Vec3 } from "../lens/geometry";
import type { Scene, SceneObject } from "../scene";
import { stemReferenceSchema } from "./ports";

export const SOUND_KEY = "sound" as const;
/** Positions beyond this many metres from the origin are refused, as for experience planning. */
export const MAX_COORDINATE_M = 10000;

const finite = z.number().finite();
const coordinate = finite.min(-MAX_COORDINATE_M).max(MAX_COORDINATE_M);
const id = z
  .string()
  .min(1)
  .max(100)
  .refine(
    (v) => v.trim() === v && v.length > 0,
    "Emitter IDs must not be blank or padded",
  );
export const vec3Schema = z
  .object({ x: coordinate, y: coordinate, z: coordinate })
  .strict();

/** Inverse-clamped distance model, identical to the Web Audio "inverse" model. */
export const distanceModelSchema = z
  .object({
    refDistanceM: finite.min(0.01).max(1000),
    maxDistanceM: finite.min(0.02).max(MAX_COORDINATE_M),
    rolloff: finite.min(0).max(20),
  })
  .strict()
  .refine(
    (d) => d.maxDistanceM > d.refDistanceM,
    "The far limit must be beyond the reference distance",
  );
export type DistanceModel = z.infer<typeof distanceModelSchema>;
export const DEFAULT_DISTANCE: DistanceModel = {
  refDistanceM: 1,
  maxDistanceM: 50,
  rolloff: 1,
};

export const emitterSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("point"),
      id,
      name: z.string().min(1).max(200),
      stem: stemReferenceSchema,
      /** Scene object the emitter follows, or null for a fixed world position. */
      anchorObjectId: z.string().min(1).max(100).nullable(),
      /** World position, or the offset in the anchor's frame when anchored. */
      position: vec3Schema,
      gainDb: finite.min(-96).max(12),
      muted: z.boolean(),
      distance: distanceModelSchema,
    })
    .strict(),
  z
    .object({
      /** A bed plays at its own gain everywhere: no position, no distance attenuation. */
      kind: z.literal("ambient"),
      id,
      name: z.string().min(1).max(200),
      stem: stemReferenceSchema,
      gainDb: finite.min(-96).max(12),
      muted: z.boolean(),
    })
    .strict(),
  z
    .object({
      /** Many short calls from one source, such as birds in a tree (#1208). See scatter.ts. */
      kind: z.literal("scatter"),
      id,
      name: z.string().min(1).max(200),
      stems: z.array(stemReferenceSchema).min(1).max(16),
      anchorObjectId: z.string().min(1).max(100).nullable(),
      /** Middle of the region, as a point source's position. */
      position: vec3Schema,
      /** Size in metres of the box the calls come from. It turns with the anchor. */
      region: z.object({ x: finite.min(0).max(1000), y: finite.min(0).max(1000), z: finite.min(0).max(1000) }).strict(),
      /** Seconds from the start of one call to the start of the next. */
      interval: z.object({ min: finite.min(0.1).max(3600), max: finite.min(0.1).max(3600) }).strict().refine((v) => v.max >= v.min, "The longest gap must not be shorter than the shortest"),
      /** Each call is quieter by up to this much. */
      gainVaryDb: finite.min(0).max(24),
      /** Each call is higher or lower by up to this many semitones, which also makes it shorter or longer. */
      pitchVary: finite.min(0).max(12),
      seed: z.number().int().min(0).max(0xffffffff),
      gainDb: finite.min(-96).max(12),
      muted: z.boolean(),
      distance: distanceModelSchema,
    })
    .strict(),
]);
export type Emitter = z.infer<typeof emitterSchema>;
export type ScatterEmitter = Extract<Emitter, { kind: "scatter" }>;
/** What can be changed of a scatter source after it is placed. Its position is set as for a point source. */
export type ScatterChange = Pick<ScatterEmitter, "stems" | "interval" | "region" | "gainVaryDb" | "pitchVary" | "seed">;
/** Every recording a source uses. */
export const stemsOf = (e: Emitter) => (e.kind === "scatter" ? e.stems : [e.stem]);
export type PointEmitter = Extract<Emitter, { kind: "point" }>;

export const soundLayoutSchema = z
  .object({
    version: z.literal(1),
    units: z.literal("m"),
    upAxis: z.literal("Y"),
    handedness: z.literal("right"),
    emitters: z.array(emitterSchema).max(200),
  })
  .strict()
  .superRefine((layout, ctx) => {
    const seen = new Set<string>();
    layout.emitters.forEach((e, i) => {
      if (seen.has(e.id))
        ctx.addIssue({
          code: "custom",
          message: `Duplicate emitter ID: ${e.id}`,
          path: ["emitters", i, "id"],
        });
      seen.add(e.id);
    });
  });
export type SoundLayout = z.infer<typeof soundLayoutSchema>;

export function emptySoundLayout(): SoundLayout {
  return {
    version: 1,
    units: "m",
    upAxis: "Y",
    handedness: "right",
    emitters: [],
  };
}

/** A take or scene's sound: absent (no extension, e.g. an older take), or a validated layout. */
export function soundLayoutOf(
  scene: Pick<Scene, "settings">,
):
  | { state: "absent" }
  | { state: "invalid"; issues: string[] }
  | { state: "present"; layout: SoundLayout } {
  const raw = scene.settings[SOUND_KEY];
  if (raw === undefined || raw === null) return { state: "absent" };
  const parsed = soundLayoutSchema.safeParse(raw);
  return parsed.success
    ? { state: "present", layout: parsed.data }
    : {
        state: "invalid",
        issues: parsed.error.issues.map(
          (i) => `${i.path.join(".")}: ${i.message}`,
        ),
      };
}

/**
 * What a listener should expect. "silent" is a deliberate choice (a layout
 * with no emitters, or every emitter muted); "unavailable" means sound was
 * placed but some stems cannot play. They are never shown the same way.
 */
export function soundscapeStatus(
  layout: ReturnType<typeof soundLayoutOf>,
  stemReady: (emitter: Emitter) => boolean,
):
  | { state: "no_sound"; message: string }
  | { state: "invalid"; message: string }
  | { state: "silent"; message: string }
  | { state: "unavailable"; emitterIds: string[]; message: string }
  | { state: "ready"; message: string } {
  if (layout.state === "absent")
    return {
      state: "no_sound",
      message: "This take has no sound layout. Add a source to start one.",
    };
  if (layout.state === "invalid")
    return {
      state: "invalid",
      message: "The saved sound layout cannot be read; nothing will play.",
    };
  const { emitters } = layout.layout;
  if (!emitters.length || emitters.every((e) => e.muted))
    return {
      state: "silent",
      message: "Silent by design: no source is set to play.",
    };
  const missing = emitters
    .filter((e) => !e.muted && !stemReady(e))
    .map((e) => e.id);
  if (missing.length)
    return {
      state: "unavailable",
      emitterIds: missing,
      message: `${missing.length} source${missing.length > 1 ? "s" : ""} cannot play: the stem is unavailable.`,
    };
  return { state: "ready", message: "All sources are ready." };
}

/** Units a frozen take or an imported layout may declare. */
export const LENGTH_UNITS = {
  m: 1,
  cm: 0.01,
  mm: 0.001,
  ft: 0.3048,
  in: 0.0254,
} as const;
export type LengthUnit = keyof typeof LENGTH_UNITS;
export interface DeclaredFrame {
  units: string;
  upAxis: string;
  handedness: string;
}

/**
 * A point in a declared frame to listener space: metres, Y up, right handed.
 * Unknown units or axes are refused rather than guessed.
 */
export function toListenerSpace(p: Vec3, frame: DeclaredFrame): Vec3 {
  const scale = (LENGTH_UNITS as Record<string, number>)[frame.units];
  if (scale === undefined)
    throw new RangeError(`Unsupported length unit: ${frame.units}`);
  if (frame.handedness !== "right")
    throw new RangeError("Only right-handed frames are supported");
  if (![p.x, p.y, p.z].every(Number.isFinite))
    throw new RangeError("Coordinates must be finite");
  const m = { x: p.x * scale, y: p.y * scale, z: p.z * scale };
  if (frame.upAxis === "Y") return m;
  // Z up to Y up is the inverse of the exporters' (x, -z, y).
  if (frame.upAxis === "Z") return { x: m.x, y: m.z, z: -m.y };
  throw new RangeError(`Unsupported up axis: ${frame.upAxis}`);
}

/** Checks a transform before preview; every component must be finite and in range. */
export function validateTransform(
  p: unknown,
): { ok: true; value: Vec3 } | { ok: false; message: string } {
  const r = vec3Schema.safeParse(p);
  if (r.success) return { ok: true, value: r.data };
  const issue = r.error.issues[0];
  return {
    ok: false,
    message: `${issue.path.join(".") || "position"}: ${issue.message}`,
  };
}

export type PlacedEmitter =
  | { emitterId: string; state: "placed"; kind: "point"; position: Vec3 }
  /** `turn` is the anchor's rotation, which the region follows. */
  | { emitterId: string; state: "placed"; kind: "scatter"; position: Vec3; turn: Vec3 }
  | { emitterId: string; state: "ambient"; kind: "ambient" }
  | {
      emitterId: string;
      state: "anchor_missing";
      kind: "point" | "scatter";
      anchorObjectId: string;
      message: string;
    };

/**
 * World positions for a layout against the current scene objects. An emitter
 * whose anchor was removed is not moved to its offset or the origin: it stops
 * and says why, until it is re-anchored or given a world position.
 */
export function placeEmitters(
  layout: SoundLayout,
  objects: Pick<SceneObject, "id" | "position" | "rotation">[],
): PlacedEmitter[] {
  const byId = new Map(objects.map((o) => [o.id, o]));
  return layout.emitters.map((e): PlacedEmitter => {
    if (e.kind === "ambient")
      return { emitterId: e.id, state: "ambient", kind: "ambient" };
    const as = (position: Vec3, turn: Vec3): PlacedEmitter =>
      e.kind === "scatter"
        ? { emitterId: e.id, state: "placed", kind: "scatter", position, turn }
        : { emitterId: e.id, state: "placed", kind: "point", position };
    if (!e.anchorObjectId) return as(e.position, { x: 0, y: 0, z: 0 });
    const anchor = byId.get(e.anchorObjectId);
    if (!anchor)
      return {
        emitterId: e.id,
        state: "anchor_missing",
        kind: e.kind,
        anchorObjectId: e.anchorObjectId,
        message:
          "The object this source follows was removed. Choose a new object or a fixed position.",
      };
    const offset = rotate(e.position, anchor.rotation);
    return as(
      {
        x: anchor.position.x + offset.x,
        y: anchor.position.y + offset.y,
        z: anchor.position.z + offset.z,
      },
      anchor.rotation,
    );
  });
}

/** Replaces one emitter's position after validation; the rest of the layout is unchanged. */
export function setEmitterPosition(
  layout: SoundLayout,
  emitterId: string,
  position: unknown,
): SoundLayout {
  const checked = validateTransform(position);
  if (!checked.ok) throw new RangeError(checked.message);
  const next = structuredClone(layout);
  const e = next.emitters.find((x) => x.id === emitterId);
  if (!e) throw new Error(`No emitter ${emitterId}`);
  if (e.kind === "ambient") throw new Error("An ambient bed has no position");
  e.position = checked.value;
  return soundLayoutSchema.parse(next);
}

export function setEmitterMuted(
  layout: SoundLayout,
  emitterId: string,
  muted: boolean,
): SoundLayout {
  const next = structuredClone(layout);
  const e = next.emitters.find((x) => x.id === emitterId);
  if (!e) throw new Error(`No emitter ${emitterId}`);
  e.muted = muted;
  return soundLayoutSchema.parse(next);
}

/** Changes how often a scatter source calls, or its seed; the rest of the layout is unchanged. */
export function setScatter(layout: SoundLayout, emitterId: string, change: Partial<ScatterChange>): SoundLayout {
  if (!layout.emitters.some((e) => e.id === emitterId && e.kind === "scatter")) throw new Error(`No scatter source ${emitterId}`);
  return soundLayoutSchema.parse({ ...layout, emitters: layout.emitters.map((e) => (e.id === emitterId ? { ...e, ...change } : e)) });
}
