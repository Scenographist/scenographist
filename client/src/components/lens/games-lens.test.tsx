import "@shared/registrations";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { viewportBridge } from "@/components/studio/viewport-bridge";
import { base, mount, obj, planAt, stubSvgGeometry } from "./lens-test-utils";

beforeAll(() => {
  stubSvgGeometry();
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ sceneId: "s", title: "t", summary: {}, jobs: [] })));
});
afterEach(cleanup);

const legend = () => screen.getByTestId("overlay-legend").textContent;
it("games: each overlay shows a legend in its colours, and None shows none", () => {
  const crate = obj({ id: "c", kind: "box", name: "Crate", provenance: "visual only", asset: "users/u/models/c.glb" });
  mount(base("game", [crate]), "Blockout");
  expect(screen.queryByTestId("overlay-legend")).toBeNull();
  fireEvent.click(screen.getByRole("radio", { name: "Collision" }));
  expect(legend()).toContain("Collider from exact geometry");
  expect(legend()).toContain("Collider from a generated object's box · visual only");
  const swatches = Array.from(screen.getByTestId("overlay-legend").querySelectorAll("span")).map((s) => (s as HTMLElement).style.background);
  expect(swatches).toEqual(["rgb(148, 163, 184)", "rgb(167, 139, 250)"]);
  fireEvent.click(screen.getByRole("radio", { name: "Cover height" }));
  expect(legend()).toBe("Low cover (half capsule height)High cover (capsule height)");
  fireEvent.click(screen.getByRole("radio", { name: "Walkable" }));
  expect(legend()).toContain("Walkable surface");
  fireEvent.click(screen.getByRole("radio", { name: "None" }));
  expect(screen.queryByTestId("overlay-legend")).toBeNull();
});

it("games: the Areas summary reports walkable area and steep surfaces", () => {
  const deck = obj({ id: "deck", kind: "platform", name: "Deck", size: { width: 4, depth: 5, height: 0.4 }, position: { x: 0, y: 0.2, z: 0 } });
  const ramp = obj({ id: "ramp", kind: "ramp", name: "Steep ramp", size: { width: 1, depth: 1, height: 2 }, position: { x: 5, y: 1, z: 0 } });
  mount(base("game", [deck, ramp]), "Blockout");
  expect(screen.getByTestId("walkable-area").textContent).toBe("Walkable 20.00 m² across 1 surface");
  expect(screen.getByRole("list", { name: "Surfaces failing the metrics" }).textContent).toContain("Steep ramp · steeper than");
});

it("games: an observer behind a full-height wall cannot see the far side", () => {
  const wall = obj({ id: "w", kind: "box", name: "Wall", role: "wall", size: { width: 0.4, depth: 16, height: 4 }, position: { x: 0, y: 2, z: 0 } });
  const crate = obj({ id: "c", kind: "box", name: "Crate", size: { width: 1, depth: 1, height: 2 }, position: { x: -6, y: 1, z: 0 } });
  mount(base("game", [wall, crate]), "Blockout");
  fireEvent.click(screen.getByRole("radio", { name: "Line of sight" }));
  fireEvent.click(screen.getByRole("button", { name: "Observer" }));
  const at = planAt("Line of sight plan");
  fireEvent.click(at(-8, 0).el, at(-8, 0).init);
  const summary = screen.getByTestId("observer-summary").textContent!;
  const [, visible, total] = /(\d+) of (\d+) reachable cells visible from the observer/.exec(summary)!.map(Number);
  expect(visible).toBeLessThan(total);
  const cells = Array.from(document.querySelectorAll("rect[data-visible]"));
  const farSide = cells.filter((r) => Number(r.getAttribute("x")) > 0.5);
  expect(farSide.length).toBeGreaterThan(0);
  expect(farSide.every((r) => r.getAttribute("data-visible") === "false")).toBe(true);
  expect(summary).toContain("Wall · high cover · hides");
  expect(summary).toContain("Crate · high cover · hides");
  // The two-point check still reads Clear / Blocked by.
  fireEvent.click(screen.getByRole("button", { name: "Two points" }));
  fireEvent.click(at(-4, 0).el, at(-4, 0).init);
  fireEvent.click(at(4, 0).el, at(4, 0).init);
  expect(screen.getByTestId("los-result").textContent).toMatch(/^Blocked by Wall/);
});

function startWalking() {
  fireEvent.click(screen.getByText("Walk"));
}
it("games: walk mode starts with the empty-route guidance; minimap clicks make a route and Clear resets it", () => {
  const block = obj({ id: "b", kind: "box", name: "Tall crate", size: { width: 1, depth: 4, height: 1.5 }, position: { x: 0, y: 0.75, z: 0 } });
  mount(base("game", [block]), "Blockout");
  startWalking();
  expect(screen.getByTestId("route-empty").textContent).toMatch(/^No route yet\. Walk with W A S D and press R/);
  const at = planAt("Minimap");
  fireEvent.click(at(-3, 4).el, at(-3, 4).init);
  fireEvent.click(at(3, 4).el, at(3, 4).init);
  expect(screen.getByTestId("route-summary").textContent).toBe("Route 6.0 m · 1.0 s at run speed (6 m/s) · 2.0 s walking (3 m/s)");
  fireEvent.click(at(-3, -1).el, at(-3, -1).init);
  const segments = screen.getByRole("list", { name: "Route segments" }).querySelectorAll("li");
  expect(segments).toHaveLength(2);
  expect(segments[0].textContent).not.toContain("blocked");
  expect(segments[1].textContent).toContain("blocked: Tall crate rises 1.50 m, above the 0.45 m step");
  fireEvent.click(screen.getByText("Clear route"));
  expect(screen.getByTestId("route-empty")).toBeTruthy();
});

it("games: R and the button drop waypoints at the player while walking", () => {
  mount(base("game"), "Blockout");
  startWalking();
  act(() => {
    fireEvent.keyDown(window, { key: "r" });
  });
  fireEvent.click(screen.getByText("Waypoint at player"));
  expect(screen.getByText(/^Route · 2 waypoints/)).toBeTruthy();
  expect(screen.getByTestId("route-summary").textContent).toMatch(/^Route 0\.0 m/);
  fireEvent.click(screen.getByText("Stop walking"));
});

it("games: F selects what is ahead, and a jump comes back down", async () => {
  const desk = obj({ id: "desk", kind: "box", name: "Desk", size: { width: 2, depth: 1, height: 2 }, position: { x: 0, y: 1, z: base("game").bounds.depth / 2 - 3 } });
  mount(base("game", [desk]), "Blockout");
  startWalking();
  const y = viewportBridge.get().view!.position.y;
  fireEvent.keyDown(window, { key: "f" });
  expect(screen.getByText(/^Ahead: Desk, 1\.5 m away\. It is selected\.$/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Jump" }));
  await waitFor(() => expect(viewportBridge.get().view!.position.y).toBeGreaterThan(y + 0.3));
  await waitFor(() => expect(viewportBridge.get().view!.position.y).toBeCloseTo(y, 6));
  fireEvent.click(screen.getByText("Stop walking"));
  expect(viewportBridge.get().view).toBeNull();
});
