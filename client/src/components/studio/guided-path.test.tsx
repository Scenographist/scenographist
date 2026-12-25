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

/** The path over a small server: `takes` can grow, and a Keep adds what is open. */
function show(live: Scene, takes: Take[], over: { covered?: boolean; saving?: boolean } = {}) {
  const asked: string[] = [], done: PathStep[] = [], state = { live, takes, posts: 0, gate: Promise.resolve() as Promise<void> };
  const queryFn = async ({ queryKey: [key] }: { queryKey: readonly unknown[] }) => {
    asked.push(String(key));
    return key === "/api/scenes/s/takes" ? { takes: state.takes.map(({ snapshot: _s, ...t }) => t) } : state.takes.find((t) => key === `/api/takes/${t.id}`) ?? null;
  };
  vi.stubGlobal("fetch", vi.fn(async () => {
    state.posts++;
    const kept = state.live;
    await state.gate;
    const made = take(state.takes.length + 5, kept, { parentTakeId: "t2" });
    state.takes = [...state.takes, made];
    return new Response(JSON.stringify(made), { status: 201 });
  }));
  const client = new QueryClient({ defaultOptions: { queries: { queryFn, retry: false } } });
  const nav = document.body.appendChild(document.createElement("div"));
  function Host({ covered = false, saving = false, scene }: { covered?: boolean; saving?: boolean; scene: Scene }) {
    const [step, setStep] = useState<PathStep | null>(null);
    return <><input aria-label="Length" /><GuidedPath scene={scene} mobile={false} step={step} onStep={setStep} done={[]} onDone={(s) => done.push(s)} covered={covered} navSlot={nav} onVisitSlot={() => {}} hasVisit={false} saving={saving}
      onOpenObject={() => {}} onExport={() => {}} onTakes={() => {}} announce={() => {}} /></>;
  }
  const tree = (props = over) => <QueryClientProvider client={client}><Host {...props} scene={state.live} /></QueryClientProvider>;
  const view = render(tree());
  return { asked, done, state, set: (scene: Scene, props = over) => { state.live = scene; view.rerender(tree(props)); }, cover: () => view.rerender(tree({ covered: true })) };
}
const approve = (s: Scene) => ({ ...s, settings: { ...s.settings, takes: { ...(s.settings.takes as object), approvedTakeId: "t2" } } }) as Scene;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 60)); });
afterEach(() => { cleanup(); document.body.innerHTML = ""; vi.unstubAllGlobals(); });

it("draws A and B in the scene only while Compare is open and in view", async () => {
  const { cover } = show(approve(scene(2.5)), [take(2, scene(2))]);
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
  expect(screen.getByText("Your last edit is not saved yet. This waits for it.")).toBeTruthy();
  cleanup(); document.body.innerHTML = "";
  const { done } = show(scene(2.5), [take(2, scene(2))]);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "The scene is too large for a take" }), { status: 422 })));
  fireEvent.click(await screen.findByRole("button", { name: /Compare/ }));
  fireEvent.click(screen.getByRole("button", { name: "Keep B, go to the visit" }));
  expect((await screen.findByRole("alert")).textContent).toContain("The scene is too large for a take");
  expect(screen.getByRole("heading", { name: "Compare A and B" })).toBeTruthy();
  expect(done).toEqual([]);
});

it("keeps one take for a double press", async () => {
  const { state } = show(scene(2.5), [take(2, scene(2))]);
  fireEvent.click(await screen.findByRole("button", { name: /Compare/ }));
  const keep = screen.getByRole("button", { name: "Keep B, go to the visit" });
  act(() => { keep.click(); keep.click(); });
  await screen.findByRole("heading", { name: "Visit" });
  expect(state.posts).toBe(1);
});

it("takes nobody anywhere, and ticks nothing, when the panel was closed or the scene edited during a Keep", async () => {
  for (const meanwhile of ["close", "edit"]) {
    const { state, done, set } = show(scene(2.5), [take(2, scene(2))]);
    let release = () => {};
    state.gate = new Promise((r) => { release = r; });
    fireEvent.click(await screen.findByRole("button", { name: /Compare/ }));
    fireEvent.click(screen.getByRole("button", { name: "Keep B, go to the visit" }));
    if (meanwhile === "close") fireEvent.click(screen.getByRole("button", { name: "Close" })); else set(scene(2.7));
    release();
    await settle();
    expect(state.posts).toBe(1);
    expect(done, meanwhile).toEqual([]);
    expect(screen.queryByRole("heading", { name: "Visit" })).toBeNull();
    cleanup(); document.body.innerHTML = "";
  }
});

it("finds a take made in another tab instead of comparing with an older one, without closing or taking the focus", async () => {
  const { state, set } = show(scene(2.5), [take(2, scene(2))]);
  fireEvent.click(await screen.findByRole("button", { name: /Compare/ }));
  const field = screen.getByLabelText("Length");
  field.focus();
  state.takes = [...state.takes, take(3, scene(2.5), { parentTakeId: "t2" })];
  set(scene(2.5, "t3"));
  // Until it is read, the panel stays and its action rests.
  expect((screen.getByRole("button", { name: "Keep B, go to the visit" }) as HTMLButtonElement).disabled).toBe(true);
  await screen.findByRole("button", { name: "Go to the visit" });
  expect(screen.getByRole("table").textContent).toContain("B · Take 3");
  expect(document.activeElement).toBe(field);
  expect(state.posts).toBe(0);
});

it("goes on from a change of the route or the scene's size alone, and lists it", async () => {
  const live = scene(2), moved = { ...plan, routes: [{ ...plan.routes[0], points: [{ x: -8, z: 3 }, { x: 4, z: 3 }] }] };
  show({ ...live, bounds: { ...bounds, width: 24 }, settings: { ...live.settings, [EXPERIENCE_KEY]: moved } } as Scene, [take(2, scene(2))]);
  fireEvent.click(await screen.findByRole("button", { name: /Resume/ }));
  expect(screen.getByText(/No object changed since Take 2, but the scene's size, the route did/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Go to Compare" }));
  const table = screen.getByRole("table").textContent;
  expect(table).toContain("Scene size20.00 m × 12.00 m × 6.00 m24.00 m × 12.00 m × 6.00 m");
  expect(table).toContain("Changed · 1 route");
});

it("opens no Export for a version that is not saved yet", async () => {
  show(scene(2.5, "t3"), [take(2, scene(2)), take(3, scene(2.5), { parentTakeId: "t2" })], { saving: true });
  fireEvent.click(await screen.findByRole("button", { name: /Hand off/ }));
  expect((screen.getByRole("button", { name: "Open Export" }) as HTMLButtonElement).disabled).toBe(true);
});

it("tells objects with one name apart, and shows a change of a few millimetres", async () => {
  const chairs = (xs: number[]) => ({ ...scene(2), objects: xs.map((x, i) => ({ ...box(1), id: `c${i}`, name: "Chair", position: { x, y: 0, z: 0 } })) }) as Scene;
  const { set } = show(chairs([1, 2, 3.003]), [take(2, chairs([0, 1, 3]))]);
  fireEvent.click(await screen.findByRole("button", { name: /Compare/ }));
  const rows = () => screen.getAllByRole("rowheader", { name: "Chair · place" }).map((r) => r.parentElement!.textContent);
  expect(rows()).toHaveLength(3);
  expect(rows()[2]).toContain("3.0030 m");
  set(chairs([0, 1, 3.003]));
  expect(rows()).toHaveLength(1);
});
