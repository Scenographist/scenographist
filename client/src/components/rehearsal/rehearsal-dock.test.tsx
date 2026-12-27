import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import { emptyScore, PLAYBACK_SETTINGS_KEY, readScore, type Score } from "@shared/playback/score";
import { emptyScore48 } from "@shared/playback/score48";
import { addStopFade } from "@shared/playback/authoring";
import type { ScoreIo } from "@shared/playback/persist";
import { seconds } from "@shared/playback/ticks";
import { EXPERIENCE_KEY } from "@shared/lens/experience/saved";
import { RehearsalDock } from "./rehearsal-dock";
import type { Clock } from "./rehearsal-panel";
import { threeRoomScene } from "../../../../tests/fixtures/playback/three-room";

const clock: Clock = { now: () => 0, request: () => 1, cancel: () => undefined };
const fetchSpy = vi.fn();
beforeEach(() => vi.stubGlobal("fetch", fetchSpy));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); fetchSpy.mockReset(); });

class MemoryStorage {
  data = new Map<string, string>();
  getItem(k: string) { return this.data.get(k) ?? null; }
  setItem(k: string, v: string) { this.data.set(k, v); }
}
const withScore = (scene: Scene, score: unknown): Scene => ({ ...scene, settings: { ...scene.settings, [PLAYBACK_SETTINGS_KEY]: score } });
const fade = (score: Score, stopId: string, lightId: string, at = 4) => { const r = addStopFade(score, { stopId, lightId, at: seconds(at), level: 1, frames: 48 }); if (!r.ok) throw new Error(r.error); return r.score; };
function memoryIo(scene: Scene, opts: { conflict?: boolean } = {}): ScoreIo & { saved: Score[] } {
  let revision = scene.revision; let stored: Score | null = null;
  const self = {
    saved: [] as Score[],
    async save(batch: { baseRevision: number; ops: { value?: unknown }[] }) {
      if (opts.conflict || batch.baseRevision !== revision) return { status: 409 as const };
      stored = batch.ops[0].value as Score; self.saved.push(stored); revision++;
      return { status: 200 as const, revision };
    },
    async load() {
      // A conflicting tab already moved the same cue.
      if (opts.conflict) return { revision: revision + 1, score: { ...emptyScore(), cues: [{ id: "cue-stop-b-1", order: 0, trigger: { type: "manual" as const, at: seconds(9) }, changes: [] }] } as Score };
      return { revision, score: stored };
    },
  };
  return self as ScoreIo & { saved: Score[] };
}
const stopSelect = () => screen.getByRole("combobox", { name: "Stop" });
const button = (name: string | RegExp) => screen.getByRole("button", { name });

