/** #387 frozen exchange (61–69). S05's take digest and asset authority are local stand-ins. */
import { describe, expect, it } from "vitest";
import {
  buildSoundExchange,
  compareExchanges,
  localTakeIdentity,
  readSoundExchange,
  SOUND_EXCHANGE,
} from "@shared/sound/exchange";
import {
  DEFAULT_DISTANCE,
  emptySoundLayout,
  setEmitterPosition,
  type SoundLayout,
} from "@shared/sound/layout";
import { encodeProxy } from "@shared/sound/proxy";
import { resolveStem } from "@shared/sound/stems";
import type { StemReference } from "@shared/sound/ports";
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
} from "./fixtures";

async function fixture() {
  const click = await stemAsset("ast_click", MONO_IMPULSE());
  const bed = await stemAsset("ast_bed", STEREO_SILENCE(), 44100);
  const s05 = localS05([click, bed]);
  const sound: SoundLayout = {
    ...emptySoundLayout(),
    emitters: [
      {
        kind: "point",
        id: "src_cart",
        name: "Cart",
        stem: {
          assetId: "ast_click",
          version: 1,
          sha256: click.reference.sha256,
        },
        anchorObjectId: "cart",
        position: { x: 0, y: 1, z: 0 },
        gainDb: -3,
        muted: false,
        distance: DEFAULT_DISTANCE,
      },
      {
        kind: "point",
        id: "src_post",
        name: "Post",
        stem: {
          assetId: "ast_click",
          version: 1,
          sha256: click.reference.sha256,
        },
        anchorObjectId: null,
        position: { x: 3, y: 1.5, z: -2 },
        gainDb: 0,
        muted: true,
        distance: DEFAULT_DISTANCE,
      },
      {
        kind: "ambient",
        id: "bed",
        name: "Bed",
        stem: { assetId: "ast_bed", version: 1, sha256: bed.reference.sha256 },
        gainDb: -12,
        muted: false,
      },
    ],
  };
  const frozen = scene([object("cart", { x: -2, y: 0.5, z: 1 })], sound);
  const cues = [
    { id: "sync", emitterId: "src_post", tick: 0, kind: "one_shot" as const },
    { id: "bed_in", emitterId: "bed", tick: 0, kind: "start" as const },
    {
      id: "cart_hit",
      emitterId: "src_cart",
      tick: 600000,
      kind: "one_shot" as const,
    },
  ];
  const resolverFor = (actorId: string) => async (ref: StemReference) => {
    const full = [click, bed].find(
      (a) =>
        a.reference.assetId === ref.assetId &&
        a.reference.version === ref.version,
    )?.reference;
    return resolveStem(
      { actorId, projectId: PROJECT, reference: full ?? ref },
      s05.authority,
      s05.store,
    );
  };
  const build = async (snapshot = frozen, actorId = OWNER) =>
    buildSoundExchange({
      take: await localTakeIdentity("take_a", snapshot),
      snapshot,
      cues,
      timeBase: TIME_BASE,
      stem: resolverFor(actorId),
    });
  return { click, bed, frozen, sound, build, cues };
}

