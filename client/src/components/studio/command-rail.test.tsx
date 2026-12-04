import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import * as THREE from "three";
import type { Scene, SceneObject } from "@shared/scene";
import { registerShortcut } from "@/lib/shortcuts";
import { CommandRail, railExtras, type Proposal } from "./command-rail";
import type { ViewportExtras } from "./viewport";

const object = (id: string, name: string, y = 0.5): SceneObject => ({
  id,
  parentId: null,
  name,
  group: "set",
  role: "",
  kind: "platform",
  params: { deckThickness: 0.1 },
  position: { x: 0, y, z: 0 },
  size: { width: 6, depth: 6, height: 0.4 },
  rotation: { x: 0, y: 0, z: 0 },
  status: "blockout",
  provenance: "exact",
  asset: null,
  material: null,
  notes: null,
  visible: true,
  locked: false,
});
const scene: Scene = {
  id: "scene",
  projectId: "project",
  title: "Orbital Opera",
  discipline: "stage",
  revision: 3,
  settings: {},
  bounds: { width: 24, depth: 18, height: 12 },
  objects: [object("truss", "Ring truss", 9), object("a", "Stepped platform A"), object("b", "Stepped platform B")],
};
const proposal: Proposal = {
  revision: 3,
  discarded: 0,
  rows: [
    {
      kind: "operation",
      index: 0,
      call: { tool: "move", input: { id: "truss", position: { x: 0, y: 7.5, z: 0 } } },
      tool: "move",
      objectId: "truss",
      objectName: "Ring truss",
      op: { type: "move", id: "truss", position: { x: 0, y: 7.5, z: 0 } },
      changes: [{ field: "height", before: 9, after: 7.5, unit: "m" }],
      credits: 0,
      free: true,
    },
    {
      kind: "operation",
      index: 1,
      call: { tool: "regenerate", input: { id: "a", quality: "final" } },
      tool: "regenerate",
      objectId: "a",
      objectName: "Stepped platform A",
      op: null,
      changes: [{ field: "model", before: "blockout", after: "new final candidate", unit: null }],
      credits: 30,
      free: false,
    },
    {
      kind: "blocked",
      index: 2,
      call: { tool: "move", input: { id: "b", position: { x: 0, y: 2, z: 0 } } },
      tool: "move",
      objectId: "b",
      objectName: "Stepped platform B",
      reason: "Stepped platform B is locked: move refused",
      violation: { code: "object-locked" },
    },
  ],
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function setup() {
  const calls: { url: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init.body)) });
      const body = url.endsWith("/propose")
        ? proposal
        : { command: { id: "cmd_1" }, summary: "move Ring truss, height 9.0 m to 7.5 m, free", takeId: "t", takeName: "Take 2" };
      return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
    }),
  );
  const ghosts: (ViewportExtras | undefined)[] = [];
  const applied = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CommandRail scene={scene} onGhosts={(g) => ghosts.push(g)} onApplied={applied} />
    </QueryClientProvider>,
  );
  return { calls, ghosts, applied, input: screen.getByLabelText("Command") as HTMLInputElement };
}

it("proposes rows with costs, disables locked rows, ghosts checked rows and applies only those", async () => {
  const { calls, ghosts, applied, input } = setup();
  fireEvent.change(input, { target: { value: "lower the ring truss by 1.5 m" } });
  fireEvent.submit(input.closest("form")!);
  await screen.findByLabelText("Proposed operations");
  expect(screen.getByText(/height 9\.0 m → 7\.5 m/)).toBeTruthy();
  expect(screen.getByText("free")).toBeTruthy();
  expect(screen.getByText("30 credits")).toBeTruthy();
  const locked = screen.getByLabelText("move Stepped platform B") as HTMLInputElement;
  expect(locked.disabled).toBe(true);
  expect(screen.getByText("Stepped platform B is locked: move refused")).toBeTruthy();
  // No avatars or bubbles: the rail is a list, not a chat transcript.
  expect(document.querySelector("img")).toBeNull();

  // Both proposed operations are checked and have ghosts.
  const world = new THREE.Scene();
  const cleanupGhosts = ghosts.at(-1)!({ world } as never);
  expect(world.children.filter((c) => c.userData.ghost)).toHaveLength(2);
  (cleanupGhosts as () => void)();
  // Unchecking the paid row removes its ghost.
  fireEvent.click(screen.getByLabelText("regenerate Stepped platform A"));
  const second = new THREE.Scene();
  ghosts.at(-1)!({ world: second } as never);
  expect(second.children.map((c) => c.userData.ghost)).toEqual(["truss"]);

  fireEvent.click(screen.getByText("Apply selected"));
  await waitFor(() => expect(applied).toHaveBeenCalled());
  expect(calls.at(-1)!.body).toEqual({
    instruction: "lower the ring truss by 1.5 m",
    calls: [proposal.rows[0].kind === "operation" ? proposal.rows[0].call : null],
  });
  // Applying or discarding clears the ghosts.
  expect(ghosts.at(-1)).toBeUndefined();
});

it("Discard removes the card and the ghosts without a request", async () => {
  const { calls, ghosts, input } = setup();
  fireEvent.change(input, { target: { value: "lower the truss" } });
  fireEvent.submit(input.closest("form")!);
  await screen.findByLabelText("Proposed operations");
  fireEvent.click(screen.getByText("Discard"));
  expect(screen.queryByLabelText("Proposed operations")).toBeNull();
  expect(ghosts.at(-1)).toBeUndefined();
  expect(calls).toHaveLength(1);
});

it("@ lists scene objects and sends the chosen id; / lists palette actions", async () => {
  const run = vi.fn();
  const off = registerShortcut({ id: "rail-test-action", label: "Open Takes test", key: "", run });
  const { calls, input } = setup();
  fireEvent.change(input, { target: { value: "raise @stepped" } });
  const options = screen.getAllByRole("option").map((o) => o.textContent);
  expect(options).toEqual(["Stepped platform A platform", "Stepped platform B platform"]);
  fireEvent.click(screen.getAllByRole("option")[1]);
  expect(input.value).toBe("raise @Stepped platform B ");
  fireEvent.submit(input.closest("form")!);
  await waitFor(() => expect(calls).toHaveLength(1));
  expect(calls[0].body).toEqual({ instruction: "raise @Stepped platform B", mentions: ["b"] });

  fireEvent.change(input, { target: { value: "/takes test" } });
  const action = screen.getByRole("option", { name: /Open Takes test/ });
  act(() => fireEvent.click(action));
  expect(run).toHaveBeenCalled();
  off();
});

it("draws no ghost when nothing is checked", () => {
  expect(railExtras(scene, [])).toBeUndefined();
});
