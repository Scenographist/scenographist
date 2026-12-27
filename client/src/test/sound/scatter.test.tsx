/** #1208: one editable source for many calls. The expected schedule was worked out in Python from the written rules. */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SoundPanel } from "@/components/sound/sound-panel";
import { SCATTER_AHEAD, SCATTER_EVERY, startPreview } from "@/lib/sound/preview";
import { buildSoundExchange, localTakeIdentity, readSoundExchange, SOUND_EXCHANGE_V2 } from "@shared/sound/exchange";
import { DEFAULT_DISTANCE, emptySoundLayout, placeEmitters, setScatter, soundLayoutSchema, type ScatterEmitter, type SoundLayout } from "@shared/sound/layout";
import { TIMING_PATHS, writeTimingFile } from "@shared/export/timing-files";
import { listenerFromCamera } from "@shared/sound/listener";
import { maxDifference, onset, renderOffline, signals } from "@shared/sound/offline";
import { atRate, callPosition, scatterCalls, scatterSources, SCATTER_TICKS } from "@shared/sound/scatter";
import { resolveStem, type ResolvedStem } from "@shared/sound/stems";
import { loadTakeSound } from "@shared/sound/take-sound";
import { fakeAudio } from "./fake-audio";
import { localS05, object, OWNER, PROJECT, scene, stemAsset, TIME_BASE } from "./fixtures";

afterEach(() => { cleanup(); vi.useRealTimers(); });

const EXPECTED = [[23044, 1, 2526, -1480, -2802, 345, -86], [74503, 2, 1791, 1030, -2365, 384, -146], [126774, 1, 3369, -664, -121, 239, -156], [201460, 2, -1985, 831, 1631, 382, -76], [254214, 1, -2454, -1929, -2692, 407, 120], [319863, 0, -4959, 1579, -2729, 247, 89], [401126, 1, 565, -1907, 413, 436, 112], [453502, 0, -655, 453, 2456, 81, -10], [541246, 1, -1839, -1732, -794, 254, -111], [636899, 0, -1658, -1712, -2608, 243, -139], [680892, 1, -983, 563, -335, 76, -151], [731867, 0, -3015, 1515, -2180, 353, 175], [826843, 2, 2100, -1509, 2911, 543, 176], [913457, 1, 4671, 1036, 851, 417, -74], [977359, 0, -3468, 727, 2373, 476, 67], [1012033, 1, 4449, 1228, -1369, 318, 173], [1042262, 0, -3968, 1582, -2408, 459, -121], [1120314, 1, 231, -1420, -1531, 103, -114], [1160853, 2, 3780, 386, -2446, 322, -115], [1226050, 1, -3931, -389, 430, 560, -144]];

async function birds() {
  const assets = await Promise.all(["one", "two", "three"].map((n, i) => stemAsset(`ast_${n}`, [signals.impulse(4800, 0, 0.5 - i / 10)])));
  const s05 = localS05(assets);
  const source: ScatterEmitter = {
    kind: "scatter", id: "src_birds", name: "Birds", stems: assets.map(({ reference: r }) => ({ assetId: r.assetId, version: r.version, sha256: r.sha256 })),
    anchorObjectId: "tree", position: { x: 0, y: 4, z: 0 }, region: { x: 10, y: 4, z: 6 }, interval: { min: 0.5, max: 2 }, gainVaryDb: 6, pitchVary: 2, seed: 7, gainDb: -3, muted: false, distance: DEFAULT_DISTANCE,
  };
  const layout: SoundLayout = { ...emptySoundLayout(), emitters: [source] };
  const stems = await Promise.all(assets.map(async (a) => {
    const s = await resolveStem({ actorId: OWNER, projectId: PROJECT, reference: a.reference }, s05.authority, s05.store);
    if (s.state !== "ready") throw new Error(s.state);
    return s.stem;
  }));
  return { assets, s05, source, layout, stems };
}
const tree = (rotation = { x: 0, y: 0, z: 0 }) => object("tree", { x: 5, y: 0, z: -2 }, rotation);
const place = (layout: SoundLayout, at = tree()) => {
  const p = placeEmitters(layout, [at])[0];
  if (p.state !== "placed" || p.kind !== "scatter") throw new Error(p.state);
  return p;
};
const exchange = async (layout: SoundLayout, stems: ResolvedStem[]) => {
  const snapshot = scene([tree()], layout);
  return buildSoundExchange({ take: await localTakeIdentity("take_1", snapshot), snapshot, cues: [], timeBase: TIME_BASE,
    stem: async (ref) => ({ state: "ready", stem: stems.find((s) => s.reference.assetId === ref.assetId)! }) });
};

