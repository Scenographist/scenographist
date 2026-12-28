import { StageInventory } from "./inventory";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as THREE from "three";
import "@shared/registrations";
import { disciplineSchema, type Scene, type SceneOp } from "@shared/scene";
import { EQUIPMENT, placeEquipment } from "@shared/equipment/catalogue";
import { EXPERIENCE_KEY, experienceOf, newExperience } from "@shared/lens/experience/saved";
import { inspectorSection } from "@/components/studio/mode-panels";
import { objectRenderers, sceneOverlays } from "@/components/studio/renderers";
import { accept, base, obj } from "@/components/lens/lens-test-utils";
import { EquipmentOffer } from "./inspector";
import { EquipmentPalette } from "./palette";

const edits: SceneOp[][] = [], picked: string[] = [];
beforeEach(() => { edits.length = 0; picked.length = 0; });
afterEach(cleanup);
const palette = (scene: Scene, selected: string[] = []) => render(<EquipmentPalette scene={scene} selected={selected} onSelect={(id) => picked.push(id)} onEdit={(ops) => edits.push(ops)} disabled={false} />);
const press = (label: string) => fireEvent.click(screen.getByLabelText(`Add ${label}`));

it.each(disciplineSchema.options)("offers every kind of equipment in a %s scene, and each one is accepted", (discipline) => {
  const scene = base(discipline);
  palette(scene);
  const buttons = screen.getAllByLabelText(/^Add /);
  expect(buttons).toHaveLength(EQUIPMENT.length + 6);
  for (const b of buttons) {
    fireEvent.click(b);
    const added = accept(scene, edits.at(-1)!).objects;
    expect(picked.at(-1)).toBe(added.at(-1)!.id);
  }
  expect(new Set(edits.map((ops) => ops.at(-1)!).map((op) => op.type === "add" && op.object.kind))).toEqual(new Set(["loudspeaker", "projector", "projection_surface", "led_screen", "led_wall", "lighting_position", "fixture", "camera", "seating_block", "truss", "rigging_point", "hoist", "distribution", "cable", "standing_area"]));
});
it("hangs a film scene's light on the bar it already has, or brings one", () => {
  const first = palette(base("film"));
  press("Hung light");
  const scene = accept(base("film"), edits[0]);
  expect(scene.objects.map((o) => o.kind)).toEqual(["lighting_position", "fixture"]);
  expect(scene.objects[1].params.positionId).toBe(scene.objects[0].id);
  first.unmount();
  palette(scene);
  press("Hung light");
  const next = accept(scene, edits[1]);
  expect(edits[1]).toHaveLength(1);
  expect(next.objects.filter((o) => o.kind === "fixture").map((o) => o.params.address)).toEqual([1, 2]);
});
it("draws every typed kind within its box, apart from its direction lines", () => {
  for (const e of EQUIPMENT) {
    const o = { ...placeEquipment(base("stage"), e.key, "x"), provenance: "exact" as const }, shape = objectRenderers.get(o.kind)!(o), box = new THREE.Box3();
    shape.updateMatrixWorld(true);
    shape.traverse((c) => { if (c instanceof THREE.Mesh) box.union(new THREE.Box3().setFromObject(c)); });
    const size = box.getSize(new THREE.Vector3());
    expect(size.x, e.key).toBeLessThanOrEqual(o.size.width + 1e-6);
    expect(size.y, e.key).toBeLessThanOrEqual(o.size.height + 1e-6);
    // People stand inside their area; everything else fills its depth.
    if (e.kind === "standing_area") expect(size.z).toBeLessThan(o.size.depth); else expect(size.z, e.key).toBeCloseTo(o.size.depth, 6);
  }
});
it("edits a projector within its lens range and asks for a source before figures count as supplied", () => {
  const o = { ...placeEquipment(base("stage"), "projector", "p"), provenance: "exact" as const }, scene = base("stage", [o]), Section = inspectorSection("projector")!;
  render(<Section scene={scene} object={o} onEdit={(ops) => edits.push(ops)} disabled={false} />);
  expect(screen.getByText("6.67 m × 3.75 m")).toBeTruthy();
  const ratio = screen.getByLabelText("Throw ratio");
  fireEvent.change(ratio, { target: { value: "9" } });
  fireEvent.blur(ratio);
  expect([edits.length, (ratio as HTMLInputElement).value]).toEqual([0, "1.5"]);
  const shortest = screen.getByLabelText("Shortest throw");
  fireEvent.change(shortest, { target: { value: "1.8" } });
  fireEvent.blur(shortest);
  expect(accept(scene, edits.at(-1)!).objects[0].params).toMatchObject({ throwMin: 1.8, throwRatio: 1.8, throwMax: 2 });
  expect((screen.getByLabelText("Figures are") as HTMLSelectElement).disabled).toBe(true);
  const source = screen.getByLabelText("Source of these figures");
  fireEvent.change(source, { target: { value: "Data sheet" } });
  fireEvent.blur(source);
  expect(accept(scene, edits.at(-1)!).objects[0].params.figures).toEqual({ basis: "generic", reference: "Data sheet" });
  expect(screen.getByText(/Estimates from straight rays/)).toBeTruthy();
});
it("tags a box, then offers the typed kind and keeps the tag", () => {
  const plain = base("interior", [obj({ id: "b", kind: "box", name: "Speaker" })]);
  const none = render(<EquipmentOffer scene={plain} object={plain.objects[0]} onEdit={(ops) => edits.push(ops)} disabled={false} />);
  expect(none.container.innerHTML).toBe("");
  none.unmount();
  const scene = { ...plain, settings: { [EXPERIENCE_KEY]: newExperience(plain, "experiential") } };
  const view = render(<EquipmentOffer scene={scene} object={scene.objects[0]} onEdit={(ops) => edits.push(ops)} disabled={false} />);
  expect(screen.queryByRole("button")).toBeNull();
  fireEvent.change(screen.getByLabelText("Equipment tag"), { target: { value: "audio" } });
  const tagged = accept(scene, edits.at(-1)!);
  view.rerender(<EquipmentOffer scene={tagged} object={tagged.objects[0]} onEdit={(ops) => edits.push(ops)} disabled={false} />);
  fireEvent.click(within(view.container).getByRole("button", { name: "Make it a loudspeaker" }));
  const typed = accept(tagged, edits.at(-1)!);
  expect(typed.objects.map((o) => [o.id, o.kind, o.name])).toEqual([["b", "loudspeaker", "Speaker"]]);
  expect(experienceOf(typed)!.equipment.map((e) => [e.objectId, e.kind])).toEqual([["b", "audio"]]);
});
it("joins two selected objects with a cable, reads its length, and follows a change of end", () => {
  const scene = base("stage", [obj({ id: "a", kind: "box", name: "Distro", position: { x: 0, y: 1, z: 0 } }), obj({ id: "b", kind: "box", name: "Amp", position: { x: 3, y: 2, z: 4 } })]);
  const view = palette(scene, ["a", "b"]);
  press("Power cable");
  view.unmount();
  const next = accept(scene, edits.at(-1)!), cable = next.objects.at(-1)!, Section = inspectorSection("cable")!;
  expect(cable.params).toMatchObject({ fromId: "a", toId: "b" });
  render(<Section scene={next} object={cable} onEdit={(ops) => edits.push(ops)} disabled={false} />);
  expect(screen.getByText("9.00 m (8.00 m drawn)")).toBeTruthy();
  expect(screen.getByText(/For planning only/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("To"), { target: { value: "" } });
  expect(accept(next, edits.at(-1)!).objects.at(-1)!.params.toId).toBeNull();
});
it("draws hoist lines and cable runs in place, and nothing without them", () => {
  const draw = sceneOverlays.get("rigging-lines")!, scene = base("stage", [obj({ id: "a", kind: "box", name: "a", position: { x: 0, y: 1, z: 0 } }), obj({ id: "b", kind: "box", name: "b", position: { x: 3, y: 2, z: 4 } })]);
  expect(draw(scene)).toBeNull();
  const view = palette(scene, ["a", "b"]);
  press("Data cable"); press("Hoist");
  view.unmount();
  const box = new THREE.Box3().setFromObject(draw(accept(accept(scene, edits.at(-2)!), edits.at(-1)!))!);
  expect(box.min.y).toBeCloseTo(0, 6);
  expect(box.max.x).toBeCloseTo(3, 6);
});

it("lists every component, and flags one the view has no shape for", () => {
  const scene = { ...base("stage"), objects: ["projector", "cable-power", "distro"].map((key, i) => ({ ...placeEquipment(base("stage"), key, `i${i}`), provenance: "exact" as const })) };
  scene.objects[2].visible = false;
  const onSelect = vi.fn(), shape = objectRenderers.get("projector")!;
  objectRenderers.delete("projector");
  try {
    render(<StageInventory scene={scene} onSelect={onSelect} />);
  } finally { objectRenderers.set("projector", shape); }
  expect(screen.getByRole("alert", { hidden: true }).textContent).toBe("Projector 1 has no shape of its own in the 3D view.");
  const row = (name: string) => screen.getByRole("button", { name, hidden: true }).closest("tr")!.textContent;
  expect(row("Projector 1")).toBe("Projector 1ProjectorPlain box: no shape for this typeNeeds a modelThere is no exact projector model yet");
  expect(row("Power cable 1")).toBe("Power cable 1CableDrawnNot drawn");
  expect(row("Power distro 1")).toBe("Power distro 1DistributionHiddenNot drawn");
  fireEvent.click(screen.getByRole("button", { name: "Projector 1", hidden: true }));
  expect(onSelect).toHaveBeenCalledWith("i0", false);
});
