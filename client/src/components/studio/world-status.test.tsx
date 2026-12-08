import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { newWorldObject, type WorldParams } from "@shared/world";
import type { SceneObject } from "@shared/scene";
import { WorldGeneratingStatus } from "./world-status";

afterEach(cleanup);
const bounds = { width: 20, depth: 16, height: 8 };
const world = (id: string, name: string, params: Partial<WorldParams>, visible = true): SceneObject =>
  ({ ...newWorldObject(id, bounds, name, params), visible, provenance: "visual only" }) as SceneObject;

it("announces each visible generating world by name without a percentage", () => {
  render(
    <WorldGeneratingStatus
      objects={[world("a", "Rooftop", { state: "running" }), world("b", "Harbour", { state: "queued" })]}
    />,
  );
  const status = screen.getByRole("status");
  expect(status.textContent).toContain("Generating world · Rooftop");
  expect(status.textContent).toContain("Generating world · Harbour");
  expect(status.textContent).not.toMatch(/%/);
});

it("shows nothing for succeeded, failed, empty or hidden worlds", () => {
  render(
    <WorldGeneratingStatus
      objects={[
        world("a", "Done", { state: "succeeded" }),
        world("b", "Broken", { state: "failed" }),
        world("c", "Blank", { state: "empty" }),
        world("d", "Hidden", { state: "running" }, false),
      ]}
    />,
  );
  expect(screen.queryByRole("status")).toBeNull();
});