describe("the schedule", () => {
  it("gives the calls the written rules give", async () => {
    const { source } = await birds();
    expect(scatterCalls(source, 0, EXPECTED[19][0] + 1).map((c) => [c.tick, c.stem, c.offset.x, c.offset.y, c.offset.z, c.quieter, c.cents])).toEqual(EXPECTED);
  });
  it("is the same however it is cut into windows, and changes with the seed", async () => {
    const { source } = await birds(), all = scatterCalls(source, 0, 3_000_000), cut = [];
    for (let t = 0; t < 3_000_000; t += 70_001) cut.push(...scatterCalls(source, t, Math.min(3_000_000, t + 70_001)));
    expect(cut).toEqual(all);
    expect(scatterCalls({ ...source, seed: 8 }, 0, 3_000_000)).not.toEqual(all);
  });
  it("stays inside every limit over an hour and never repeats a recording at once", async () => {
    const { source } = await birds(), calls = scatterCalls(source, 0, 3600 * SCATTER_TICKS);
    // An average gap of 1.25 s gives about 2,880 calls.
    expect(Math.abs(calls.length - 2880)).toBeLessThan(100);
    calls.forEach((c, i) => {
      expect(Math.abs(c.offset.x)).toBeLessThanOrEqual(5000); expect(Math.abs(c.offset.y)).toBeLessThanOrEqual(2000); expect(Math.abs(c.offset.z)).toBeLessThanOrEqual(3000);
      expect(c.quieter).toBeGreaterThanOrEqual(0); expect(c.quieter).toBeLessThanOrEqual(600); expect(Math.abs(c.cents)).toBeLessThanOrEqual(200);
      if (!i) return;
      expect(c.stem).not.toBe(calls[i - 1].stem);
      expect(c.tick - calls[i - 1].tick).toBeGreaterThanOrEqual(24_000); expect(c.tick - calls[i - 1].tick).toBeLessThanOrEqual(96_000);
    });
    const mean = calls.reduce((n, c) => n + c.offset.x, 0) / calls.length;
    expect(Math.abs(mean)).toBeLessThan(300);
    for (const k of [0, 1, 2]) expect(calls.filter((c) => c.stem === k).length / calls.length).toBeCloseTo(1 / 3, 1);
  });
  it("turns the region with the object it follows", async () => {
    const { layout } = await birds(), p = place(layout, tree({ x: 0, y: 90, z: 0 })), at = callPosition({ offset: { x: 2000, y: 0, z: 0 } }, p);
    expect([at.x, at.y, at.z].map((v) => +v.toFixed(9) + 0)).toEqual([5, 4, -4]);
  });
  it("refuses a longest gap below the shortest, and an empty set of recordings", async () => {
    const { layout, source } = await birds();
    expect(() => setScatter(layout, source.id, { interval: { min: 3, max: 2 } })).toThrow();
    expect(soundLayoutSchema.safeParse({ ...layout, emitters: [{ ...source, stems: [] }] }).success).toBe(false);
  });
});

describe("a frozen take", () => {
  it("renders the same samples twice, each call starting on its own sample", async () => {
    const { source, layout, stems } = await birds(), frames = 480_000, p = place(layout);
    const run = () => renderOffline({ frames, sources: scatterSources(source, p, stems.map((s) => s.samples[0]), frames, 48000), listenerAt: () => listenerFromCamera({ position: [5, 4, 8], target: [5, 4, -2] }) });
    const a = run(), b = run();
    expect([maxDifference(a.left, b.left), maxDifference(a.right, b.right)]).toEqual([0, 0]);
    const heard: number[] = [];
    for (let from = 0, at; (at = onset(a.left, 1e-4, from)) !== null; from = at + 4800) heard.push(at);
    expect(heard).toEqual(EXPECTED.filter(([t]) => t < frames).map(([t]) => t));
  });
  it("goes out and comes back with every setting, as version 2", async () => {
    const { source, layout, stems } = await birds(), x = await exchange(layout, stems);
    if (x.state !== "frozen") throw new Error(JSON.stringify(x));
    const back = await readSoundExchange(JSON.stringify(x.manifest), { digest: x.digest });
    if (!back.ok) throw new Error(back.reasons.join());
    expect(back.manifest.format).toBe(SOUND_EXCHANGE_V2);
    expect(back.manifest.stems).toHaveLength(3);
    const e = back.manifest.emitters[0], s = e.scatter!;
    expect(e.position_m).toEqual({ x: 5, y: 4, z: -2 });
    expect(scatterCalls({ stems: s.stems, region: s.region_m, interval: s.interval_s, gainVaryDb: s.gainVaryDb, pitchVary: s.pitchVary, seed: s.seed }, 0, 2_000_000)).toEqual(scatterCalls(source, 0, 2_000_000));
    // A version 1 reader refuses the name; one claiming version 1 is refused here.
    const old = await readSoundExchange(JSON.stringify({ ...x.manifest, format: "scenographist.sound-layout/v1" }), { digest: x.digest });
    expect(old.ok ? "" : old.reasons.join()).toMatch(/^format/);
  });
  it("lists every recording in the package's sound sheet", async () => {
    const { layout } = await birds();
    const rows = writeTimingFile(TIMING_PATHS.sound, scene([tree()], layout), { sceneId: "s", takeId: "t", revision: 7 } as Parameters<typeof writeTimingFile>[2]).trim().split(/\r?\n/).slice(1);
    expect(rows).toHaveLength(3);
    ["ast_one", "ast_two", "ast_three"].forEach((id, i) => { expect(rows[i]).toContain(id); expect(rows[i]).toContain('"scatter",5,4,-2,"known"'); });
  });
  it("is silent, with the reason, when one recording is not released", async () => {
    const { assets, layout, s05 } = await birds();
    const load = async () => { const snapshot = scene([tree()], layout); return loadTakeSound({ actorId: OWNER, projectId: PROJECT, take: { identity: await localTakeIdentity("t", snapshot), projectId: PROJECT, snapshot },
      releases: { lookup: async (_, ref) => assets.find((a) => a.reference.assetId === ref.assetId)!.reference }, authority: s05.authority, bytes: s05.store }); };
    const ready = await load();
    expect(ready.state === "bound" && ready.emitters.src_birds).toMatchObject({ state: "ready", stems: [{}, {}, {}] });
    assets[1].released = false;
    const waiting = await load();
    expect(waiting.state === "bound" && [waiting.playable, waiting.emitters.src_birds.state]).toEqual([[], "pending_release"]);
  });
});

