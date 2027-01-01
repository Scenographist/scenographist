/** One plain shape at its usual size, on a free place: what "Add" in the simple Studio puts in the scene. */
import type { Scene, SceneOp } from "@shared/scene";
import { formatLength } from "@/lib/units";
import { drawToOp } from "./blockout";
import { freePlace, nextName } from "./duplicate";

/** Width, depth and height in metres, and how high it hangs. A bench, a plinth and a screen are boxes with that name. */
const SHAPES = {
  Wall: { kind: "wall", size: [3, 0.1, 2], up: 0 },
  Bench: { kind: "box", size: [1.2, 0.4, 0.45], up: 0 },
  Plinth: { kind: "box", size: [0.6, 0.6, 1], up: 0 },
  Screen: { kind: "box", size: [3.2, 0.06, 1.8], up: 0.9 },
  Platform: { kind: "platform", size: [2, 1, 1], up: 0 },
  Person: { kind: "figure", size: [0.5, 0.3, 1.75], up: 0 },
} as const;
export type ShapeName = keyof typeof SHAPES;
export const SHAPE_NAMES = Object.keys(SHAPES) as ShapeName[];

const AXES = [["width", "narrowed to"], ["depth", "its depth cut to"], ["height", "lowered to"]] as const;
const round = (v: number) => Math.round(v * 1e6) / 1e6;

/** The edit and what to say about it, or only why there is none. */
export function addShape(scene: Scene, shape: ShapeName): { op?: Extract<SceneOp, { type: "add" }>; text: string } {
  const { kind, size: [w, d, h], up } = SHAPES[shape], { bounds } = scene;
  // Clear of the walls, where the room is wide enough for that.
  const inside = (room: number) => round(room - Math.min(0.2, room * 0.1));
  const size = { width: Math.min(w, inside(bounds.width)), depth: Math.min(d, inside(bounds.depth)), height: Math.min(h, bounds.height) };
  const drawn = drawToOp(scene, { kind, x0: 0, z0: 0, x1: 0, z1: 0 });
  if (drawn.type !== "add") return { text: "" };
  const names = scene.objects.map((o) => o.name), taken = names.some((name) => new RegExp(`^${shape}( \\d+)?$`, "i").test(name));
  const y = round(Math.min(up, bounds.height - size.height) + size.height / 2);
  const object = { ...drawn.object, name: taken ? nextName(shape, names) : shape, size, position: { x: 0, y, z: 0 } };
  const place = freePlace(scene, { ...object, provenance: "exact" }, true);
  if (!place) return { text: `No free place was found for a ${shape.toLowerCase()}. Nothing was added.` };
  const less = AXES.flatMap(([axis, cut], i) => size[axis] < SHAPES[shape].size[i] ? [`${cut} ${formatLength(size[axis], undefined, 2)}`] : []);
  return {
    op: { type: "add", object: { ...object, position: { x: round(place.x), y, z: round(place.z) } } },
    text: less.length ? `${object.name} added, ${less.join(" and ")} to fit the room.` : `${object.name} added at its usual size.`,
  };
}
