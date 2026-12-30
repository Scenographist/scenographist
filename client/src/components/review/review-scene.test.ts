import { expect, it } from "vitest";
import * as THREE from "three";
import "@shared/registrations";
import "@/components/lens/renderers";
import "@/components/equipment/renderers";
import { placeEquipment } from "@shared/equipment/catalogue";
import { EXPERIENCE_KEY } from "@shared/lens/experience/saved";
import { surfaceMaterial } from "@shared/materials";
import { NATIVE_COMPOSITION_KEY } from "@shared/native/composition";
import { nativeRecipeSchema } from "@shared/native/recipe";
import { REVIEW_PARAMS, reviewScene } from "@shared/review-scene";
import { reviewStops } from "@shared/review-stops";
import { kindRegistry, PARTS_MATERIALS_KEY, type SceneObject } from "@shared/scene";
import { defaultWorldParams, worldLoad, type WorldParams } from "@shared/world";
import { xrWorldFromSnapshot } from "@shared/xr/navigation";
import { base, obj } from "@/components/lens/lens-test-utils";
import { nativeCompositionMeshes } from "@/components/studio/native-starters";
import { objectRenderers, sceneOverlays } from "@/components/studio/renderers";
import { splatColour, worldFrameGroup } from "@/components/studio/world-renderer";
import { savedPreset } from "../../../../tests/fixtures/experience/saved-preset";

/** What is drawn, without the ids three.js makes up for each object. */
function drawn(root: THREE.Object3D | null | undefined) {
  const out: unknown[] = [];
  root?.updateMatrixWorld(true);
  root?.traverse((node) => {
    const { geometry, material } = node as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    const { color, angle, intensity, penumbra, decay } = node as THREE.SpotLight, { instanceMatrix } = node as THREE.InstancedMesh;
    const stage = node.userData.stage as { full: number; gobo: THREE.DataTexture | null } | undefined;
    out.push([node.type, node.matrixWorld.toArray(), geometry && Array.from(geometry.getAttribute("position").array),
      material && [material.type, material.color.getHex(), material.roughness, material.metalness, material.opacity, material.wireframe], color?.getHex(), angle,
      intensity, penumbra, decay, instanceMatrix && Array.from(instanceMatrix.array), stage && [stage.full, stage.gobo && Array.from(stage.gobo.image.data as Uint8Array).join("")]]);
  });
  return out;
}
const samples: Record<string, Record<string, unknown>> = {
  stair: { riser: 0.2, going: 0.3 },
  camera: { sensorFormat: "Full frame 3:2", sensorWidth: 36, sensorHeight: 24, focalLength: 50, focusDistance: 4, aperture: 2.8, aspect: "16:9" },
  led_wall: { radius: 4, height: 3, arc: 120 },
  seating_block: { section: "Stalls", rows: 2, seatsPerRow: 3, rowSpacing: 0.9, seatSpacing: 0.5, floorLevel: 0, risePerRow: 0.2, eyeHeight: 1.2, firstRow: "A", firstSeat: 1 },
  lighting_position: { type: "truss", label: "LX1", length: 6, height: 5 },
  fixture: { type: "profile", mode: "1", channel: 1, universe: 1, address: 1, colour: "#ffcc88", purpose: "Key", positionId: null, offset: 0, focus: { x: 1, y: 0, z: 2 }, beamAngle: 26, fieldAngle: 40, zoomMin: 20, zoomMax: 30, lumens: 9000, level: 0.6, colourTemperature: 3200, gobo: "window", goboTurn: 30 },
};
const equipment = { loudspeaker: "speaker-point", projector: "projector", projection_surface: "projection-screen", led_screen: "led-screen",
  truss: "truss-corner", hoist: "hoist", cable: "cable-audio", distribution: "sound-console", standing_area: "standing-area" };

