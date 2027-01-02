import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "@shared/registrations";
import type { Scene } from "@shared/scene";
import { DEFAULT_DISTANCE, emptySoundLayout, soundLayoutOf, stemsOf } from "@shared/sound/layout";
import { packWave, type ProjectStem, type StemRights } from "@shared/sound/project-stems";
import { encodeWav16 } from "@shared/sound/wav";
import { accept, base } from "@/components/lens/lens-test-utils";
import { fakeAudio } from "@/test/sound/fake-audio";
import { LIST_LIMIT_MS } from "@/lib/sound/project-stems";
import { ReviewSound } from "./review-sound";
import { newSource } from "./sound-library";
import { CONFIRM_EVERY_MS } from "./sound-panel";
import { StudioSound } from "./studio-sound";

const bytes = encodeWav16([Float32Array.of(0, 0.5, 0, -0.5)], 48_000);
let stems: ProjectStem[], asked: string[], sha = "";
beforeEach(async () => {
  sha = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes.slice().buffer))).map((v) => v.toString(16).padStart(2, "0")).join("");
  stems = [];
  asked = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    asked.push(`${init.method ?? "GET"} ${url}`);
    const s = stems[0];
    if (url.endsWith("/sounds") && init.method === "POST") {
      if (!stems.length) stems = [{ assetId: "stem_rain", projectId: "p", version: 1, name: "rain.wav", sha256: sha, mediaType: "audio/wav", byteLength: bytes.byteLength, sampleRate: 48_000, channels: 1, frames: 4, bitsPerSample: 16, state: "draft", available: true, rights: null, createdAt: "2026-12-27T00:00:00.000Z", releasedAt: null, withdrawnAt: null, url: "/x", measures: null }];
      return Response.json(stems[0], { status: 201 });
    }
    if (url.startsWith("/api/review/")) {
      if (url.endsWith("/sounds")) return Response.json(s?.state === "released" ? [{ assetId: s.assetId, version: 1, sha256: s.sha256, mediaType: s.mediaType, byteLength: s.byteLength }] : []);
      return s?.state === "released" ? new Response(bytes.slice().buffer) : new Response("{}", { status: 404 });
    }
    if (url.endsWith("/sounds")) return Response.json(stems);
    if (url.endsWith("/release")) { stems = [{ ...s, state: "released", rights: JSON.parse(String(init.body)) as StemRights }]; return Response.json(stems[0]); }
    if (url.endsWith("/withdraw")) { stems = [{ ...s, state: "withdrawn" }]; return Response.json(stems[0]); }
    return s && s.state !== "withdrawn" ? new Response(bytes.slice().buffer) : new Response("{}", { status: 404 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

let current: Scene;
const audio = vi.hoisted(() => ({ make: null as null | (() => unknown) }));
vi.mock("@/lib/sound/preview", async (load) => { const real = await load<typeof import("@/lib/sound/preview")>(); return { ...real, startPreview: (o: Parameters<typeof real.startPreview>[0]) => real.startPreview({ ...o, activation: { isTrusted: true }, createContext: (audio.make as typeof o.createContext) ?? o.createContext }) }; });
function Studio({ start }: { start: Scene }) {
  const [scene, setScene] = useState(start);
  current = scene;
  return <StudioSound scene={scene} view={{ sources: true, coverage: false }} onView={() => {}} open onOpen={() => {}} onEdit={(ops) => setScene((s) => accept(s, ops))} />;
}
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const emitters = () => { const s = soundLayoutOf(current); return s.state === "present" ? s.layout.emitters : []; };

it("uploads a sound, asks for its rights, places it, and stops it when it is withdrawn", async () => {
  render(<Studio start={base("stage")} />);
  const file = screen.getByLabelText(/Upload a WAV file/);
  fireEvent.change(file, { target: { files: [new File(["x"], "rain.mp3", { type: "audio/mpeg" })] } });
  await screen.findByText("Sounds must be WAV files.");
  expect(asked.filter((a) => a.startsWith("POST"))).toEqual([]);
  fireEvent.change(file, { target: { files: [new File([bytes.slice().buffer], "rain.wav", { type: "audio/x-wav" })] } });
  await screen.findByText("rain.wav is uploaded.");
  // A draft cannot be placed, and an empty statement is not sent.
  expect(screen.queryByRole("button", { name: "Place rain.wav" })).toBeNull();
  press("Allow use of rain.wav");
  expect(screen.getByRole("alert").textContent).toMatch(/Name who made the sound/);
  fireEvent.change(screen.getByLabelText("Made by, or rights held by"), { target: { value: "Studio North" } });
  press("Allow use of rain.wav");
  await screen.findByRole("button", { name: "Place rain.wav" });
  expect(stems[0].rights).toMatchObject({ basis: "own", holder: "Studio North" });

  press("Place rain.wav");
  press("Play rain.wav everywhere");
  expect(emitters().map((e) => [e.kind, e.name, ...stemsOf(e)])).toEqual([["point", "rain", { assetId: "stem_rain", version: 1, sha256: sha }], ["ambient", "rain", { assetId: "stem_rain", version: 1, sha256: sha }]]);
  expect(new Set(emitters().map((e) => e.id)).size).toBe(2);
  await waitFor(() => expect(screen.queryByText(/Stem unavailable/)).toBeNull());
  fireEvent.click(screen.getAllByRole("button", { name: "Remove rain" })[1]);
  expect(emitters().map((e) => e.kind)).toEqual(["point"]);

  const heard = fakeAudio();
  audio.make = () => heard.ctx;
  press("Play preview");
  await screen.findByRole("button", { name: "Stop preview" });
  press("Withdraw rain.wav");
  expect(stems[0].state).toBe("released");
  expect(document.activeElement?.textContent).toBe("Keep it");
  press("Withdraw rain.wav for good");
  await screen.findByText(/Stem unavailable/);
  await screen.findByRole("button", { name: "Play preview" });
  expect(heard.closed).toBe(true);
  audio.make = null;
  // The pressed button is gone with its sound.
  await waitFor(() => expect(document.activeElement?.textContent).toBe("Project sounds"));
  expect(screen.queryByTestId("project-sound-stem_rain-1")).toBeNull();
});

it("loads every recording of a scattered source (#1208)", async () => {
  await fetch("/api/projects/p/sounds", { method: "POST" });
  stems[0].state = "released";
  const stem = { assetId: "stem_rain", version: 1, sha256: sha };
  const start = (stems_: object[]) => ({ ...base("stage"), settings: { sound: { ...emptySoundLayout(), emitters: [{ kind: "scatter", id: "drops", name: "Drops", stems: stems_, anchorObjectId: null, position: { x: 0, y: 2, z: 0 }, region: { x: 1, y: 1, z: 1 }, interval: { min: 1, max: 2 }, gainVaryDb: 0, pitchVary: 0, seed: 1, gainDb: 0, muted: false, distance: DEFAULT_DISTANCE }] } } }) as Scene;
  render(<Studio start={start([stem])} />);
  await waitFor(() => expect(screen.queryByText(/Stem unavailable/)).toBeNull());
  cleanup();
  // One recording the project does not have keeps the whole source silent.
  render(<Studio start={start([stem, { ...stem, assetId: "stem_gone" }])} />);
  await screen.findByRole("button", { name: "Place rain.wav" });
  expect(screen.getByText(/Stem unavailable/)).toBeTruthy();
});

it("scatters a sound, and adds and takes out recordings (#1208)", async () => {
  await fetch("/api/projects/p/sounds", { method: "POST" });
  const more = (n: number): ProjectStem => ({ ...stems[0], assetId: `stem_${n}`, name: `drop ${n}.wav`, state: "released" });
  stems = [{ ...stems[0], state: "released" }, more(2), more(3), { ...more(4), state: "draft" }, { ...more(5), available: false }];
  render(<Studio start={base("stage")} />);
  fireEvent.click(await screen.findByRole("button", { name: "Scatter rain.wav" }));
  const source = () => { const e = emitters()[0]; if (e.kind !== "scatter") throw new Error(e.kind); return e; };
  const names = () => source().stems.map((s) => s.assetId);
  expect(source()).toMatchObject({ name: "rain", position: { x: 0, y: 1.6, z: 0 }, interval: { min: 3, max: 9 } });
  const group = within(screen.getByRole("group", { name: "Recordings of rain" }));
  expect(group.queryByRole("button", { name: /^Take / })).toBeNull();
  // Only sounds that may be used are offered, each once.
  const offered = () => group.getAllByRole("option").map((o) => o.textContent);
  expect(offered()).toEqual(["drop 2.wav", "drop 3.wav"]);
  fireEvent.change(group.getByLabelText("Another recording"), { target: { value: "stem_31" } });
  press("Add to rain");
  expect([names(), offered()]).toEqual([["stem_rain", "stem_3"], ["drop 2.wav"]]);
  await waitFor(() => expect(screen.queryByText(/Stem unavailable/)).toBeNull());

  const heard = fakeAudio();
  audio.make = () => heard.ctx;
  press("Play preview");
  await screen.findByRole("button", { name: "Stop preview" });
  press("Take rain.wav out of rain");
  await screen.findByRole("button", { name: "Play preview" });
  audio.make = null;
  expect([names(), heard.closed]).toEqual([["stem_3"], true]);
  expect(document.activeElement).toBe(screen.getByRole("group", { name: "Recordings of rain" }));

  press("New variation of rain");
  const row = within(screen.getByTestId(`sound-emitter-${source().id}`)), set = (label: string, value: string) => fireEvent.change(row.getByLabelText(label), { target: { value } });
  set("Width", "12"); set("Height", ""); set("Higher or lower by up to (semitones)", "2.5");
  press("Set area and differences for rain");
  expect(row.getByRole("alert").textContent).toBe("Give the area in metres, from 0 to 1000.");
  expect(source().region.x).toBe(6);
  set("Height", "0");
  press("Set area and differences for rain");
  expect(row.queryByRole("alert")).toBeNull();
  expect(source()).toMatchObject({ region: { x: 12, y: 0, z: 6 }, gainVaryDb: 6, pitchVary: 2.5 });
});

const take = (): Scene => ({ ...base("stage"), settings: { sound: { ...emptySoundLayout(), emitters: [newSource(stems[0], "point", "rain")] } } });
it("plays a take's released sound to a reviewer, who cannot move it", async () => {
  await fetch("/api/projects/p/sounds", { method: "POST" });
  stems[0].state = "released";
  asked = [];
  const audio = fakeAudio();
  render(<ReviewSound token="t" grant="g" takeId="take-1" scene={take()} createContext={() => audio.ctx} isActivation={() => true} />);
  await new Promise((r) => setTimeout(r, 50));
  expect(asked).toEqual([]);
  const box = screen.getByTestId("review-sound") as HTMLDetailsElement;
  box.open = true;
  fireEvent(box, new Event("toggle"));
  const panel = await screen.findByTestId("sound-panel");
  expect(within(panel).queryByRole("spinbutton")).toBeNull();
  expect(within(panel).queryByText(/Stem unavailable/)).toBeNull();
  press("Play preview");
  await screen.findByRole("button", { name: "Stop preview" });
  expect(asked.every((a) => a.startsWith("GET /api/review/t/sounds"))).toBe(true);
});
/** The review section, opened, with one released sound. */
async function openReview() {
  if (!stems.length) await fetch("/api/projects/p/sounds", { method: "POST" });
  stems[0].state = "released";
  const audios: ReturnType<typeof fakeAudio>[] = [];
  const view = render(<ReviewSound token="t" grant="" takeId="take-1" scene={take()} createContext={() => { const a = fakeAudio(); audios.push(a); return a.ctx; }} isActivation={() => true} />);
  const box = screen.getByTestId("review-sound") as HTMLDetailsElement;
  box.open = true;
  fireEvent(box, new Event("toggle"));
  await screen.findByTestId("sound-panel");
  return { ...view, audios };
}
const starts = (a: ReturnType<typeof fakeAudio>) => a.log.filter((l) => /^source\d+\.start/.test(l)).length;
it("does not play a sound that was withdrawn while the review page stayed open", async () => {
  const { audios } = await openReview();
  stems[0].state = "withdrawn";
  press("Play preview");
  await screen.findByText("None of these sounds may be played any more.");
  await screen.findByText("rain: not available in this review.");
  expect([starts(audios[0]), audios[0].closed]).toEqual([0, true]);
});
it("plays nothing when the server cannot be asked, and plays once it can", async () => {
  const { audios } = await openReview(), answer = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async () => new Response("{}", { status: 503 }));
  press("Play preview");
  await screen.findByText(/^Nothing plays: it could not be checked/);
  expect([starts(audios[0]), audios[0].closed]).toEqual([0, true]);
  vi.mocked(fetch).mockImplementation(answer);
  press("Play preview");
  await screen.findByRole("button", { name: "Stop preview" });
  expect(starts(audios[1])).toBe(1);
});
it.each([["is withdrawn", () => { stems[0].state = "withdrawn"; }], ["can no longer be checked", () => { vi.mocked(fetch).mockImplementation(async () => new Response("{}", { status: 404 })); }]])("stops a running loop within half a minute when its sound %s", async (_name, change) => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    const { audios } = await openReview();
    press("Play preview");
    await screen.findByRole("button", { name: "Stop preview" });
    await act(async () => { vi.advanceTimersByTime(CONFIRM_EVERY_MS); await new Promise((r) => setTimeout(r, 20)); });
    expect(audios[0].closed).toBe(false);
    change();
    await act(async () => { vi.advanceTimersByTime(CONFIRM_EVERY_MS); await new Promise((r) => setTimeout(r, 20)); });
    await screen.findByRole("button", { name: "Play preview" });
    expect(audios[0].closed).toBe(true);
  } finally { vi.useRealTimers(); }
});
it("stops a running loop when the server never answers, and asks no more once stopped or closed", async () => {
  const signals: AbortController[] = [], limits: number[] = [];
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => { limits.push(ms); signals.push(new AbortController()); return signals.at(-1)!.signal; });
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const tick = (times = 1) => act(async () => { vi.advanceTimersByTime(CONFIRM_EVERY_MS * times); await new Promise((r) => setTimeout(r, 20)); });
  try {
    const { audios, unmount } = await openReview(), answer = vi.mocked(fetch).getMockImplementation()!;
    press("Play preview");
    await screen.findByRole("button", { name: "Stop preview" });
    vi.mocked(fetch).mockImplementation((_url, init) => new Promise((_, no) => init!.signal!.addEventListener("abort", () => no(init!.signal!.reason))));
    await tick();
    expect(audios[0].closed).toBe(false);
    signals.at(-1)!.abort();
    await screen.findByRole("button", { name: "Play preview" });
    expect([audios[0].closed, new Set(limits)]).toEqual([true, new Set([LIST_LIMIT_MS])]);

    vi.mocked(fetch).mockImplementation(answer);
    asked = [];
    await tick(3);
    expect(asked).toEqual([]);
    press("Play preview");
    await screen.findByRole("button", { name: "Stop preview" });
    unmount();
    asked = [];
    await tick(3);
    expect([asked, vi.getTimerCount()]).toEqual([[], 0]);
  } finally { vi.useRealTimers(); vi.restoreAllMocks(); }
});
it("asks for a take's list once, also when that fails, and keeps the keyboard's place after another try", async () => {
  await fetch("/api/projects/p/sounds", { method: "POST" });
  stems[0].state = "released";
  const scene = take(), rain = newSource(stems[0], "point", "rain");
  scene.settings = { sound: { ...emptySoundLayout(), emitters: [rain, ...Array.from({ length: 9 }, (_, i) => ({ ...newSource({ ...stems[0], assetId: `stem_${i}` }, "point", `s${i}`), name: `Other ${i}` }))] } };
  const answer = vi.mocked(fetch).getMockImplementation()!, lists = () => asked.filter((a) => a.endsWith("/sounds")).length;
  vi.mocked(fetch).mockImplementation(async (url, init) => { await answer(url, init); return new Response("{}", { status: 429 }); });
  render(<ReviewSound token="t" grant="" takeId="take-1" scene={scene} />);
  const box = screen.getByTestId("review-sound") as HTMLDetailsElement;
  asked = [];
  box.open = true;
  fireEvent(box, new Event("toggle"));
  const again = await screen.findByRole("button", { name: "Try again" });
  expect(lists()).toBe(1);

  vi.mocked(fetch).mockImplementation(answer);
  again.focus();
  fireEvent.click(again);
  await waitFor(() => expect(screen.queryByText(/could not be loaded/)).toBeNull());
  expect(await screen.findByTestId("take-sound")).toBe(document.activeElement);
  expect(screen.queryByText(/^rain: /)).toBeNull();
  expect(lists()).toBe(2);
});
it("offers another try when a sound of the scene could not be loaded, in Studio too", async () => {
  await fetch("/api/projects/p/sounds", { method: "POST" });
  stems[0].state = "released";
  const answer = vi.mocked(fetch).getMockImplementation()!;
  vi.mocked(fetch).mockImplementation(async (url, init) => (String(url).endsWith("/audio") || String(url) === "/x" ? new Response("{}", { status: 503 }) : answer(url, init)));
  render(<Studio start={take()} />);
  await screen.findByText(/could not be loaded/);
  vi.mocked(fetch).mockImplementation(answer);
  screen.getByRole("button", { name: "Try again" }).focus();
  press("Try again");
  await waitFor(() => expect(screen.queryByText(/could not be loaded|Stem unavailable/)).toBeNull());
  expect(document.activeElement).toBe(screen.getByRole("group", { name: "Sound of this scene" }));
});
it("tells a reviewer that a sound is not available, without the owner's instructions", async () => {
  await fetch("/api/projects/p/sounds", { method: "POST" });
  render(<ReviewSound token="t" grant="" takeId="take-1" scene={take()} />);
  const box = screen.getByTestId("review-sound") as HTMLDetailsElement;
  box.open = true;
  fireEvent(box, new Event("toggle"));
  await screen.findByText("rain: not available in this review.");
  expect(box.textContent).not.toMatch(/stem_rain|take-1|Next:/);
  cleanup();
  expect(render(<ReviewSound token="t" grant="" takeId="take-1" scene={base("stage")} />).container.innerHTML).toBe("");
});

it("shows the measured level, and starts each kind of source at the level for it (#1209)", async () => {
  await fetch("/api/projects/p/sounds", { method: "POST" });
  stems[0].state = "released";
  stems[0].measures = { integratedLufs: -16, truePeakDbtp: -12.04, loops: false, wave: packWave({ low: [-10, 0], high: [20, 0] }) };
  render(<Studio start={base("stage")} />);
  await screen.findByText("Loudness −16.0 LUFS. Peak −12.0 dBTP.");
  expect(screen.getByRole("img", { name: "Waveform of rain.wav" }).querySelector("path")!.getAttribute("d")).toBe("M0.5 -21V11M1.5 -1V1");
  expect(screen.getByText(/you may hear a click/)).toBeTruthy();
  expect([newSource(stems[0], "point", "a").gainDb, newSource(stems[0], "ambient", "a").gainDb, newSource(stems[0], "scatter", "a").gainDb]).toEqual([-14, -14, -4]);
  expect(newSource({ ...stems[0], measures: null }, "point", "a").gainDb).toBe(0);
});
