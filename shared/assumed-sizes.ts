/**
 * Assumed sizes: which sizes of a scene nobody gave, stored with the scene.
 * One rule: a mark holds only while the size still equals the assumed value, so
 * a new size ends it and undoing that size brings it back. Provenance is another
 * question: it says whether a shape is measured, not who chose the number.
 */
import { z } from "zod";
import type { Scene } from "./scene";

export const ASSUMED_SIZES_KEY = "assumed-sizes";
export const AXES = ["width", "depth", "height"] as const;
export type Axis = (typeof AXES)[number];
/** A list of axes, each at most once. */
export const axesSchema = z
  .array(z.enum(AXES))
  .refine((axes) => new Set(axes).size === axes.length, "Name each axis once");

const metres = z.number().finite().positive().max(10000).optional();
/** The assumed value of each assumed axis, in metres. */
export const assumedSizeSchema = z.object({ width: metres, depth: metres, height: metres }).strict();
export type AssumedSize = z.infer<typeof assumedSizeSchema>;

const markFields = { assumed: assumedSizeSchema, accepted: axesSchema.optional() };
type Mark = { assumed: AssumedSize; accepted?: Axis[] };
const axesOf = (size: AssumedSize) => AXES.filter((axis) => size[axis] !== undefined);
const sound = ({ assumed, accepted = [] }: Mark) =>
  axesOf(assumed).length > 0 && accepted.every((axis) => assumed[axis] !== undefined);
const UNSOUND = "Name an assumed size, and accept only assumed ones";
// MAX_SCENE_OBJECTS, which scene.ts cannot give here: it loads this file first.
const MAX_IDS = 500;
export const assumedSizesSchema = z
  .object({
    version: z.literal(1),
    room: z.object(markFields).strict().refine(sound, UNSOUND).optional(),
    /** One entry per row of the parts list, not per unit: every accept writes the
     * whole setting into the change log, which has a size limit. */
    parts: z
      .array(
        z
          .object({ ids: z.array(z.string().min(1).max(100)).min(1).max(MAX_IDS), ...markFields })
          .strict()
          .refine(sound, UNSOUND),
      )
      .max(MAX_IDS),
  })
  .strict()
  .superRefine(({ parts }, ctx) => {
    const ids = parts.flatMap((part) => part.ids);
    if (ids.length > MAX_IDS || new Set(ids).size !== ids.length)
      ctx.addIssue({ code: "custom", path: ["parts"], message: `Name each object once, at most ${MAX_IDS} in all` });
  });
export type AssumedSizes = z.infer<typeof assumedSizesSchema>;

/** The marks that still hold for this size. `{}` stays `{}`: checked, nothing assumed. */
export function holdingSize(size: Scene["bounds"], assumed: AssumedSize): AssumedSize {
  const held: AssumedSize = {};
  for (const axis of axesOf(assumed)) if (Math.abs(size[axis] - assumed[axis]!) <= 1e-6) held[axis] = assumed[axis];
  return held;
}

type Marked = Pick<Scene, "settings" | "bounds" | "objects">;
/** The scene's marks, or null when it has none. */
export function assumedSizes(scene: Pick<Scene, "settings">): AssumedSizes | null {
  const parsed = assumedSizesSchema.safeParse(scene.settings[ASSUMED_SIZES_KEY]);
  return parsed.success ? parsed.data : null;
}

export interface OpenPart {
  /** "room", or the index of the part's entry in the setting. */
  part: "room" | number;
  /** Axes still assumed and not accepted, on at least one unit. */
  axes: Axis[];
  /** The units that still have one, each with its own axes. Empty for the room. */
  units: { id: string; axes: Axis[] }[];
}
/** The parts, the room first, that still have a size nobody gave or accepted.
 * Objects that are no longer in the scene are ignored. */
export function openParts(scene: Marked): OpenPart[] {
  const marks = assumedSizes(scene);
  if (!marks) return [];
  const sizes = new Map(scene.objects.map((o) => [o.id, o.size]));
  const openAxes = (size: Scene["bounds"], { assumed, accepted }: Mark) =>
    axesOf(holdingSize(size, assumed)).filter((axis) => !accepted?.includes(axis));
  const room = marks.room ? openAxes(scene.bounds, marks.room) : [];
  const parts = marks.parts.map((entry, part): OpenPart => {
    const units = entry.ids.flatMap((id) => {
      const size = sizes.get(id), axes = size ? openAxes(size, entry) : [];
      return axes.length ? [{ id, axes }] : [];
    });
    return { part, axes: AXES.filter((axis) => units.some((unit) => unit.axes.includes(axis))), units };
  });
  return [{ part: "room" as const, axes: room, units: [] }, ...parts].filter((open) => open.axes.length);
}
/** Parts, not axes and not units: every screen counts the same thing. */
export const countOpen = (scene: Marked) => openParts(scene).length;

function acceptWhere(scene: Marked, chosen: (part: OpenPart["part"]) => boolean): AssumedSizes | null {
  const marks = assumedSizes(scene);
  if (!marks) return null;
  // Only what is open: a size changed since keeps its mark, should an undo bring it back.
  for (const { part, axes } of openParts(scene)) {
    if (!chosen(part)) continue;
    const entry: Mark = part === "room" ? marks.room! : marks.parts[part];
    entry.accepted = AXES.filter((axis) => axes.includes(axis) || entry.accepted?.includes(axis));
  }
  return marks;
}
/** The setting once a person keeps this part's open sizes; null when the scene has no marks. */
export const accept = (scene: Marked, part: OpenPart["part"]) => acceptWhere(scene, (p) => p === part);
export const acceptAll = (scene: Marked) => acceptWhere(scene, () => true);
/** The setting once a person takes back what they accepted: undo covers objects only. */
export function assumeAgain(scene: Pick<Scene, "settings">, part: OpenPart["part"]): AssumedSizes | null {
  const marks = assumedSizes(scene);
  if (marks) delete (part === "room" ? marks.room : marks.parts[part])?.accepted;
  return marks;
}

/** The setting for objects laid out from these rows, or null when nothing is assumed.
 * `ids`: the objects in the order layoutBreakdown places them, row by row. */
export function marksFromRows(
  rows: { quantity: number; assumedSize?: AssumedSize }[],
  ids: string[],
  room: AssumedSize = {},
): AssumedSizes | null {
  let next = 0;
  const parts = rows.flatMap(({ quantity, assumedSize = {} }) => {
    const units = ids.slice(next, (next += quantity));
    return axesOf(assumedSize).length ? [{ ids: units, assumed: assumedSize }] : [];
  });
  const roomed = axesOf(room).length > 0;
  return roomed || parts.length ? { version: 1, ...(roomed ? { room: { assumed: room } } : {}), parts } : null;
}
