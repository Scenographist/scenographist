import { createRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { Scene, SceneObject } from "@shared/scene";
import { PLAYBACK_SETTINGS_KEY, type Score } from "@shared/playback/score";
import { EXPERIENCE_KEY, newExperience } from "@shared/lens/experience/saved";
import { seconds } from "@shared/playback/ticks";
import { cueCaptions } from "./object-list-model";
import { VisitPlayer, type VisitHandle } from "./visit-player";
import { minutes } from "./visit-score";

afterEach(cleanup);
const bench = { id: "bench", parentId: null, name: "Bench", group: "set", role: "", kind: "box", params: {}, position: { x: 0, y: 0, z: 0 }, size: { width: 1, height: 1, depth: 1 },
  rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false, provenance: "exact" } as SceneObject;
const cue = (id: string, at: number, over: Partial<Score["cues"][number]> = {}): Score["cues"][number] =>
  ({ id, label: id, order: at, trigger: { type: "time", at: seconds(at) }, changes: [{ trackId: "t", curve: "step", points: [{ at: 0, value: 1 }] }], ...over }) as Score["cues"][number];
const scene = (cues: Score["cues"], other?: string) => ({ objects: [bench], settings: { [PLAYBACK_SETTINGS_KEY]: {
  version: 1, frameRate: { num: 25, den: 1 }, durationTicks: seconds(10), loop: null, tracks: [{ id: "t", target: { kind: "object", id: "bench" }, param: "level", base: 0 }, ...(other ? [{ id: "u", target: { kind: "object" as const, id: other }, param: "level" as const, base: 0 }] : [])], cues } satisfies Score } }) as unknown as Scene;

/** A clock moved by hand, a tenth of a second a frame. */
function hands() {
  let now = 0, next: (() => void) | null = null;
  return {
    clock: { now: () => now, request: (cb: () => void) => { next = cb; return 1; }, cancel: () => { next = null; } },
    run: (s: number) => act(() => { for (let i = 0; i < s * 10; i++) { now += 100; const cb = next; next = null; cb?.(); } }),
    jump: (ms: number) => act(() => { now += ms; const cb = next; next = null; cb?.(); }),
  };
}
function show(first: Scene, over: { hidden?: boolean } = {}) {
  const time = hands();
  const said: string[] = [], handle = createRef<VisitHandle>();
  let set: (s: Scene, hidden?: boolean) => void;
  function Host() {
    const [[current, hidden], setScene] = useState<[Scene, boolean]>([first, !!over.hidden]);
    set = (s, h = false) => setScene([s, h]);
    return <VisitPlayer ref={handle} scene={current} captions={cueCaptions(current)} selected={[]} onSelect={() => {}} announce={(text) => said.push(text)} mobile={false} hidden={hidden} clock={time.clock} />;
  }
  render(<Host />);
  return { ...time, said, scene: (s: Scene, hidden = false) => act(() => set(s, hidden)), step: (n: number) => act(() => handle.current!.step(n)),
    time: () => screen.getByTestId("guided-visit-time").textContent!.slice(0, 5), text: () => screen.getAllByTestId("guided-caption-text").map((e) => e.textContent) };
}
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const slide = (to: number) => fireEvent.change(screen.getByRole("slider", { name: "Place in the visit" }), { target: { value: String(to) } });
const three = () => [cue("one", 0), cue("two", 3), cue("three", 6)];
const go = (id: string, at: number) => cue(id, at, { trigger: { type: "manual", at: seconds(at) } });

it("plays to the end, saying each cue once, and plays again from the start", () => {
  const v = show(scene(three()));
  expect([v.time(), v.text()]).toEqual(["00:00", ["Cue 1 of 3 · one"]]);
  press("Play visit"); v.run(4);
  expect([v.time(), v.text()]).toEqual(["00:04", ["Cue 2 of 3 · two"]]);
  press("Pause visit"); v.run(3);
  expect(v.time()).toBe("00:04");
  press("Play visit"); v.run(7);
  expect([v.time(), v.text(), v.said]).toEqual(["00:10", ["Cue 3 of 3 · three"], ["Cue 2 of 3, two: Bench.", "Cue 3 of 3, three: Bench."]]);
  press("Play again"); v.run(1);
  expect([v.time(), v.text()]).toEqual(["00:01", ["Cue 1 of 3 · one"]]);
});

it("shows what belongs to its place: before the first cue, after going back, and round a loop", () => {
  const v = show(scene([cue("a", 3), cue("b", 6)]));
  expect(v.text()).toEqual(["Before the first cue · a at 00:03"]);
  press("Play visit"); v.run(7); slide(0);
  expect([v.time(), v.text()]).toEqual(["00:00", ["Before the first cue · a at 00:03"]]);
  cleanup();
  const looped = scene(three());
  (looped.settings[PLAYBACK_SETTINGS_KEY] as Score).loop = { start: seconds(1), end: seconds(8) };
  const l = show(looped);
  press("Play visit"); l.run(8.5);
  expect([l.time(), l.text()]).toEqual(["00:01", ["Cue 1 of 3 · one"]]);
  l.run(3);
  expect(l.text()).toEqual(["Cue 2 of 3 · two"]);
});

it("moves with Previous, Next and the slider, says a cue once, and plays on from there", () => {
  const v = show(scene(three()));
  v.step(-1);
  expect(v.time()).toBe("00:00");
  v.step(1); v.step(1);
  expect([v.time(), v.text()]).toEqual(["00:06", ["Cue 3 of 3 · three"]]);
  slide(4); slide(5);
  expect([v.text(), screen.getByRole("slider").getAttribute("aria-valuetext")]).toEqual([["Cue 2 of 3 · two"], "00:05 of 00:10"]);
  expect(v.said).toHaveLength(3);
  press("Play visit"); v.run(2);
  expect([v.time(), v.text(), v.said.length]).toEqual(["00:07", ["Cue 3 of 3 · three"], 4]);
  v.step(-1); v.run(0.2);
  expect([v.text(), v.said.length]).toEqual([["Cue 2 of 3 · two"], 5]);
});

it("shows cues at one time together, and steps over them together", () => {
  const v = show(scene([cue("one", 0), cue("x", 3), cue("y", 3, { order: 4 }), cue("z", 3, { order: 5 }), cue("last", 6)]));
  v.step(1);
  expect(v.text()).toEqual(["Cue 2 of 5 · x", "Cue 3 of 5 · y", "Cue 4 of 5 · z"]);
  expect(v.said).toEqual(["Cue 2 of 5, x: Bench. Cue 3 of 5, y: Bench. Cue 4 of 5, z: Bench."]);
  v.step(1);
  expect(v.text()).toEqual(["Cue 5 of 5 · last"]);
});

it("waits at a manual cue until Go, and passes the ones it is moved beyond", () => {
  const v = show(scene([cue("one", 0), go("Curtain", 2), go("Bell", 5)]));
  press("Play visit"); v.run(5);
  expect(screen.getByRole("status").textContent).toBe("Waiting at Curtain. Go starts it.");
  expect([v.time(), v.text()]).toEqual(["00:02", ["Cue 1 of 3 · one"]]);
  press("Go"); v.run(1);
  expect([v.time(), v.text(), v.said]).toEqual(["00:03", ["Cue 2 of 3 · Curtain"], ["Cue 2 of 3, Curtain: Bench."]]);
  slide(0); v.step(1);
  expect(v.text()).toEqual(["Cue 2 of 3 · Curtain"]);
  v.run(4);
  expect([v.time(), screen.getByRole("status").textContent]).toEqual(["00:05", "Waiting at Bell. Go starts it."]);
});

it("calls a cue without a name by its place among the cues that play", () => {
  const bare = (c: Score["cues"][number]) => ({ ...c, label: undefined });
  const v = show(scene([bare(cue("room", 0, { trigger: { type: "zone-entry", zoneId: "z", after: 0, rearm: "once" } } as never)), bare(cue("one", 1)), bare(go("two", 2))]));
  expect(v.text()).toEqual(["Before the first cue · Cue 1 at 00:01"]);
  press("Play visit"); v.run(3);
  expect([v.text(), screen.getByRole("status").textContent]).toEqual([["Cue 1 of 2"], "Waiting at Cue 2. Go starts it."]);
  press("Go");
  expect([v.text(), v.said]).toEqual([["Cue 2 of 2"], ["Cue 1 of 2: Bench.", "Cue 2 of 2: Bench."]]);
});

it("pauses instead of jumping when the page was away, and says so until it moves", () => {
  const v = show(scene(three()));
  press("Play visit"); v.run(1); v.jump(60_000);
  expect([v.time(), screen.getByRole("status").textContent]).toEqual(["00:01", "Paused, because this page was left or fell behind."]);
  slide(2);
  expect(screen.queryByRole("status")).toBeNull();
});

it("keeps its time, paused, when the score is edited, and shows what is there now", () => {
  const v = show(scene(three()));
  press("Play visit"); v.run(4);
  v.scene(scene([...three(), cue("new", 1)]));
  expect([v.time(), v.text(), screen.getByRole("status").textContent]).toEqual(["00:04", ["Cue 3 of 4 · two"], "Paused, because the scene changed."]);
  v.scene(scene([cue("one", 0), cue("two", 5), cue("three", 6)]));
  expect([v.time(), v.text()]).toEqual(["00:04", ["Cue 1 of 3 · one"]]);
  slide(7);
  v.scene(scene([cue("one", 0), cue("two", 5)]));
  expect([v.time(), v.text()]).toEqual(["00:07", ["Cue 2 of 2 · two"]]);
});

it("goes on through an edit that leaves the score alone, and stops when it is covered", () => {
  const v = show(scene(three()));
  press("Play visit"); v.run(1);
  const moved = scene(three());
  moved.objects = [{ ...bench, position: { x: 2, y: 0, z: 0 } }];
  v.scene(moved); v.run(1);
  expect(v.time()).toBe("00:02");
  v.scene(moved, true); v.run(3); v.scene(moved);
  expect([v.time(), screen.getByRole("button", { name: "Play visit" })]).toBeTruthy();
  expect(v.time()).toBe("00:02");
});

it("lists cues that do not play here, each with its own reason", () => {
  show(scene([cue("one", 0), cue("late", 10), cue("room", 4, { trigger: { type: "zone-entry", zoneId: "z", after: 0, rearm: "once" } } as never),
    cue("gone", 5, { changes: [{ trackId: "u", curve: "step", points: [{ at: 0, value: 1 }] }] } as never)], "missing"));
  const skipped = screen.getByTestId("guided-visit-skipped").textContent!;
  expect(skipped).toContain("3 cues do not play here");
  for (const line of ["late: it comes at or after the end", "room: something it uses is missing", "gone: something it uses is missing"]) expect(skipped).toContain(line);
  cleanup();
  show(scene([cue("late", 10)]));
  expect(screen.getByRole("button", { name: "Play visit" })).toHaveProperty("disabled", true);
});

it("reads the caption from the stop the visitor is at, for each of its cues", () => {
  const plan = { ...newExperience({ bounds: { width: 20, depth: 10, height: 4 } }, "exhibition-event"),
    zones: ["A", "B"].map((name, i) => ({ id: name, name, kind: "experience", objectIds: [], notes: "", outline: [{ x: i * 4, z: 0 }, { x: i * 4 + 3, z: 0 }, { x: i * 4 + 3, z: 3 }] })),
    routes: [{ id: "r", name: "Route", points: [{ x: 0, z: 0 }, { x: 5, z: 0 }], targetWidthM: 1, assumedSpeedMps: null, waypointIds: ["w1", "w2"], segmentIds: ["g"], zoneIds: ["A", "B"], stopIds: ["sa", "sb"],
      beats: ["a", "b"].map((k) => ({ stopId: `s${k}`, intent: `Line ${k}`, viewpoint: `View ${k}`, reveal: "hold", durationTicks: null, cueId: "one", skipToStopId: null, stepFreeAlternative: null })) }] };
  const withRoute = scene([cue("one", 0, { stopId: "sa" }), cue("two", 3, { stopId: "sa" }), cue("three", 6, { stopId: "sb" }), cue("four", 8)]);
  withRoute.settings[EXPERIENCE_KEY] = plan;
  expect(cueCaptions(withRoute).map((c) => [c.stop, c.line, c.viewpoint])).toEqual([
    ["Stop 1 · A", "Line a", "View a"], ["Stop 1 · A", "Line a", "View a"], ["Stop 2 · B", "Line b", "View b"], [undefined, undefined, undefined]]);
  const waiting = scene([cue("one", 0), cue("room", 4, { trigger: { type: "zone-entry", zoneId: "A", after: 0, rearm: "once" } } as never)]);
  waiting.settings[EXPERIENCE_KEY] = plan;
  show(waiting);
  expect(screen.getByTestId("guided-visit-skipped").textContent).toContain("room: it waits for a visitor to enter a room; walk the scene to play it");
});

it("names the stop of each cue it reaches, also one it comes back to after the page moved on", () => {
  const plan = { ...newExperience({ bounds: { width: 20, depth: 10, height: 4 } }, "exhibition-event"),
    zones: ["A", "B"].map((name, i) => ({ id: name, name, kind: "experience", objectIds: [], notes: "", outline: [{ x: i * 4, z: 0 }, { x: i * 4 + 3, z: 0 }, { x: i * 4 + 3, z: 3 }] })),
    routes: [{ id: "r", name: "Route", points: [{ x: 0, z: 0 }, { x: 5, z: 0 }], targetWidthM: 1, assumedSpeedMps: null, waypointIds: ["w1", "w2"], segmentIds: ["g"], zoneIds: ["A", "B"], stopIds: ["sa", "sb"] }] };
  const s = scene([cue("one", 0, { stopId: "sa" }), cue("two", 3, { stopId: "sb" }), cue("three", 6, { stopId: "sa" })]);
  s.settings[EXPERIENCE_KEY] = plan;
  const time = hands(), changes: string[] = [], handle = createRef<VisitHandle>();
  function Host() {
    const [at, setAt] = useState("sa");
    // As the review page does: a stop already shown is not chosen again. It needs the newest `at`.
    return <VisitPlayer ref={handle} scene={s} captions={cueCaptions(s)} announce={() => {}} onStop={(id) => { if (id !== at) { changes.push(id); setAt(id); } }} mobile={false} clock={time.clock} />;
  }
  render(<Host />);
  act(() => handle.current!.pause("Not playing"));
  expect(screen.queryByRole("status")).toBeNull();
  press("Play visit"); time.run(4); time.run(3);
  expect(changes).toEqual(["sb", "sa"]);
  act(() => handle.current!.pause("Because"));
  expect(screen.getByRole("status").textContent).toBe("Because");
});

it("writes a time as minutes and seconds", () => {
  expect([minutes(0), minutes(seconds(70)), minutes(seconds(59.9))]).toEqual(["00:00", "01:10", "00:59"]);
});
