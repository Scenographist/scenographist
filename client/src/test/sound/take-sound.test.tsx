/**
 * #387 landed sound integration (3–10) and saved mix exchange (21–30).
 * S05's release lookup, authority and bytes are local stand-ins; the take is
 * a frozen snapshot fixture. Audio is silence or single-sample impulses.
 * Fixture results, not acceptance.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TakeSoundView } from "@/components/sound/take-sound-view";
import {
  buildSoundExchange,
  localTakeIdentity,
  readSoundExchange,
  SOUND_EXCHANGE,
} from "@shared/sound/exchange";
import {
  DEFAULT_DISTANCE,
  emptySoundLayout,
  type SoundLayout,
} from "@shared/sound/layout";
import type { StemReference } from "@shared/sound/ports";
import { firstRevisionMismatch, soundEvidence } from "@shared/sound/q1-record";
import { runOfflineFixture } from "@shared/sound/evidence";
import { resolveStem } from "@shared/sound/stems";
import {
  loadTakeSound,
  rateNotice,
  type FrozenTake,
  type ReleaseAdapter,
} from "@shared/sound/take-sound";
import { fakeAudio } from "./fake-audio";
import {
  MONO_IMPULSE,
  OUTSIDER,
  OWNER,
  PROJECT,
  STEREO_SILENCE,
  TIME_BASE,
  localS05,
  object,
  scene,
  stemAsset,
  type StoredAsset,
} from "./fixtures";

afterEach(cleanup);

async function fixture(
  options: { unreleasedDwell?: boolean; dropBed?: boolean } = {},
) {
  const arrival = await stemAsset("ast_arrival", MONO_IMPULSE());
  const dwell = await stemAsset("ast_dwell", MONO_IMPULSE(), 48000, 2);
  const bed = await stemAsset("ast_bed", STEREO_SILENCE(), 44100);
  if (options.unreleasedDwell) dwell.released = false;
  if (options.dropBed) bed.bytes = null;
  const assets = [arrival, dwell, bed];
  const s05 = localS05(assets);
  const lookups: string[] = [];
  const releases: ReleaseAdapter = {
    async lookup(projectId, stem) {
      lookups.push(`${projectId}:${stem.assetId}@${stem.version}`);
      return (
        assets.find(
          (a) =>
            a.reference.projectId === projectId &&
            a.reference.assetId === stem.assetId &&
            a.reference.version === stem.version,
        )?.reference ?? null
      );
    },
  };
  const ref = (a: StoredAsset) => ({
    assetId: a.reference.assetId,
    version: a.reference.version,
    sha256: a.reference.sha256,
  });
  const sound: SoundLayout = {
    ...emptySoundLayout(),
    emitters: [
      {
        kind: "point",
        id: "emitter-arrival",
        name: "Arrival",
        stem: ref(arrival),
        anchorObjectId: null,
        position: { x: 0, y: 2, z: 0 },
        gainDb: -3,
        muted: false,
        distance: DEFAULT_DISTANCE,
      },
      {
        kind: "point",
        id: "emitter-echo",
        name: "Echo",
        stem: ref(arrival),
        anchorObjectId: null,
        position: { x: 2, y: 2, z: 0 },
        gainDb: -9,
        muted: false,
        distance: DEFAULT_DISTANCE,
      },
      {
        kind: "point",
        id: "emitter-dwell",
        name: "Dwell",
        stem: ref(dwell),
        anchorObjectId: null,
        position: { x: 6, y: 2, z: 0 },
        gainDb: 0,
        muted: false,
        distance: DEFAULT_DISTANCE,
      },
      {
        kind: "ambient",
        id: "bed",
        name: "Bed",
        stem: ref(bed),
        gainDb: -12,
        muted: false,
      },
    ],
  };
  const snapshot = scene([object("frame", { x: 0, y: 1, z: 0 })], sound);
  const take: FrozenTake = {
    identity: await localTakeIdentity("take-a", snapshot),
    projectId: PROJECT,
    snapshot,
  };
  const ports = { releases, authority: s05.authority, bytes: s05.store };
  return { arrival, dwell, bed, s05, lookups, ports, take, sound, snapshot };
}

describe("binding to one project and one frozen take (3–7)", () => {
  it("refuses a take from another project before reading anything (3)", async () => {
    const f = await fixture();
    const r = await loadTakeSound({
      actorId: OWNER,
      projectId: "proj_other",
      take: f.take,
      ...f.ports,
    });
    expect(r).toEqual({
      state: "refused",
      message:
        "This take belongs to another project. Open it from that project.",
    });
    expect(f.lookups).toEqual([]);
    expect(f.s05.calls).toEqual([]);
  });

  it("loads the sound extension from the frozen snapshot and resolves each distinct stem once through the release adapter (4, 5, 25)", async () => {
    const f = await fixture();
    const r = await loadTakeSound({
      actorId: OWNER,
      projectId: PROJECT,
      take: f.take,
      ...f.ports,
    });
    if (r.state !== "bound") throw new Error(r.state);
    expect(r.take).toEqual(f.take.identity);
    expect(r.layout.emitters.map((e) => e.id)).toEqual([
      "emitter-arrival",
      "emitter-echo",
      "emitter-dwell",
      "bed",
    ]);
    expect(f.lookups).toEqual([
      `${PROJECT}:ast_arrival@1`,
      `${PROJECT}:ast_dwell@2`,
      `${PROJECT}:ast_bed@1`,
    ]);
    expect(r.playable).toEqual([
      "bed",
      "emitter-arrival",
      "emitter-dwell",
      "emitter-echo",
    ]);
    expect(r.status.state).toBe("ready");
  });

  it("an older take without sound reads as no sound; an inaccessible stem yields nothing playable (28, 29)", async () => {
    const f = await fixture();
    const old = scene([object("frame", { x: 0, y: 1, z: 0 })]);
    expect(
      await loadTakeSound({
        actorId: OWNER,
        projectId: PROJECT,
        take: { ...f.take, snapshot: old },
        ...f.ports,
      }),
    ).toMatchObject({ state: "no_sound" });
    const r = await loadTakeSound({
      actorId: OUTSIDER,
      projectId: PROJECT,
      take: f.take,
      ...f.ports,
    });
    if (r.state !== "bound") throw new Error(r.state);
    expect(r.playable).toEqual([]);
    expect(Object.values(r.emitters).map((e) => e.state)).toEqual([
      "unavailable",
      "unavailable",
      "unavailable",
      "unavailable",
    ]);
    expect(f.s05.calls.filter((c) => c.startsWith("read:"))).toEqual([]);
  });

  it("one absent stem leaves the rest playable; an unreleased version reads as pending with a next step (6, 7)", async () => {
    const f = await fixture({ unreleasedDwell: true, dropBed: true });
    const r = await loadTakeSound({
      actorId: OWNER,
      projectId: PROJECT,
      take: f.take,
      ...f.ports,
    });
    if (r.state !== "bound") throw new Error(r.state);
    expect(r.playable).toEqual(["emitter-arrival", "emitter-echo"]);
    expect(r.emitters["emitter-dwell"]).toMatchObject({
      state: "pending_release",
      action: expect.stringMatching(/^Release this stem version/),
    });
    expect(r.emitters.bed).toMatchObject({
      state: "unavailable",
      stemState: "missing_bytes",
    });
    expect(r.status).toMatchObject({
      state: "unavailable",
      emitterIds: ["emitter-dwell", "bed"],
    });
  });
});

describe("the bound panel through the normal UI (8–10)", () => {
  async function mount(
    f: Awaited<ReturnType<typeof fixture>>,
    projectId = PROJECT,
  ) {
    const audios: ReturnType<typeof fakeAudio>[] = [];
    const createContext = () => {
      const a = fakeAudio();
      audios.push(a);
      return a.ctx;
    };
    const props = {
      actorId: OWNER,
      take: f.take,
      ...f.ports,
      camera: {
        position: [0, 1.6, 4] as [number, number, number],
        target: [0, 1.6, 0] as [number, number, number],
      },
      createContext,
      isActivation: () => true,
    };
    const utils = render(<TakeSoundView projectId={projectId} {...props} />);
    await screen.findByTestId("sound-panel");
    return { ...utils, audios, props };
  }

  it("plays the first two-source preview from Play preview and shows the pending source with its next step (7, 10)", async () => {
    const f = await fixture({ unreleasedDwell: true, dropBed: true });
    const { audios } = await mount(f);
    const pending = screen.getByTestId("take-sound-emitter-dwell");
    expect(pending.getAttribute("data-state")).toBe("pending_release");
    expect(pending.textContent).toMatch(
      /Release pending\..*Next: Release this stem version/,
    );
    fireEvent.click(screen.getByRole("button", { name: "Play preview" }));
    await screen.findByRole("button", { name: "Stop preview" });
    expect(audios).toHaveLength(1);
    expect(
      audios[0].log.filter((l) => /^source\d+\.start/.test(l)),
    ).toHaveLength(2);
  });

  it("keeps the other sources when one file cannot be read, and tries again on request (#1114)", async () => {
    const f = await fixture(), read = f.ports.bytes.read.bind(f.ports.bytes);
    let down = true;
    f.ports.bytes = { read: async (id, version) => { if (down && id === "ast_bed") throw new Error("503"); return read(id, version); } };
    await mount(f);
    expect(screen.getByTestId("take-sound-bed").textContent).toContain("could not be loaded");
    expect(screen.queryByTestId("take-sound-emitter-arrival")).toBeNull();
    down = false;
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByTestId("sound-panel");
    expect(screen.queryByTestId("take-sound-bed")).toBeNull();
  });

  it("lets only the last of two quick starts sound, and none after leaving the page (#1114)", async () => {
    const f = await fixture(), waiting: (() => void)[] = [], audios: ReturnType<typeof fakeAudio>[] = [];
    const createContext = () => {
      const a = fakeAudio();
      a.ctx.resume = () => new Promise<void>((r) => { waiting.push(r); });
      audios.push(a);
      return a.ctx;
    };
    const { unmount } = render(<TakeSoundView projectId={PROJECT} actorId={OWNER} take={f.take} {...f.ports} camera={{ position: [0, 1.6, 4], target: [0, 1.6, 0] }} createContext={createContext} isActivation={() => true} />);
    const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 20)));
    const play = await screen.findByRole("button", { name: "Play preview" });
    fireEvent.click(play);
    await settle();
    fireEvent.click(play);
    await settle();
    waiting.splice(0).forEach((r) => r());
    await screen.findByRole("button", { name: "Stop preview" });
    expect(audios.map((a) => a.closed)).toEqual([true, false]);
    // Echo and Arrival share one recording, so it is held once.
    expect(audios[1].log.filter((l) => l.startsWith("buffer("))).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: "Stop preview" }));
    fireEvent.click(await screen.findByRole("button", { name: "Play preview" }));
    await settle();
    unmount();
    waiting.forEach((r) => r());
    await settle();
    expect(audios.map((a) => a.closed)).toEqual([true, true, true]);
  });

  it("keeps a mute while another source is selected (8)", async () => {
    const f = await fixture();
    await mount(f);
    const muteArrival = screen.getByRole("button", { name: "Mute Arrival" });
    fireEvent.click(muteArrival);
    expect(muteArrival.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(
      within(screen.getByTestId("sound-emitter-emitter-dwell")).getByRole(
        "checkbox",
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "Solo selected" }));
    fireEvent.click(screen.getByRole("button", { name: "Solo Dwell" }));
    expect(
      screen
        .getByRole("button", { name: "Mute Arrival" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("stops the previous project's sources when the project changes (9)", async () => {
    const f = await fixture();
    const { audios, rerender, props } = await mount(f);
    fireEvent.click(screen.getByRole("button", { name: "Play preview" }));
    await screen.findByRole("button", { name: "Stop preview" });
    await act(async () =>
      rerender(<TakeSoundView projectId="proj_other" {...props} />),
    );
    await waitFor(() => expect(audios[0].closed).toBe(true));
    expect(
      audios[0].log.filter((l) => /^source\d+\.stop/.test(l)),
    ).toHaveLength(4);
    expect((await screen.findByRole("status")).textContent).toMatch(
      /another project/,
    );
  });
});

describe("saved mix exchange (21–30)", () => {
  async function exchange(
    f: Awaited<ReturnType<typeof fixture>>,
    actorId = OWNER,
  ) {
    const stem = (ref: StemReference) =>
      f.ports.releases
        .lookup(PROJECT, ref)
        .then((full) =>
          resolveStem(
            { actorId, projectId: PROJECT, reference: full ?? ref },
            f.s05.authority,
            f.s05.store,
          ),
        );
    return buildSoundExchange({
      take: f.take.identity,
      snapshot: f.snapshot,
      cues: [
        {
          id: "cue-arrival",
          emitterId: "emitter-arrival",
          tick: 0,
          kind: "start",
        },
        {
          id: "cue-transition",
          emitterId: "emitter-dwell",
          tick: TIME_BASE.ticksPerSecond,
          kind: "one_shot",
        },
      ],
      timeBase: TIME_BASE,
      stem,
    });
  }

  it("pins emitter IDs to the exported format version and refuses another version on read (21)", async () => {
    const f = await fixture();
    const x = await exchange(f);
    if (x.state !== "frozen") throw new Error(x.state);
    expect(x.manifest.format).toBe(SOUND_EXCHANGE);
    expect(x.manifest.emitters.map((e) => e.id)).toEqual(
      f.sound.emitters.map((e) => e.id),
    );
    const v2 = JSON.stringify({
      ...x.manifest,
      format: "scenographist.sound-layout/v2",
    });
    expect(await readSoundExchange(v2, { digest: x.digest })).toMatchObject({
      ok: false,
      reasons: [expect.stringMatching(/^format/)],
    });
  });

  it("keeps a sample-rate mismatch actionable, channel metadata, one digest per shared stem, distinct gains and the cue sheet on readback (23–27)", async () => {
    const f = await fixture();
    const x = await exchange(f);
    if (x.state !== "frozen") throw new Error(x.state);
    const read = await readSoundExchange(JSON.stringify(x.manifest), {
      digest: x.digest,
    });
    if (!read.ok) throw new Error(read.reasons.join());
    const m = read.manifest;
    const bed = m.stems.find((s) => s.assetId === "ast_bed")!;
    expect(bed).toMatchObject({
      sampleRate: 44100,
      channels: 2,
      channelOrder: ["L", "R"],
      frames: 9600,
    });
    expect(rateNotice(bed.sampleRate, 48000)).toEqual({
      ratio: { numerator: 160, denominator: 147 },
      message:
        "Stem at 44100 Hz plays at 48000 Hz through a 160/147 rate conversion.",
      action:
        "Release a 48000 Hz version of this stem to play it without conversion.",
    });
    expect(rateNotice(48000, 48000)).toBeNull();
    expect(m.stems.filter((s) => s.assetId === "ast_arrival")).toHaveLength(1);
    const shared = m.emitters.filter((e) => e.stem.assetId === "ast_arrival");
    expect(
      shared.map((e) => [
        e.id,
        e.stem.sha256 === f.arrival.reference.sha256,
        e.gainDb,
      ]),
    ).toEqual([
      ["emitter-arrival", true, -3],
      ["emitter-echo", true, -9],
    ]);
    expect(m.cues).toEqual([
      {
        id: "cue-arrival",
        emitterId: "emitter-arrival",
        tick: 0,
        kind: "start",
      },
      {
        id: "cue-transition",
        emitterId: "emitter-dwell",
        tick: TIME_BASE.ticksPerSecond,
        kind: "one_shot",
      },
    ]);
  });

  it("records expected Q1 sound evidence with audio onsets and the silent fallback, as a fixture, never a receiver pass (30, 91, 93)", async () => {
    const f = await fixture();
    const x = await exchange(f);
    if (x.state !== "frozen") throw new Error(x.state);
    const r = soundEvidence({
      exchange: x.manifest,
      release: "fixture",
      source: { kind: "fixture", name: "s10-take-scheduler", version: "1" },
      sampleRate: 48000,
      expectedOnsets: { "cue-arrival": 0, "cue-transition": 48000 },
      observedOnsets: { "cue-arrival": 0, "cue-transition": 48000 },
      observedPositions: {
        "emitter-arrival": { x: 0, y: 2, z: 0 },
        "emitter-echo": { x: 2, y: 2, z: 0 },
        "emitter-dwell": { x: 6, y: 2, z: 0 },
      },
      silentFallback: { audible: [0, 24000, 48000], silent: [0, 24000, 48000] },
    });
    expect(r).toMatchObject({
      target: "sound",
      takeId: "take-a",
      takeDigest: f.take.identity.digest,
      build: { worldRevision: 7 },
      source: { kind: "fixture" },
    });
    expect(r.identities).toEqual({
      emitters: ["bed", "emitter-arrival", "emitter-dwell", "emitter-echo"],
      cues: ["cue-arrival", "cue-transition"],
    });
    expect(r.checks.every((c) => c.pass)).toBe(true);
    expect(r.checks.map((c) => c.name)).toContain(
      "onset sample cue-transition @ 48000 Hz",
    );
    const late = soundEvidence({
      exchange: x.manifest,
      release: "fixture",
      source: r.source,
      sampleRate: 48000,
      expectedOnsets: { "cue-transition": 48000 },
      observedOnsets: { "cue-transition": 48001 },
    });
    expect(late.checks).toEqual([
      {
        name: "onset sample cue-transition @ 48000 Hz",
        expected: "48000",
        observed: "48001",
        tolerance: "0 samples",
        pass: false,
      },
    ]);
  });
});

describe("Q1 delivery checks (92, 94)", () => {
  it("names the first field where calibration and timeline revisions diverge", () => {
    const a = { takeId: "take-a", takeDigest: "d1", worldRevision: 7 };
    expect(firstRevisionMismatch(a, a)).toBeNull();
    expect(
      firstRevisionMismatch(a, { ...a, worldRevision: 8, takeDigest: "d2" }),
    ).toBe("takeDigest: calibration d1, timeline d2");
    expect(firstRevisionMismatch(a, { ...a, worldRevision: 8 })).toBe(
      "worldRevision: calibration 7, timeline 8",
    );
  });

  it("two offline runs give identical numeric samples", () => {
    expect(JSON.stringify(runOfflineFixture())).toBe(
      JSON.stringify(runOfflineFixture()),
    );
  });
});
