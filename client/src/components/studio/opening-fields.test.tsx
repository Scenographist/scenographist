import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { Scene, SceneObject, SceneOp } from "@shared/scene";
import { BlockoutFields } from "./inspector";

afterEach(cleanup);
const opening = (params: Record<string, unknown>): SceneObject => ({
  id: "o1", parentId: "wall", name: "Opening", group: "set", role: "", kind: "opening", params,
  position: { x: 0, y: 1.05, z: 0 }, size: { width: 0.9, depth: 0.2, height: 2.1 }, rotation: { x: 0, y: 0, z: 0 },
  status: "blockout", provenance: "exact", asset: null, material: null, notes: null, visible: true, locked: false,
});
const scene = (o: SceneObject): Scene => ({
  id: "s", projectId: "p", title: "T", discipline: "architecture", revision: 1, settings: {},
  bounds: { width: 10, depth: 10, height: 5 }, objects: [o],
});

it("sets a door type, then hinge and swing; a window clears them", () => {
  const edits: SceneOp[] = [];
  const o = opening({});
  const { rerender } = render(<BlockoutFields scene={scene(o)} object={o} onEdit={(ops) => edits.push(...ops)} disabled={false} />);
  expect(screen.queryByLabelText("Hinge")).toBeNull();
  fireEvent.change(screen.getByLabelText("Opening type"), { target: { value: "door" } });
  expect(edits.at(-1)).toEqual({ type: "set params", id: "o1", params: { type: "door" } });
  const door = opening({ type: "door", hinge: "left", swing: "in" });
  rerender(<BlockoutFields scene={scene(door)} object={door} onEdit={(ops) => edits.push(...ops)} disabled={false} />);
  fireEvent.change(screen.getByLabelText("Swing"), { target: { value: "out" } });
  expect(edits.at(-1)).toEqual({ type: "set params", id: "o1", params: { type: "door", hinge: "left", swing: "out" } });
  fireEvent.change(screen.getByLabelText("Opening type"), { target: { value: "window" } });
  expect(edits.at(-1)).toEqual({ type: "set params", id: "o1", params: { type: "window" } });
});
