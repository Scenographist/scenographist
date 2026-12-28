import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import * as THREE from "three";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene, SceneObject } from "@shared/scene";
import { cueState, type ObjectCueState } from "@shared/playback/scene-state";
import { PLAYBACK_SETTINGS_KEY, type Score } from "@shared/playback/score";
import { seconds } from "@shared/playback/ticks";
import { threeRoomScene } from "../../../../tests/fixtures/playback/three-room";
import { cueStage } from "./cue-stage";
import { fixture, stageLights } from "@/components/lens/fixture-light";
import { viewportBridge } from "./viewport-bridge";
import { WalkCues, type WalkCuesHandle } from "./walk-cues";

const score = (): Score => ({ version: 1, frameRate: { num: 25, den: 1 }, durationTicks: seconds(20), loop: null,
  tracks: [{ id: "light", target: { kind: "light", id: "light-c" }, param: "intensity", base: 0 }, { id: "seen", target: { kind: "object", id: "screen-c" }, param: "visible", base: 0 }],
  cues: [
    { id: "enter", label: "Room C wakes", order: 0, trigger: { type: "zone-entry", zoneId: "room-c", after: 0, rearm: "once" }, changes: [{ trackId: "light", curve: "linear", points: [{ at: seconds(2), value: 1 }] }, { trackId: "seen", curve: "step", points: [{ at: 0, value: 1 }] }] },
    { id: "wait", label: "Blackout", order: 0, trigger: { type: "manual", at: seconds(5) }, changes: [{ trackId: "light", curve: "step", points: [{ at: 0, value: 0 }] }] },
  ] });
const scene = (s: Score | null = score()): Scene => { const base = threeRoomScene(); return { ...base, settings: { ...base.settings, ...(s ? { [PLAYBACK_SETTINGS_KEY]: s } : {}) } }; };

function setup(given = scene()) {
  let now = 0, next: (() => void) | null = null;
  const clock = { now: () => now, request: (cb: () => void) => { next = cb; return 1; }, cancel: () => { next = null; } };
  const tick = (ms: number) => act(() => { for (let left = ms; left > 0; left -= 100) { now += Math.min(100, left); const run = next; next = null; run?.(); } });
  const ref = createRef<WalkCuesHandle>(), states: (ReadonlyMap<string, ObjectCueState> | null)[] = [], announce = vi.fn();
  let feet = { x: 0, y: 0, z: 0 };
  const ui = (s: Scene) => <WalkCues ref={ref} scene={s} feet={() => feet} onState={(state) => states.push(state)} announce={announce} mobile={false} clock={clock} />;
  const view = render(ui(given));
  return { ref, states, announce, tick, to: (x: number) => act(() => { feet = { x, y: 0, z: 0 }; ref.current!.moved(feet); }), again: (s: Scene) => view.rerender(ui(s)), unmount: view.unmount };
}
const cues = () => viewportBridge.get().cues;
afterEach(cleanup);

it("does nothing until it is asked, then an entry lights the lamp and shows the object", () => {
  const { to, tick, announce, states } = setup();
  to(8);
  expect(cues()).toBeNull();
  to(0);
  fireEvent.click(screen.getByRole("button", { name: "Play cues" }));
  expect(cues()!.get("light-c")!.level).toBe(0);
  expect(cues()!.get("screen-c")!.visible).toBe(false);
  tick(1000); to(8); to(8.5);
  expect(cues()!.get("screen-c")!.visible).toBe(true);
  tick(1000);
  expect(cues()!.get("light-c")!.level).toBeCloseTo(0.5, 6);
  expect(announce.mock.calls).toEqual([["Cue: Room C wakes."]]);
  expect(screen.getByTestId("walk-cue").textContent).toBe("Room C wakes");
  // A still second draws nothing new.
  tick(1500); const before = states.length; tick(1000);
  expect(states.length).toBe(before);
});

it("waits for Go, by key too, and Reset puts the scene back", () => {
  const { ref, tick, to } = setup();
  to(8);
  act(() => { expect(ref.current!.key("p")).toBe(true); });
  // Already in the room: that is an entry.
  tick(6000);
  expect(cues()!.get("light-c")!.level).toBe(1);
  expect(screen.getByText("Waiting at Blackout. Go starts it.")).toBeTruthy();
  act(() => { ref.current!.key("g"); });
  expect(cues()!.get("light-c")!.level).toBe(0);
  fireEvent.click(screen.getByRole("button", { name: "Reset cues" }));
  expect(cues()).toBeNull();
  expect(screen.getByRole("button", { name: "Play cues" })).toBeTruthy();
  expect(ref.current!.key("x")).toBe(false);
});

