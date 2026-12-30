import "@shared/registrations";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useRef, useState, type ReactNode } from "react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { Scene, SceneObject, SceneOp } from "@shared/scene";
import type { Estimate, GenerationJob } from "@shared/dress";
import { base, obj, stubSvgGeometry } from "@/components/lens/lens-test-utils";
import { Drafts, DraftsContext } from "@/lib/drafts";
import { getQueryFn } from "@/lib/queryClient";
import { handleShortcut, useShortcuts } from "@/lib/shortcuts";
import { addStopFade } from "@shared/playback/authoring";
import { emptyScore, PLAYBACK_SETTINGS_KEY } from "@shared/playback/score";
import { seconds } from "@shared/playback/ticks";
import { threeRoomScene } from "../../../../tests/fixtures/playback/three-room";
import { RehearsalDock } from "@/components/rehearsal/rehearsal-dock";
import { DressAllSheet, DressControls } from "./dress";
import { Guided, guidedTools } from "./guided-studio.fixture";
import type { PrecisionAt } from "./precision-panel";
import { FinishRow, LightsRow } from "./precision-tools";
import { useStudioShortcuts } from "./studio-shortcuts";
import { viewportBridge } from "./viewport-bridge";

// Finish, and Lights and cues, in Precision and in a phone's Scene tools, with the real panels as the page puts them there.
vi.mock("./viewport", () => ({ Viewport: () => null, objectRenderers: new Map() }));
const posts: string[] = [], jobs: GenerationJob[] = [];
let priced = true;
beforeAll(stubSvgGeometry);
beforeEach(() => {
  posts.length = 0; jobs.length = 0; priced = true;
  window.addEventListener("keydown", handleShortcut);
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === "POST") posts.push(String(url));
    if (url.endsWith("/estimate")) {
      if (!priced) return Response.json({ error: "No price" }, { status: 503 });
      const { objects } = JSON.parse(String(init!.body)) as { objects: { objectId: string; quality: "draft" | "final" }[] };
      return Response.json({ unit: "credits", totalCredits: 7 * objects.length, totalMinutes: 2, objects: objects.map((o) => ({ ...o, provider: "meshy", credits: o.quality === "draft" ? 7 : 30, minutes: 2 })) } as unknown as Estimate);
    }
    if (url.endsWith("/dress/options")) return Response.json({ qualityProvider: { draft: "meshy", final: "meshy" }, unit: "credits", usdPerCredit: 0, providers: [{ id: "meshy", available: true, reason: null, termsStatus: "ok" }] });
    if (url.endsWith("/dress/jobs")) return Response.json({ jobs, creditsSpent: 12 });
    return Response.json(url.endsWith("/candidates") ? jobs : []);
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); window.removeEventListener("keydown", handleShortcut); });

const bench = obj({ id: "Bench", kind: "box" }), door = obj({ id: "Door", kind: "opening" });
const bar = obj({ id: "LX 1", kind: "lighting_position", group: "lights", position: { x: 0, y: 6, z: 0 }, size: { width: 8, depth: 0.1, height: 0.1 }, params: { type: "bar", label: "LX1", length: 8, height: 6 } });
const spot = obj({ id: "Spot", kind: "fixture", group: "lights", position: { x: -3, y: 5.75, z: 0 }, size: { width: 0.3, depth: 0.3, height: 0.4 },
  params: { type: "profile", mode: "1ch", channel: 1, universe: 1, address: 1, colour: "#ffffff", purpose: "", positionId: "LX 1", offset: 1, focus: { x: -3, y: 0, z: 0 }, beamAngle: 26 } });
let commands: ReturnType<typeof useShortcuts> = [];
function Probe() { commands = useShortcuts(); return null; }

