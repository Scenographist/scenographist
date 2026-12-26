/** Projection read-outs for the Inspector (#1149), all worded as estimates. */
import type { Scene, SceneObject } from "../scene";
import { formatLengthIn, type DisplayUnits } from "../units";
import type { EquipmentFact } from "./catalogue";
import { FLOOR, imageOn, sceneThrows, surfaceCover } from "./projection";

const percent = (v: number) => (v > 1e-6 && v < 0.005 ? "under 1%" : `${Math.round(v * 100)}%`);
const SHOWN = 4;
export function projectionFacts(scene: Scene, projector: SceneObject, units: DisplayUnits): EquipmentFact[] {
  const thrown = sceneThrows(scene).get(projector.id), byId = new Map(scene.objects.map((o) => [o.id, o]));
  if (!thrown) return [{ label: "Image", text: "Not drawn while the projector is hidden" }];
  if (thrown.buried.length) return [{ label: "Image", text: `The lens is inside ${thrown.buried.map((id) => byId.get(id)?.name ?? "the floor").join(", ")}` }];
  const len = (v: number) => formatLengthIn(v, units, 2), images = scene.objects.flatMap((o) => { const i = o.kind === "projection_surface" ? imageOn(thrown, projector, o) : null; return i ? [{ o, i }] : []; });
  const facts: EquipmentFact[] = images.slice(0, SHOWN).flatMap(({ o, i }) => [
    { label: `${o.name}, estimate`, text: `${percent(i.landed)} of the image lands here, ${percent(i.spill)} misses` },
    ...(i.suits ? [] : [{ label: o.name, text: `Lit from ${i.lit === "front" ? "the front" : "behind"}, which it is not set for` }]),
    ...(i.outline && i.keystone && i.pixelMm ? [
      { label: "Whole image on its plane", text: `${len(i.outline.bottom)} to ${len(i.outline.top)} wide, ${len(i.outline.left)} to ${len(i.outline.right)} high` },
      { label: "Keystone", text: Math.max(i.keystone.horizontal, i.keystone.vertical) < 1.0005 ? "None" : `${i.keystone.horizontal.toFixed(2)} across, ${i.keystone.vertical.toFixed(2)} up` },
      { label: "Pixel size, estimate", text: i.pixelMm.max - i.pixelMm.min < 0.005 ? `${i.pixelMm.min.toFixed(2)} mm` : `${i.pixelMm.min.toFixed(2)} to ${i.pixelMm.max.toFixed(2)} mm` },
      { label: "Average light, estimate", text: i.averageLux === null ? "Unknown until lumens are set" : `${Math.round(i.averageLux)} lux` },
    ] : [{ label: "Whole image on its plane", text: "Part of the image never meets this plane" }]),
  ]);
  if (images.length > SHOWN) facts.push({ label: "Other surfaces", text: String(images.length - SHOWN) });
  const others = Array.from(thrown.shares).filter(([id]) => byId.get(id)?.kind !== "projection_surface").sort((a, b) => b[1] - a[1]);
  const text = others.slice(0, SHOWN).map(([id, share]) => `${id === FLOOR ? "floor" : byId.get(id)?.name} ${percent(share)}`).join(", ");
  if (others.length) facts.push({ label: "Lands on, estimate", text: others.length > SHOWN ? `${text} and ${others.length - SHOWN} more` : text });
  if (!thrown.shares.size) facts.push({ label: "Image", text: "Meets nothing in the scene" });
  return facts;
}
const covers = new WeakMap<Scene["objects"], Map<string, ReturnType<typeof surfaceCover>>>();
export function surfaceFacts(scene: Scene, surface: SceneObject): EquipmentFact[] {
  if (!scene.objects.some((o) => o.kind === "projector" && o.visible)) return [{ label: "Projected light", text: "No projector in this scene" }];
  const map = covers.get(scene.objects) ?? new Map<string, ReturnType<typeof surfaceCover>>();
  covers.set(scene.objects, map);
  if (!map.has(surface.id)) map.set(surface.id, surfaceCover(scene, surface));
  const c = map.get(surface.id);
  return c ? [{ label: "Covered by an image, estimate", text: percent(c.lit) }, ...(c.overlap ? [{ label: "Covered twice or more, estimate", text: percent(c.overlap) }] : [])] : [];
}
