/**
 * Frozen sound exchange (#387), v1: what an independent player needs to
 * replay a take's soundscape without the live project. Built from a take's
 * frozen snapshot, never the live scene, and keyed by the take digest.
 *
 * It carries emitter IDs and world transforms (metres, Y up, right handed),
 * released stem references with their SHA-256, channel order, sample rate and
 * frame count, and cues in their original integer-tick timing basis. The
 * manifest digest is the SHA-256 of its canonical JSON.
 *
 * Fail closed: if any placed stem is not authorised, missing, altered or
 * unreadable, no manifest is produced. Room acoustics are always labelled
 * unmeasured. Stem bytes are referenced by digest; they are delivered beside
 * the manifest by whoever owns delivery.
 */
import { z } from "zod";
import { canonicalJson, sha256Hex } from "../export/take-publication";
import type { Scene } from "../scene";
import { placeEmitters, soundLayoutOf, stemsOf } from "./layout";
import { SCATTER_SCHEDULE } from "./scatter";
import { ROOM_ACOUSTICS } from "./listener";
import {
  stemReferenceSchema,
  timeBaseSchema,
  type StemReference,
  type TakeIdentity,
  type TimeBase,
} from "./ports";
import { sameStem, type StemState } from "./stems";
import type { Cue } from "./timing";

export const SOUND_EXCHANGE = "scenographist.sound-layout/v1" as const;
/** The same, with at least one scatter source (#1208). A v1 reader refuses it instead of leaving the calls out. */
export const SOUND_EXCHANGE_V2 = "scenographist.sound-layout/v2" as const;

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const vec = z
  .object({
    x: z.number().finite(),
    y: z.number().finite(),
    z: z.number().finite(),
  })
  .strict();
const id = z.string().min(1).max(200);

export const soundExchangeSchema = z
  .object({
    format: z.enum([SOUND_EXCHANGE, SOUND_EXCHANGE_V2]),
    take: z
      .object({
        takeId: id,
        digest: sha256,
        sceneRevision: z.number().int().nonnegative(),
      })
      .strict(),
    frame: z
      .object({
        units: z.literal("metres"),
        upAxis: z.literal("Y"),
        handedness: z.literal("right"),
      })
      .strict(),
    timeBase: timeBaseSchema,
    roomAcoustics: z.literal(ROOM_ACOUSTICS.state),
    emitters: z
      .array(
        z
          .object({
            id,
            name: z.string().min(1).max(200),
            kind: z.enum(["point", "ambient", "scatter"]),
            /** The first recording of a scatter source; `scatter.stems` lists them all. */
            stem: stemReferenceSchema,
            gainDb: z.number().finite(),
            muted: z.boolean(),
            anchorObjectId: z.string().nullable(),
            /** World position, resolved from the anchor at freeze time. Null for ambient beds. */
            position_m: vec.nullable(),
            distance: z
              .object({
                refDistanceM: z.number().positive(),
                maxDistanceM: z.number().positive(),
                rolloff: z.number().nonnegative(),
                model: z.literal("inverse"),
              })
              .strict()
              .nullable(),
            /** Calls follow the named schedule, from the start of the take. */
            scatter: z
              .object({
                schedule: z.literal(SCATTER_SCHEDULE),
                stems: z.array(stemReferenceSchema).min(1).max(16),
                region_m: vec,
                turn_deg: vec,
                interval_s: z.object({ min: z.number().positive(), max: z.number().positive() }).strict(),
                gainVaryDb: z.number().nonnegative(),
                pitchVary: z.number().nonnegative(),
                seed: z.number().int().nonnegative(),
              })
              .strict()
              .optional(),
          })
          .strict(),
      )
      .max(200),
    stems: z
      .array(
        z
          .object({
            assetId: id,
            version: z.number().int().min(1),
            sha256,
            mediaType: z.string().min(1),
            byteLength: z.number().int().nonnegative(),
            channels: z.number().int().min(1),
            channelOrder: z.array(z.string()).min(1),
            sampleRate: z.number().int().min(1),
            frames: z.number().int().nonnegative(),
          })
          .strict(),
      )
      .max(200),
    cues: z
      .array(
        z
          .object({
            id,
            emitterId: id,
            tick: z.number().int().nonnegative(),
            kind: z.enum(["one_shot", "start"]),
          })
          .strict(),
      )
      .max(10000),
  })
  .strict()
  .refine((m) => (m.format === SOUND_EXCHANGE_V2) === m.emitters.some((e) => e.kind === "scatter"), {
    path: ["format"],
    message: "version 2 is for a layout with a scatter source, and only that",
  });