function show(first: Scene, options: { selected?: string[]; at?: PrecisionAt["at"]; mobile?: boolean } = {}) {
  const edits: SceneOp[][] = [], tools = guidedTools(), drafts = new Drafts();
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false } } });
  let set: (next: { scene?: Scene; selected?: string[]; mobile?: boolean; full?: ReactNode }) => void = () => {};
  function Page() {
    const [{ scene, selected, mobile, full }, change] = useState({ scene: first, selected: options.selected ?? [], mobile: options.mobile ?? false, full: null as ReactNode });
    set = (next) => act(() => change((now) => ({ ...now, ...next })));
    const [dressAll, setDressAll] = useState(false), finishOpen = useRef(false);
    const object = scene.objects.find((o) => o.id === selected[0]), onEdit = (ops: SceneOp[]) => { edits.push(ops); }, onSelect = (id: string) => change((now) => ({ ...now, selected: [id] }));
    const setSelected = (ids: string[]) => change((now) => ({ ...now, selected: ids }));
    useStudioShortcuts({ scene, selected, isolated: null, mode: "Blockout", setSelected, setIsolated: vi.fn(), setExplode: vi.fn(), openDressAll: () => setDressAll(true), finishOpen });
    // In Field mode or the full workspace the simple Studio is not there at all.
    return <DraftsContext.Provider value={drafts}>
      {full ?? <Guided scene={scene} selected={selected} tool="select" mobile={mobile} onSelect={onSelect} setSelected={setSelected} onEdit={onEdit} disabled={false} assetUrl={(key) => key}
        history={{ pending: false, canUndo: false, canRedo: false, undo: async () => {}, redo: async () => {} }} connection="live" view="perspective" onViewChange={vi.fn()} onCamera={vi.fn()} onWorkspace={vi.fn()} onNext={vi.fn()}
        tools={tools} placeKeyAvailable guidedRef={{ current: null }} precision={options.at ? { at: options.at } : null}
        panels={{ groups: null, fields: () => null, keepFields: false, units: null, siteCount: 0,
          finish: (open) => <FinishRow open={open} shown={finishOpen} scene={scene} selected={selected} controls={object && <DressControls scene={scene} object={object} />} onDressAll={() => setDressAll(true)} onEdit={onEdit} disabled={false} />,
          lights: (open) => <LightsRow open={open} scene={scene} selected={selected} onSelect={onSelect} onEdit={onEdit} disabled={false} /> }} />}
      <Probe /><DressAllSheet scene={scene} open={dressAll} onOpenChange={setDressAll} />
    </DraftsContext.Provider>;
  }
  render(<QueryClientProvider client={client}><Page /></QueryClientProvider>);
  return { edits, tools, set: (next: Parameters<typeof set>[0]) => set(next) };
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const row = (name: "Finish" | "Lights and cues") => button(new RegExp(`^${name}`));
const openTools = () => fireEvent.click(button("Scene tools"));

it("Finish has the object's own prices, and opening it starts nothing", async () => {
  show(base("stage", [bench]), { selected: ["Bench"], at: "finish" });
  expect(await screen.findByText("7 credits · ~2 min · meshy")).toBeTruthy();
  expect(screen.getByText("30 credits · ~2 min · meshy")).toBeTruthy();
  expect(screen.getByText("0 of 1 dressed")).toBeTruthy();
  expect(within(screen.getByLabelText("Scene budget")).getByText("12")).toBeTruthy();
  expect(posts.every((url) => url.endsWith("/estimate"))).toBe(true);
  expect(posts.length).toBeGreaterThan(0);
});

it("Finish keeps Price unavailable, and a failed job with the price of its Retry", async () => {
  priced = false;
  jobs.push({ id: "j1", kind: "object", objectId: "Bench", status: "failed", error: "SYNTHETIC-REASON", quality: "draft", progress: 0 } as GenerationJob);
  show(base("stage", [bench]), { selected: ["Bench"], at: "finish" });
  expect(await screen.findAllByText("Price unavailable")).toHaveLength(2);
  const retry = (await screen.findAllByRole("button", { name: "Retry · price unavailable" })) as HTMLButtonElement[];
  expect(retry.every((one) => one.disabled)).toBe(true);
  expect((button("draft") as HTMLButtonElement).disabled).toBe(true);
});

it("Finish asks for one object, and says when that kind has no model of its own", () => {
  const { set } = show(base("stage", [bench, door]), { at: "finish" });
  expect(screen.getByText(/Pick one object/)).toBeTruthy();
  set({ selected: ["Bench", "Door"] });
  expect(screen.getByText(/Pick one object/)).toBeTruthy();
  set({ selected: ["Door"] });
  expect(screen.getByText(/not finished by itself/)).toBeTruthy();
  expect(screen.queryByRole("group", { name: "Generate" })).toBeNull();
});

