import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene, SceneObject } from "@shared/scene";
import { EXPERIENCE_KEY, newExperience } from "@shared/lens/experience/saved";
import type { Take } from "@shared/takes";
import { GuidedPath } from "./guided-path";
import type { PathStep } from "./guided-path-model";
import { viewportBridge } from "./viewport-bridge";

const bounds = { width: 20, height: 6, depth: 12 };
const box = (width: number) => ({ id: "bench", name: "Bench", kind: "box", parentId: null, params: {}, position: { x: 0, y: 1, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, size: { width, height: 1, depth: 1 }, visible: true, asset: null, provenance: "exact" }) as unknown as SceneObject;
const plan = { ...newExperience({ bounds }, "exhibition-event"), routes: [{ id: "r", name: "Route", points: [{ x: -8, z: 3 }, { x: -4, z: 3 }], targetWidthM: 1, assumedSpeedMps: null, waypointIds: ["a", "b"], segmentIds: ["s"], zoneIds: [], stopIds: [] }] };
const scene = (width: number, current: string | null = "t2", route = true) => ({ id: "s", title: "S", discipline: "stage", revision: 5, bounds, objects: [box(width)],
  settings: { ...(route ? { [EXPERIENCE_KEY]: plan } : {}), ...(current ? { takes: { currentTakeId: current, approvedTakeId: null, camera: { position: [1, 1, 1], target: [0, 0, 0] } } } : {}) } }) as unknown as Scene;
const take = (number: number, snapshot: Scene, over: Partial<Take> = {}) => ({ id: `t${number}`, sceneId: "s", number, name: `T${number}`, parentTakeId: null, approved: false, snapshot, ...over }) as Take;

function show(live: Scene, takes: Take[], over: { covered?: boolean; saving?: boolean } = {}) {
  const asked: string[] = [];
  const queryFn = async ({ queryKey: [key] }: { queryKey: readonly unknown[] }) => {
    asked.push(String(key));
    return key === "/api/scenes/s/takes" ? { takes: takes.map(({ snapshot: _s, ...t }) => t) } : takes.find((t) => key === `/api/takes/${t.id}`);
  };
  const client = new QueryClient({ defaultOptions: { queries: { queryFn, retry: false } } });
  const nav = document.body.appendChild(document.createElement("div")), done: PathStep[] = [];
  function Host({ covered = false, saving = false }) {
    const [step, setStep] = useState<PathStep | null>(null);
    return <GuidedPath scene={live} mobile={false} step={step} onStep={setStep} done={[]} onDone={(s) => done.push(s)} covered={covered} navSlot={nav} onVisitSlot={() => {}} hasVisit={false} saving={saving}
      onOpenObject={() => {}} onExport={() => {}} onTakes={() => {}} announce={() => {}} />;
  }
  const view = render(<QueryClientProvider client={client}><Host {...over} /></QueryClientProvider>);
  return { asked, done, cover: () => view.rerender(<QueryClientProvider client={client}><Host covered /></QueryClientProvider>) };
}
afterEach(() => { cleanup(); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

it("draws A and B in the scene only while Compare is open and in view", async () => {
  const { cover } = show(scene(2.5), [take(2, scene(2), { approved: true })]);
  fireEvent.click(await screen.findByRole("button", { name: /Compare/ }));
  expect(screen.getByRole("table", { name: "A and B" }).textContent).toContain("Not approved · stays on Take 2");
  expect(viewportBridge.get().overlays.has("guided-path")).toBe(true);
  cover();
  expect(viewportBridge.get().overlays.has("guided-path")).toBe(false);
});

it("asks for no takes when the scene names none, since asking would make one", async () => {
  const { asked } = show(scene(2.5, null), [take(2, scene(2))]);
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  expect(asked).toEqual([]);
  expect(screen.queryByRole("navigation", { name: "Guided path" })).toBeNull();
});

it("has no path when the earlier take had no visitor route", async () => {
  const { asked } = show(scene(2.5), [take(2, scene(2, "t2", false))]);
  await waitFor(() => expect(asked).toContain("/api/takes/t2"));
  await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  expect(screen.queryByRole("navigation", { name: "Guided path" })).toBeNull();
});

it("keeps no version while an edit is saving, and says why; a refused take stays on the step", async () => {
  show(scene(2.5), [take(2, scene(2))], { saving: true });
  fireEvent.click(await screen.findByRole("button", { name: /Compare/ }));
  expect((screen.getByRole("button", { name: "Keep B, go to the visit" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("Saving your last edit first.")).toBeTruthy();
  cleanup(); document.body.innerHTML = "";
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "The scene is too large for a take" }), { status: 422 })));
  const { done } = show(scene(2.5), [take(2, scene(2))]);
  fireEvent.click(await screen.findByRole("button", { name: /Compare/ }));
  fireEvent.click(screen.getByRole("button", { name: "Keep B, go to the visit" }));
  expect((await screen.findByRole("alert")).textContent).toContain("The scene is too large for a take");
  expect(screen.getByRole("heading", { name: "Compare A and B" })).toBeTruthy();
  expect(done).toEqual([]);
});
