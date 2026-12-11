/** #387 source placement (11–17, 19–20) and listener/attenuation (21–30). Numeric fixtures only. */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_DISTANCE,
  emptySoundLayout,
  placeEmitters,
  setEmitterMuted,
  setEmitterPosition,
  soundLayoutSchema,
  toListenerSpace,
  validateTransform,
  type SoundLayout,
} from "@shared/sound/layout";
import { audibility } from "@shared/sound/mix";
import {
  ROOM_ACOUSTICS,
  distanceGain,
  equalPowerPan,
  listenerFromCamera,
  spatialise,
} from "@shared/sound/listener";
import { object } from "./fixtures";

const ref = { assetId: "ast_click", version: 1, sha256: "a".repeat(64) };
const point = (
  id: string,
  position = { x: 0, y: 1.5, z: 0 },
  anchorObjectId: string | null = null,
) => ({
  kind: "point" as const,
  id,
  name: id,
  stem: ref,
  anchorObjectId,
  position,
  gainDb: 0,
  muted: false,
  distance: DEFAULT_DISTANCE,
});
const layoutOf = (...emitters: SoundLayout["emitters"]): SoundLayout =>
  soundLayoutSchema.parse({ ...emptySoundLayout(), emitters });

describe("emitters (11–12)", () => {
  it("keeps stable emitter IDs and refuses duplicates", () => {
    expect(
      layoutOf(point("src_a"), point("src_b")).emitters.map((e) => e.id),
    ).toEqual(["src_a", "src_b"]);
    expect(() => layoutOf(point("src_a"), point("src_a"))).toThrow(
      /Duplicate emitter ID/,
    );
    expect(() => layoutOf(point(" src_a"))).toThrow();
  });

  it("an ambient bed has no position and no attenuation", () => {
    const l = layoutOf({
      kind: "ambient",
      id: "bed",
      name: "Bed",
      stem: ref,
      gainDb: -6,
      muted: false,
    });
    expect(placeEmitters(l, [])).toEqual([
      { emitterId: "bed", state: "ambient", kind: "ambient" },
    ]);
    expect(() =>
      soundLayoutSchema.parse({
        ...l,
        emitters: [{ ...l.emitters[0], position: { x: 1, y: 0, z: 0 } }],
      }),
    ).toThrow();
  });
});

describe("transforms, axes and units (13–15)", () => {
  it("refuses a non-finite or out-of-range component, naming it", () => {
    expect(validateTransform({ x: 1, y: Number.NaN, z: 0 })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/^y:/),
    });
    expect(validateTransform({ x: 1e5, y: 0, z: 0 })).toMatchObject({
      ok: false,
      message: expect.stringMatching(/^x:/),
    });
    expect(validateTransform({ x: 1, y: 2 })).toMatchObject({ ok: false });
    expect(validateTransform({ x: 1, y: 2, z: 3 })).toEqual({
      ok: true,
      value: { x: 1, y: 2, z: 3 },
    });
  });

  it("keeps the frozen Y-up metre frame and converts declared units into listener metres", () => {
    const yUp = { units: "m", upAxis: "Y", handedness: "right" };
    expect(toListenerSpace({ x: 1, y: 2, z: 3 }, yUp)).toEqual({
      x: 1,
      y: 2,
      z: 3,
    });
    expect(
      toListenerSpace({ x: 1000, y: 2000, z: -500 }, { ...yUp, units: "mm" }),
    ).toEqual({ x: 1, y: 2, z: -0.5 });
    // Z-up millimetres (as the STEP/IFC writers use) back to Y up: (x, y, z) -> (x, z, -y).
    const back = toListenerSpace(
      { x: -3000, y: 1500, z: 1900 },
      { units: "mm", upAxis: "Z", handedness: "right" },
    );
    expect(back.x).toBeCloseTo(-3, 12);
    expect(back.y).toBeCloseTo(1.9, 12);
    expect(back.z).toBeCloseTo(-1.5, 12);
    expect(() =>
      toListenerSpace({ x: 0, y: 0, z: 0 }, { ...yUp, units: "furlong" }),
    ).toThrow(/Unsupported length unit/);
    expect(() =>
      toListenerSpace({ x: 0, y: 0, z: 0 }, { ...yUp, upAxis: "X" }),
    ).toThrow(/up axis/);
    expect(() =>
      toListenerSpace({ x: 0, y: 0, z: 0 }, { ...yUp, handedness: "left" }),
    ).toThrow(/right-handed/);
  });
});