export type SoundExchange = z.infer<typeof soundExchangeSchema>;

export type ExchangeRefusal =
  | { state: "no_sound"; message: string }
  | { state: "refused"; reasons: string[] };

/**
 * Local stand-in for S05's take identity (#374): SHA-256 of the canonical JSON
 * of the frozen snapshot. Replace with S05's digest once A1 defines it.
 */
export async function localTakeIdentity(
  takeId: string,
  snapshot: Scene,
): Promise<TakeIdentity> {
  return {
    takeId,
    digest: await sha256Hex(canonicalJson(snapshot)),
    sceneRevision: snapshot.revision,
  };
}

const round = (v: number) => Math.round(v * 1e9) / 1e9 + 0;

export async function buildSoundExchange(input: {
  take: TakeIdentity;
  snapshot: Pick<Scene, "settings" | "objects">;
  cues: Cue[];
  timeBase: TimeBase;
  /** Resolves one stem through S05's authority and byte store (resolveStem). */
  stem: (reference: StemReference) => Promise<StemState>;
}): Promise<
  | {
      state: "frozen";
      exchangeId: string;
      digest: string;
      manifest: SoundExchange;
    }
  | ExchangeRefusal
> {
  const layout = soundLayoutOf(input.snapshot);
  if (layout.state === "absent")
    return {
      state: "no_sound",
      message: "This take has no sound layout to export.",
    };
  if (layout.state === "invalid")
    return { state: "refused", reasons: layout.issues };
  const reasons: string[] = [];
  const placed = new Map(
    placeEmitters(layout.layout, input.snapshot.objects).map((p) => [
      p.emitterId,
      p,
    ]),
  );
  for (const p of Array.from(placed.values()))
    if (p.state === "anchor_missing")
      reasons.push(`${p.emitterId}: anchor ${p.anchorObjectId} was removed`);
  const emitterIds = new Set(layout.layout.emitters.map((e) => e.id));
  for (const c of input.cues)
    if (!emitterIds.has(c.emitterId))
      reasons.push(`cue ${c.id}: no emitter ${c.emitterId}`);
  const stems: SoundExchange["stems"] = [];
  const unique = new Map<string, StemReference>();
  for (const e of layout.layout.emitters)
    for (const s of stemsOf(e)) {
      const known = unique.get(`${s.assetId}@${s.version}`);
      // One released version has one digest, so a second one is a mistake in the layout.
      if (known && known.sha256 !== s.sha256) reasons.push(`${e.id}: ${s.assetId}@${s.version} is listed with two digests`);
      unique.set(`${s.assetId}@${s.version}`, s);
    }
  for (const [key, ref] of Array.from(unique).sort(([a], [b]) =>
    a < b ? -1 : 1,
  )) {
    const state = await input.stem(ref);
    if (state.state !== "ready") {
      reasons.push(`${key}: ${state.state}`);
      continue;
    }
    if (!sameStem(ref, state.stem.reference)) {
      reasons.push(`${key}: resolved stem does not match the layout's digest`);
      continue;
    }
    const s = state.stem;
    if (s.copy) {
      reasons.push(`${key}: only the small copy for listening was read, not the released file`);
      continue;
    }
    stems.push({
      assetId: s.reference.assetId,
      version: s.reference.version,
      sha256: s.digest,
      mediaType: s.reference.mediaType,
      byteLength: s.reference.byteLength,
      channels: s.channels,
      channelOrder: [...s.channelOrder],
      sampleRate: s.sampleRate,
      frames: s.frames,
    });
  }
  if (reasons.length) return { state: "refused", reasons };
  const manifest = soundExchangeSchema.parse({
    format: layout.layout.emitters.some((e) => e.kind === "scatter") ? SOUND_EXCHANGE_V2 : SOUND_EXCHANGE,
    take: {
      takeId: input.take.takeId,
      digest: input.take.digest,
      sceneRevision: input.take.sceneRevision,
    },
    frame: { units: "metres", upAxis: "Y", handedness: "right" },
    timeBase: input.timeBase,
    roomAcoustics: ROOM_ACOUSTICS.state,
    emitters: layout.layout.emitters.map((e) => {
      const p = placed.get(e.id)!;
      return {
        id: e.id,
        name: e.name,
        kind: e.kind,
        stem: stemsOf(e)[0],
        gainDb: e.gainDb,
        muted: e.muted,
        anchorObjectId: e.kind === "ambient" ? null : e.anchorObjectId,
        position_m:
          p.state === "placed"
            ? {
                x: round(p.position.x),
                y: round(p.position.y),
                z: round(p.position.z),
              }
            : null,
        distance:
          e.kind === "ambient"
            ? null
            : { ...e.distance, model: "inverse" as const },
        ...(e.kind === "scatter" && p.state === "placed" && p.kind === "scatter"
          ? { scatter: { schedule: SCATTER_SCHEDULE, stems: e.stems, region_m: e.region, turn_deg: p.turn, interval_s: e.interval, gainVaryDb: e.gainVaryDb, pitchVary: e.pitchVary, seed: e.seed } }
          : {}),
      };
    }),
    stems,
    cues: [...input.cues].sort(
      (a, b) => a.tick - b.tick || (a.id < b.id ? -1 : 1),
    ),
  });
  const digest = await sha256Hex(canonicalJson(manifest));
  return {
    state: "frozen",
    exchangeId: `snd_${digest.slice(0, 24)}`,
    digest,
    manifest,
  };
}

