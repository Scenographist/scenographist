import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene, SceneObject } from "@shared/scene";
import { handleShortcut, shortcutKey } from "@/lib/shortcuts";
import { FieldDrafts } from "./field-drafts";
import { MAX_PLAN_ZOOM, MIN_PLAN_ZOOM, PlanZoomControls, fitZoom, planViews, zoomStep } from "./plan-zoom";
import { describeEdits, GuidedReturnNotice } from "./return-notice";

const object = (id: string, extra: Partial<SceneObject> = {}): SceneObject => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "box", params: {},
  position: { x: 3, y: 0.55, z: 0 }, size: { width: 1.2, height: 1.1, depth: 0.6 },
  rotation: { x: 0, y: 0, z: 0 }, status: "blockout", provenance: "exact",
  asset: null, material: null, notes: null, visible: true, locked: false, ...extra,
});
const scene: Scene = {
  id: "scene", projectId: "project", title: "Harbour light exhibition", discipline: "stage", revision: 2,
  settings: {}, bounds: { width: 24, depth: 18, height: 12 }, objects: [object("Vitrine 4"), object("Hidden", { visible: false }), object("Bench")],
};
afterEach(() => { cleanup(); planViews.clear(); });

it("steps the Plan zoom through round values, from any pinched value, and stops at the ends", () => {
  expect([zoomStep(1, 1), zoomStep(1, -1), zoomStep(1.4, 1), zoomStep(1.4, -1)]).toEqual([1.25, 0.75, 1.5, 1.25]);
  expect([zoomStep(MAX_PLAN_ZOOM, 1), zoomStep(MIN_PLAN_ZOOM, -1)]).toEqual([MAX_PLAN_ZOOM, MIN_PLAN_ZOOM]);
  // Fit is bound by whichever side is tighter, with a margin, and never leaves the range.
  expect(fitZoom({ width: 20, depth: 10 }, { width: 44, height: 44 })).toBeCloseTo(2);
  expect(fitZoom({ width: 10, depth: 20 }, { width: 44, height: 22 })).toBeCloseTo(1);
  expect(fitZoom({ width: 10, depth: 10 }, { width: 0, height: 0 })).toBe(1);
  expect(fitZoom({ width: 1e6, depth: 1 }, { width: 10, height: 10 })).toBe(MIN_PLAN_ZOOM);
});

it("reads each scene's own zoom, and has a key for every button, also with the buttons hidden", () => {
  planViews.set("scene", { zoom: 1.4, x: 0, z: 0 });
  planViews.set("other", { zoom: 3, x: 0, z: 0 });
  const onStep = vi.fn(), onFit = vi.fn();
  const view = render(<PlanZoomControls sceneId="scene" onStep={onStep} onFit={onFit} />);
  expect(screen.getByTestId("plan-zoom-readout").textContent).toBe("140%");
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  fireEvent.click(screen.getByRole("button", { name: "Zoom out" }));
  fireEvent.click(screen.getByRole("button", { name: "Fit" }));
  expect(onStep.mock.calls).toEqual([[1], [-1]]);
  view.rerender(<PlanZoomControls sceneId="scene" onStep={onStep} onFit={onFit} hidden />);
  expect(screen.queryByRole("button")).toBeNull();
  // + is Shift and = on some layouts and its own key on others.
  expect(shortcutKey(new KeyboardEvent("keydown", { key: "+", shiftKey: true }))).toBe("+");
  for (const key of ["+", "_", "0"]) handleShortcut(new KeyboardEvent("keydown", { key, shiftKey: key !== "0" }));
  expect(onStep.mock.calls).toEqual([[1], [-1], [1], [-1]]);
  expect(onFit).toHaveBeenCalledTimes(2);
});

it("shows Field's drafts with the selection first, says they are not posted, and opens only what Field can open", () => {
  const onOpenNote = vi.fn(), onOpenMeasurement = vi.fn();
  const notes = { Hidden: "Check behind", gone: "Old text", "Vitrine 4": "Move west\nMeasured 1.9 m" };
  const props = { scene, notes, measurement: { kind: "points" as const, metres: 1.85, a: { x: 0, y: 0, z: 0 }, b: { x: 1.85, y: 0, z: 0 } }, onOpenNote, onOpenMeasurement };
  const { rerender } = render(<FieldDrafts {...props} first={["Vitrine 4"]} />);
  expect(screen.getAllByRole("article").map((a) => a.getAttribute("aria-label"))).toEqual([
    "Draft note on Vitrine 4", "Draft note on Hidden", "Draft note on an object no longer in the scene"]);
  expect(screen.getAllByText(/^Draft · not posted · kept in this browser/)).toHaveLength(3);
  expect(screen.getByText(/show the object to open it/)).toBeTruthy();
  expect(screen.getAllByRole("button")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Open in Field, draft note on Vitrine 4" }));
  fireEvent.click(screen.getByRole("button", { name: "Open in Field, the measurement" }));
  expect(onOpenNote).toHaveBeenCalledWith("Vitrine 4");
  expect(onOpenMeasurement).toHaveBeenCalledOnce();
  rerender(<FieldDrafts {...props} measurement={null} only="Bench" />);
  expect(screen.queryByTestId("field-drafts")).toBeNull();
});

it("names what Advanced changed: the selection's values, the rest as a count", () => {
  const before = scene.objects;
  const longer = before.map((o) => o.id === "Vitrine 4" ? object("Vitrine 4", { size: { width: 3.2, height: 1.1, depth: 0.6 } }) : o);
  expect(describeEdits(before, before, ["Vitrine 4"])).toEqual([]);
  expect(describeEdits(before, longer, ["Vitrine 4"])).toEqual(["Width 1.20 m → 3.20 m"]);
  expect(describeEdits(before, longer, [])).toEqual(["1 object edited"]);
  expect(describeEdits(before, [...longer.filter((o) => o.id !== "Bench"), object("New")], ["Hidden"])).toEqual(["1 object edited", "1 object added", "1 object removed"]);
  expect(describeEdits(before, before.map((o) => ({ ...o, material: "oak" })), ["Bench"])).toEqual(["Bench edited", "2 other objects edited"]);
  render(<GuidedReturnNotice scene={scene} selected={["Bench"]} tool="select" canUndo={false} onDismiss={() => {}}
    back={{ sceneId: "scene", edits: ["Bench edited"], objects: "" }} />);
  // No undo to offer, so none is promised.
  expect(screen.getByRole("status").textContent).toBe("✓ Back in the simple Studio · Bench still selectedCamera keptChanged in the full workspace: Bench editedDismiss");
  cleanup();
  // Two edits, or somebody else's: one Undo is one edit of yours, and the note says no more.
  render(<GuidedReturnNotice scene={scene} selected={["Bench"]} tool="select" canUndo onDismiss={() => {}}
    back={{ sceneId: "scene", edits: ["Width 1.80 m → 2.40 m", "Depth 0.60 m → 0.90 m"], objects: "" }} />);
  expect(screen.getByRole("status").textContent).toContain("Changed in the full workspace: Width 1.80 m → 2.40 m, Depth 0.60 m → 0.90 m · Undo reverts your last edit");
});