it("draws every kind the same from what a review link sends", () => {
  const objects: SceneObject[] = [
    ...Object.entries(samples).map(([kind, params]) => obj({ id: kind, kind, params, size: { width: 3, height: 2, depth: 3 } })),
    ...Object.entries(equipment).map(([kind, key]) => ({ ...placeEquipment(base("stage"), key, kind), provenance: "exact" as const })),
  ];
  for (const o of objects) {
    expect(kindRegistry.get(o.kind)!.params.safeParse(o.params).success, o.kind).toBe(true);
    const [sent] = reviewScene(base("stage", [o])).objects, draw = objectRenderers.get(o.kind)!;
    expect(drawn(draw(sent)), o.kind).toEqual(drawn(draw(o)));
  }
  // An opening is seen in the light it lets through; parts and worlds are drawn by the viewport itself. All three are below.
  expect(objects.map((o) => o.kind).concat("opening", "part", "world").sort()).toEqual(Object.keys(REVIEW_PARAMS).filter((kind) => REVIEW_PARAMS[kind].length).sort());
});

it("keeps the projected light, a world's place and look, and every surface colour", () => {
  const projector = { ...placeEquipment(base("stage"), "projector", "p"), provenance: "exact" as const, position: { x: 0, y: 3, z: 6.3 }, rotation: { x: 0, y: 180, z: 0 } };
  const screen = { ...placeEquipment(base("stage"), "projection-screen", "s"), provenance: "exact" as const, size: { width: 4, height: 2.25, depth: 0.02 }, position: { x: 0, y: 3, z: -0.01 },
    params: { version: 1, type: "screen", projection: "both" } };
  const lit = base("stage", [projector, screen]), light = sceneOverlays.get("projected-light")!;
  expect(drawn(light(lit)).length).toBeGreaterThan(1);
  expect(drawn(light(reviewScene(lit)))).toEqual(drawn(light(lit)));

  // An opening's name or role can be all that says it is a door or a window, and the role stays with the designer.
  const wall = obj({ id: "wall", kind: "wall", size: { width: 5, height: 3, depth: 0.3 }, position: { x: 0, y: 1.5, z: 0 } });
  const low = { ...projector, position: { ...projector.position, y: 1.5 } };
  // Light goes through a door and stops at a window, which ends inside the wall.
  const whole = drawn(light(base("stage", [low, wall]))), passes: boolean[] = [];
  for (const [type, name, role, sill] of [["door", "Hatch", "", 1], ["window", "Shopfront", "", 0], [null, "Shopfront", "window", 0], [null, "Hatch", "door", 1], [null, "Hatch", "", 0], [null, "Hatch", "", 1]] as const) {
    const opening = obj({ id: "o", kind: "opening", parentId: "wall", name, role, params: type ? { type } : {}, size: { width: 1, height: 1.5, depth: 0.1 }, position: { x: 0, y: sill + 0.75, z: 0.12 } });
    const scene = base("stage", [low, wall, opening]), seen = drawn(light(scene));
    expect(drawn(light(reviewScene(scene))), `${type} ${name} ${role} ${sill}`).toEqual(seen);
    passes.push(JSON.stringify(seen) !== JSON.stringify(whole));
  }
  expect(passes).toEqual([true, false, false, true, true, false]);

  const world = obj({ id: "w", kind: "world", params: defaultWorldParams({ exposure: 1, tint: "#88aaff", metricScale: 2, groundOffset: 0.5, flipY: false, yaw: 90, pointCount: 9e5 }) as unknown as Record<string, unknown> });
  const [sent] = reviewScene(base("stage", [world])).objects;
  const look = (o: SceneObject) => { const p = o.params as unknown as WorldParams; return [drawn(worldFrameGroup(o)), splatColour(p).getHex(), worldLoad(p.pointCount, "desktop", p.quality)]; };
  expect(look(sent)).toEqual(look(world));

  const part = (id: string, materialId: string | null) => obj({ id, kind: "part", parentId: "a", params: { name: id, meshRef: 0, source: "manual", confidence: null, hidden: false, materialId } });
  const scene = { ...base("stage", [obj({ id: "a", kind: "box", material: "oak" }), obj({ id: "b", kind: "box", material: "old velvet" }), obj({ id: "c", kind: "box", material: null }), part("d", null), part("e", "tin")]),
    settings: { [PARTS_MATERIALS_KEY]: { locked: false, materials: [{ id: "oak", name: "Oak", color: "#aa7744", roughness: 0.5, metalness: 0 }, { id: "tin", name: "Tin", color: "#cccccc", roughness: 0.2, metalness: 1 }] },
      [NATIVE_COMPOSITION_KEY]: { version: 1, units: "m", id: "n", revision: 0,
        definitions: [{ version: 1, units: "m", id: "f", revision: 0, kind: "frame", name: "Frame", width: 3, height: 2, depth: 0.1, openingWidth: 2, openingHeight: 1 }],
        instances: [{ id: "i", definitionId: "f", parentId: null, position: [1, 0, 0], rotation: [0, 45, 0], locked: true, materialOverrides: { "native:f:left": "tin", "native:f:top": "gone" } }] } } };
  const shown = reviewScene(scene), colours = (s: typeof scene) => s.objects.map((o) => { const m = surfaceMaterial(s, o); return m && [m.color, m.roughness, m.metalness]; });
  expect(colours(shown)).toEqual(colours(scene));
  expect(drawn(nativeCompositionMeshes(shown))).toEqual(drawn(nativeCompositionMeshes(scene)));
});