it("Dress all opens from Finish, and with Shift+D only while Finish is open", async () => {
  show(base("stage", [bench]), { at: "top" });
  const key = () => fireEvent.keyDown(document.body, { key: "D", shiftKey: true });
  key();
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(row("Finish"));
  fireEvent.click(button(/^Dress all/));
  expect(await screen.findByRole("dialog", { name: "Dress all" })).toBeTruthy();
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  key();
  expect(await screen.findByRole("dialog", { name: "Dress all" })).toBeTruthy();
  fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(row("Finish"));
  key();
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(posts.filter((url) => !url.endsWith("/estimate"))).toEqual([]);
});

it("a typed prompt stays when the row, Precision or a phone's sheet is closed, and when the device is turned", () => {
  const { set } = show(base("stage", [bench, door]), { selected: ["Bench"], at: "finish" });
  const prompt = () => screen.getByLabelText("Object prompt") as HTMLTextAreaElement;
  fireEvent.change(prompt(), { target: { value: "dark limewash" } });
  fireEvent.click(row("Finish"));
  expect(prompt().closest("[hidden]")).toBeTruthy();
  fireEvent.click(button("Close Precision"));
  set({ mobile: true });
  openTools();
  fireEvent.click(row("Finish"));
  expect(prompt().value).toBe("dark limewash");
  expect(prompt().closest("[hidden]")).toBeNull();
  fireEvent.click(within(screen.getByRole("region", { name: "Scene tools" })).getByRole("button", { name: "Close" }));
  set({ mobile: false });
  fireEvent.click(button("Precision"));
  fireEvent.click(row("Finish"));
  expect(prompt().value).toBe("dark limewash");
});

it("each object keeps its own prompt and provider while others are selected", async () => {
  const { set } = show(base("stage", [bench, obj({ id: "Plinth", kind: "box" })]), { selected: ["Bench"], at: "finish" });
  const prompt = () => screen.getByLabelText("Object prompt") as HTMLTextAreaElement, provider = () => screen.getByLabelText("Provider") as HTMLSelectElement;
  fireEvent.change(prompt(), { target: { value: "dark limewash" } });
  await screen.findByRole("option", { name: "meshy" });
  fireEvent.change(provider(), { target: { value: "meshy" } });
  set({ selected: ["Plinth"] });
  expect([prompt().value, provider().value]).not.toContain("dark limewash");
  expect(provider().value).toBe("");
  set({ selected: ["Bench"] });
  expect([prompt().value, provider().value]).toEqual(["dark limewash", "meshy"]);
});

it("what is not saved is still there after Field mode, and a cue also in the full workspace's Rehearsal", () => {
  const rooms = threeRoomScene(), { set } = show(rooms, { at: "lights" });
  fireEvent.click(button("Add light fade"));
  set({ full: <p>Field</p> });
  expect(screen.queryByTestId("rehearsal-dock")).toBeNull();
  set({ full: <RehearsalDock scene={rooms} /> });
  expect(screen.queryByText("No unsaved changes")).toBeNull();
  fireEvent.click(button("Timing and cue details"));
  expect(within(screen.getByRole("list", { name: "Cues" })).getAllByRole("listitem")).toHaveLength(1);
  set({ full: null });
  expect(button("Save score").getAttribute("aria-disabled")).toBe("false");
  cleanup();
  const house = show(base("architecture", [bench]), { at: "lights" }), time = () => screen.getByLabelText("Time of day") as HTMLInputElement;
  fireEvent.change(time(), { target: { value: "600" } });
  house.set({ full: <p>Field</p> });
  house.set({ full: null });
  expect(time().value).toBe("600");
  // Saved here, it no longer hides what somebody else saves later.
  fireEvent.click(button("Save daylight"));
  const saved = house.edits[0][0] as Extract<SceneOp, { type: "set scene setting" }>, scene = base("architecture", [bench]);
  house.set({ scene: { ...scene, settings: { ...scene.settings, [saved.key]: saved.value } } });
  expect((button("Save daylight") as HTMLButtonElement).disabled).toBe(true);
  const value = saved.value as { sun: object };
  house.set({ scene: { ...scene, settings: { ...scene.settings, [saved.key]: { ...value, sun: { ...value.sun, time: "15:00" } } } } });
  expect(time().value).toBe("900");
  expect(posts).toEqual([]);
});

