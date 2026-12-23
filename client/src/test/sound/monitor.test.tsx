/** #387 monitor behaviour (18, 31–40). A recording fake stands in for browser audio: nothing is heard. */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SoundPanel } from "@/components/sound/sound-panel";
import { MONITOR_OPTIONS, startPreview } from "@/lib/sound/preview";
import {
  DEFAULT_DISTANCE,
  emptySoundLayout,
  placeEmitters,
  type SoundLayout,
} from "@shared/sound/layout";
import { listenerFromCamera } from "@shared/sound/listener";
import {
  audibility,
  checkEnvelope,
  planRamp,
  toggleSolo,
} from "@shared/sound/mix";
import type { ResolvedStem } from "@shared/sound/stems";
import { fakeAudio } from "./fake-audio";

afterEach(cleanup);

const ref = { assetId: "ast_click", version: 1, sha256: "b".repeat(64) };
const stem: ResolvedStem = {
  reference: {
    ...ref,
    projectId: "p",
    mediaType: "audio/wav",
    byteLength: 44 + 9600,
  },
  digest: ref.sha256,
  sampleRate: 48000,
  channels: 1,
  layout: "mono",
  channelOrder: ["C"],
  frames: 4800,
  encoding: "pcm-int",
  bitsPerSample: 16,
  samples: [new Float32Array(4800)],
};
const layout: SoundLayout = {
  ...emptySoundLayout(),
  emitters: [
    {
      kind: "point",
      id: "a",
      name: "Left post",
      stem: ref,
      anchorObjectId: null,
      position: { x: -2, y: 1.5, z: -2 },
      gainDb: 0,
      muted: false,
      distance: DEFAULT_DISTANCE,
    },
    {
      kind: "point",
      id: "b",
      name: "Right post",
      stem: ref,
      anchorObjectId: null,
      position: { x: 2, y: 1.5, z: -2 },
      gainDb: -6,
      muted: true,
      distance: DEFAULT_DISTANCE,
    },
    {
      kind: "ambient",
      id: "bed",
      name: "Room bed",
      stem: ref,
      gainDb: -12,
      muted: false,
    },
  ],
};
const listener = listenerFromCamera({
  position: [0, 1.6, 0],
  target: [0, 1.6, -1],
});
const start = (
  createContext: (() => ReturnType<typeof fakeAudio>["ctx"]) | null,
  isTrusted = true,
  mode: "stereo" | "headphones" = "stereo",
) =>
  startPreview({
    activation: { isTrusted },
    createContext,
    mode,
    emitters: layout.emitters,
    placed: placeEmitters(layout, []),
    stems: () => stem,
    listener,
  });

describe("preview graph (31–33)", () => {
  it("does nothing without a user activation", async () => {
    const a = fakeAudio();
    expect(await start(() => a.ctx, false)).toMatchObject({
      state: "needs_activation",
    });
    expect(a.log).toEqual([]);
  });

  it("routes point sources through a panner and the bed directly, all into one monitor gain", async () => {
    const a = fakeAudio();
    const r = await start(() => a.ctx);
    expect(r.state).toBe("playing");
    const toDestination = a.log.filter((l) => l.endsWith("->destination"));
    expect(toDestination).toEqual(["gain1->destination"]);
    const intoMonitor = a.log.filter((l) => l.endsWith("->gain1"));
    expect(intoMonitor).toEqual([
      "panner4->gain1",
      "panner7->gain1",
      "gain9->gain1",
    ]);
    expect(a.log.filter((l) => /source\d+\.start/.test(l))).toHaveLength(3);
  });

  it("states what each monitor option is and uses the matching panning model", async () => {
    expect(MONITOR_OPTIONS.stereo.description).toMatch(
      /Not checked on physical speakers/,
    );
    expect(MONITOR_OPTIONS.headphones.description).toMatch(
      /generic head model, not fitted to you\. Not checked on physical headphones/,
    );
    const a = fakeAudio();
    const panners: {
      panningModel: string;
      distanceModel: string;
      refDistance: number;
      maxDistance: number;
    }[] = [];
    const create = a.ctx.createPanner.bind(a.ctx);
    Object.assign(a.ctx, {
      createPanner: () => {
        const p = create();
        panners.push(p);
        return p;
      },
    });
    await start(() => a.ctx, true, "headphones");
    expect(
      panners.map((p) => [
        p.panningModel,
        p.distanceModel,
        p.refDistance,
        p.maxDistance,
      ]),
    ).toEqual([
      ["HRTF", "inverse", 1, 50],
      ["HRTF", "inverse", 1, 50],
    ]);
  });
});

