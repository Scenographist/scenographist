import { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { Scene, SceneObject } from "@shared/scene";
import { PLAYBACK_SETTINGS_KEY, type Score } from "@shared/playback/score";
import { seconds } from "@shared/playback/ticks";
import { cueCaptions } from "./object-list-model";
import { minutes, VisitPlayer } from "./visit-player";

afterEach(cleanup);
const bench = { id: "bench", parentId: null, name: "Bench", group: "set", role: "", kind: "box", params: {}, position: { x: 0, y: 0, z: 0 }, size: { width: 1, height: 1, depth: 1 },
  rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false, provenance: "exact" } as SceneObject;
const cue = (id: string, at: number, over: Partial<Score["cues"][number]> = {}): Score["cues"][number] =>
  ({ id, label: id, order: at, trigger: { type: "time", at: seconds(at) }, changes: [{ trackId: "t", curve: "step", points: [{ at: 0, value: 1 }] }], ...over }) as Score["cues"][number];
const scene = (cues: Score["cues"]) => ({ objects: [bench], settings: { [PLAYBACK_SETTINGS_KEY]: {
  version: 1, frameRate: { num: 25, den: 1 }, durationTicks: seconds(10), loop: null, tracks: [{ id: "t", target: { kind: "object", id: "bench" }, param: "level", base: 0 }], cues } satisfies Score } }) as unknown as Scene;

/** A clock moved by hand, a tenth of a second a frame. */
function hands() {
  let now = 0, next: (() => void) | null = null;
  return {
    clock: { now: () => now, request: (cb: () => void) => { next = cb; return 1; }, cancel: () => { next = null; } },
    run: (s: number) => act(() => { for (let i = 0; i < s * 10; i++) { now += 100; const cb = next; next = null; cb?.(); } }),
    jump: (ms: number) => act(() => { now += ms; const cb = next; next = null; cb?.(); }),
  };
}
function show(first: Scene) {
  const time = hands();
  const at: number[] = [];
  let set: { scene: (s: Scene) => void; cue: (n: number) => void };
  function Host() {
    const [current, setScene] = useState(first), [index, setCue] = useState(0);
    set = { scene: setScene, cue: setCue };
    return <><i>{index}</i><VisitPlayer scene={current} captions={cueCaptions(current)} cue={index} onCue={(n) => { at.push(n); setCue(n); }} mobile={false} clock={time.clock} /></>;
  }
  render(<Host />);
  return { ...time, at, scene: (s: Scene) => act(() => set.scene(s)), cue: (n: number) => act(() => set.cue(n)), time: () => screen.getByTestId("guided-visit-time").textContent };
}
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

it("plays to the end, reaching each cue once, and plays again from the start", () => {
  const v = show(scene([cue("one", 0), cue("two", 3), cue("three", 6)]));
  expect(v.time()).toBe("00:00 / 00:10");
  press("Play visit");
  v.run(4);
  expect([v.time(), v.at]).toEqual(["00:04 / 00:10", [0, 1]]);
  press("Pause visit"); v.run(3);
  expect(v.time()).toBe("00:04 / 00:10");
  press("Play visit"); v.run(7);
  expect([v.time(), v.at]).toEqual(["00:10 / 00:10", [0, 1, 2]]);
  press("Play again"); v.run(1);
  expect([v.time(), v.at.at(-1)]).toEqual(["00:01 / 00:10", 0]);
});

it("moves with Previous and Next, and with the slider, and goes on playing from there", () => {
  const v = show(scene([cue("one", 0), cue("two", 3), cue("three", 6)]));
  v.cue(2);
  expect(v.time()).toBe("00:06 / 00:10");
  expect(v.at).toEqual([]); // The person moved it, so it is not reported back.
  const slider = screen.getByRole("slider", { name: "Place in the visit" });
  fireEvent.change(slider, { target: { value: "4" } });
  expect([v.at.at(-1), slider.getAttribute("aria-valuetext")]).toEqual([1, "00:04 of 00:10"]);
  press("Play visit"); v.run(3);
  expect([v.time(), v.at.at(-1)]).toEqual(["00:07 / 00:10", 2]);
});

it("waits at a manual cue until Go", () => {
  const v = show(scene([cue("one", 0), cue("Curtain", 2, { trigger: { type: "manual", at: seconds(2) } })]));
  press("Play visit"); v.run(5);
  expect(screen.getByRole("status").textContent).toBe("Waiting at Curtain. Go starts it.");
  expect([v.time(), v.at]).toEqual(["00:02 / 00:10", [0]]);
  press("Go"); v.run(1);
  expect([v.time(), v.at]).toEqual(["00:03 / 00:10", [0, 1]]);
});

it("pauses instead of jumping when the page was away, and says so", () => {
  const v = show(scene([cue("one", 0), cue("two", 3)]));
  press("Play visit"); v.run(1);
  v.jump(60_000);
  expect(v.time()).toBe("00:01 / 00:10");
  expect(screen.getByRole("status").textContent).toBe("Paused when this page was left.");
  press("Play visit"); v.run(1);
  expect(v.time()).toBe("00:02 / 00:10");
});

it("keeps its place, paused, when the scene is edited, and names cues it cannot play", () => {
  const cues = [cue("one", 0), cue("two", 3)];
  const v = show(scene(cues));
  press("Play visit"); v.run(4);
  const broken = scene([...cues, cue("three", 6, { trigger: { type: "zone-entry", zoneId: "z", after: 0, rearm: "once" } } as never)]);
  v.scene(broken);
  expect(v.time()).toBe("00:04 / 00:10");
  expect(screen.getByRole("button", { name: "Play visit" })).toBeTruthy();
  expect(screen.getByTestId("guided-visit").textContent).toContain("1 cue is not played here.");
});

it("writes a time as minutes and seconds", () => {
  expect([minutes(0), minutes(seconds(70)), minutes(seconds(59.9))]).toEqual(["00:00", "01:10", "00:59"]);
});
