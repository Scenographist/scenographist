import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import "@shared/registrations";
import type { Scene } from "@shared/scene";
import { DEFAULT_DISTANCE, emptySoundLayout, soundLayoutOf, stemsOf } from "@shared/sound/layout";
import type { ProjectStem, StemRights } from "@shared/sound/project-stems";
import { encodeWav16 } from "@shared/sound/wav";
import { accept, base } from "@/components/lens/lens-test-utils";
import { fakeAudio } from "@/test/sound/fake-audio";
import { ReviewSound } from "./review-sound";
import { newSource } from "./sound-library";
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
      if (!stems.length) stems = [{ assetId: "stem_rain", projectId: "p", version: 1, name: "rain.wav", sha256: sha, mediaType: "audio/wav", byteLength: bytes.byteLength, sampleRate: 48_000, channels: 1, frames: 4, bitsPerSample: 16, state: "draft", available: true, rights: null, createdAt: "2026-12-27T00:00:00.000Z", releasedAt: null, withdrawnAt: null, url: "/x" }];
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
  press("Withdraw rain.wav for good");
  await screen.findByText(/Stem unavailable/);
  await screen.findByRole("button", { name: "Play preview" });
  expect(heard.closed).toBe(true);
  audio.make = null;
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

const take = (): Scene => ({ ...base("stage"), settings: { sound: { ...emptySoundLayout(), emitters: [newSource(stems[0], "point", "rain")] } } });
it("plays a take's released sound to a reviewer, who cannot move it", async () => {
  await fetch("/api/projects/p/sounds", { method: "POST" });
  stems[0].state = "released";
  asked = [];
  const audio = fakeAudio();
  render(<ReviewSound token="t" grant="g" takeId="take-1" scene={take()} createContext={() => audio.ctx} isActivation={() => true} />);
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