describe("mute, solo and ramps (34–38)", () => {
  it("solo is deterministic for several selected emitters and leaving it restores saved mutes", () => {
    const ems = layout.emitters;
    const soloed = toggleSolo(new Set(), ["bed", "a"]);
    expect(Array.from(soloed).sort()).toEqual(["a", "bed"]);
    expect(
      audibility(ems, soloed).map((x) => [x.emitterId, x.audible]),
    ).toEqual([
      ["a", true],
      ["b", false],
      ["bed", true],
    ]);
    expect(audibility([...ems].reverse(), soloed)).toEqual(
      audibility(ems, soloed),
    );
    const left = toggleSolo(soloed, ["bed", "a"]);
    expect(left.size).toBe(0);
    expect(
      audibility(ems, left).find((x) => x.emitterId === "b"),
    ).toMatchObject({ audible: false, reason: "muted" });
    // Soloing a muted emitter does not unmute it.
    expect(
      audibility(ems, ["b"]).find((x) => x.emitterId === "b"),
    ).toMatchObject({ audible: false, reason: "muted" });
    // A stale solo for a deleted emitter does not silence the rest.
    expect(
      audibility(ems, ["gone"])
        .filter((x) => x.audible)
        .map((x) => x.emitterId),
    ).toEqual(["a", "bed"]);
  });

  it("changes gain with a ramp, never a step", async () => {
    const a = fakeAudio();
    const r = await start(() => a.ctx);
    if (r.state !== "playing") throw new Error("not playing");
    a.advance(1);
    a.log.length = 0;
    r.preview.setMuted("a", true);
    // Source "a" is the first voice: source2 -> gain3 -> panner4.
    const gain = a.log.filter((l) => l.startsWith("gain3.gain"));
    expect(gain).toEqual([
      "gain3.gain.cancel(1)",
      "gain3.gain.set(1@1)",
      "gain3.gain.ramp(0@1.01)",
    ]);
    // Every set re-asserts the current value and is followed by a ramp on the same parameter.
    a.log.forEach((l, i) => {
      const m = /^(gain\d+\.gain)\.set\(/.exec(l);
      if (m)
        expect(a.log[i + 1]).toMatch(
          new RegExp(`^${m[1].replace(".", "\\.")}\\.ramp\\(`),
        );
    });
  });

  it("reverses a still-running ramp from its absolute-time value instead of its target", async () => {
    const a = fakeAudio();
    const r = await start(() => a.ctx);
    if (r.state !== "playing") throw new Error("not playing");
    a.advance(.005);
    a.log.length = 0;
    r.preview.setMuted("a", true);
    expect(a.log.filter(l => l.startsWith("gain3.gain"))).toEqual([
      "gain3.gain.cancel(0.005)", "gain3.gain.set(0.5@0.005)", "gain3.gain.ramp(0@0.015)",
    ]);
    a.advance(.0025);
    a.log.length = 0;
    r.preview.setMuted("a", false);
    expect(a.log.filter(l => l.startsWith("gain3.gain"))).toEqual([
      "gain3.gain.cancel(0.0075)", "gain3.gain.set(0.375@0.0075)", "gain3.gain.ramp(1@0.0175)",
    ]);
    await r.preview.dispose();
  });

  it("refuses non-finite envelope and ramp values", () => {
    expect(
      checkEnvelope([
        { tick: 0, gain: 1 },
        { tick: 10, gain: Number.NaN },
      ]),
    ).toMatchObject({ ok: false });
    expect(checkEnvelope([{ tick: 0, gain: Infinity }])).toMatchObject({
      ok: false,
    });
    expect(
      checkEnvelope([
        { tick: 5, gain: 1 },
        { tick: 5, gain: 0 },
      ]),
    ).toMatchObject({
      ok: false,
      message: expect.stringMatching(/strictly increase/),
    });
    expect(() => planRamp(1, Number.NaN, 0)).toThrow(/finite/);
    expect(() => planRamp(Infinity, 0, 0)).toThrow(/finite/);
    expect(planRamp(1, 0, 2, 0)).toEqual({
      from: 1,
      to: 0,
      startTime: 2,
      endTime: 2.01,
    });
  });
});

describe("teardown and unavailable audio (39–40)", () => {
  it("stops, disconnects and closes everything once", async () => {
    const a = fakeAudio();
    const r = await start(() => a.ctx);
    if (r.state !== "playing") throw new Error("not playing");
    await r.preview.dispose();
    await r.preview.dispose();
    expect(a.connected.size).toBe(0);
    expect(a.log.filter((l) => l === "close")).toHaveLength(1);
    expect(a.log.filter((l) => /source\d+\.stop/.test(l))).toHaveLength(3);
  });

  it("reports unavailable audio without throwing", async () => {
    expect(await start(null)).toMatchObject({ state: "unavailable" });
    expect(
      await start(() => {
        throw new Error("blocked");
      }),
    ).toMatchObject({ state: "unavailable" });
  });
});

describe("sound panel (18, 34, 39, 40)", () => {
  function setup(
    createContext: (() => ReturnType<typeof fakeAudio>["ctx"]) | null,
  ) {
    let current = layout;
    const changes: SoundLayout[] = [];
    const utils = render(
      <SoundPanel
        layout={current}
        onChange={(n) => {
          current = n;
          changes.push(n);
        }}
        objects={[]}
        camera={{ position: [0, 1.6, 0], target: [0, 1.6, -1] }}
        stemFor={() => stem}
        createContext={createContext}
        isActivation={() => true}
      />,
    );
    return { ...utils, changes };
  }

  it("edits a source position numerically and refuses an invalid value with a message", () => {
    const { changes } = setup(null);
    const item = screen.getByTestId("sound-emitter-a");
    const [x] = within(item).getAllByRole("spinbutton");
    fireEvent.change(x, { target: { value: "3.5" } });
    fireEvent.blur(x);
    expect(changes.at(-1)!.emitters[0]).toMatchObject({
      position: { x: 3.5, y: 1.5, z: -2 },
    });
    fireEvent.change(x, { target: { value: "20000" } });
    fireEvent.blur(x);
    expect(within(item).getByText(/^x:/)).toBeTruthy();
    expect(x.getAttribute("aria-invalid")).toBe("true");
    expect(changes).toHaveLength(1);
  });

  it("exposes mute and solo as pressed buttons", () => {
    const { changes } = setup(null);
    const muteB = screen.getByRole("button", { name: "Mute Right post" });
    expect(muteB.getAttribute("aria-pressed")).toBe("true");
    const muteA = screen.getByRole("button", { name: "Mute Left post" });
    expect(muteA.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(muteA);
    expect(changes.at(-1)!.emitters.find((e) => e.id === "a")!.muted).toBe(
      true,
    );
    const soloA = screen.getByRole("button", { name: "Solo Left post" });
    fireEvent.click(soloA);
    expect(soloA.getAttribute("aria-pressed")).toBe("true");
  });

  it("stays usable with no browser audio: the preview says so and editing still works", async () => {
    const { changes } = setup(null);
    fireEvent.click(screen.getByRole("button", { name: "Play preview" }));
    expect(
      await screen.findByText(
        /Browser audio is unavailable here\. Editing and the silent preview still work\./,
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Mute Left post" }));
    expect(changes).toHaveLength(1);
    expect(screen.getByText(/Room acoustics: unmeasured/)).toBeTruthy();
  });

  it("releases audio when the panel closes", async () => {
    const a = fakeAudio();
    const { unmount } = setup(() => a.ctx);
    fireEvent.click(screen.getByRole("button", { name: "Play preview" }));
    expect(
      await screen.findByRole("button", { name: "Stop preview" }),
    ).toBeTruthy();
    unmount();
    await Promise.resolve();
    expect(a.closed).toBe(true);
    expect(a.connected.size).toBe(0);
  });
});
