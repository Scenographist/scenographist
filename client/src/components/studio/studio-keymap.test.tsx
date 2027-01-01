// The shared shortcut registry refuses a key that another registered command
// already holds, so Studio panels that can be on screen together must not share
// keys. This mounts the Film Shoot panel and a loaded World's display together,
// with a focused take's keys from the Takes panel already registered, and checks
// every key reaches its own command.
import "@shared/registrations";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { getQueryFn } from "@/lib/queryClient";
import { handleShortcut, registerShortcut, useShortcuts } from "@/lib/shortcuts";
import { newWorldObject, type WorldParams } from "@shared/world";
import type { SceneObject, SceneOp } from "@shared/scene";
import { base, mount, obj, stubSvgGeometry } from "@/components/lens/lens-test-utils";
import { Guided, guidedTools } from "./guided-studio.fixture";
import { WorldInspector } from "./world-inspector";

vi.mock("./viewport", async (original) => ({ ...await original<typeof import("./viewport")>(), Viewport: () => null }));

beforeAll(() => {
  stubSvgGeometry();
  window.addEventListener("keydown", handleShortcut);
});
afterAll(() => window.removeEventListener("keydown", handleShortcut));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const camera = obj({
  id: "cam",
  kind: "camera",
  name: "Camera A",
  group: "cameras",
  position: { x: 0, y: 1.6, z: 4 },
  size: { width: 0.2, depth: 0.32, height: 0.18 },
  params: { sensorFormat: "S35", sensorWidth: 24.89, sensorHeight: 18.66, focalLength: 35, focusDistance: 3, aperture: 2.8, aspect: "2.39:1" },
});
const world: SceneObject = {
  ...newWorldObject("w1", { width: 20, depth: 16, height: 10 }, "Backlot", {
    state: "succeeded",
    splatKey: "users/u/w.spz",
    colliderKey: "users/u/c.glb",
    exposure: 0,
  } as Partial<WorldParams>),
  provenance: "visual only",
};
const press = (key: string, shiftKey = false) => fireEvent.keyDown(document.body, { key, shiftKey });

it("Film Shoot, a selected World and a focused take register together and keep their own keys", () => {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({})));
  // The keys a focused take registers in the Takes panel's tree view
  // (client/src/components/takes/takes-panel.tsx).
  const takes: Record<string, number> = {};
  const takeKeys: [string, string][] = [
    ["takes-save", "shift+t"],
    ["takes-branch", "b"],
    ["takes-approve", "a"],
    ["takes-rename", "f2"],
    ["takes-link", "l"],
    ["takes-previous", "arrowup"],
    ["takes-next", "arrowdown"],
  ];
  const off = takeKeys.map(([id, key]) =>
    registerShortcut({ id, label: id, key, run: () => void (takes[id] = (takes[id] ?? 0) + 1) }),
  );
  let commands: { id: string; key: string }[] = [];
  function Probe() {
    commands = useShortcuts();
    return null;
  }
  render(<Probe />);
  try {
    const scene = base("film", [camera, world]);
    // Mounting either panel would throw "Duplicate shortcut" on a shared key.
    const film = mount(scene, "Shoot", ["cam"]);
    const worldEdits: SceneOp[][] = [];
    const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <WorldInspector scene={scene} object={world} onEdit={(o) => worldEdits.push(o)} disabled={false} />
      </QueryClientProvider>,
    );
    const keys = commands.map((c) => c.key).filter(Boolean);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of ["[", "]", "shift+a", ",", ".", "shift+l", "a", "l"]) expect(keys).toContain(key);

    const worldParams = () => (worldEdits.at(-1)![0] as Extract<SceneOp, { type: "set params" }>).params as WorldParams;
    press("]");
    expect(film.edits.at(-1)![0]).toMatchObject({ id: "cam", params: { focalLength: 50 } });
    press("A", true);
    expect(film.edits.at(-1)![0]).toMatchObject({ id: "cam", params: { aspect: "1.85:1" } });
    press(".");
    expect(worldParams().exposure).toBe(0.5);
    press("L", true);
    expect(worldParams().showCollider).toBe(true);
    const edits = film.edits.length + worldEdits.length;
    press("a");
    press("l");
    expect(takes).toEqual({ "takes-approve": 1, "takes-link": 1 });
    expect(film.edits.length + worldEdits.length).toBe(edits);
  } finally {
    off.forEach((fn) => fn());
  }
});

it("the simple Studio's Duplicate and Show only the selection are in Commands, and take no key", () => {
  let commands: { id: string; key: string }[] = [];
  function Probe() { commands = useShortcuts(); return null; }
  render(<><Probe /><Guided scene={base("stage", [obj({ id: "bench", kind: "box", name: "Bench" })])} selected={["bench"]} tool="select" mobile={false} onSelect={() => {}} setSelected={() => {}} onEdit={() => {}} disabled={false}
    assetUrl={(key) => key} history={{ pending: false, canUndo: false, canRedo: false, undo: async () => {}, redo: async () => {} }} connection="live" view="front" onViewChange={() => {}} onCamera={() => {}}
    onWorkspace={() => {}} onNext={() => {}} tools={guidedTools()} placeKeyAvailable guidedRef={{ current: null }} /></>);
  expect(commands.filter((c) => /duplicate|alone/.test(c.id)).map((c) => c.key)).toEqual(["", ""]);
  const keys = commands.map((c) => c.key).filter(Boolean);
  expect(new Set(keys).size).toBe(keys.length);
});
