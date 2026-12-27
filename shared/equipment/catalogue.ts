/**
 * What each piece of typed equipment is called, how it starts, what can be read
 * off it, and which planning tag it answers (#1147). Shapes are generic and
 * made here: no maker's model, name or figure is used.
 */
import { formatLengthIn, type DisplayUnits } from "../units";
import type { Scene, SceneObject, SceneObjectInput, SceneOp } from "../scene";
import { cabinetLayout, dispersionAt, projectedImage } from "./geometry";
import { isTypedEquipment, type TypedEquipmentKind } from "./kinds";
import { GENERIC, paramsOf, type LoudspeakerParams, type TypedEquipmentParams } from "./schema";

export type EquipmentCategory = "Sound" | "Projection" | "Screens";
interface Entry<K extends TypedEquipmentKind = TypedEquipmentKind> {
  key: string;
  kind: K;
  label: string;
  category: EquipmentCategory;
  size: SceneObject["size"];
  params: TypedEquipmentParams[K];
  /** Height of the underside when first placed. */
  lift: number;
}
const entry = <K extends TypedEquipmentKind>(e: Entry<K>) => e as unknown as Entry;
const speaker = (key: string, label: string, type: LoudspeakerParams["type"], size: SceneObject["size"], angles: [number, number] | null, lift = 0) =>
  entry<"loudspeaker">({ key, kind: "loudspeaker", label, category: "Sound", size, lift, params: { version: 1, type, horizontalAngle: angles?.[0] ?? null, verticalAngle: angles?.[1] ?? null, figures: GENERIC } });
export const EQUIPMENT: readonly Entry[] = [
  speaker("speaker-point", "Loudspeaker", "point source", { width: 0.4, height: 0.7, depth: 0.4 }, [90, 60], 1.2),
  speaker("speaker-array", "Line array", "line array", { width: 0.9, height: 2.4, depth: 0.5 }, [90, 30], 3.5),
  speaker("speaker-sub", "Subwoofer", "subwoofer", { width: 0.7, height: 0.7, depth: 0.8 }, null),
  speaker("speaker-fill", "Fill speaker", "fill", { width: 0.25, height: 0.35, depth: 0.25 }, [100, 100]),
  speaker("speaker-monitor", "Stage monitor", "monitor", { width: 0.55, height: 0.35, depth: 0.45 }, [90, 50]),
  entry<"projector">({ key: "projector", kind: "projector", label: "Projector", category: "Projection", size: { width: 0.5, height: 0.2, depth: 0.6 }, lift: 3,
    params: { version: 1, throwMin: 1.2, throwMax: 2, throwRatio: 1.5, shiftX: 0, shiftY: 0, pixelsWide: 1920, pixelsHigh: 1080, lumens: null, figures: GENERIC } }),
  entry<"projection_surface">({ key: "projection-screen", kind: "projection_surface", label: "Projection screen", category: "Projection", size: { width: 4, height: 2.25, depth: 0.03 }, lift: 1,
    params: { version: 1, type: "screen", projection: "front" } }),
  entry<"projection_surface">({ key: "projection-gauze", kind: "projection_surface", label: "Gauze", category: "Projection", size: { width: 8, height: 4.5, depth: 0.01 }, lift: 0,
    params: { version: 1, type: "gauze", projection: "both" } }),
  entry<"led_screen">({ key: "led-screen", kind: "led_screen", label: "LED screen", category: "Screens", size: { width: 4, height: 2.5, depth: 0.1 }, lift: 0.5,
    params: { version: 1, cabinetWidth: 0.5, cabinetHeight: 0.5, pixelsWide: 128, pixelsHigh: 128, figures: GENERIC } }),
];
export const equipmentEntry = (key: string) => EQUIPMENT.find((e) => e.key === key);
const group = (kind: TypedEquipmentKind): SceneObject["group"] => (kind === "projection_surface" || kind === "led_screen" ? "set" : "props");

/** A new piece, facing the audience (+Z), or a projector facing the stage. Repeats step along X, within the scene's width. */
export function placeEquipment(scene: Pick<Scene, "objects" | "bounds">, key: string, id: string): SceneObjectInput {
  const e = equipmentEntry(key);
  if (!e) throw new Error(`Unknown equipment: ${key}`);
  const { bounds: b } = scene, n = scene.objects.filter((o) => o.kind === e.kind).length;
  // A scene smaller than the piece gets one that fits; the size stays the object's own.
  const held = e.kind === "projection_surface" || e.kind === "led_screen";
  const fit = held ? Math.min(1, b.width / e.size.width, b.height / e.size.height) : 1, cabinet = e.kind === "led_screen" ? (e.params as TypedEquipmentParams["led_screen"]) : null;
  const snap = (v: number, step?: number) => (fit === 1 ? v : step ? Math.max(1, Math.floor((v * fit) / step + 1e-9)) * step : v * fit);
  const size = { width: snap(e.size.width, cabinet?.cabinetWidth), height: snap(e.size.height, cabinet?.cabinetHeight), depth: held ? Math.min(e.size.depth, b.depth) : e.size.depth };
  const room = Math.max(0, b.width / 2 - size.width / 2), step = Math.min(room, size.width + 0.5);
  // From the centre: 0, +1, -1, +2, -2 steps. Speakers start at the sides instead: left, right, then inwards.
  const lane = step > 0 ? Math.floor(room / step + 1e-9) : 0, turn = n % (2 * lane + 1), side = turn % 2 ? 1 : -1;
  const x = (e.kind === "loudspeaker" ? side * Math.max(0, room - Math.floor(turn / 2) * step) : side * Math.ceil(turn / 2) * step) || 0;
  const lift = held ? Math.min(e.lift, b.height - size.height) : e.lift, back = Math.max(0, b.depth / 2 - size.depth / 2);
  return {
    id, parentId: null, name: `${e.label} ${scene.objects.filter((o) => o.name.startsWith(`${e.label} `)).length + 1}`, group: group(e.kind), role: e.label.toLowerCase(), kind: e.kind, params: structuredClone(e.params) as unknown as SceneObjectInput["params"],
    position: { x, y: lift + size.height / 2, z: e.kind === "projector" ? b.depth / 2 : held ? -back * 0.5 : back },
    size, rotation: { x: 0, y: e.kind === "projector" ? 180 : 0, z: 0 },
    status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false,
  };
}

