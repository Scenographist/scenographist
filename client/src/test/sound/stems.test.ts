/** #387 stem identity (checklist 1–10). Fixture results only; S05's real contract is pending. */
import { describe, expect, it } from "vitest";
import { sha256Hex } from "@shared/export/take-publication";
import {
  soundLayoutOf,
  soundscapeStatus,
  emptySoundLayout,
  type SoundLayout,
} from "@shared/sound/layout";
import {
  channelLayout,
  duration,
  normaliseRate,
  resolveStem,
} from "@shared/sound/stems";
import { readWavInfo } from "@shared/sound/wav";
import {
  MONO_IMPULSE,
  OUTSIDER,
  OWNER,
  PROJECT,
  STEREO_SILENCE,
  localS05,
  scene,
  stemAsset,
} from "./fixtures";

describe("reading S05 released references (1–3)", () => {
  it("resolves a released, owned stem bound to its digest", async () => {
    const a = await stemAsset("ast_click", MONO_IMPULSE());
    const { authority, store } = localS05([a]);
    const r = await resolveStem(
      { actorId: OWNER, projectId: PROJECT, reference: a.reference },
      authority,
      store,
    );
    expect(r.state).toBe("ready");
    if (r.state !== "ready") return;
    expect(r.stem.digest).toBe(a.reference.sha256);
    expect(r.stem.digest).toBe(await sha256Hex(a.bytes!));
    expect(r.stem.samples[0][0]).toBeCloseTo(0.5, 4);
  });

  it("asks S05 before reading bytes, and reads nothing for an outsider or another project", async () => {
    const a = await stemAsset("ast_click", MONO_IMPULSE());
    const s05 = localS05([a]);
    const outsider = await resolveStem(
      { actorId: OUTSIDER, projectId: PROJECT, reference: a.reference },
      s05.authority,
      s05.store,
    );
    expect(outsider).toMatchObject({
      state: "unauthorized",
      reason: "not_project_member",
    });
    const other = await resolveStem(
      { actorId: OWNER, projectId: "proj_other", reference: a.reference },
      s05.authority,
      s05.store,
    );
    expect(other).toMatchObject({
      state: "unauthorized",
      reason: "other_project",
    });
    expect(s05.calls).toEqual([`decide:${OUTSIDER}:ast_click@1`]);
  });

  it("refuses an unreleased version before decoding", async () => {
    const a = {
      ...(await stemAsset("ast_click", MONO_IMPULSE(), 48000, 2)),
      released: false,
    };
    const s05 = localS05([a]);
    const r = await resolveStem(
      { actorId: OWNER, projectId: PROJECT, reference: a.reference },
      s05.authority,
      s05.store,
    );
    expect(r).toMatchObject({
      state: "unauthorized",
      reason: "version_not_released",
    });
    expect(s05.calls.some((c) => c.startsWith("read:"))).toBe(false);
  });

  it("refuses a malformed reference without asking anyone", async () => {
    const s05 = localS05([]);
    const r = await resolveStem(
      {
        actorId: OWNER,
        projectId: PROJECT,
        reference: { assetId: "x", sha256: "abc" },
      },
      s05.authority,
      s05.store,
    );
    expect(r.state).toBe("invalid_reference");
    expect(s05.calls).toEqual([]);
  });
});

describe("missing and altered bytes (4–5)", () => {
  it("reports missing bytes with an action", async () => {
    const a = { ...(await stemAsset("ast_gone", MONO_IMPULSE())), bytes: null };
    const s05 = localS05([a]);
    const r = await resolveStem(
      { actorId: OWNER, projectId: PROJECT, reference: a.reference },
      s05.authority,
      s05.store,
    );
    expect(r.state).toBe("missing_bytes");
    if (r.state === "missing_bytes")
      expect(r.action).toMatch(/Upload this version again/);
  });

  it("never yields samples when one byte differs from the released digest", async () => {
    const a = await stemAsset("ast_click", MONO_IMPULSE());
    const tampered = a.bytes!.slice();
    tampered[tampered.length - 1] ^= 1;
    const s05 = localS05([{ ...a, bytes: tampered }]);
    const r = await resolveStem(
      { actorId: OWNER, projectId: PROJECT, reference: a.reference },
      s05.authority,
      s05.store,
    );
    expect(r.state).toBe("digest_mismatch");
    expect(r).not.toHaveProperty("stem");
    if (r.state === "digest_mismatch")
      expect(r.actual).toBe(await sha256Hex(tampered));
  });
});

