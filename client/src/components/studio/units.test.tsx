import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import { Inspector } from "./inspector";
import { formatLength, getDisplayUnits, setDisplayUnits } from "@/lib/units";

const object = {
  id: "box", parentId: null, name: "Platform", group: "set", role: "platform", kind: "box", params: {},
  position: { x: 0, y: 0.5, z: 0 }, size: { width: 1, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 },
  status: "blockout", provenance: "exact", asset: null, material: null, notes: null, visible: true, locked: false,
} as Scene["objects"][number];
const scene = { id: "s", projectId: "p", title: "Hall", discipline: "architecture", revision: 0, settings: {}, bounds: { width: 10, depth: 8, height: 4 }, objects: [object] } as Scene;

afterEach(() => {
  cleanup();
  setDisplayUnits("metric");
  vi.unstubAllGlobals();
});

it("formats lengths in the open scene's units unless units are given", () => {
  expect(getDisplayUnits()).toBe("metric");
  expect(formatLength(1)).toBe("1.0 m");
  setDisplayUnits("imperial");
  expect(formatLength(1)).toBe(`3' 3 3/8"`);
  expect(formatLength(1, "metric")).toBe("1.0 m");
});

it("re-renders Inspector readouts in feet and inches when the scene switches to imperial", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("[]")));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Inspector scene={scene} object={object} onEdit={() => {}} disabled={false} />
    </QueryClientProvider>,
  );
  expect(screen.getAllByText("1.0 m").length).toBeGreaterThan(0);
  act(() => setDisplayUnits("imperial"));
  expect(screen.getAllByText(`3' 3 3/8"`).length).toBeGreaterThan(0);
  expect(screen.queryByText("1.0 m")).toBeNull();
});