describe("the preview", () => {
  it("starts each call once, on its scheduled time, and stops them all", async () => {
    vi.useFakeTimers();
    const { layout, stems } = await birds(), audio = fakeAudio();
    const r = await startPreview({ activation: { isTrusted: true }, createContext: () => audio.ctx, mode: "stereo", emitters: layout.emitters, placed: [place(layout)], stems: () => stems, listener: listenerFromCamera({ position: [0, 0, 0], target: [0, 0, -1] }) });
    if (r.state !== "playing") throw new Error(r.state);
    for (let s = 0; s < 20; s++) { audio.advance(SCATTER_EVERY); vi.advanceTimersByTime(SCATTER_EVERY * 1000); }
    const starts = () => audio.log.filter((l) => l.includes(".start(")).map((l) => Math.round(Number(/start\(([^,]+)/.exec(l)![1]) * SCATTER_TICKS));
    expect(starts()).toEqual(EXPECTED.map(([t]) => t).filter((t) => t < (20 + SCATTER_AHEAD) * SCATTER_TICKS));
    // Finished calls are let go: only the last few seconds are still connected.
    expect(Array.from(audio.connected).filter((n) => n.startsWith("source")).length).toBeLessThanOrEqual(8);
    const before = starts().length;
    await r.preview.dispose();
    audio.advance(10); vi.advanceTimersByTime(10_000);
    expect(starts()).toHaveLength(before);
    expect(Array.from(audio.connected)).toEqual([]);
  });
  it("does not play missed calls late after the page slept", async () => {
    vi.useFakeTimers();
    const { layout, stems } = await birds(), audio = fakeAudio();
    const r = await startPreview({ activation: { isTrusted: true }, createContext: () => audio.ctx, mode: "stereo", emitters: layout.emitters, placed: [place(layout)], stems: () => stems, listener: listenerFromCamera({ position: [0, 0, 0], target: [0, 0, -1] }) });
    audio.log.length = 0; audio.advance(15); vi.advanceTimersByTime(1000);
    const at = audio.log.filter((l) => l.includes(".start(")).map((l) => Number(/start\(([^,]+)/.exec(l)![1]));
    expect(at.length).toBeGreaterThan(0);
    expect(Math.min(...at)).toBeGreaterThanOrEqual(15);
    if (r.state === "playing") await r.preview.dispose();
  });
});

it("is one source in the panel, with its times and variation editable", async () => {
  const { layout, stems } = await birds(), changed = vi.fn();
  render(<SoundPanel layout={layout} onChange={changed} objects={[tree()]} camera={{ position: [0, 0, 0], target: [0, 0, -1] }} stemFor={() => stems} createContext={null} />);
  expect(screen.getAllByTestId(/^sound-emitter-/)).toHaveLength(1);
  const row = within(screen.getByTestId("sound-emitter-src_birds"));
  expect(row.getByText(/3 recordings · about 48 calls a minute · variation 7/)).toBeTruthy();
  fireEvent.change(row.getByLabelText("Shortest"), { target: { value: "9" } });
  fireEvent.click(row.getByRole("button", { name: "Set times for Birds" }));
  expect(row.getByRole("alert").textContent).toContain("the shorter one first");
  expect(changed).not.toHaveBeenCalled();
  fireEvent.change(row.getByLabelText("Longest"), { target: { value: "12.5" } });
  fireEvent.click(row.getByRole("button", { name: "Set times for Birds" }));
  expect(changed.mock.calls[0][0].emitters[0].interval).toEqual({ min: 9, max: 12.5 });
  fireEvent.click(row.getByRole("button", { name: "New variation of Birds" }));
  expect(changed.mock.calls[1][0].emitters[0]).toEqual({ ...layout.emitters[0], seed: 8 });
});

it("reads a recording faster or slower between its samples", () => {
  expect(Array.from(atRate(Float32Array.from([0, 1, 2, 3]), 0.5))).toEqual([0, 0.5, 1, 1.5, 2, 2.5, 3]);
  expect(Array.from(atRate(Float32Array.from([0, 1, 2, 3]), 2))).toEqual([0, 2]);
});