describe("audio metadata (6–8)", () => {
  it("keeps the source rate and bytes; the playback ratio is metadata only", async () => {
    const a = await stemAsset("ast_44k", MONO_IMPULSE(), 44100);
    const before = await sha256Hex(a.bytes!);
    const s05 = localS05([a]);
    const r = await resolveStem(
      { actorId: OWNER, projectId: PROJECT, reference: a.reference },
      s05.authority,
      s05.store,
    );
    expect(r.state === "ready" && r.stem.sampleRate).toBe(44100);
    expect(await sha256Hex(a.bytes!)).toBe(before);
    expect(normaliseRate(44100, 48000)).toEqual({
      sourceRate: 44100,
      playbackRate: 48000,
      ratio: { numerator: 160, denominator: 147 },
    });
    expect(() => normaliseRate(44100.5, 48000)).toThrow();
  });

  it("maps channel counts to layouts and refuses others with an action", async () => {
    expect(channelLayout(1)).toBe("mono");
    expect(channelLayout(2)).toBe("stereo");
    expect(channelLayout(6)).toBeNull();
    const stereo = await stemAsset("ast_bed", STEREO_SILENCE());
    const six = await stemAsset(
      "ast_six",
      Array.from({ length: 6 }, () => new Float32Array(10)),
    );
    const s05 = localS05([stereo, six]);
    const r = await resolveStem(
      { actorId: OWNER, projectId: PROJECT, reference: stereo.reference },
      s05.authority,
      s05.store,
    );
    expect(r.state === "ready" && [r.stem.layout, r.stem.channelOrder]).toEqual(
      ["stereo", ["L", "R"]],
    );
    const r6 = await resolveStem(
      { actorId: OWNER, projectId: PROJECT, reference: six.reference },
      s05.authority,
      s05.store,
    );
    expect(r6).toMatchObject({
      state: "unsupported_audio",
      problem: "unsupported_channels",
    });
  });

  it("keeps duration as whole frames at an integer rate", async () => {
    const a = await stemAsset("ast_bed", STEREO_SILENCE(), 48000);
    const info = readWavInfo(a.bytes!);
    expect(info).toMatchObject({
      frames: 9600,
      sampleRate: 48000,
      channels: 2,
    });
    expect(duration(9600, 48000)).toEqual({
      frames: 9600,
      sampleRate: 48000,
      wholeSeconds: 0,
      remainderFrames: 9600,
    });
    expect(duration(96001, 48000)).toEqual({
      frames: 96001,
      sampleRate: 48000,
      wholeSeconds: 2,
      remainderFrames: 1,
    });
  });

  it("rejects a non-WAV file and an odd sample rate", async () => {
    expect(readWavInfo(new TextEncoder().encode("not audio at all"))).toEqual({
      problem: "not_wav",
    });
    const odd = await stemAsset("ast_odd", MONO_IMPULSE(), 12345);
    expect(readWavInfo(odd.bytes!)).toEqual({
      problem: "unsupported_sample_rate",
    });
  });
});

describe("silent versus unavailable, and older takes (9–10)", () => {
  const ref = { assetId: "ast_click", version: 1, sha256: "0".repeat(64) };
  const layout = (muted: boolean): SoundLayout => ({
    ...emptySoundLayout(),
    emitters: [
      { kind: "ambient", id: "bed", name: "Bed", stem: ref, gainDb: 0, muted },
    ],
  });

  it("an empty or all-muted layout is silent by design, not unavailable", () => {
    expect(
      soundscapeStatus(
        soundLayoutOf(scene([], emptySoundLayout())),
        () => false,
      ).state,
    ).toBe("silent");
    expect(
      soundscapeStatus(soundLayoutOf(scene([], layout(true))), () => false)
        .state,
    ).toBe("silent");
  });

  it("a placed source with no playable stem is unavailable and named", () => {
    const s = soundscapeStatus(
      soundLayoutOf(scene([], layout(false))),
      () => false,
    );
    expect(s).toMatchObject({ state: "unavailable", emitterIds: ["bed"] });
    expect(
      soundscapeStatus(soundLayoutOf(scene([], layout(false))), () => true)
        .state,
    ).toBe("ready");
  });

  it("an older take with no sound extension reads as no sound, not an error", () => {
    const old = scene([]);
    expect(old.settings).not.toHaveProperty("sound");
    expect(soundLayoutOf(old)).toEqual({ state: "absent" });
    expect(soundscapeStatus(soundLayoutOf(old), () => true).state).toBe(
      "no_sound",
    );
  });

  it("a corrupt saved layout is reported, never played", () => {
    const bad = scene([]);
    bad.settings.sound = { version: 1, emitters: "nope" };
    expect(soundscapeStatus(soundLayoutOf(bad), () => true).state).toBe(
      "invalid",
    );
  });
});