it("keeps hoist lines and cable runs", () => {
  const at = (key: string, id: string, x: number, y: number, params = {}) => { const o = { ...placeEquipment(base("stage"), key, id), provenance: "exact" as const, position: { x, y, z: 0 } }; return { ...o, params: { ...o.params, ...params } }; };
  const scene = base("stage", [at("rigging-point", "p1", -1, 7), at("rigging-point", "p2", 1, 7), at("truss-corner", "load", 0, 3), at("hoist", "h", 0, 5, { pointIds: ["p1", "p2"], loadId: "load" }),
    at("distro", "from", -4, 0.4), at("dimmer", "to", 4, 0.4), at("cable-power", "c", 0, 2, { fromId: "from", toId: "to", level: 0.1, bend: true, allowance: 3 })]);
  const lines = sceneOverlays.get("rigging-lines")!;
  // The group, the hoist's lines and the cable.
  expect(drawn(lines(scene))).toHaveLength(3);
  expect(drawn(lines(reviewScene(scene)))).toEqual(drawn(lines(scene)));
});

it("keeps every native shape", () => {
  const shapes = [
    { kind: "panel" }, { kind: "platform" }, { kind: "frame", openingWidth: 2, openingHeight: 1 }, { kind: "truss", form: "straight", section: "triangle", height: 0.3, depth: 0.3 }, { kind: "pipe", height: 0.05, depth: 0.05 },
    { kind: "drape", folds: 6, thickness: 0.005 }, { kind: "cyclorama", thickness: 0.01, width: 6 }, { kind: "deck", topThickness: 0.1, legSize: 0.05 }, { kind: "seating", rows: 2, seatsPerRow: 4, rise: 0.2, height: 1.2, depth: 1.8 },
    { kind: "led_panels", columns: 4, rows: 3 }, { kind: "curved_screen", arc: 90 },
  ];
  expect(shapes.map((s) => s.kind).sort()).toEqual(nativeRecipeSchema.options.map((o) => o.shape.kind.value).sort());
  for (const shape of shapes) {
    const scene = { ...base("stage"), settings: { [NATIVE_COMPOSITION_KEY]: { version: 1, units: "m", id: "n", revision: 0,
      definitions: [{ version: 1, units: "m", id: "d", revision: 0, name: "Private", width: 3, height: 2, depth: 0.2, ...shape }],
      instances: [{ id: "i", definitionId: "d", parentId: null, position: [1, 0, 0], rotation: [0, 45, 0], locked: false, materialOverrides: {} }] } } };
    const all = drawn(nativeCompositionMeshes(scene)), sent = reviewScene(scene);
    expect(all.length, shape.kind).toBeGreaterThan(1);
    expect(drawn(nativeCompositionMeshes(sent)), shape.kind).toEqual(all);
    expect(JSON.stringify(sent), shape.kind).not.toContain("Private");
  }
});

it("keeps the journey and what a headset walks", () => {
  const scene = base("stage", [obj({ id: "a", kind: "box" })]);
  scene.settings = { [EXPERIENCE_KEY]: savedPreset(scene) };
  const shown = reviewScene(scene);
  expect(reviewStops(shown)).toHaveLength(3);
  expect(reviewStops(shown)).toEqual(reviewStops(scene));
  expect(xrWorldFromSnapshot("t", shown)).toEqual(xrWorldFromSnapshot("t", scene));
});