/**
 * Independent readback: parses and verifies a delivered manifest with no
 * project or network access. Optionally checks delivered stem bytes.
 */
export async function readSoundExchange(
  text: string,
  expected: { digest: string },
  stemBytes?: (ref: StemReference) => Uint8Array | null,
): Promise<
  { ok: true; manifest: SoundExchange } | { ok: false; reasons: string[] }
> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reasons: ["not JSON"] };
  }
  const parsed = soundExchangeSchema.safeParse(raw);
  if (!parsed.success)
    return {
      ok: false,
      reasons: parsed.error.issues.map(
        (i) => `${i.path.join(".")}: ${i.message}`,
      ),
    };
  const m = parsed.data;
  const reasons: string[] = [];
  const digest = await sha256Hex(canonicalJson(m));
  if (digest !== expected.digest)
    reasons.push(`manifest hashes to ${digest}, expected ${expected.digest}`);
  const stems = new Map(m.stems.map((s) => [`${s.assetId}@${s.version}`, s]));
  const emitters = new Set(m.emitters.map((e) => e.id));
  for (const e of m.emitters) {
    for (const ref of e.scatter?.stems ?? [e.stem])
      if (stems.get(`${ref.assetId}@${ref.version}`)?.sha256 !== ref.sha256)
        reasons.push(`${e.id}: stem not listed with the same digest`);
    if ((e.kind === "scatter") !== !!e.scatter)
      reasons.push(`${e.id}: scatter settings do not match kind`);
    if ((e.kind !== "ambient") !== (e.position_m !== null))
      reasons.push(`${e.id}: position does not match kind`);
  }
  for (const s of m.stems)
    if (s.channelOrder.length !== s.channels)
      reasons.push(`${s.assetId}: channel order does not match channel count`);
  for (const c of m.cues)
    if (!emitters.has(c.emitterId))
      reasons.push(`cue ${c.id}: no emitter ${c.emitterId}`);
  if (stemBytes)
    for (const s of m.stems) {
      const bytes = stemBytes(s);
      if (!bytes)
        reasons.push(`${s.assetId}@${s.version}: bytes not delivered`);
      else if ((await sha256Hex(bytes)) !== s.sha256)
        reasons.push(`${s.assetId}@${s.version}: bytes do not match`);
    }
  return reasons.length ? { ok: false, reasons } : { ok: true, manifest: m };
}

/** Compares two frozen mixes: emitter identity and which sources moved, by how much. */
export function compareExchanges(a: SoundExchange, b: SoundExchange) {
  const before = new Map(a.emitters.map((e) => [e.id, e]));
  const moved: { id: string; delta: { x: number; y: number; z: number } }[] =
    [];
  for (const e of b.emitters) {
    const o = before.get(e.id);
    if (!o?.position_m || !e.position_m) continue;
    const delta = {
      x: e.position_m.x - o.position_m.x,
      y: e.position_m.y - o.position_m.y,
      z: e.position_m.z - o.position_m.z,
    };
    if (Math.hypot(delta.x, delta.y, delta.z) > 1e-9)
      moved.push({ id: e.id, delta });
  }
  const ids = (x: SoundExchange) => x.emitters.map((e) => e.id).sort();
  return {
    sameEmitterIds: canonicalJson(ids(a)) === canonicalJson(ids(b)),
    moved,
  };
}