it("says and shows nothing for a room entered while paused, until the cues play on", () => {
  const { to, tick, announce } = setup();
  to(0);
  fireEvent.click(screen.getByRole("button", { name: "Play cues" }));
  tick(1000);
  fireEvent.click(screen.getByRole("button", { name: "Pause cues" }));
  to(8);
  expect(announce).not.toHaveBeenCalled();
  expect(cues()!.get("screen-c")!.visible).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Play cues" }));
  expect(announce.mock.calls).toEqual([["Cue: Room C wakes."]]);
  expect(cues()!.get("screen-c")!.visible).toBe(true);
});

it("plays again from the start after the end", () => {
  const { tick, to } = setup(scene({ ...score(), durationTicks: seconds(3) }));
  to(8);
  fireEvent.click(screen.getByRole("button", { name: "Play cues" }));
  tick(4000);
  fireEvent.click(screen.getByRole("button", { name: "Play cues again" }));
  expect(screen.getByTestId("walk-cues-time").textContent).toBe("00:00 / 00:03");
  expect(cues()!.get("light-c")!.level).toBe(0);
});

it("keeps playing when an object is moved by somebody else, and stops when the cues change", () => {
  const first = scene(), { again, tick, to } = setup(first);
  to(8);
  fireEvent.click(screen.getByRole("button", { name: "Play cues" }));
  tick(500);
  const moved = { ...first, objects: first.objects.map((o) => (o.id === "screen-c" ? { ...o, position: { ...o.position, x: 10 } } : o)) };
  again(moved);
  expect(cues()!.get("screen-c")!.position.x).toBe(10);
  again({ ...moved, settings: { ...moved.settings, [PLAYBACK_SETTINGS_KEY]: { ...score(), durationTicks: seconds(10) } } });
  expect(cues()).toBeNull();
  expect(screen.getByText("Stopped, because the cues or rooms changed.")).toBeTruthy();
});

it("leaves the scene as it was when the walk ends, and is not there without cues", () => {
  const one = setup();
  fireEvent.click(screen.getByRole("button", { name: "Play cues" }));
  expect(cues()).not.toBeNull();
  one.unmount();
  expect(cues()).toBeNull();
  setup(scene(null));
  expect(screen.queryByTestId("walk-cues")).toBeNull();
});

it("changes only what a cue has a say in on the drawn objects, and puts it back", () => {
  const objects = threeRoomScene().objects, roots = new Map<string, THREE.Object3D>();
  const lamp = new THREE.SpotLight(0xffffff, 40), bar = new THREE.MeshStandardMaterial(), wall = new THREE.MeshStandardMaterial({ emissive: 0x1e3a8a, emissiveIntensity: 0.6 });
  for (const o of objects) { const root = new THREE.Group(); root.position.set(o.position.x, o.position.y, o.position.z); roots.set(o.id, root); }
  roots.get("light-c")!.add(lamp, new THREE.Mesh(new THREE.BoxGeometry(), bar));
  roots.get("screen-c")!.add(new THREE.Mesh(new THREE.BoxGeometry(), wall));
  const show = cueStage(roots, objects), v = (id: string, param: "intensity" | "move-x" | "visible", value: number) => ({ trackId: id + param, target: { kind: "object" as const, id }, param, value });
  show(cueState(objects, [v("light-c", "intensity", 0.25), v("screen-c", "intensity", 0.5), v("screen-c", "move-x", 1), v("cam-1", "visible", 0)]));
  expect(lamp.intensity).toBe(10);
  expect([bar.emissiveIntensity, bar.emissive.getHex() > 0]).toEqual([0.25, true]);
  expect([wall.emissiveIntensity, wall.emissive.getHex()]).toEqual([0.3, 0x1e3a8a]);
  expect(roots.get("screen-c")!.position.x).toBe(10);
  expect(roots.get("cam-1")!.visible).toBe(false);
  show(null);
  expect([lamp.intensity, bar.emissive.getHex(), bar.emissiveIntensity, wall.emissiveIntensity, roots.get("screen-c")!.position.x, roots.get("cam-1")!.visible]).toEqual([40, 0, 1, 0.6, 9, true]);
});

it("dims a stage light, which sets its own strength every frame", () => {
  const lamp = { ...threeRoomScene().objects.find((o) => o.id === "light-c")!, id: "lamp", kind: "fixture", params: { type: "profile", colour: "#ffffff", focus: { x: 0, y: 0, z: 0 }, beamAngle: 30, positionId: "bar" } } as SceneObject;
  const world = new THREE.Scene(), root = fixture(lamp), levels = new Map([["bar", 0.5]]);
  world.add(root);
  const stage = stageLights(world, 16), show = cueStage(new Map([[lamp.id, root]]), [lamp]);
  const strength = (value: number | null) => {
    show(value === null ? null : cueState([lamp], [{ trackId: "t", target: { kind: "light", id: lamp.id }, param: "intensity", value }]));
    stage.update(new THREE.Vector3(), levels, 0);
    return stage.spots[0].intensity;
  };
  // Dark at once, half when the cue says so, and the rehearsal's own level again when the walk ends.
  expect([strength(0), strength(0.25), strength(null)]).toEqual([0, 10, 20]);
});