describe("anchored sources (16–17)", () => {
  const l = layoutOf(point("src_on_cart", { x: 1, y: 0, z: 0 }, "cart"));

  it("follows a moved and turned anchor object", () => {
    const [a] = placeEmitters(l, [object("cart", { x: 2, y: 0.5, z: -1 })]);
    expect(a).toMatchObject({
      state: "placed",
      position: { x: 3, y: 0.5, z: -1 },
    });
    const [b] = placeEmitters(l, [
      object("cart", { x: 5, y: 0.5, z: 0 }, { x: 0, y: 90, z: 0 }),
    ]);
    if (b.state !== "placed") throw new Error("not placed");
    // +X offset turned 90° about Y points to −Z.
    expect(b.position.x).toBeCloseTo(5, 12);
    expect(b.position.z).toBeCloseTo(-1, 12);
  });

  it("stops and explains when its anchor is removed, instead of jumping to the offset or origin", () => {
    const [p] = placeEmitters(l, [object("other", { x: 0, y: 0, z: 0 })]);
    expect(p).toMatchObject({
      state: "anchor_missing",
      anchorObjectId: "cart",
    });
    expect(p).not.toHaveProperty("position");
  });
});

describe("one stem, two independent emitters (19–20)", () => {
  it("lets two emitters share a stem and mutes only one", () => {
    const l = layoutOf(
      point("left_speaker", { x: -2, y: 1.5, z: 0 }),
      point("right_speaker", { x: 2, y: 1.5, z: 0 }),
    );
    expect(l.emitters[0].stem).toEqual(l.emitters[1].stem);
    const muted = setEmitterMuted(l, "left_speaker", true);
    expect(audibility(muted.emitters, [])).toEqual([
      { emitterId: "left_speaker", audible: false, reason: "muted" },
      { emitterId: "right_speaker", audible: true, reason: "playing" },
    ]);
    expect(l.emitters[0].muted).toBe(false);
  });

  it("moves one emitter numerically without touching the other, and refuses bad input", () => {
    const l = layoutOf(point("a"), point("b"));
    const moved = setEmitterPosition(l, "a", { x: 4, y: 1, z: -2 });
    expect(moved.emitters[0]).toMatchObject({
      position: { x: 4, y: 1, z: -2 },
    });
    expect(moved.emitters[1]).toEqual(l.emitters[1]);
    expect(() =>
      setEmitterPosition(l, "a", { x: Infinity, y: 0, z: 0 }),
    ).toThrow(/x:/);
  });
});