it("Lights has the plot, the patch and what the selected light really does, with no price", () => {
  const scene = base("stage", [bar, spot]), { edits, set } = show(scene, { at: "lights" });
  expect(screen.getByRole("table", { name: "Patch table" })).toBeTruthy();
  expect(screen.getByRole("region", { name: "Rehearsal" }).textContent).toContain("Simulation only");
  fireEvent.click(screen.getByText("LX1", { selector: "text" }));
  expect(screen.getByTestId("lighting-position-inspector").textContent).toContain("Carries 1 fixture. It moves and turns with this bar; focus points stay where they are.");
  set({ selected: ["Spot"] });
  expect(screen.getByTestId("pool-size").textContent).toMatch(/^Throw 5\.75 m · pool/);
  expect(screen.getByTestId("lights-row").textContent).not.toMatch(/credit|token|price/i);
  expect([edits, posts]).toEqual([[], []]);
});

it("Lights is daylight for architecture and interior, and says so where there is neither", () => {
  for (const discipline of ["architecture", "interior"] as const) {
    show(base(discipline, [bench]), { at: "lights" });
    expect(screen.getByTestId("arch-daylight-panel")).toBeTruthy();
    expect(screen.queryByTestId("stage-light-panel")).toBeNull();
    cleanup();
  }
  show(base("game", [bench]), { at: "lights" });
  expect(screen.getByText("There are no extra Light tools for game scenes.")).toBeTruthy();
});

it("a closed Lights row shows nothing in the scene, and has the daylight that was set and not saved when it is back", () => {
  const { edits } = show(base("architecture", [bench]), { at: "lights" });
  const time = () => screen.getByLabelText("Time of day") as HTMLInputElement;
  fireEvent.change(time(), { target: { value: "600" } });
  expect(viewportBridge.get().sun).toBeTruthy();
  fireEvent.click(row("Lights and cues"));
  expect(viewportBridge.get().sun).toBeNull();
  fireEvent.click(row("Lights and cues"));
  expect(time().value).toBe("600");
  expect(viewportBridge.get().sun).toBeTruthy();
  expect(edits).toEqual([]);
  cleanup();
  const beams = () => viewportBridge.get().overlays.has("stage-beams");
  show(base("stage", [bar, spot]), { selected: ["Spot"], at: "lights" });
  expect(beams()).toBe(true);
  fireEvent.click(button("Close Precision"));
  expect(beams()).toBe(false);
});

it("nothing plays by itself: a rehearsal waits for Play, stops with its row, and keeps an unsaved cue also when the scene is edited", () => {
  const scene = { ...threeRoomScene() }, { set } = show(scene, { at: "lights" });
  const status = () => screen.getByTestId("rehearsal-status").textContent;
  expect(status()).toBe("");
  fireEvent.click(button("Add light fade"));
  fireEvent.click(button("Play"));
  expect(status()).toBe("Playing");
  fireEvent.click(row("Lights and cues"));
  expect(status()).not.toBe("Playing");
  fireEvent.click(row("Lights and cues"));
  expect(button("Play")).toBeTruthy();
  set({ scene: { ...scene, revision: scene.revision + 1 } });
  expect(screen.queryByText("Add a cue first")).toBeNull();
  expect(button("Save score").getAttribute("aria-disabled")).toBe("false");
  expect(posts).toEqual([]);
});

it("the new rows bring no second owner for a key, also beside a visit's [ and ]", () => {
  const rooms = threeRoomScene(), cue = addStopFade(emptyScore(), { stopId: "stop-b", stopLabel: "stop 2 (Room B)", lightId: "light-b", at: seconds(4), level: 1, frames: 48 });
  if (!cue.ok) throw new Error(cue.error);
  const scene = { ...rooms, settings: { ...rooms.settings, [PLAYBACK_SETTINGS_KEY]: cue.score } };
  for (const at of ["finish", "lights"] as const) {
    // Mounting would throw on a key that is taken.
    show(scene, { selected: ["light-b"], at });
    const keys = commands.map((c) => c.key).filter(Boolean);
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual(expect.arrayContaining(["[", "]", "shift+d"]));
    cleanup();
  }
});