/** Kinds a planning tag may stand for. A tag with none stays only a tag. */
export const TAG_EQUIPMENT: Record<string, readonly string[]> = {
  projection: ["projector", "projection-screen"], audio: ["speaker-point", "speaker-sub"], "led-screen": ["led-screen"],
  av: ["projector", "led-screen", "speaker-point"], graphics: [], installation: [],
};
/** What an untyped object could become. Nothing is offered where the change would lose a drawn or generated shape. */
export function offeredEquipment(scene: Pick<Scene, "objects">, o: SceneObject, tag: string | undefined) {
  if (o.kind !== "box" || o.asset || o.locked || scene.objects.some((p) => p.kind === "part" && p.parentId === o.id)) return [];
  return (TAG_EQUIPMENT[tag ?? ""] ?? []).map((key) => equipmentEntry(key)!);
}
/** The same object, ID, place and size with a typed kind: one batch, so one undo. */
export function convertOps(object: SceneObject, key: string): SceneOp[] {
  const e = equipmentEntry(key);
  if (!e) throw new Error(`Unknown equipment: ${key}`);
  const { provenance: _, ...input } = object;
  return [{ type: "remove", id: object.id }, { type: "add", object: { ...input, kind: e.kind, params: structuredClone(e.params) as unknown as SceneObjectInput["params"] } }];
}

export interface EquipmentFact { label: string; text: string }
/** What follows from the box and the stated figures. Distances use 10 m as the example. */
export function equipmentFacts(o: Pick<SceneObject, "kind" | "params" | "size">, units: DisplayUnits): EquipmentFact[] {
  const len = (v: number) => formatLengthIn(v, units, 2), at = 10;
  const projector = paramsOf(o, "projector"), speaker = paramsOf(o, "loudspeaker"), led = paramsOf(o, "led_screen");
  if (projector) {
    const image = projectedImage(projector, at);
    return [{ label: `Image at ${len(at)}`, text: `${len(image.width)} × ${len(image.height)}` }];
  }
  if (speaker) {
    const pattern = dispersionAt(speaker, at);
    return pattern ? [{ label: `Pattern at ${len(at)}`, text: `${pattern.width === null ? "no edge" : len(pattern.width)} wide, ${pattern.height === null ? "no edge" : len(pattern.height)} high` }] : [];
  }
  if (led) {
    const l = cabinetLayout(o.size, led);
    return [
      { label: "Cabinets", text: l.whole ? `${l.columns} × ${l.rows} (${l.count})` : `The size is not a whole number of cabinets. Nearest: ${l.columns} × ${l.rows}, ${len(l.fitted.width)} × ${len(l.fitted.height)}` },
      ...(l.whole && l.resolution && l.pitchMm ? [{ label: "Pixels", text: `${l.resolution.width} × ${l.resolution.height}, pitch ${Number(l.pitchMm.x.toFixed(2))}${Math.abs(l.pitchMm.x - l.pitchMm.y) > 0.005 ? ` × ${Number(l.pitchMm.y.toFixed(2))}` : ""} mm` }] : []),
    ];
  }
  return [];
}
export const EQUIPMENT_NOTICE: Record<TypedEquipmentKind, string> = {
  loudspeaker: "Geometry only. This does not predict sound level, coverage in the room or hearing safety, and is no rigging check.",
  projector: "Estimates from straight rays. Lens loss, focus, correction, ambient light and real lens models are not included, and an object may stop light as its whole box.",
  projection_surface: "A flat surface at the object's size. Shares are estimates from straight rays. Gain, light loss and fixing are not checked.",
  led_screen: "Flat cabinets at the object's size. Power, processing, weight and rigging are not checked.",
};

/** The pack note: every format writes these as boxes, so what is lost must be said. */
export function equipmentWarning(scene: Pick<Scene, "objects">): string | null {
  const found = scene.objects.filter((o) => o.visible && !o.asset && isTypedEquipment(o.kind));
  if (!found.length) return null;
  const names = found.slice(0, 4).map((o) => o.name).join(", "), more = found.length > 4 ? ` and ${found.length - 4} more` : "";
  return `${names}${more}: written as plain boxes at their real size and place. Their equipment type and settings (throw, dispersion, cabinets) are not in the files.`;
}