describe("frozen sound exchange", () => {
  it("is keyed by the take digest and carries IDs, world transforms, units, stems and tick cues (61–65)", async () => {
    const { build, frozen, click, bed } = await fixture();
    const a = await build();
    if (a.state !== "frozen") throw new Error(JSON.stringify(a));
    const m = a.manifest;
    expect(m.format).toBe(SOUND_EXCHANGE);
    expect(m.take).toEqual(await localTakeIdentity("take_a", frozen));
    expect(m.frame).toEqual({
      units: "metres",
      upAxis: "Y",
      handedness: "right",
    });
    expect(m.roomAcoustics).toBe("unmeasured");
    expect(m.emitters.map((e) => [e.id, e.position_m])).toEqual([
      ["src_cart", { x: -2, y: 1.5, z: 1 }],
      ["src_post", { x: 3, y: 1.5, z: -2 }],
      ["bed", null],
    ]);
    expect(m.stems).toEqual([
      {
        assetId: "ast_bed",
        version: 1,
        sha256: bed.reference.sha256,
        mediaType: "audio/wav",
        byteLength: bed.reference.byteLength,
        channels: 2,
        channelOrder: ["L", "R"],
        sampleRate: 44100,
        frames: 9600,
      },
      {
        assetId: "ast_click",
        version: 1,
        sha256: click.reference.sha256,
        mediaType: "audio/wav",
        byteLength: click.reference.byteLength,
        channels: 1,
        channelOrder: ["C"],
        sampleRate: 48000,
        frames: 4800,
      },
    ]);
    expect(m.timeBase).toEqual(TIME_BASE);
    expect(m.cues.map((c) => [c.id, c.tick])).toEqual([
      ["bed_in", 0],
      ["sync", 0],
      ["cart_hit", 600000],
    ]);
    expect(a.exchangeId).toBe(`snd_${a.digest.slice(0, 24)}`);
  });

  it("reads back independently, with stem bytes, and refuses a tampered copy (66)", async () => {
    const { build, click, bed } = await fixture();
    const a = await build();
    if (a.state !== "frozen") throw new Error("not frozen");
    const text = JSON.stringify(a.manifest);
    const bytes = (ref: StemReference) =>
      [click, bed].find((x) => x.reference.assetId === ref.assetId)?.bytes ??
      null;
    expect(
      await readSoundExchange(text, { digest: a.digest }, bytes),
    ).toMatchObject({ ok: true });
    const moved = text.replace('"x":3', '"x":3.5');
    expect(await readSoundExchange(moved, { digest: a.digest })).toMatchObject({
      ok: false,
      reasons: [expect.stringMatching(/manifest hashes to/)],
    });
    const swapped = (ref: StemReference) =>
      ref.assetId === "ast_bed" ? click.bytes : bytes(ref);
    expect(
      await readSoundExchange(text, { digest: a.digest }, swapped),
    ).toMatchObject({ ok: false, reasons: ["ast_bed@1: bytes do not match"] });
    expect(await readSoundExchange("{", { digest: a.digest })).toEqual({
      ok: false,
      reasons: ["not JSON"],
    });
  });

  it("re-freezing take A after the live mix changes gives the same exchange (67)", async () => {
    const { build, frozen } = await fixture();
    const first = await build();
    const live = structuredClone(frozen);
    live.settings.sound = setEmitterPosition(
      live.settings.sound as SoundLayout,
      "src_post",
      { x: -8, y: 1, z: 0 },
    );
    live.objects[0].position.x = 6;
    const again = await build(frozen);
    if (first.state !== "frozen" || again.state !== "frozen")
      throw new Error("not frozen");
    expect(again.digest).toBe(first.digest);
    expect(frozen.objects[0].position.x).toBe(-2);
    const fromLive = await build(live);
    expect(fromLive.state === "frozen" && fromLive.digest).not.toBe(
      first.digest,
    );
  });

  it("mix B with one source moved keeps every emitter ID and reports only that move (68)", async () => {
    const { build, frozen } = await fixture();
    const b = structuredClone(frozen);
    b.settings.sound = setEmitterPosition(
      b.settings.sound as SoundLayout,
      "src_post",
      { x: 3, y: 1.5, z: -4 },
    );
    const [ea, eb] = [await build(), await build(b)];
    if (ea.state !== "frozen" || eb.state !== "frozen")
      throw new Error("not frozen");
    expect(compareExchanges(ea.manifest, eb.manifest)).toEqual({
      sameEmitterIds: true,
      moved: [{ id: "src_post", delta: { x: 0, y: 0, z: -2 } }],
    });
    expect(eb.manifest.take.digest).not.toBe(ea.manifest.take.digest);
  });

  it("fails closed for an unauthorised actor, a removed anchor or a missing stem (69)", async () => {
    const { build, frozen } = await fixture();
    expect(await build(frozen, OUTSIDER)).toEqual({
      state: "refused",
      reasons: ["ast_bed@1: unauthorized", "ast_click@1: unauthorized"],
    });
    const noAnchor = structuredClone(frozen);
    noAnchor.objects = [];
    expect(await build(noAnchor)).toEqual({
      state: "refused",
      reasons: ["src_cart: anchor cart was removed"],
    });
    const wrongDigest = structuredClone(frozen);
    (wrongDigest.settings.sound as SoundLayout).emitters[2].stem.sha256 =
      "f".repeat(64);
    const r = await build(wrongDigest);
    expect(r.state).toBe("refused");
    const none = scene([]);
    expect(await build(none)).toMatchObject({ state: "no_sound" });
  });

  it("refuses the small copies a browser plays (#1209)", async () => {
    const { frozen, cues, click, bed } = await fixture(), s05 = localS05([click, bed]);
    const tone = new Float32Array(960), bytes = encodeProxy([tone], 48_000);
    const store = { ...s05.store, preview: async (assetId: string) => ({ sha256: (assetId === "ast_bed" ? bed : click).reference.sha256, bytes }) };
    expect(await buildSoundExchange({
      take: await localTakeIdentity("take_a", frozen), snapshot: frozen, cues, timeBase: TIME_BASE,
      stem: (ref) => resolveStem({ actorId: OWNER, projectId: PROJECT, reference: [click, bed].find((a) => a.reference.assetId === ref.assetId)!.reference }, s05.authority, store),
    })).toMatchObject({ state: "refused", reasons: [expect.stringContaining("ast_bed@1: only the small copy"), expect.stringContaining("ast_click@1: only the small copy")] });
  });
});