describe("#386 rehearsal on a project's scene (isolated adapter)", () => {
  it("loads stops from the project scene and opens without any network call", () => {
    render(<RehearsalDock scene={threeRoomScene()} clock={clock} storage={new MemoryStorage() as unknown as Storage} io={memoryIo(threeRoomScene())} />);
    expect(within(stopSelect()).getAllByRole("option").map((o) => o.getAttribute("value"))).toEqual(["stop-a", "stop-b", "stop-c"]);
    expect(screen.getByText("This scene has no score yet. Nothing is stored until you save.")).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("keeps an unsaved cue when the scene is edited beside it, and saves it onto the newer revision", async () => {
    const scene = threeRoomScene(), moved = { ...scene, revision: scene.revision + 1 }, io = memoryIo(moved);
    const { rerender } = render(<RehearsalDock scene={scene} clock={clock} storage={null} io={io} />);
    fireEvent.click(button("Add light fade"));
    rerender(<RehearsalDock scene={moved} clock={clock} storage={null} io={io} />);
    fireEvent.click(button("Timing and cue details"));
    expect(within(screen.getByRole("list", { name: "Cues" })).getAllByRole("listitem")).toHaveLength(1);
    await act(async () => { fireEvent.click(button("Save score")); });
    expect(screen.getByTestId("rehearsal-dock-message").textContent).toContain("Saved");
    expect(io.saved.map((score) => score.cues.length)).toEqual([1]);
  });

  it("gives a new cue an id of its own beside an unsaved cue whose light was removed", async () => {
    const scene = threeRoomScene(), lamp = scene.objects.find((o) => o.kind === "lighting_position")!;
    const without = { ...scene, revision: scene.revision + 1, objects: [...scene.objects.filter((o) => o.kind !== "lighting_position"), { ...lamp, id: "light-new" }] }, io = memoryIo(without);
    const { rerender } = render(<RehearsalDock scene={scene} clock={clock} storage={null} io={io} />);
    fireEvent.click(button("Add light fade"));
    rerender(<RehearsalDock scene={without} clock={clock} storage={null} io={io} />);
    expect(within(screen.getByRole("note")).getAllByRole("listitem")).toHaveLength(1);
    fireEvent.click(button("Add light fade"));
    await act(async () => { fireEvent.click(button("Save score")); });
    expect(io.saved[0].cues.map((c) => c.id)).toEqual(["cue-stop-a-2", "cue-stop-a-1"]);
    expect(readScore(io.saved[0]).status).toBe("ok");
  });

  it("handles a project with zero stop targets", () => {
    const scene = threeRoomScene();
    render(<RehearsalDock scene={{ ...scene, settings: { ...scene.settings, [EXPERIENCE_KEY]: null } }} clock={clock} storage={null} />);
    expect(screen.getByTestId("rehearsal-dock").textContent).toMatch(/stop/i);
    expect(screen.queryByRole("combobox", { name: "Stop" })).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("keeps the selected stop after the panel is closed and reopened", () => {
    const storage = new MemoryStorage() as unknown as Storage;
    const first = render(<RehearsalDock scene={threeRoomScene()} clock={clock} storage={storage} />);
    fireEvent.change(stopSelect(), { target: { value: "stop-c" } });
    first.unmount();
    render(<RehearsalDock scene={threeRoomScene()} clock={clock} storage={storage} />);
    expect((stopSelect() as HTMLSelectElement).value).toBe("stop-c");
  });

  it("leaves a legacy take's missing score and an unsupported score exactly as stored", async () => {
    const io = memoryIo(threeRoomScene());
    const scene = threeRoomScene();
    render(<RehearsalDock scene={scene} take={{ id: "take-legacy", snapshot: scene }} clock={clock} io={io} storage={null} />);
    expect(screen.getByText("This take has no score yet. Nothing is stored until you save.")).toBeTruthy();
    fireEvent.click(button("Add light fade"));
    expect(button("Save score").getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Take take-legacy is frozen; rehearse here, edit the live scene to change it.")).toBeTruthy();
    await act(async () => { fireEvent.click(button("Save score")); });
    expect(io.saved).toEqual([]);
    cleanup();
    render(<RehearsalDock scene={withScore(scene, { version: 7, anything: true })} clock={clock} io={io} storage={null} />);
    expect(screen.getByTestId("rehearsal-dock-message").textContent).toBe("This score uses version 7; this Studio reads version 1. It is left exactly as stored.");
    expect(screen.queryByRole("button", { name: "Play" })).toBeNull();
  });

  it("loads a take with missing-target cues disabled and the rest playable", () => {
    const scene = threeRoomScene();
    const score = fade(fade(emptyScore(), "stop-b", "light-b"), "stop-gone", "light-b", 8);
    render(<RehearsalDock scene={scene} take={{ id: "take-a", snapshot: withScore(scene, score) }} clock={clock} storage={null} />);
    const note = screen.getByRole("note", { name: "Cues that cannot play in this take" });
    expect(within(note).getAllByRole("listitem").map((li) => li.textContent)).toEqual(["cue-stop-gone-1: Missing stop stop-gone in this take"]);
    expect(button("Play").getAttribute("aria-disabled")).toBeNull();
  });

  it("keeps editing available without WebXR", () => {
    vi.stubGlobal("navigator", { ...navigator, xr: undefined });
    render(<RehearsalDock scene={threeRoomScene()} clock={clock} storage={null} io={memoryIo(threeRoomScene())} />);
    fireEvent.click(button("Add light fade"));
    expect(button("Save score").getAttribute("aria-disabled")).toBe("false");
    expect(button("Play").getAttribute("aria-disabled")).toBeNull();
  });

  it("saves the first cue and reopens it, keeping cues the take cannot play", async () => {
    const scene = threeRoomScene();
    const withGone = fade(emptyScore(), "stop-gone", "light-b", 8);
    const io = memoryIo(scene);
    const view = render(<RehearsalDock scene={withScore(scene, withGone)} clock={clock} io={io} storage={null} />);
    fireEvent.change(stopSelect(), { target: { value: "stop-b" } });
    fireEvent.click(button("Add light fade"));
    await act(async () => { fireEvent.click(button("Save score")); });
    expect(screen.getByTestId("rehearsal-dock-message").textContent).toBe("Score saved");
    expect(io.saved[0].cues.map((c) => c.id).sort()).toEqual(["cue-stop-b-1", "cue-stop-gone-1"]);
    view.unmount();
    render(<RehearsalDock scene={withScore({ ...scene, revision: scene.revision + 1 }, io.saved[0])} clock={clock} io={io} storage={null} />);
    fireEvent.click(button("Timing and cue details"));
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toContain("Fade at stop 2 (Room B) · 00:00:00:00");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("explains a refused conflicting save, keeps the draft and moves focus to Save", async () => {
    const scene = threeRoomScene();
    render(<RehearsalDock scene={scene} clock={clock} io={memoryIo(scene, { conflict: true })} storage={null} />);
    fireEvent.click(button("Add light fade"));
    await act(async () => { fireEvent.click(button("Save score")); });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("Another tab saved a score first. Your version is kept here as a draft; reload to see theirs, then reapply your change.");
    expect(document.activeElement).toBe(button("Save score"));
    expect(button("Save score").getAttribute("aria-disabled")).toBe("false");
  });

  it("keeps the v1 draft if a newer scene revision stores a v2 score", async () => {
    const scene = threeRoomScene();
    fetchSpy.mockResolvedValueOnce(new Response(null, { status: 409 }))
      .mockResolvedValueOnce(Response.json(withScore({ ...scene, revision: scene.revision + 1 }, emptyScore48())));
    render(<RehearsalDock scene={scene} clock={clock} storage={null} />);
    fireEvent.click(button("Add light fade"));
    await act(async () => { fireEvent.click(button("Save score")); });
    expect(screen.getByRole("alert").textContent).toBe("The saved score now uses version 2. Your changes are kept here as a draft.");
    expect(button("Save score").getAttribute("aria-disabled")).toBe("false");
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});
