import { objectBox, type Scene, type SceneObject } from "../../scene";
import { formatLengthIn, type DisplayUnits } from "../../units";

/**
 * What a stage scene's size means, and what may sit outside it (#849).
 *
 * The scene size is the playing area: the box that scenery, props, people and
 * masking must fit in. It is not the venue. Audience seating, lighting
 * positions, fixtures, sound, projection, rigging and control may sit outside it, and are named wherever that
 * matters. This compares boxes in the scene only. It says nothing about
 * whether a real venue has the room, the structure or the approval.
 */
const MAY_SIT_OUTSIDE = ["seating_block", "lighting_position", "fixture", "loudspeaker", "projector", "truss", "rigging_point", "hoist", "distribution", "cable", "standing_area"];
export type OutsideSide = "above" | "below" | "in front" | "behind" | "to the left" | "to the right";
export interface EnvelopeException {
  id: string;
  name: string;
  kind: string;
  /** How far the object's box reaches past each side it crosses, in metres. */
  past: { side: OutsideSide; by: number }[];
}
type Sized = Pick<Scene, "bounds">;

/** Null when the object is inside, or is of a kind that must be. */
export function envelopeException({ bounds: b }: Sized, o: SceneObject): EnvelopeException | null {
  if (!MAY_SIT_OUTSIDE.includes(o.kind)) return null;
  const { min, max } = objectBox(o);
  const reach: [OutsideSide, number][] = [
    ["above", max.y - b.height], ["below", -min.y],
    ["in front", max.z - b.depth / 2], ["behind", -b.depth / 2 - min.z],
    ["to the left", -b.width / 2 - min.x], ["to the right", max.x - b.width / 2],
  ];
  // Half a millimetre: rounding in a rotated box is not a placement.
  const past = reach.filter(([, by]) => by > 5e-4).map(([side, by]) => ({ side, by: Math.round(by * 1e9) / 1e9 }));
  return past.length ? { id: o.id, name: o.name, kind: o.kind, past } : null;
}
export function envelopeExceptions(scene: Sized & Pick<Scene, "objects">, kinds: string[] = MAY_SIT_OUTSIDE): EnvelopeException[] {
  return scene.objects.flatMap((o) => (kinds.includes(o.kind) ? envelopeException(scene, o) ?? [] : []));
}

const reachText = (e: EnvelopeException, units: DisplayUnits) =>
  e.past.map((p) => `${formatLengthIn(p.by, units, 2)} ${p.side}`).join(", ");
export function playingAreaText({ bounds: b }: Sized, units: DisplayUnits) {
  return `${formatLengthIn(b.width, units)} × ${formatLengthIn(b.depth, units)} × ${formatLengthIn(b.height, units)}`;
}
/** "LX 1 (2.05 m above), Seating A (8.20 m in front) and 3 more". */
export function exceptionList(list: EnvelopeException[], units: DisplayUnits, limit = 4) {
  const shown = list.slice(0, limit).map((e) => `${e.name} (${reachText(e, units)})`).join(", ");
  return list.length > limit ? `${shown} and ${list.length - limit} more` : shown;
}
/** What to do about one exception; seating outside is normal, rigging may not be meant. */
const guidance = (kind: string) => kind === "seating_block" || kind === "standing_area"
  ? "The audience is normally outside it."
  : "That is allowed for lighting, sound, projection, rigging and control outside the stage. If it should be inside, move it or make the scene larger.";
/** One object's status, for its inspector; null for kinds that cannot be outside. */
export function envelopeStatus(scene: Sized, o: SceneObject, units: DisplayUnits): string | null {
  if (!MAY_SIT_OUTSIDE.includes(o.kind)) return null;
  const e = envelopeException(scene, o);
  return e ? `Outside the playing area: ${reachText(e, units)}. ${guidance(o.kind)}` : "Inside the playing area.";
}
/** The Stage pack's note before export; null when everything written is inside. */
export function envelopeWarning(scene: Sized & Pick<Scene, "objects">, units: DisplayUnits): string | null {
  const list = envelopeExceptions({ ...scene, objects: scene.objects.filter((o) => o.visible) });
  return list.length
    ? `The scene size, ${playingAreaText(scene, units)}, is the playing area, not the venue. Outside it: ${exceptionList(list, units)}. Check them against the real venue; nothing here checks venue fit or rigging.`
    : null;
}

/** Highest default bar: working height, or just under the top of a lower playing area. */
export function defaultBar({ bounds: b }: Sized, index: number) {
  const width = Math.min(12, b.width), half = 0.05;
  const height = Math.min(6, Math.max(b.height - half, b.height / 2));
  // Bars step downstage every 2 m and start again upstage when the depth runs out.
  const inset = Math.min(1.5, b.depth / 2), room = b.depth - inset - 0.2;
  return { width, height, z: -b.depth / 2 + inset + (room > 0.2 ? (index * 2) % room : 0) };
}
