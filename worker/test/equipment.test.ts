import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import "../../shared/registrations";
import { EQUIPMENT, convertOps, equipmentFacts, equipmentWarning, offeredEquipment, placeEquipment } from "../../shared/equipment/catalogue";
import { cabinetLayout, dispersionAt, facing, frontPoint, projectedCorners, projectedImage, throwRange } from "../../shared/equipment/geometry";
import { TYPED_EQUIPMENT } from "../../shared/equipment/kinds";
import type { ProjectorParams } from "../../shared/equipment/schema";
import { objectsToDress } from "../../shared/dress";
import { isFurniture } from "../../shared/lens/arch/plan";
import { projectionGeometry } from "../../shared/lens/experience/audiovisual";
import { revisionDelta } from "../../shared/revision-components";
import { applyOps, disciplineSchema, kindRegistry, sceneSchema, validateScene, type Scene, type SceneObject } from "../../shared/scene";
import { loadExtras, planPackage } from "../services/export/manifest";
import { writeLayoutGlb } from "../services/export/glb";
import "../services/export/contributors";
import { obj } from "./lens-helpers";

const empty = (over: Partial<Scene> = {}): Scene => ({ id: "s", projectId: "p", title: "Rig", discipline: "stage", revision: 1, settings: {}, bounds: { width: 14, depth: 10, height: 8 }, objects: [], ...over });
const placed = (scene: Scene, ...keys: string[]) => keys.reduce((s, key, i) => applyOps(s, [{ type: "add", object: placeEquipment(s, key, `${key}-${i}`) }]), scene);
const lens: ProjectorParams = { version: 1, throwMin: 1.2, throwMax: 2, throwRatio: 1.5, shiftX: 0, shiftY: 0, pixelsWide: 1920, pixelsHigh: 1080, lumens: null, figures: { basis: "generic", reference: "" } };
const close = (a: { x: number; y: number; z: number }, x: number, y: number, z: number) => { expect(a.x).toBeCloseTo(x, 9); expect(a.y).toBeCloseTo(y, 9); expect(a.z).toBeCloseTo(z, 9); };