describe("listener pose (21–24)", () => {
  it("reads the takes camera ([x,y,z] arrays) and normalises forward and up", () => {
    const p = listenerFromCamera({
      position: [0, 1.6, 5],
      target: [0, 1.6, 0],
    });
    expect(p.forward).toEqual({ x: 0, y: 0, z: -1 });
    expect(p.up).toEqual({ x: 0, y: 1, z: 0 });
    expect(p.right.x).toBeCloseTo(1, 12);
    expect(p.degenerate).toBeNull();
    const tilted = listenerFromCamera({
      position: { x: 0, y: 0, z: 0 },
      target: { x: 0, y: 3, z: -4 },
    });
    expect(
      Math.hypot(tilted.forward.x, tilted.forward.y, tilted.forward.z),
    ).toBeCloseTo(1, 12);
    expect(
      tilted.forward.y * tilted.up.y + tilted.forward.z * tilted.up.z,
    ).toBeCloseTo(0, 12);
  });

  it("falls back explicitly on degenerate orientation and keeps every gain finite", () => {
    const same = listenerFromCamera({ position: [1, 1, 1], target: [1, 1, 1] });
    expect(same.degenerate).toBe("no_forward");
    const straightUp = listenerFromCamera({
      position: [0, 0, 0],
      target: [0, 5, 0],
    });
    expect(straightUp.degenerate).toBe("up_parallel_to_forward");
    const bad = listenerFromCamera({
      position: [Number.NaN, 0, 0],
      target: [0, 0, 0],
    });
    expect(bad.degenerate).toBe("non_finite");
    for (const pose of [same, straightUp, bad]) {
      const s = spatialise(pose, { x: 2, y: 0, z: 0 }, DEFAULT_DISTANCE);
      expect([s.gain, s.left, s.right, s.pan].every(Number.isFinite)).toBe(
        true,
      );
    }
  });

  it("turning around a stationary source swaps its side", () => {
    const source = { x: 3, y: 1.6, z: 0 };
    const facingNorth = listenerFromCamera({
      position: [0, 1.6, 0],
      target: [0, 1.6, -1],
    });
    const facingSouth = listenerFromCamera({
      position: [0, 1.6, 0],
      target: [0, 1.6, 1],
    });
    const a = spatialise(facingNorth, source, DEFAULT_DISTANCE);
    const b = spatialise(facingSouth, source, DEFAULT_DISTANCE);
    expect(a.pan).toBeCloseTo(1, 12);
    expect(b.pan).toBeCloseTo(-1, 12);
    expect(a.gain).toBe(b.gain);
    const quarter = spatialise(
      listenerFromCamera({ position: [0, 1.6, 0], target: [1, 1.6, 0] }),
      source,
      DEFAULT_DISTANCE,
    );
    expect(quarter.pan).toBeCloseTo(0, 12);
  });
});

describe("distance curve (25–29)", () => {
  const model = { refDistanceM: 1, maxDistanceM: 20, rolloff: 1 };
  it("is 1 at the reference distance and inside it, including coincident source and listener", () => {
    expect(distanceGain(1, model)).toBe(1);
    expect(distanceGain(0.25, model)).toBe(1);
    expect(distanceGain(0, model)).toBe(1);
    const at = spatialise(
      listenerFromCamera({ position: [0, 0, 0], target: [0, 0, -1] }),
      { x: 0, y: 0, z: 0 },
      model,
    );
    expect(at).toMatchObject({ distanceM: 0, pan: 0, gain: 1 });
  });

  it("halves at twice the reference and holds at the far limit", () => {
    expect(distanceGain(2, model)).toBe(0.5);
    expect(distanceGain(20, model)).toBeCloseTo(1 / 20, 15);
    expect(distanceGain(1000, model)).toBe(distanceGain(20, model));
    expect(() => distanceGain(-1, model)).toThrow();
    expect(() => distanceGain(Number.NaN, model)).toThrow();
  });

  it("a moving listener and a fixed one hear the same at the same position", () => {
    const source = { x: -2, y: 1, z: -3 };
    const path = [0, 1, 2, 3].map((t) =>
      listenerFromCamera({ position: [t, 1, 0], target: [t, 1, -1] }),
    );
    const fixed = listenerFromCamera({
      position: [2, 1, 0],
      target: [2, 1, -1],
    });
    expect(spatialise(path[2], source, model)).toEqual(
      spatialise(fixed, source, model),
    );
  });

  it("equal-power panning keeps total power constant", () => {
    for (const p of [-1, -0.5, 0, 0.3, 1]) {
      const { left, right } = equalPowerPan(p);
      expect(left * left + right * right).toBeCloseTo(1, 12);
    }
  });
});

describe("room acoustics (30)", () => {
  it("is labelled unmeasured", () => {
    expect(ROOM_ACOUSTICS.state).toBe("unmeasured");
    expect(ROOM_ACOUSTICS.note).toMatch(
      /no reflections, reverberation or room measurement/,
    );
  });
});
