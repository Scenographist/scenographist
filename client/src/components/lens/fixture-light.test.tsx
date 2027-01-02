import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import * as THREE from "three";
import "@shared/registrations";
import type { SceneOp } from "@shared/scene";
import { gobos, type FixtureParams } from "@shared/lens/stage/schema";
import { EXTRA_GOBOS, SHADOWS, castingLights, catcherShader, fixture, goboTexture, stageLights } from "./fixture-light";
import { FixtureInspector } from "./stage";
import { accept, base, obj } from "./lens-test-utils";

afterEach(cleanup);
const params: FixtureParams = { type: "profile", mode: "1ch", channel: 1, universe: 1, address: 1, colour: "#ffffff", purpose: "", positionId: "bar", offset: 0, focus: { x: 0, y: 0, z: 0 }, beamAngle: 20 };
const light = (id: string, more: Partial<FixtureParams> = {}, x = 0) => obj({ id, kind: "fixture", name: id, position: { x, y: 5, z: 0 }, size: { width: 0.3, height: 0.4, depth: 0.3 }, params: { ...params, focus: { x, y: 0, z: 0 }, ...more } });
const spotOf = (o: ReturnType<typeof light>) => { let s: THREE.SpotLight | undefined; fixture(o).traverse((n) => { if ((n as THREE.SpotLight).isSpotLight) s = n as THREE.SpotLight; }); return s!; };