describe("typed equipment (#1147)", () => {
  it("places every piece in every scene type, and the stored scene reads back the same", () => {
    for (const discipline of disciplineSchema.options) {
      const scene = placed(empty({ discipline }), ...EQUIPMENT.map((e) => e.key), ...EQUIPMENT.map((e) => e.key));
      expect(validateScene(scene), discipline).toEqual([]);
      expect(sceneSchema.parse(JSON.parse(JSON.stringify(scene)))).toEqual(scene);
      expect(new Set(scene.objects.map((o) => o.name)).size).toBe(scene.objects.length);
    }
    expect(new Set(EQUIPMENT.map((e) => e.kind))).toEqual(new Set(TYPED_EQUIPMENT));
  });
  it("fits a small scene, and never puts two of a kind in one place", () => {
    const small = placed(empty({ bounds: { width: 2.2, depth: 1.5, height: 1.8 } }), ...EQUIPMENT.map((e) => e.key));
    expect(validateScene(small)).toEqual([]);
    const led = small.objects.find((o) => o.kind === "led_screen")!;
    expect(cabinetLayout(led.size, led.params as never).whole).toBe(true);
    const many = placed(empty(), "speaker-point", "speaker-point", "speaker-point", "speaker-point");
    // 14 m wide, 0.4 m boxes: the first pair stands at 6.8 m each side, the next 0.9 m further in.
    [-6.8, 6.8, -5.9, 5.9].forEach((x, i) => expect(many.objects[i].position.x).toBeCloseTo(x, 9));
    expect(placed(empty(), "projector", "projector", "projector").objects.map((o) => o.position.x)).toEqual([0, 1, -1]);
  });
  it("refuses figures that contradict each other or claim a source without naming it", () => {
    const ok = (kind: string, params: object) => kindRegistry.get(kind)!.params.safeParse(params).success;
    expect(ok("projector", lens)).toBe(true);
    expect(ok("projector", { ...lens, throwRatio: 2.1 })).toBe(false);
    expect(ok("projector", { ...lens, throwMin: 3 })).toBe(false);
    expect(ok("projector", { ...lens, figures: { basis: "measured", reference: " " } })).toBe(false);
    expect(ok("projector", { ...lens, figures: { basis: "supplied", reference: "Data sheet, p. 2" } })).toBe(true);
    expect(ok("projector", { ...lens, version: 2 })).toBe(false);
    expect(ok("led_screen", { version: 1, cabinetWidth: 0.5, cabinetHeight: 0.5, pixelsWide: 128, pixelsHigh: null, figures: lens.figures })).toBe(false);
  });
  it("projects a 4.00 by 2.25 m image from 6 m at 1.5, where the turned lens points", () => {
    expect(projectedImage(lens, 6)).toMatchObject({ width: 4, height: 2.25, centre: { x: 0, y: 0 } });
    // Turned 90° about Y the front faces +X; its right is then +Z. The lens is 0.3 m ahead of the centre.
    const at = { position: { x: 1, y: 2, z: 3 }, rotation: { x: 0, y: 90, z: 0 }, size: { width: 0.5, height: 0.2, depth: 0.6 } };
    close(facing(at), 1, 0, 0);
    close(frontPoint(at), 1.3, 2, 3);
    const [ll, lr, ur, ul] = projectedCorners(at, lens, 6);
    close(ll, 7.3, 0.875, 1); close(lr, 7.3, 0.875, 5); close(ur, 7.3, 3.125, 5); close(ul, 7.3, 3.125, 1);
    // Half an image up and a quarter to the right: 1.125 m and 1 m.
    const shifted = projectedCorners(at, { ...lens, shiftX: 0.25, shiftY: 0.5 }, 6);
    close(shifted[0], 7.3, 2, 2); close(shifted[2], 7.3, 4.25, 6);
    // Pitched 90° about X the front faces down.
    close(facing({ ...at, rotation: { x: 90, y: 0, z: 0 } }), 0, -1, 0);
  });
  it("agrees with the existing throw calculation", () => {
    const old = projectionGeometry({ surface: { widthM: 4, heightM: 2.25, position: { x: 0, y: 2, z: 0 }, rotationDegrees: { x: 0, y: 0, z: 0 } }, lensPosition: { x: 0, y: 2, z: 6 }, throwRatio: { min: 1.2, max: 2, evidence: { kind: "explicit-input", reference: "test" } } });
    expect(throwRange(lens, 4)).toEqual(old.distanceRangeM);
    expect(old.impliedOnAxisThrowRatio).toBe(lens.throwRatio);
  });
  it("opens a 90 by 60 degree pattern to 20.00 by 11.55 m at 10 m, and gives no edge at 180", () => {
    const at10 = dispersionAt({ horizontalAngle: 90, verticalAngle: 60 }, 10)!;
    expect(at10.width).toBeCloseTo(20, 9);
    expect(at10.height).toBeCloseTo(20 / Math.sqrt(3), 9);
    expect(dispersionAt({ horizontalAngle: 180, verticalAngle: 60 }, 10)!.width).toBeNull();
    expect(dispersionAt({ horizontalAngle: null, verticalAngle: null }, 10)).toBeNull();
  });
  it("counts 8 by 5 cabinets, 1024 by 640 pixels at 3.91 mm, and says when a size is not whole cabinets", () => {
    const p = { version: 1 as const, cabinetWidth: 0.5, cabinetHeight: 0.5, pixelsWide: 128, pixelsHigh: 128, figures: lens.figures };
    expect(cabinetLayout({ width: 4, height: 2.5 }, p)).toMatchObject({ columns: 8, rows: 5, count: 40, whole: true, resolution: { width: 1024, height: 640 }, pitchMm: { x: 3.90625 } });
    expect(cabinetLayout({ width: 4.2, height: 2.5 }, p)).toMatchObject({ columns: 8, whole: false });
    const facts = (width: number) => equipmentFacts({ kind: "led_screen", params: p as never, size: { width, height: 2.5, depth: 0.1 } }, "metric").map((f) => f.text).join(" | ");
    expect(facts(4)).toBe("8 × 5 (40) | 1024 × 640, pitch 3.91 mm");
    expect(facts(4.2)).toBe("The size is not a whole number of cabinets. Nearest: 8 × 5, 4.00 m × 2.50 m");
  });
  it("types a tagged box in one batch and keeps its ID, place, size, parent and notes", () => {
    const box = obj("b", { kind: "box", name: "PA left", notes: "Rented", position: { x: 2, y: 1, z: 1 }, rotation: { x: 0, y: 25, z: 0 } }), scene = empty({ objects: [box] });
    expect(offeredEquipment(scene, box, "audio").map((e) => e.kind)).toEqual(["loudspeaker", "loudspeaker"]);
    expect(offeredEquipment(scene, box, "projection").map((e) => e.kind)).toEqual(["projector", "projection_surface"]);
    expect(offeredEquipment(scene, box, "graphics")).toEqual([]);
    expect(offeredEquipment(scene, box, undefined)).toEqual([]);
    expect(offeredEquipment(scene, { ...box, asset: "users/u/a.glb" }, "audio")).toEqual([]);
    const after = applyOps(scene, convertOps(box, "speaker-point"));
    expect(validateScene(after)).toEqual([]);
    const { kind, params, ...kept } = after.objects[0], { kind: _k, params: _p, ...before } = box;
    expect(kept).toEqual(before);
    expect([kind, params.type]).toEqual(["loudspeaker", "point source"]);
  });
  it("is not sent to paid model generation, is not furniture, and is named in revision changes", () => {
    const scene = placed(empty(), ...EQUIPMENT.map((e) => e.key));
    expect(objectsToDress(scene)).toEqual([]);
    expect(scene.objects.filter(isFurniture)).toEqual([]);
    const led = scene.objects.find((o) => o.kind === "led_screen")!;
    const b = applyOps(scene, [{ type: "set params", id: led.id, params: { ...led.params, pixelsWide: 192, pixelsHigh: 192 } }]);
    const line = revisionDelta({ takeId: "A", scene }, { takeId: "B", scene: b }).lines.filter((l) => l.change === "changed");
    expect(line).toMatchObject([{ id: led.id, fields: ["spec"], before: { category: "equipment", spec: { pixelsWide: 128 } }, after: { spec: { pixelsWide: 192 } } }]);
  });
  it("leaves in a file as a box with its ID, and the pack says what is lost", async () => {
    const scene = placed(empty(), "projector", "led-screen"), bytes = writeLayoutGlb(scene, true) as Uint8Array;
    const json = JSON.parse(new TextDecoder().decode(bytes.slice(20, 20 + new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true)))) as { nodes: { extras?: { id?: string } }[] };
    expect(json.nodes.flatMap((n) => n.extras?.id ?? [])).toEqual(expect.arrayContaining(scene.objects.map((o) => o.id)));
    for (const kind of ["previs", "stage", "engine", "bim"] as const) {
      const extras = await loadExtras({ env, userId: "u", sceneId: scene.id, scene, options: {} } as never, kind);
      expect(planPackage(scene, kind, extras, {}).warnings, kind).toContain(equipmentWarning(scene));
    }
    expect(equipmentWarning(scene)).toMatch(/^Projector 1, LED screen 1: written as plain boxes/);
    expect(equipmentWarning(empty({ objects: [obj("b") as SceneObject] }))).toBeNull();
  });
});
