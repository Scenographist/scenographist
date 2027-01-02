import { lightLevels } from "@/lib/light-levels";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi, describe } from "vitest";
import { RehearsalPanel, type Clock, type ReviewBoundary } from "./rehearsal-panel";
import { emptyScore, type Score } from "@shared/playback/score";
import { addStopFade, type PlaybackPin } from "@shared/playback/authoring";
import { seconds } from "@shared/playback/ticks";
import { EXPERIENCE_KEY } from "@shared/lens/experience/saved";
import { deepFreeze, threeRoomScene } from "../../../../tests/fixtures/playback/three-room";

/** A display loop the test steps by hand. */
function manualClock() {
  let t = 0, n = 0;
  const queue = new Map<number, () => void>();
  const clock: Clock = { now: () => t, request: (cb) => { queue.set(++n, cb); return n; }, cancel: (id) => { queue.delete(id); } };
  const frames = (count: number, ms = 1000 / 60) => act(() => { for (let i = 0; i < count; i++) { t += ms; const cbs = Array.from(queue.values()); queue.clear(); cbs.forEach((cb) => cb()); } });
  return { clock, frames, pending: () => queue.size };
}
const fetchSpy = vi.fn();
// Automated journey errors are collected apart from any human study result.
const automated: { errors: string[] } = { errors: [] };
const onError = (e: ErrorEvent) => automated.errors.push(e.message);
beforeEach(() => { vi.stubGlobal("fetch", fetchSpy); window.addEventListener("error", onError); vi.spyOn(console, "error").mockImplementation((...a) => { automated.errors.push(a.map(String).join(" ")); }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); window.removeEventListener("error", onError); fetchSpy.mockReset(); });

