import {useWholeSceneParameters} from "./whole-scene-parameters";
import {
  act,
  cleanup,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import { useScene, applyBroadcast } from "@/hooks/use-scene";
import { modePanels, registerModePanel } from "./mode-panels";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { CostLine } from "@/components/ui/cost-line";
import {
  registerShortcut,
  useShortcuts,
  handleShortcut,
} from "@/lib/shortcuts";
import { formatLength } from "@/lib/units";
const scene: Scene = {
  id: "scene",
  projectId: "project",
  title: "Orbital Opera",
  discipline: "stage",
  revision: 0,
  settings: {},
  bounds: { width: 24, depth: 18, height: 12 },
  objects: [
    {
      id: "box",
      parentId: null,
      name: "Platform",
      group: "set",
      role: "platform",
      kind: "box",
      params: {},
      position: { x: 0, y: 0.5, z: 0 },
      size: { width: 1, height: 1, depth: 1 },
      rotation: { x: 0, y: 0, z: 0 },
      status: "blockout",
      provenance: "exact",
      asset: null,
      material: null,
      notes: null,
      visible: true,
      locked: false,
    },
  ],
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("rolls an optimistic transform back and exposes the server's violation", async () => {
  class Socket {
    close() {}
    onopen: unknown;
    onmessage: unknown;
    onclose: unknown;
    onerror: unknown;
  }
  vi.stubGlobal("WebSocket", Socket);
  let rejectPost: (value: Response) => void = () => {};
  vi.stubGlobal(
    "fetch",
    vi.fn((_url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? new Promise<Response>((resolve) => {
            rejectPost = resolve;
          })
        : Promise.resolve(Response.json(scene)),
    ),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["/api/scenes", "scene"], scene);
  const { result } = renderHook(() => useScene("scene"), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  let task: Promise<void>;
  act(() => {
    task = result.current.edit([
      { type: "move", id: "box", position: { x: 999, y: 0.5, z: 0 } },
    ]);
  });
  await waitFor(() =>
    expect(result.current.data?.objects[0].position.x).toBe(999),
  );
  await act(async () => {
    rejectPost(
      Response.json(
        {
          error: "Object lies outside the footprint",
          details: [{ code: "out-of-bounds" }],
        },
        { status: 422 },
      ),
    );
    await task;
  });
  expect(result.current.data?.objects[0].position.x).toBe(0);
  expect(result.current.entries[0].failed).toBe(true);
  expect(result.current.entries[0].message).toContain("outside the footprint");
});
it("keeps the last refused edit for the viewport until the next accepted edit or Dismiss", async () => {
  class Socket {
    close() {}
    onopen: unknown;
    onmessage: unknown;
    onclose: unknown;
    onerror: unknown;
  }
  vi.stubGlobal("WebSocket", Socket);
  let refuse = true;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) =>
      init?.method === "POST"
        ? refuse
          ? Response.json({ error: "Object lies outside the footprint" }, { status: 422 })
          : Response.json({ ...scene, revision: 1 })
        : Response.json(scene),
    ),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["/api/scenes", "scene"], scene);
  const { result } = renderHook(() => useScene("scene"), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  const move = { type: "move" as const, id: "box", position: { x: 999, y: 0.5, z: 0 } };
  await act(() => result.current.edit([move]));
  expect(result.current.refused).toMatchObject({
    ops: [move],
    message: "Object lies outside the footprint",
  });
  act(() => result.current.dismissRefused());
  expect(result.current.refused).toBeNull();
  await act(() => result.current.edit([move]));
  expect(result.current.refused).not.toBeNull();
  refuse = false;
  await act(() => result.current.edit([{ ...move, position: { x: 1, y: 0.5, z: 0 } }]));
  expect(result.current.refused).toBeNull();
});
it("selects registered panels by both mode and scene discipline", () => {
  const dispose = registerModePanel({
    id: "stage-light",
    mode: "Light",
    disciplines: ["stage"],
    component: () => <p>Stage light panel</p>,
  });
  try {
    const Panel = modePanels("Light", "stage")[0].component;
    render(<Panel scene={scene} selected={[]} onSelect={() => {}} onEdit={() => {}} disabled={false} />);
    expect(screen.getByText("Stage light panel")).toBeTruthy();
    expect(modePanels("Light", "game")).toHaveLength(0);
    expect(modePanels("Dress", "stage")).toHaveLength(0);
  } finally {
    dispose();
  }
});
it("shows provenance, unavailable pricing and one-decimal metres", () => {
  render(
    <>
      <ProvenanceTag value="exact" />
      <ProvenanceTag value="visual only" />
      <CostLine />
      <CostLine state="estimating" />
      <CostLine state="known" amount={2} unit="credits" />
    </>,
  );
  expect(screen.getByText("exact")).toBeTruthy();
  expect(screen.getByText("visual only")).toBeTruthy();
  expect(screen.getByText(/no price configured/)).toBeTruthy();
  expect(screen.getByText(/calculating/)).toBeTruthy();
  expect(screen.getByText(/2 credits/)).toBeTruthy();
  expect(formatLength(24)).toBe("24.0 m");
});
it("shares registered shortcuts, rejects duplicates and ignores typing", () => {
  const action = vi.fn();
  const dispose = registerShortcut({
    id: "test",
    label: "Test command",
    key: "w",
    run: action,
  });
  try {
    const List = () => (
      <div>
        {useShortcuts().map((c) => (
          <span key={c.id}>
            {c.label}: {c.key}
          </span>
        ))}
      </div>
    );
    render(<List />);
    expect(screen.getByText("Test command: w")).toBeTruthy();
    expect(() =>
      registerShortcut({
        id: "duplicate",
        label: "Duplicate",
        key: "w",
        run: () => {},
      }),
    ).toThrow("Duplicate shortcut");
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.addEventListener("keydown", handleShortcut);
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "w" }));
    expect(action).not.toHaveBeenCalled();
    handleShortcut(new KeyboardEvent("keydown", { key: "w" }));
    expect(action).toHaveBeenCalledTimes(1);
    input.remove();
  } finally {
    dispose();
  }
});
it("detects revision gaps and preserves server provenance on live updates", () => {
  expect(
    applyBroadcast(scene, {
      revision: 2,
      ops: [],
      userId: "u",
      source: "http",
      time: "",
      provenance: {},
    }),
  ).toBeNull();
  const next = applyBroadcast(scene, {
    revision: 1,
    ops: [{ type: "set material", id: "box", material: "steel" }],
    userId: "u",
    source: "http",
    time: "",
    provenance: { box: "visual only" },
  });
  expect(next?.objects[0].material).toBe("steel");
  expect(next?.objects[0].provenance).toBe("visual only");
});

it("keeps relocated Advanced controls wired to the brief", () => {
  const {result}=renderHook(()=>useWholeSceneParameters("A steel opera stage"));
  act(()=>result.current.handleCameraChange("isometric"));
  expect(result.current.message).toContain("[camera:isometric]");
  expect(result.current.message).toContain("A steel opera stage");
});
