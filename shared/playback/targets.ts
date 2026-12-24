/**
 * #380 T1: what playback needs from a frozen take, as a read-only port. S05's
 * immutable take manifest (#374) is the real source; until it lands,
 * `manifestFromSnapshot` is a local double over today's take snapshot. Nothing
 * here writes to a take or a manifest.
 */
import type { Scene } from "../scene";
import { experienceOf } from "../lens/experience/saved";
import type { Score, Target, TargetKind } from "./score";

export interface ZoneShape { id: string; outline: { x: number; z: number }[] }
export interface PlaybackManifest {
  readonly takeId: string;
  /** Digest of the frozen take's content; replays pin it. */
  readonly digest: string;
  readonly targets: Readonly<Record<TargetKind, ReadonlySet<string>>>;
  /** Pinned asset digests by asset key; null where the source declares none. */
  readonly assetDigests: Readonly<Record<string, string | null>>;
  /** Zone outlines in scene XZ metres, for zone-entry triggers. */
  readonly zones: readonly ZoneShape[];
  /** "double" until #374's manifest is the source. */
  readonly source: "double" | "a1";
}

/** Canonical JSON: object keys sorted, so equal content gives equal digests. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value).sort().filter((k) => (value as Record<string, unknown>)[k] !== undefined)
      .map((k) => `${JSON.stringify(k)}:${canonicalJson((value as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(value);
}

export async function sha256(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return `sha256:${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** Target IDs, zones and assets a scene or take snapshot offers, read synchronously. */
export function snapshotTargets(snapshot: Scene) {
  const objects = snapshot.objects;
  let plan = null;
  try { plan = experienceOf(snapshot); } catch { plan = null; }
  const assets = objects.flatMap((o) => (o.asset ? [o.asset] : [])).sort();
  return {
    targets: Object.freeze({
      object: new Set(objects.map((o) => o.id)),
      zone: new Set(plan?.zones.map((z) => z.id) ?? []),
      stop: new Set(plan?.routes.flatMap((r) => r.stopIds) ?? []),
      light: new Set(objects.filter((o) => o.kind === "lighting_position").map((o) => o.id)),
      camera: new Set(objects.filter((o) => o.kind === "camera").map((o) => o.id)),
      media: new Set(assets),
    }) as PlaybackManifest["targets"],
    zones: Object.freeze((plan?.zones ?? []).map((z) => ({ id: z.id, outline: z.outline.map((p) => ({ x: p.x, z: p.z })) }))),
    assets,
  };
}

/** Local double of the #374 manifest, read from a take's frozen scene snapshot. */
export async function manifestFromSnapshot(takeId: string, snapshot: Scene, assetDigests: Record<string, string | null> = {}): Promise<PlaybackManifest> {
  const { targets, zones, assets } = snapshotTargets(snapshot);
  const pinned: Record<string, string | null> = {};
  for (const key of assets) pinned[key] = assetDigests[key] ?? null;
  return Object.freeze({ takeId, digest: await sha256(canonicalJson(snapshot)), targets, assetDigests: Object.freeze(pinned), zones, source: "double" as const });
}

export interface Dangling { owner: "track" | "cue"; ownerId: string; target: Target }
export interface Resolution { ok: boolean; resolved: { trackId: string; target: Target }[]; dangling: Dangling[] }

/** Every target the score names, checked against the frozen take before playback. */
export function resolveTargets<
  ScoreInput extends Pick<Score, "tracks" | "cues">,
  Manifest extends Pick<PlaybackManifest, "targets">,
>(score: ScoreInput, manifest: Manifest): Resolution {
  const has = (t: Target) => manifest.targets[t.kind].has(t.id);
  const dangling: Dangling[] = [];
  const resolved = score.tracks.map((track) => {
    if (!has(track.target)) dangling.push({ owner: "track", ownerId: track.id, target: track.target });
    return { trackId: track.id, target: track.target };
  });
  for (const cue of score.cues)
    if (cue.stopId && !has({ kind: "stop", id: cue.stopId })) dangling.push({ owner: "cue", ownerId: cue.id, target: { kind: "stop", id: cue.stopId } });
  for (const cue of score.cues)
    if (cue.trigger.type === "zone-entry" && !has({ kind: "zone", id: cue.trigger.zoneId }))
      dangling.push({ owner: "cue", ownerId: cue.id, target: { kind: "zone", id: cue.trigger.zoneId } });
  return { ok: dangling.length === 0, resolved, dangling };
}

/** Is a scene-XZ point inside a zone outline (even-odd rule)? */
export function insideZone(zone: ZoneShape, p: { x: number; z: number }): boolean {
  let inside = false;
  for (let i = 0, j = zone.outline.length - 1; i < zone.outline.length; j = i++) {
    const a = zone.outline[i], b = zone.outline[j];
    if ((a.z > p.z) !== (b.z > p.z) && p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x) inside = !inside;
  }
  return inside;
}
