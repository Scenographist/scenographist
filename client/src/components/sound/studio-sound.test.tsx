import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it } from "vitest";
import * as THREE from "three";
import "@shared/registrations";
import type { Scene, SceneObject, SceneOp } from "@shared/scene";
import { placeEquipment } from "@shared/equipment/catalogue";
import { DEFAULT_DISTANCE, emptySoundLayout, soundLayoutOf } from "@shared/sound/layout";
import { inspectorSection } from "@/components/studio/mode-panels";
import { accept, base, obj } from "@/components/lens/lens-test-utils";
import "@/components/lens";
import { livePose } from "@/lib/live-pose";
import { COVERAGE_LABEL, StudioSound, joinExtras, soundExtras } from "./studio-sound";

const edits: SceneOp[][] = [];
beforeEach(() => { edits.length = 0; livePose.set(null); });
afterEach(cleanup);
const speaker = (over: Partial<SceneObject> = {}): SceneObject => ({ ...placeEquipment(base("stage"), "speaker-point", "s"), name: "PA left", provenance: "exact", position: { x: 0, y: 4, z: 0 }, rotation: { x: 90, y: 0, z: 0 }, ...over });
const sounding = (...objects: SceneObject[]): Scene => ({ ...base("stage", objects), settings: { sound: { ...emptySoundLayout(), emitters: [{ kind: "point", id: "rain", name: "Rain", stem: { assetId: "a", version: 1, sha256: "0".repeat(64) }, anchorObjectId: null, position: { x: 1, y: 2, z: 3 }, gainDb: 0, muted: false, distance: DEFAULT_DISTANCE }] } } });
function Host({ scene }: { scene: Scene }) {
  const [view, setView] = useState({ sources: true, coverage: false }), [open, setOpen] = useState(true);
  return <StudioSound scene={scene} view={view} onView={setView} open={open} onOpen={setOpen} onEdit={(ops) => edits.push(ops)} />;
}
const draw = (scene: Scene, view: { sources: boolean; coverage: boolean }, camera: THREE.Camera = new THREE.PerspectiveCamera()) => {
  const world = new THREE.Scene(), end = soundExtras(scene, view)?.({ world, camera, roots: new Map(), renderer: null as never, orbit: null as never });
  return { group: world.getObjectByName("sound"), end };
};

it("opens the sound panel in Studio and saves a mute through a scene edit", async () => {
  const scene = sounding(speaker());
  render(<Host scene={scene} />);
  expect(await screen.findByTestId("sound-panel")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Mute Rain" }));
  const saved = soundLayoutOf(accept(scene, edits.at(-1)!));
  expect(saved.state === "present" && saved.layout.emitters[0].muted).toBe(true);
});
it("follows the click itself, so a quick second click leaves it closed", () => {
  render(<Host scene={sounding(speaker())} />);
  const row = screen.getByTestId("studio-sound") as HTMLDetailsElement, summary = screen.getByText("Sound", { selector: "summary" });
  // Nothing here waits for the late `toggle` event.
  for (const open of [false, true, false]) { fireEvent.click(summary); expect(row.open).toBe(open); expect(!!screen.queryByTestId("sound-panel")).toBe(open); }
});
it("says a scene without sound has none, and edits nothing by opening", () => {
  render(<Host scene={base("film")} />);
  expect(screen.getByText(/no sound source yet/)).toBeTruthy();
  expect(edits).toEqual([]);
});
it("labels the coverage map as geometric only whenever it shows", () => {
  render(<Host scene={base("stage", [speaker()])} />);
  expect(screen.queryByText(COVERAGE_LABEL)).toBeNull();
  fireEvent.click(screen.getByLabelText("Show loudspeaker coverage on the floor"));
  expect(screen.getByText(COVERAGE_LABEL)).toBeTruthy();
  expect(screen.getByTestId("coverage-legend").textContent).toMatch(/Of the floor, [1-9]\d*%/);
});
it("draws a source at its place, the floor map on the floor, and the listener only in Plan", () => {
  const scene = sounding(speaker());
  const three = draw(scene, { sources: true, coverage: true });
  const ball = three.group!.children.find((c) => c.userData.emitterId === "rain")!;
  expect(ball.position.toArray()).toEqual([1, 2, 3]);
  expect(three.group!.children.some((c) => c instanceof THREE.InstancedMesh)).toBe(true);
  expect(three.group!.getObjectByName("listener")).toBeUndefined();
  const plan = draw(scene, { sources: true, coverage: false }, new THREE.OrthographicCamera()), listener = plan.group!.getObjectByName("listener")!;
  expect(listener.visible).toBe(false);
  livePose.set({ position: { x: 4, y: 2, z: 5 }, target: { x: 4, y: 2, z: 0 } });
  expect([listener.visible, ...listener.position.toArray()]).toEqual([true, 4, 2, 5]);
  // It points the way the camera looks: -Z here.
  expect(new THREE.Vector3(0, 0, -1).applyEuler(listener.rotation).z).toBeCloseTo(-1, 9);
  (plan.end as () => void)();
  livePose.set({ position: { x: 0, y: 2, z: 5 }, target: { x: 4, y: 2, z: 0 } });
  expect(listener.position.x).toBe(4);
  expect(soundExtras(base("stage", [speaker()]), { sources: true, coverage: false })).toBeUndefined();
});
it("gives the same drawing for the same scene, so a redraw does not rebuild the viewport", () => {
  const scene = sounding(speaker()), view = { sources: true, coverage: true }, other = () => {};
  expect(soundExtras(scene, { ...view })).toBe(soundExtras(scene, view));
  expect(joinExtras(other, soundExtras(scene, view))).toBe(joinExtras(other, soundExtras(scene, view)));
  expect(joinExtras(undefined, other)).toBe(other);
});
it("links a source and aims from the speaker's Inspector", () => {
  const scene = sounding(speaker(), obj({ id: "seat", kind: "box", name: "Front row", position: { x: 0, y: 4, z: 5 } })), Section = inspectorSection("loudspeaker")!;
  const view = render(<Section scene={scene} object={scene.objects[0]} onEdit={(ops) => edits.push(ops)} disabled={false} />);
  fireEvent.change(screen.getByLabelText("Aim at"), { target: { value: "seat" } });
  const aimed = accept(scene, edits.at(-1)!).objects[0].rotation;
  expect([aimed.x, aimed.y, aimed.z].map((v) => v + 0)).toEqual([0, 0, 0]);
  fireEvent.change(screen.getByLabelText("Link a sound source"), { target: { value: "rain" } });
  const linked = accept(scene, edits.at(-1)!), layout = soundLayoutOf(linked);
  expect(layout.state === "present" && layout.layout.emitters[0]).toMatchObject({ anchorObjectId: "s" });
  view.rerender(<Section scene={linked} object={linked.objects[0]} onEdit={(ops) => edits.push(ops)} disabled={false} />);
  expect(screen.getByText("Rain plays from here")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Unlink Rain" }));
  expect(soundLayoutOf(accept(linked, edits.at(-1)!))).toMatchObject({ layout: { emitters: [{ anchorObjectId: null }, ] } });
});