const scored = (): Score => {
  const r = addStopFade(emptyScore(), { stopId: "stop-b", stopLabel: "stop 2 (Room B)", lightId: "light-b", at: seconds(4), level: 1, frames: 48 });
  if (!r.ok) throw new Error(r.error);
  return r.score;
};
const panel = (props: Partial<Parameters<typeof RehearsalPanel>[0]> = {}) => {
  const c = manualClock();
  const changes: Score[] = [];
  render(<RehearsalPanel scene={threeRoomScene()} score={emptyScore()} clock={c.clock} onScoreChange={(s) => changes.push(s)} {...props} />);
  return { ...c, changes };
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const description = (el: HTMLElement) => (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
const press = (el: HTMLElement, key: string) => { el.focus(); fireEvent.keyDown(el, { key }); };
const openDetails = () => fireEvent.click(button("Timing and cue details"));

describe("#386 first rehearsal (fixture journey, not a user result)", () => {
  it("goes from select stop to first playback by keyboard, with Go, and no network calls", () => {
    const { frames, changes } = panel();
    automated.errors = [];
    const stop = screen.getByRole("combobox", { name: "Stop" });
    expect(within(stop).getAllByRole("option").map((o) => o.textContent)).toEqual(["Visit · stop 1 · Room A", "Visit · stop 2 · Room B", "Visit · stop 3 · Room C"]);
    const play = button("Play");
    expect(play.getAttribute("aria-disabled")).toBe("true");
    expect(description(play)).toBe("Add a cue first");
    expect(screen.queryByRole("button", { name: /Scrub|Undo/ })).toBeNull();
    expect(button("Timing and cue details").getAttribute("aria-expanded")).toBe("false");
    stop.focus(); fireEvent.change(stop, { target: { value: "stop-b" } });
    fireEvent.click(button("Add light fade"));
    expect(changes).toHaveLength(1);
    expect(changes[0].cues[0]).toMatchObject({ stopId: "stop-b", label: "Fade at stop 2 (Room B)", trigger: { type: "manual", at: 0 } });
    expect(changes[0].tracks[0].target).toEqual({ kind: "light", id: "light-b" });
    expect(play.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(play);
    frames(3);
    expect(screen.getByTestId("rehearsal-status").textContent).toContain("Holding for Go at Fade at stop 2 (Room B)");
    expect(screen.getByTestId("rehearsal-captions").textContent).toBe("");
    expect(screen.queryByRole("button", { name: "Go" })).toBeNull();
    openDetails();
    press(screen.getByRole("button", { name: "Go" }), "g");
    expect(screen.getByTestId("rehearsal-captions").textContent).toBe("Last fired · Fade at stop 2 (Room B) · Visit · stop 2 · Room B");
    frames(120);
    expect(screen.getByTestId("rehearsal-levels").textContent).toBe("light-b intensity 1.00");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(automated.errors).toEqual([]);
  });

  it("explains how to proceed when the scene has no stops", () => {
    const scene = threeRoomScene(); scene.settings = {};
    panel({ scene });
    expect(screen.getByTestId("rehearsal-no-stops").textContent).toMatch(/no journey stops yet\. Add a visitor route with stops in the Experience plan/);
    expect((button("Add light fade") as HTMLButtonElement).disabled).toBe(true);
  });

  it("refuses a fade with no light, says why, and keeps focus on Add", () => {
    const scene = threeRoomScene(); scene.objects = scene.objects.filter((o) => o.kind !== "lighting_position");
    const { changes } = panel({ scene });
    const add = button("Add light fade");
    add.focus(); fireEvent.click(add);
    expect(changes).toEqual([]);
    expect(screen.getByRole("alert").textContent).toBe("No light to fade. Add a lighting position in the Stage lens, then add the cue.");
    expect(document.activeElement).toBe(add);
    expect(description(add)).toMatch(/No light to fade/);
  });
});

describe("#386 precise authoring", () => {
  it("lists tracks by stable key, switches the trigger to zone entry, and renders an exact cue sheet", () => {
    const { changes } = panel({ score: scored() });
    openDetails();
    expect(screen.getByRole("list", { name: "Tracks" }).querySelector("li")!.getAttribute("data-key")).toBe("trk-light-b-intensity");
    fireEvent.click(button(/Fade at stop 2 \(Room B\) · 00:00:04:00/));
    fireEvent.change(screen.getByRole("combobox", { name: "Trigger" }), { target: { value: "zone-entry" } });
    expect(changes.at(-1)!.cues[0].trigger).toEqual({ type: "zone-entry", zoneId: "room-b", after: seconds(4), rearm: "once" });
    const rows = within(screen.getByRole("table", { name: "Cue sheet" })).getAllByRole("row").map((r) => r.textContent);
    expect(rows[1]).toBe(`cue-stop-b-1Fade at stop 2 (Room B)Zone entry: room-b00:00:04:00${seconds(4)}trk-light-b-intensity linear 00:00:01:23→1`);
  });

  it("edits curve points numerically, refuses an invalid level without losing the last valid state, and undoes and redoes", () => {
    const { changes } = panel({ score: scored() });
    openDetails();
    fireEvent.click(button(/Fade at stop 2/));
    const frame = screen.getByRole("spinbutton", { name: "Point 1 frame" });
    fireEvent.change(frame, { target: { value: "24" } }); fireEvent.blur(frame);
    expect(changes.at(-1)!.cues[0].changes[0].points).toEqual([{ at: seconds(24 / 25), value: 1 }]);
    const level = screen.getByRole("spinbutton", { name: "level" });
    fireEvent.change(level, { target: { value: "2" } }); fireEvent.blur(level);
    expect(screen.getByRole("alert").textContent).toBe("Levels run from 0 to 1");
    expect(changes).toHaveLength(1);
    expect((screen.getByRole("spinbutton", { name: "level" }) as HTMLInputElement).value).toBe("1");
    const time = screen.getByRole("textbox", { name: "Cue time (timecode)" });
    fireEvent.change(time, { target: { value: "00:00:05:30" } }); fireEvent.keyDown(time, { key: "Enter" });
    expect(screen.getByRole("alert").textContent).toBe("Frames run from 00 to 24 at this frame rate");
    fireEvent.change(screen.getByRole("textbox", { name: "Cue time (timecode)" }), { target: { value: "00:00:05:12" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Cue time (timecode)" }), { key: "Enter" });
    expect(changes.at(-1)!.cues[0].trigger).toEqual({ type: "manual", at: seconds(5.48) });
    fireEvent.click(button("Undo retime"));
    expect(changes.at(-1)!.cues[0].trigger).toEqual({ type: "manual", at: seconds(4) });
    fireEvent.click(button("Undo curve edit"));
    expect(changes.at(-1)!.cues[0].changes[0].points[0].at).toBe(seconds(48 / 25));
    // Redo after selecting a different track/cue still redoes the same edit.
    fireEvent.click(button(/Fade at stop 2/));
    fireEvent.click(button("Redo curve edit"));
    expect(changes.at(-1)!.cues[0].changes[0].points[0].at).toBe(seconds(24 / 25));
    expect((button("Redo retime") as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows snapping status and keeps the cue list in step with the playhead while playing", () => {
    let score = scored();
    const r = addStopFade(score, { stopId: "stop-c", lightId: "light-c", at: seconds(1), level: 0.5, frames: 0 });
    if (r.ok) score = r.score;
    score = { ...score, cues: score.cues.map((c) => ({ ...c, trigger: { type: "time" as const, at: (c.trigger as { at: number }).at } })) };
    const { frames } = panel({ score });
    openDetails();
    expect(screen.getByTestId("rehearsal-snap").textContent).toBe("Snapping to 25/1 fps frames");
    fireEvent.click(screen.getByRole("checkbox", { name: "Snap to frames" }));
    expect(screen.getByTestId("rehearsal-snap").textContent).toBe("Snapping off: cues keep exact ticks");
    fireEvent.click(button("Play"));
    frames(90);
    const pressed = () => screen.getAllByRole("button", { pressed: true }).map((b) => b.textContent);
    expect(pressed()).toEqual(["cue-stop-c-1 · 00:00:01:00"]);
    frames(200);
    expect(pressed()).toEqual(["Fade at stop 2 (Room B) · 00:00:04:00"]);
  });
});

describe("#386 review continuity", () => {
  it("requires Resume after seven hidden seconds and never drains the missed cues at once", () => {
    const source = scored();
    const [base] = source.cues;
    const score: Score = { ...source, durationTicks: seconds(12), cues: [2, 4, 6].map((at, i) => ({
      ...base, id: `fixture-${at}`, order: i, trigger: { type: "time", at: seconds(at) },
      changes: [{ ...base.changes[0], curve: "step", points: [{ at: 0, value: (i + 1) / 3 }] }],
    })) };
    const { frames, pending } = panel({ score });
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
    openDetails();
    fireEvent.click(button("Play"));
    frames(10, 100);
    expect(screen.getByTestId("rehearsal-playhead").textContent).toBe("Playhead 00:00:01:00");
    visibility.mockReturnValue("hidden");
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    expect(pending()).toBe(0);
    frames(1, 7000);
    visibility.mockReturnValue("visible");
    act(() => document.dispatchEvent(new Event("visibilitychange")));
    press(button("Resume rehearsal"), "g");
    expect(screen.getByTestId("rehearsal-levels").textContent).toBe("light-b intensity 0.00");
    expect(screen.getByTestId("rehearsal-status").textContent).toMatch(/Interrupted at 00:00:01:00/);

    fireEvent.click(button("Resume rehearsal"));
    frames(11, 100);
    expect(screen.getByTestId("rehearsal-playhead").textContent).toBe("Playhead 00:00:02:02");
    expect(screen.getByTestId("rehearsal-levels").textContent).toBe("light-b intensity 0.33");
    frames(1, 3000);
    expect(screen.getByTestId("rehearsal-status").textContent).toMatch(/Interrupted at 00:00:02:02/);
    expect(screen.getByTestId("rehearsal-levels").textContent).toBe("light-b intensity 0.33");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("drives play and pause from one clock and scrubs without dispatching cues or consuming Go", () => {
    const { frames, pending } = panel({ score: scored() });
    openDetails();
    fireEvent.click(button("Play")); frames(2);
    expect(pending()).toBe(1);
    fireEvent.click(button("Pause"));
    expect(pending()).toBe(0);
    fireEvent.change(screen.getByRole("slider", { name: "Scrub playhead" }), { target: { value: String(25 * 6) } });
    expect(screen.getByTestId("rehearsal-playhead").textContent).toBe("Playhead 00:00:06:00");
    expect(screen.getByTestId("rehearsal-status").textContent).toBe("Paused at 00:00:06:00");
    expect(screen.getByTestId("rehearsal-captions").textContent).toBe("");
    // The manual cue scrubbed past is still waiting for Go.
    fireEvent.click(button("Go"));
    expect(screen.getByTestId("rehearsal-captions").textContent).toContain("Last fired · Fade at stop 2 (Room B)");
  });

  it("validates loop start and end, and ignores the Go shortcut while typing", () => {
    const { changes } = panel({ score: scored() });
    openDetails();
    const start = screen.getByRole("textbox", { name: "Loop start (timecode)" }), end = screen.getByRole("textbox", { name: "Loop end (timecode)" });
    fireEvent.change(start, { target: { value: "00:00:10:00" } }); fireEvent.change(end, { target: { value: "00:00:05:00" } });
    fireEvent.click(button("Set loop"));
    expect(screen.getByRole("alert").textContent).toBe("A loop needs start before end, within the score");
    expect(changes).toEqual([]);
    fireEvent.change(end, { target: { value: "00:00:20:00" } }); fireEvent.click(button("Set loop"));
    expect(changes.at(-1)!.loop).toEqual({ start: seconds(10), end: seconds(20) });
    press(start, "g");
    expect(screen.queryByText(/Fired|No cue is waiting/)).toBeNull();
  });

  it("gives the 3D view the light levels at the playhead, and lets go at the start and on closing", () => {
    panel({ score: scored() });
    openDetails();
    expect(lightLevels.get()).toBeNull();
    const scrub = (frame: number) => fireEvent.change(screen.getByRole("slider", { name: "Scrub playhead" }), { target: { value: String(frame) } });
    scrub(25 * 6);
    const said = screen.getByTestId("rehearsal-levels").textContent!, [id, value] = Array.from(lightLevels.get()!)[0];
    expect(said).toContain(`${id} intensity ${value.toFixed(2)}`);
    scrub(0);
    expect(lightLevels.get()).toBeNull();
    scrub(25);
    expect(lightLevels.get()).not.toBeNull();
    cleanup();
    expect(lightLevels.get()).toBeNull();
  });

  it("pins a review comment to take, cue and tick through the review boundary", async () => {
    const pins: PlaybackPin[] = [];
    const review: ReviewBoundary = { pin: async (p) => { pins.push(p); } };
    panel({ score: scored(), review, takeId: "take-a" });
    openDetails();
    fireEvent.change(screen.getByRole("slider", { name: "Scrub playhead" }), { target: { value: "150" } });
    fireEvent.click(button(/Fade at stop 2/));
    await act(async () => { fireEvent.click(button("Pin review comment here")); });
    expect(pins).toEqual([{ takeId: "take-a", cueId: "cue-stop-b-1", tick: seconds(6) }]);
    cleanup();
    panel({ score: scored(), review });
    openDetails();
    expect(button("Pin review comment here").getAttribute("aria-disabled")).toBe("true");
    expect(description(button("Pin review comment here"))).toBe("Save a take first: review comments pin to a frozen take.");
  });

  it("reopens frozen take A at its pinned time after B retimes the 48-frame transition, and never redirects a missing cue", () => {
    const takeA = deepFreeze(scored());
    // Take B: the live scene revised and the transition retimed.
    const { changes } = panel({ score: structuredClone(takeA) as Score });
    openDetails();
    fireEvent.click(button(/Fade at stop 2/));
    const frame = screen.getByRole("spinbutton", { name: "Point 1 frame" });
    fireEvent.change(frame, { target: { value: "24" } }); fireEvent.blur(frame);
    expect(changes.at(-1)!.cues[0].changes[0].points[0].at).toBe(seconds(24 / 25));
    expect(takeA.cues[0].changes[0].points[0].at).toBe(seconds(48 / 25));
    cleanup();
    panel({ score: takeA, takeId: "take-a", openAt: { takeId: "take-a", cueId: "cue-stop-b-1", tick: seconds(6) } });
    expect(screen.getByTestId("rehearsal-playhead").textContent).toBe("Playhead 00:00:06:00");
    expect(screen.getByTestId("rehearsal-status").textContent).toBe("Paused at 00:00:06:00");
    expect(screen.getByTestId("rehearsal-message").textContent).toBe("Opened take take-a at 00:00:06:00");
    cleanup();
    panel({ score: takeA, takeId: "take-a", openAt: { takeId: "take-a", cueId: "cue-gone", tick: seconds(6) } });
    expect(screen.getByRole("alert").textContent).toBe("Cue cue-gone is not in this take; showing the pinned time instead");
    expect(screen.getByTestId("rehearsal-playhead").textContent).toBe("Playhead 00:00:06:00");
    cleanup();
    panel({ score: takeA, takeId: "take-b", openAt: { takeId: "take-a", cueId: "cue-stop-b-1", tick: seconds(6) } });
    expect(screen.getByRole("alert").textContent).toBe("Take take-a is not available, so this comment's position cannot be shown");
  });
});

describe("#1224 cues that change an object", () => {
  const number = (name: string) => screen.getByRole("spinbutton", { name }) as HTMLInputElement;
  it("adds a move on entering the stop's room, and each of its changes is edited by itself", () => {
    const { changes } = panel({ initialStopId: "stop-c" });
    openDetails();
    fireEvent.change(screen.getByRole("combobox", { name: "Object" }), { target: { value: "screen-c" } });
    fireEvent.change(screen.getByRole("combobox", { name: "What it does" }), { target: { value: "move" } });
    fireEvent.click(button("Add object cue"));
    expect(screen.getByTestId("rehearsal-message").textContent).toBe("Say how far it moves or turns");
    fireEvent.change(number("Up (m)"), { target: { value: "1.5" } });
    fireEvent.change(number("Turn left (°)"), { target: { value: "90" } });
    fireEvent.change(number("Seconds"), { target: { value: "" } });
    fireEvent.click(button("Add object cue"));
    expect(screen.getByTestId("rehearsal-message").textContent).toBe("Distances, turn and seconds are numbers");
    fireEvent.change(number("Seconds"), { target: { value: "4" } });
    fireEvent.click(button("Add object cue"));
    expect(changes).toHaveLength(1);
    expect(changes[0].cues[0]).toMatchObject({ label: "Screen C moves", stopId: "stop-c", trigger: { type: "zone-entry", zoneId: "room-c", after: 0, rearm: "once" },
      changes: [{ curve: "linear", points: [{ at: seconds(4), value: 1.5 }] }, { points: [{ at: seconds(4), value: 90 }] }] });
    fireEvent.click(button(/^Screen C moves/));
    const turn = number("degrees");
    fireEvent.change(turn, { target: { value: "-45" } }); fireEvent.blur(turn);
    expect(changes[1].cues[0].changes.map((c) => c.points[0].value)).toEqual([1.5, -45]);
    expect(number("Move up Point 1 frame").value).toBe("100");
  });
});

describe("#380 changing the frame rate", () => {
  const rate = () => screen.getByRole("combobox", { name: "Frames per second" }), effect = () => screen.getByTestId("frame-rate-effect").textContent;
  const option = (name: string) => within(rate()).getByRole<HTMLOptionElement>("option", { name }).value;
  const off = (): Score => { const s = scored(); s.cues[0].trigger = { type: "manual", at: seconds(4.5) }; s.cues[0].changes[0].points[0].at = seconds(0.5); s.loop = { start: seconds(0.5), end: seconds(5) }; return s; };

  it("says what each choice does before anything changes, and undoes it", () => {
    const { changes } = panel({ score: scored() });
    openDetails();
    fireEvent.change(rate(), { target: { value: option("30") } });
    expect(effect()).toContain("Every cue keeps its time. The score stays 60 s long.");
    // The 48-frame fade at 25 is 1.92 s: 57.6 frames at 30.
    expect(effect()).toContain("1 time falls between two frames and stays there: Fade at stop 2 (Room B), point 1, after frame 57.");
    fireEvent.click(screen.getByRole("radio", { name: "Keep the frame numbers" }));
    expect(effect()).toBe("Every cue keeps its frame number. The score goes from 60 s to 50 s, and fades change with it.");
    expect(changes).toEqual([]);
    fireEvent.click(button("Change to 30"));
    expect(changes[0]).toMatchObject({ frameRate: { num: 30, den: 1 }, durationTicks: seconds(50) });
    expect(changes[0].cues[0].changes[0].points[0].at).toBe(seconds(1.6));
    expect(screen.getByTestId("rehearsal-snap").textContent).toBe("Snapping to 30/1 fps frames");
    fireEvent.click(button("Undo frame rate"));
    expect(changes[1]).toEqual(scored());
  });

  it("shows an open cue in the new frames, and leaving its fields moves nothing", () => {
    // 4.48 s is frame 112 at 25 and 224 at 50. The 48-frame fade becomes 96 frames.
    const score = scored(); score.cues[0].trigger = { type: "manual", at: seconds(4.48) };
    const { changes } = panel({ score });
    openDetails();
    fireEvent.click(button(/^Fade at stop 2/));
    fireEvent.change(rate(), { target: { value: option("50") } });
    fireEvent.click(button("Change to 50"));
    const time = screen.getByRole<HTMLInputElement>("textbox", { name: "Cue time (timecode)" }), frame = screen.getByRole<HTMLInputElement>("spinbutton", { name: "Point 1 frame" });
    expect([time.value, frame.value]).toEqual(["00:00:04:24", "96"]);
    for (const field of [time, frame]) { fireEvent.focus(field); fireEvent.blur(field); }
    expect(changes).toHaveLength(1);
    expect(changes[0].cues[0]).toEqual(score.cues[0]);
  });

  it("leaves a cue, a point and a loop between two frames where they are when nobody retypes them", () => {
    // 4.5 s and 0.5 s are 112.5 and 12.5 frames at 25.
    const { changes } = panel({ score: off() });
    openDetails();
    fireEvent.click(button(/^Fade at stop 2/));
    const time = screen.getByRole("textbox", { name: "Cue time (timecode)" }), frame = screen.getByRole("spinbutton", { name: "Point 1 frame" });
    for (const field of [time, frame]) { fireEvent.focus(field); fireEvent.blur(field); }
    fireEvent.keyDown(time, { key: "Enter" });
    expect(changes).toEqual([]);
    // Editing the level keeps the point's time. Editing one end of the loop keeps the other.
    const level = screen.getByRole("spinbutton", { name: "level" });
    fireEvent.change(level, { target: { value: "0.5" } }); fireEvent.blur(level);
    expect(changes[0].cues[0].changes[0].points).toEqual([{ at: seconds(0.5), value: 0.5 }]);
    fireEvent.change(screen.getByRole("textbox", { name: "Loop end (timecode)" }), { target: { value: "00:00:06:00" } });
    fireEvent.click(button("Set loop"));
    expect(changes[1].loop).toEqual({ start: seconds(0.5), end: seconds(6) });
    fireEvent.change(screen.getByRole("textbox", { name: "Cue time (timecode)" }), { target: { value: "00:00:04:00" } });
    fireEvent.blur(screen.getByRole("textbox", { name: "Cue time (timecode)" }));
    expect(changes[2].cues[0].trigger).toEqual({ type: "manual", at: seconds(4) });
  });
});

describe("fade time in seconds", () => {
  const field = () => screen.getByRole<HTMLInputElement>("spinbutton", { name: "Fade time (seconds)" }), kept = () => screen.getByTestId("fade-time-kept").textContent;
  const open = (score: Score) => { const p = panel({ score }); openDetails(); fireEvent.click(button(/^Fade at stop 2/)); return p; };
  const points = (score?: Score) => score?.cues[0].changes[0];

  it("stores a chosen or typed time as frames, keeps the focus and the frame field, and undoes it", () => {
    const { changes } = open(scored());
    expect([field().value, kept()]).toEqual(["1.92", "1.92 s: 48 frames at 25 frames per second. A time you choose is rounded to a whole frame."]);
    const three = button("3 seconds");
    three.focus(); fireEvent.click(three);
    expect(points(changes[0])).toEqual({ trackId: "trk-light-b-intensity", curve: "linear", points: [{ at: seconds(3), value: 1 }] });
    expect(document.activeElement).toBe(three);
    expect(three.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole<HTMLInputElement>("spinbutton", { name: "Point 1 frame" }).value).toBe("75");
    fireEvent.click(three);
    expect(changes).toHaveLength(1);
    // 2.51 s is 62.75 frames: 63 are kept, and the field says so.
    field().focus(); fireEvent.change(field(), { target: { value: "2.51" } }); fireEvent.keyDown(field(), { key: "Enter" });
    expect(points(changes[1])!.points[0].at).toBe(seconds(63 / 25));
    expect([field().value, document.activeElement]).toEqual(["2.52", field()]);
    fireEvent.change(field(), { target: { value: "2.53" } }); fireEvent.blur(field());
    expect([changes.length, field().value]).toEqual([2, "2.52"]);
    fireEvent.click(button("Undo fade time"));
    expect(field().value).toBe("3");
  });

  it("uses the score's own rate and shows the time that rate can keep", () => {
    const score = scored(); score.frameRate = { num: 30000, den: 1001 }; score.cues[0].changes[0].points[0].at = seconds(0.5);
    const { changes } = open(score);
    expect(kept()).toContain("0.5 s: between frames 14 and 15 at 29.97 (non-drop)");
    fireEvent.focus(field()); fireEvent.blur(field());
    expect(changes).toEqual([]);
    fireEvent.click(button("3 seconds"));
    expect(points(changes[0])!.points[0].at).toBe((90 * 1001 * seconds(1)) / 30000);
    expect([field().value, button("3 seconds").getAttribute("aria-pressed")]).toEqual(["3.003", "true"]);
    expect(kept()).toContain("3.003 s: 90 frames");
  });

  it("refuses a time that is no length, and says so beside the field", () => {
    const { changes } = open(scored());
    for (const [value, why] of [["", "a fade time is a number of seconds, 0 or more"], ["-1", "a fade time is a number of seconds, 0 or more"], ["1e12", "that is longer than a score can hold"]]) {
      fireEvent.change(field(), { target: { value } }); fireEvent.blur(field());
      expect(within(screen.getByRole("group", { name: /^Fade time/ })).getByRole("alert").textContent).toBe(`Not changed: ${why}.`);
      expect(field().value).toBe("1.92");
    }
    expect(changes).toEqual([]);
    fireEvent.click(button("1 second"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("takes a fade longer than the score, as the frame field does, and says the score ends first", () => {
    const score = scored(); score.durationTicks = seconds(4);
    const { changes } = open(score);
    expect(kept()).not.toContain("The score is");
    fireEvent.click(button("5 seconds"));
    expect(points(changes[0])!.points[0].at).toBe(seconds(5));
    expect(kept()).toContain("The score is 4 s long, so it ends before this fade does.");
  });

  it("refuses an end before an earlier point in plain words beside the buttons", () => {
    const score = scored(); score.cues[0].changes[0].points = [{ at: seconds(2), value: 0.5 }, { at: seconds(4), value: 1 }];
    const { changes } = open(score);
    fireEvent.click(button("1 second"));
    expect(changes).toEqual([]);
    expect(within(screen.getByRole("group", { name: /^Fade time/ })).getByRole("alert").textContent).toBe("Not changed: this fade has an earlier point at 2 s, and its end must come after that.");
    fireEvent.click(button("3 seconds"));
    expect(points(changes[0])!.points.map((p) => p.at)).toEqual([seconds(2), seconds(3)]);
  });

  it("changes the light at once at 0, and stays a fade when the frame is edited after that", () => {
    const { changes } = open(scored());
    fireEvent.change(field(), { target: { value: "0" } }); fireEvent.blur(field());
    expect(points(changes[0])).toMatchObject({ curve: "linear", points: [{ at: 0 }] });
    expect(kept()).toMatch(/^No fade/);
    const frame = screen.getByRole("spinbutton", { name: "Point 1 frame" });
    fireEvent.change(frame, { target: { value: "75" } }); fireEvent.blur(frame);
    expect(points(changes[1])).toMatchObject({ curve: "linear", points: [{ at: seconds(3) }] });
    expect(field().value).toBe("3");
  });

  it("keeps the cue's own fields in place across an edit, with fresh texts, so the next field keeps the focus", () => {
    open(scored());
    const frame = screen.getByRole<HTMLInputElement>("spinbutton", { name: "Point 1 frame" }), time = screen.getByRole<HTMLInputElement>("textbox", { name: "Cue time (timecode)" });
    field().focus(); fireEvent.change(field(), { target: { value: "2.51" } });
    act(() => frame.focus());
    expect([document.activeElement, frame.value]).toEqual([frame, "63"]);
    act(() => time.focus()); fireEvent.change(time, { target: { value: "00:00:05:00" } });
    act(() => frame.focus());
    expect(document.activeElement).toBe(frame);
    fireEvent.click(button("Undo retime"));
    expect(time.value).toBe("00:00:04:00");
    fireEvent.click(button("Undo fade time"));
    expect(frame.value).toBe("48");
  });
});
