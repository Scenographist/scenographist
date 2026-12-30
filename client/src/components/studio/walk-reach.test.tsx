/** #1228: keeping a start point and checking what can be reached, inside the walk. */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Scene, SceneObject } from "@shared/scene";
import { playerAt } from "@shared/lens/games/play";
import { PLAY_START_KEY } from "@shared/lens/games/play-start";
import { queryClient } from "@/lib/queryClient";
import { SceneWalk } from "./scene-walk";
import { WalkReach } from "./walk-reach";
import { viewportBridge } from "./viewport-bridge";

const box = (id: string, extra: Partial<SceneObject> = {}): SceneObject => ({
  id, parentId: null, name: id, group: "props", role: "", kind: "box", params: {}, position: { x: 0, y: 0.5, z: 0 }, size: { width: 1, height: 1, depth: 1 },
  rotation: { x: 0, y: 0, z: 0 }, status: "draft", provenance: "exact", asset: null, material: null, notes: null, visible: true, locked: false, ...extra });
const base: Scene = { id: "reach-scene", projectId: "p", title: "Synthetic", discipline: "stage", revision: 1, bounds: { width: 10, depth: 10, height: 6 }, settings: {},
  objects: [box("Plinth"), box("Banner", { position: { x: 0, y: 5.5, z: 0 } })] };
beforeEach(() => {
  queryClient.clear();
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ viewpoints: [], cameras: [] }))));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const button = (name: string) => screen.getByRole("button", { name });
const at = () => viewportBridge.get().view!.position;

it("keeps where somebody stands as the start, and the next walk begins there", () => {
  const onEdit = vi.fn(), announce = vi.fn(), props = { mobile: false, announce, onStop: vi.fn(), onEdit };
  const { rerender, unmount } = render(<SceneWalk scene={base} {...props} />);
  expect(screen.getByTestId("walk-reach").textContent).toContain("No start point is set");
  expect(screen.queryByRole("button", { name: "Remove start point" })).toBeNull();
  expect(at()).toEqual({ x: 0, y: 1.6, z: 4 });
  fireEvent.click(button("Start walks here"));
  expect(onEdit).toHaveBeenLastCalledWith([{ type: "set scene setting", key: PLAY_START_KEY, value: { version: 1, x: 0, y: 0, z: 4, yaw: 0 } }]);
  const kept = { ...base, revision: 2, settings: { [PLAY_START_KEY]: { version: 1, x: 3, y: 0, z: -3, yaw: 90 } } };
  rerender(<SceneWalk scene={kept} {...props} />);
  expect(at()).toEqual({ x: 0, y: 1.6, z: 4 }); // Nobody is moved while walking.
  unmount();
  render(<SceneWalk scene={kept} {...props} />);
  expect(at()).toEqual({ x: 3, y: 1.6, z: -3 });
  fireEvent.click(button("Remove start point"));
  expect(onEdit).toHaveBeenLastCalledWith([{ type: "set scene setting", key: PLAY_START_KEY, value: null }]);
});

it("names what cannot be reached, and says when the scene has changed since", async () => {
  const announce = vi.fn(), props = { mobile: false, announce, onStop: vi.fn(), onEdit: vi.fn() };
  const { rerender } = render(<SceneWalk scene={base} {...props} />);
  fireEvent.click(button("Check what can be reached"));
  await waitFor(() => expect(screen.getByTestId("reach-report").textContent).toContain("No way found to 1 of 2 objects."));
  expect(screen.getByRole("list", { name: "Not reached" }).textContent).toBe("Banner: no way found");
  expect(announce).toHaveBeenLastCalledWith("No way found to 1 of 2 objects.");
  rerender(<SceneWalk scene={{ ...base, objects: [base.objects[0]] }} {...props} />);
  expect(screen.getByTestId("reach-report").textContent).toContain("The scene has changed since");
  fireEvent.click(button("Check what can be reached"));
  await waitFor(() => expect(screen.getByTestId("reach-report").textContent).toContain("The object can be reached."));
});

it("says what the check cannot tell", async () => {
  render(<SceneWalk scene={base} mobile={false} announce={vi.fn()} onStop={vi.fn()} />);
  fireEvent.click(button("Check what can be reached"));
  await waitFor(() => expect(screen.getByTestId("reach-report").textContent).toContain("A narrow gap can be missed"));
  expect(screen.getByTestId("reach-report").textContent).toContain("standing on a deck over it counts");
});

it("keeps no start point in mid-air", () => {
  const onEdit = vi.fn(), announce = vi.fn(), you = { ...playerAt({ x: 1, y: 0.4, z: 2, yaw: 0 }), inAir: true };
  const { rerender } = render(<WalkReach scene={base} mobile={false} disabled={false} onEdit={onEdit} announce={announce} at={() => you} />);
  fireEvent.click(button("Start walks here"));
  expect(onEdit).not.toHaveBeenCalled();
  expect(announce).toHaveBeenLastCalledWith("Land first, then keep the start point.");
  rerender(<WalkReach scene={base} mobile={false} disabled={false} onEdit={onEdit} announce={announce} at={() => ({ ...you, y: 0, inAir: false })} />);
  fireEvent.click(button("Start walks here"));
  expect(onEdit).toHaveBeenCalledTimes(1);
});

it("changes nothing while an edit is being saved, or for somebody who cannot edit", () => {
  const onEdit = vi.fn(), props = { mobile: false, announce: vi.fn(), onStop: vi.fn() };
  const { unmount } = render(<SceneWalk scene={base} {...props} onEdit={onEdit} disabled />);
  fireEvent.click(button("Start walks here"));
  expect(onEdit).not.toHaveBeenCalled();
  unmount();
  render(<SceneWalk scene={base} {...props} />);
  expect(screen.queryByRole("button", { name: "Start walks here" })).toBeNull();
  expect(button("Check what can be reached")).toBeTruthy();
});
