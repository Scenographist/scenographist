import { describe, expect, it } from "vitest";
import "../../shared/registrations";
import { EQUIPMENT } from "../../shared/equipment/catalogue";
import { stageInventory } from "../../shared/equipment/inventory";
import { TYPED_EQUIPMENT } from "../../shared/equipment/kinds";
import { placeComponent, PLACEABLE } from "../../shared/equipment/place";
import { equipmentInGlb, equipmentInUsda, readEquipment } from "../../shared/equipment/record";
import { generalSceneDescription, readMvr, rigMvr } from "../../shared/export/mvr";
import { publicationManifestSchema } from "../../shared/export/take-publication";
import { applyOps, type Scene } from "../../shared/scene";
import { writeLayoutGlb } from "../services/export/glb";
import { publicationOutline } from "../services/export/take-publication";
import { writeLayoutUsda, writeLightsUsda } from "../services/export/usda";

const rig = (types: string[]): Scene => types.reduce<Scene>((s, type, i) => applyOps(s, [{ type: "add", object: placeComponent(s, { type }, `${type}-${i}`) }]),
  { id: "s", projectId: "p", title: "Rig", discipline: "stage", revision: 1, settings: {}, bounds: { width: 14, depth: 10, height: 8 }, objects: [] });
const all = rig(["lighting-bar", "light-profile", ...EQUIPMENT.map((e) => e.key)]);
const typed = all.objects.filter((o) => ([...TYPED_EQUIPMENT] as string[]).includes(o.kind));
const expected = (list = typed) => new Map(list.map((o) => [o.id, { name: o.name, kind: o.kind, params: o.params }]));
const found = (list: { id: string; name: string; record: { kind: string; params: unknown } | null }[]) => new Map(list.map((f) => [f.id, { name: f.name, kind: f.record?.kind, params: f.record?.params }]));

describe("equipment in the files (#1156)", () => {
  it("covers every kind", () => expect(new Set(typed.map((o) => o.kind))).toEqual(new Set(TYPED_EQUIPMENT)));
  it.each([[false], [true]])("comes back from glTF with every setting (engine: %s)", (engine) => {
    expect(found(equipmentInGlb(writeLayoutGlb(all, engine)))).toEqual(expected());
  });
  it.each([[false], [true]])("comes back from USD with every setting (look: %s)", (look) => {
    expect(found(equipmentInUsda(writeLayoutUsda(all, look)))).toEqual(expected());
  });
  it("comes back from MVR in place, with a body, except cables and people", () => {
    const back = readMvr(rigMvr(all)), inRig = typed.filter((o) => o.kind !== "cable" && o.kind !== "standing_area");
    expect(found(back.equipment)).toEqual(expected(inRig));
    expect(back.equipment.every((e) => e.body)).toBe(true);
    for (const e of back.equipment) {
      const { x, y, z } = all.objects.find((o) => o.id === e.id)!.position;
      [x * 1000, -z * 1000, y * 1000].forEach((v, i) => expect(e.matrix![3][i]).toBeCloseTo(v, 4));
    }
  });
  it("is in the take manifest, which still has nothing extra for other objects", () => {
    const { objects } = publicationOutline(all);
    for (const o of objects) {
      expect(publicationManifestSchema.shape.objects.element.safeParse(o).success).toBe(true);
      expect(o.equipment?.params).toEqual(expected().get(o.id)?.params);
    }
    expect(objects.filter((o) => o.equipment)).toHaveLength(typed.length - typed.filter((o) => o.kind === "cable").length);
  });
  it("carries a light's new settings, and leaves the files of a scene without equipment as they were", () => {
    const old = rig(["lighting-bar", "light-profile", "seating"]);
    expect(new TextDecoder().decode(writeLayoutGlb(old)) + writeLayoutUsda(old) + writeLightsUsda(old) + generalSceneDescription(old)).not.toMatch(/equipment/i);
    const light = old.objects[1], params = { ...light.params, lumens: 9000, gobo: "dots" };
    const lit = { ...old, objects: old.objects.map((o) => (o === light ? { ...o, params } : o)) };
    expect(found(equipmentInUsda(writeLightsUsda(lit))).get(light.id)?.params).toEqual(params);
  });
  it("refuses a changed or broken record", () => {
    const good = { schema: "scenographist.equipment/v1", kind: "projector", params: typed.find((o) => o.kind === "projector")!.params };
    expect(readEquipment(good)).toEqual(good);
    for (const bad of [null, "", "{", 4, { ...good, schema: "x" }, { ...good, kind: "wall" }, { ...good, params: { ...good.params, throwRatio: "wide" } }, { ...good, params: { ...good.params, extra: 1 } }]) expect(readEquipment(bad)).toBeNull();
  });
});
describe("inventory (#1156)", () => {
  it("lists each production component, and only those", () => {
    const scene = rig([...PLACEABLE].sort((a, b) => Number(a.startsWith("light-")) - Number(b.startsWith("light-"))));
    const rows = stageInventory({ objects: [...scene.objects, { ...scene.objects[0], id: "plain", kind: "box" }] }, (kind) => kind !== "hoist");
    expect(rows.map((r) => r.id)).toEqual(scene.objects.map((o) => o.id));
    expect(rows.filter((r) => r.view === "box").map((r) => r.type)).toEqual(["Hoist"]);
  });
});