it("lights an older fixture as before, and a stated output in proportion", () => {
  const plain = spotOf(light("a"));
  expect([plain.intensity, plain.decay, plain.penumbra, plain.map]).toEqual([40, 1.5, 0.3, null]);
  expect(plain.position.toArray()).toEqual([0, 0, 0]);
  expect(plain.angle).toBeCloseTo(THREE.MathUtils.degToRad(10), 9);
  const [one, two, half] = [{ lumens: 5000 }, { lumens: 10000 }, { lumens: 10000, level: 0.5 }].map((p) => spotOf(light("a", p)));
  expect(two.intensity / one.intensity).toBeCloseTo(2, 9);
  expect(half.intensity).toBeCloseTo(one.intensity, 9);
  expect(one.decay).toBe(2);
  const soft = spotOf(light("a", { fieldAngle: 40 }));
  expect(soft.angle).toBeCloseTo(THREE.MathUtils.degToRad(20), 9);
  expect(soft.penumbra).toBeCloseTo(0.5, 9);
  const warm = spotOf(light("a", { colourTemperature: 2700 })).color;
  expect(warm.r).toBeGreaterThan(warm.b * 3);
});
it("keeps every body inside the distance its own shadow ignores", () => {
  for (const type of ["profile", "fresnel", "wash", "moving head"] as const) {
    const g = fixture(light("a", { type })), near = spotOf(light("a", { type })).shadow.camera.near, body = g.children[0];
    g.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(body);
    expect(Math.max(...[box.min, box.max].map((v) => Math.max(Math.abs(v.x), Math.abs(v.y), Math.abs(v.z)))), type).toBeLessThan(near);
  }
});
it("shares a material between parts of one colour, and never between two fixtures", () => {
  const materials = (o: ReturnType<typeof light>) => { const all: THREE.MeshStandardMaterial[] = []; fixture(o).traverse((n) => { if ((n as THREE.Mesh).isMesh) all.push((n as THREE.Mesh).material as THREE.MeshStandardMaterial); }); return all; };
  for (const type of ["profile", "fresnel", "wash", "moving head"] as const) {
    const all = materials(light("a", { type }));
    expect(all.length, type).toBeGreaterThan(4);
    expect(new Set(all).size, type).toBe(new Set(all.map((m) => m.color.getHex())).size);
    // A highlight changes a whole object, so the next one must not share.
    expect(materials(light("b", { type })).some((m) => all.includes(m)), type).toBe(false);
  }
});
it("draws different gobos, and turns them", () => {
  const data = (g: (typeof gobos)[number], turn = 0) => Array.from(goboTexture(g, turn).image.data as Uint8Array);
  const all = gobos.map((g) => data(g));
  all.forEach((d) => { const open = d.filter((_, i) => i % 4 === 0 && d[i] === 255).length / (d.length / 4); expect(open).toBeGreaterThan(0.2); expect(open).toBeLessThan(0.75); });
  expect(new Set(all.map((d) => d.join())).size).toBe(gobos.length);
  const flat = data("bars"), n = 256, at = (d: number[], i: number, j: number) => d[(j * n + i) * 4];
  // Bars run across; a quarter turn makes them run up.
  expect([at(flat, 100, 90), at(flat, 156, 90)]).toEqual([at(flat, 128, 90), at(flat, 128, 90)]);
  expect(at(data("bars", 90), 90, 128)).toBe(at(flat, 128, 90) === 255 || at(flat, 128, 165) === 255 ? 255 : 0);
});
it("casts from the nearest lights and a few gobos beyond, never from a light that is out", () => {
  const lights = Array.from({ length: 9 }, (_, i) => ({ light: i, distance: 9 - i, gobo: i < 4 }));
  expect(Array.from(castingLights(lights, 16)).sort()).toEqual([2, 3, 5, 6, 7, 8]);
  expect(castingLights(lights, 32).size).toBe(SHADOWS + EXTRA_GOBOS);
  const gobosOnly = lights.map((l) => ({ ...l, gobo: true }));
  expect([castingLights(gobosOnly, 16).size, castingLights(gobosOnly, 32).size]).toEqual([4, 6]);
  const world = new THREE.Scene();
  for (let i = 0; i < 6; i++) world.add(fixture(light(`l${i}`, { positionId: i ? "bar" : "dark" }, i)));
  world.children.forEach((c, i) => c.position.set(i, 5, 0));
  world.updateMatrixWorld(true);
  const stage = stageLights(world, 16), casts = () => stage.spots.map((s) => s.castShadow);
  stage.update(new THREE.Vector3(0, 5, 0), new Map([["dark", 0], ["bar", 0.5]]), 0);
  expect(casts()).toEqual([false, true, true, true, true, false]);
  expect(stage.spots.map((s) => s.intensity)).toEqual([0, 20, 20, 20, 20, 20]);
  stage.update(new THREE.Vector3(0, 5, 0), null, 1000);
  expect(casts()).toEqual([true, true, true, true, false, false]);
  expect(stage.spots[0].intensity).toBe(40);
});
it("puts a pattern only on the lights that cast, whatever their number", () => {
  const world = new THREE.Scene();
  for (let i = 0; i < 30; i++) { const f = fixture(light(`g${i}`, { gobo: "dots" }, i)); f.position.set(i, 5, 0); world.add(f); }
  world.updateMatrixWorld(true);
  const stage = stageLights(world, 32), mapped = () => stage.spots.flatMap((s, i) => (s.map ? [i] : []));
  expect(mapped()).toEqual([]);
  stage.update(new THREE.Vector3(0, 5, 0), null, 0);
  expect(mapped()).toEqual([0, 1, 2, 3, 4, 5]);
  stage.update(new THREE.Vector3(29, 5, 0), null, 1000);
  expect(mapped()).toEqual([24, 25, 26, 27, 28, 29]);
  expect(stage.spots.every((s) => s.castShadow === (s.map !== null))).toBe(true);
});
it("finds both places it changes in the floor's shader", () => {
  const source = THREE.ShaderLib.lambert.fragmentShader, out = catcherShader(source);
  expect(out).toContain("#if 0");
  expect(out).not.toContain("#include <lights_fragment_begin>");
  expect(out).not.toContain("reflectedLight.indirectDiffuse + totalEmissiveRadiance");
});
it("edits output, field, zoom and gobo, and drops a setting that is emptied", () => {
  const edits: SceneOp[][] = [];
  let scene = base("stage", [light("f", { lumens: 10000, positionId: null })]);
  const view = () => <FixtureInspector scene={scene} object={scene.objects[0]} onEdit={(ops) => { edits.push(ops); scene = accept(scene, ops); }} disabled={false} />;
  const { rerender } = render(view());
  const type = (label: string, value: string) => { const f = screen.getByLabelText(label); fireEvent.change(f, { target: { value } }); fireEvent.blur(f); rerender(view()); };
  expect(screen.getByTestId("light-estimate").textContent).toMatch(/lux at the focus.*not a photometric/);
  type("Field angle (0 if unknown)", "30");
  type("Beam angle (°)", "35");
  expect(scene.objects[0].params).toMatchObject({ beamAngle: 35, fieldAngle: 35 });
  type("Widest zoom (0 if none)", "50");
  expect(scene.objects[0].params).toMatchObject({ zoomMin: 35, zoomMax: 50 });
  fireEvent.change(screen.getByLabelText("Gobo"), { target: { value: "window" } }); rerender(view());
  type("Gobo turn (°)", "45");
  expect(scene.objects[0].params).toMatchObject({ gobo: "window", goboTurn: 45 });
  fireEvent.change(screen.getByLabelText("Gobo"), { target: { value: "" } }); rerender(view());
  type("Lumens (0 if unknown)", "0");
  expect(Object.keys(scene.objects[0].params)).not.toEqual(expect.arrayContaining(["gobo"]));
  expect(scene.objects[0].params).not.toHaveProperty("lumens");
  expect(screen.queryByTestId("light-estimate")).toBeNull();
});
it("aims at another object's centre in one edit, keeps the focus numbers, and says it does not follow", () => {
  const edits: SceneOp[][] = [], box = (id: string, x: number) => obj({ id, kind: "box", name: id, position: { x, y: 0.5, z: -2 }, size: { width: 1, height: 1, depth: 1 }, params: {} });
  let scene = base("stage", [light("f", { positionId: null }), box("Plinth", 2), box("Bench", 3)]);
  const view = (disabled = false) => <FixtureInspector scene={scene} object={scene.objects[0]} onEdit={(ops) => { edits.push(ops); scene = accept(scene, ops); }} disabled={disabled} />;
  const { rerender } = render(view());
  const choice = () => screen.getByLabelText<HTMLSelectElement>("Aim at"), aim = () => screen.getByRole<HTMLButtonElement>("button", { name: "Aim" });
  expect(Array.from(choice().options).map((o) => o.text)).toEqual(["Choose an object", "Plinth", "Bench"]);
  expect(aim().disabled).toBe(true);
  fireEvent.change(choice(), { target: { value: "Bench" } });
  fireEvent.change(choice(), { target: { value: "Plinth" } });
  expect(edits).toEqual([]);
  fireEvent.click(aim()); rerender(view());
  expect(edits).toEqual([[{ type: "set params", id: "f", params: { ...params, positionId: null, focus: { x: 2, y: 0.5, z: -2 } } }]]);
  expect(screen.getByLabelText<HTMLInputElement>("Focus x (m)").value).toBe("2");
  expect(screen.getByTestId("light-aim").textContent).toBe("The focus is at the centre of Plinth. The light does not follow if the object moves later.");
  fireEvent.click(aim());
  expect(edits).toHaveLength(1);
  scene = accept(scene, [{ type: "move", id: "Plinth", position: { x: 0, y: 0.5, z: 0 } }]); rerender(view());
  expect(scene.objects[0].params).toMatchObject({ focus: { x: 2, y: 0.5, z: -2 } });
  expect(screen.getByTestId("light-aim").textContent).toMatch(/^Aim puts the focus/);
  scene = accept(scene, [{ type: "set locked", id: "f", locked: true }]); rerender(view());
  expect([choice().disabled, aim().disabled]).toEqual([true, true]);
  scene = accept(scene, [{ type: "set locked", id: "f", locked: false }]); rerender(view());
  // While a save runs the button keeps the focus and does nothing.
  aim().focus(); rerender(view(true));
  expect([choice().disabled, aim().disabled, aim().getAttribute("aria-disabled"), document.activeElement]).toEqual([true, false, "true", aim()]);
  fireEvent.click(aim());
  expect(edits).toHaveLength(1);
});
