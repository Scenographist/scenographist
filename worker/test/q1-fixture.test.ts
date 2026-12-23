/**
 * #150 Q1 shared fixture identities (tasks 11–20). Checks the canonical IDs
 * against the base museum.json, checks the transition arithmetic independently
 * and through Session 09's landed tick model (#397), and refuses receipts that
 * mix older program fixtures with the Q1 take.
 */
import { describe, expect, it } from "vitest";
import museum from "../../tests/fixtures/experience/museum.json";
import { threeRoomScene, threeRoomScore } from "../../tests/fixtures/playback/three-room";
import { framesToTicks, seconds, ticksToFrames, TICKS_PER_SECOND } from "../../shared/playback/ticks";
import { HOLD_SECONDS, q1Trace } from "../../shared/playback/q1-trace";
import { mul, parseDecimal, sub, toFixed } from "../../shared/pricing/exact";
import { Q1_FIXTURE, RETIRED_FOR_Q1, fixtureClaimProblems, q1Identities } from "../../shared/acceptance/q1-fixture";

const F = Q1_FIXTURE;

describe("Q1 canonical fixture identities (#150 11–20)", () => {
  it("keeps the base installer fixture's scene, zone, route and object IDs", () => {
    expect(museum.scene.id).toBe(F.base.sceneId);
    expect(museum.scene.objects.map((o: { id: string }) => o.id).sort()).toEqual([...F.baseObjects].sort());
    expect(museum.plan.zones.map((z: { id: string }) => z.id)).toEqual([...F.zones]);
    const route = museum.plan.routes.find((r: { id: string }) => r.id === F.route.id);
    expect(route).toBeTruthy();
    expect(String(route!.targetWidthM)).toBe(F.route.targetWidthM);
  });

  it("the route visits only fixture zones and repeats one room", () => {
    expect(F.route.visits.every((z) => (F.zones as readonly string[]).includes(z))).toBe(true);
    expect(new Set(F.route.visits).size).toBeLessThan(F.route.visits.length);
  });

  it("every stable ID is unique across kinds", () => {
    const all = Object.values(q1Identities()).flat();
    expect(new Set(all).size).toBe(all.length);
    expect(q1Identities().emitters).toHaveLength(2);
    expect(q1Identities().cameras).toHaveLength(2);
    expect(F.exhibits.instances).toHaveLength(2);
  });

  it("every emitter is anchored to a fixture object", () => {
    const objects = q1Identities().objects as string[];
    for (const e of F.emitters) expect(objects).toContain(e.anchorObjectId);
  });

  it("the framed opening volume is 0.300 m³ for A and 0.270 m³ for B by independent arithmetic", () => {
    const { outer, aperture } = F.opening;
    const vol = (a: { w: string; h: string }) =>
      sub(mul(mul(parseDecimal(outer.w), parseDecimal(outer.h)), parseDecimal(outer.d)), mul(mul(parseDecimal(a.w), parseDecimal(a.h)), parseDecimal(outer.d)));
    expect(toFixed(vol(aperture.A), 3)).toBe(F.opening.volume.A);
    expect(toFixed(vol(aperture.B), 3)).toBe(F.opening.volume.B);
    // Plain integer arithmetic in millimetres, as a second derivation: 3000·2000·100 − 2000·1500·100 = 3.0e8 mm³.
    expect(3000 * 2000 * 100 - 2000 * 1500 * 100).toBe(300_000_000);
    expect(3000 * 2000 * 100 - 2200 * 1500 * 100).toBe(270_000_000);
  });

  it("the transition is 48 frames at 24 fps, through independent arithmetic and the landed tick model", () => {
    const t = F.transition;
    const frames = t.frames.last - t.frames.first + 1;
    expect(frames).toBe(48);
    expect(frames / (t.rate.num / t.rate.den)).toBe(2); // seconds
    // S09's #397 ticks: the 48th frame boundary is exactly 2 s, and 1 s is frame 24.
    expect(framesToTicks(frames, t.rate)).toBe(seconds(2));
    expect(framesToTicks(frames, t.rate)).toBe(2 * TICKS_PER_SECOND);
    expect(ticksToFrames(seconds(t.bShiftSeconds), t.rate)).toBe(24);
    // B's one-second shift is 24 frames and 48,000 samples (#150 A/B proof).
    expect(t.bShiftSeconds * t.audioSampleRate).toBe(48_000);
    expect(t.bShiftSeconds * t.rate.num / t.rate.den).toBe(24);
  });

  it("pins the hold: 1 s for A and 2 s for B, in frames, samples and ticks", () => {
    const { hold, rate, audioSampleRate, bShiftSeconds } = F.transition;
    expect(hold.A).toEqual({ seconds: 1, frame: 24, sample: 48_000 });
    expect(hold.B).toEqual({ seconds: 2, frame: 48, sample: 96_000 });
    expect(hold.B.seconds - hold.A.seconds).toBe(bShiftSeconds);
    for (const h of [hold.A, hold.B]) {
      expect(ticksToFrames(seconds(h.seconds), rate)).toBe(h.frame);
      expect(h.seconds * audioSampleRate).toBe(h.sample);
    }
  });

  it("S09's landed trace holds and fades as pinned, for both takes", async () => {
    const { hold, fade, cue, frames } = F.transition;
    expect(fade.frames).toBe(frames.last - frames.first + 1);
    for (const take of ["A", "B"] as const) {
      expect(HOLD_SECONDS[take]).toBe(hold[take].seconds);
      const t = await q1Trace(take);
      expect(t.events.find((e) => e.type === "hold")).toMatchObject({ cueId: cue, frame: hold[take].frame, sample: hold[take].sample });
      expect(t.releaseTick).toBe(seconds(hold[take].seconds));
      expect(t.checkpoints.map((c) => c.light)).toEqual(Array.from({ length: fade.frames + 1 }, (_, f) => fade.from + ((fade.to - fade.from) * f) / fade.frames));
    }
  });

  it("refuses a claim whose hold or fade differs from the pinned timing", () => {
    const claim = (takeId: string, sceneRevision: number, timing: { holdFrame: number; fadeFrames: number; fade: "up" | "down" }) =>
      fixtureClaimProblems({ sceneId: "authored-museum", takeId, sceneRevision, ids: [], timing });
    expect(claim("take-a", 7, { holdFrame: 24, fadeFrames: 48, fade: "up" })).toEqual([]);
    expect(claim("take-b", 8, { holdFrame: 48, fadeFrames: 48, fade: "up" })).toEqual([]);
    // S07's s12-transition shot as it stood on 22 December 2026: hold at 0.5 s, 60 → 15 cd over 1.5 s.
    expect(claim("take-a", 7, { holdFrame: 12, fadeFrames: 36, fade: "down" })).toEqual([
      "cue-hold-b holds at frame 12, take A holds at frame 24",
      "trk-key-fade fades over 36 frames, not 48",
      "trk-key-fade fades down, not up",
    ]);
    // B must actually be retimed.
    expect(claim("take-b", 8, { holdFrame: 24, fadeFrames: 48, fade: "up" })).toEqual(["cue-hold-b holds at frame 24, take B holds at frame 48"]);
  });

  it("takes A and B are distinct and B is the later revision", () => {
    expect(F.takes.A.takeId).not.toBe(F.takes.B.takeId);
    expect(F.takes.B.sceneRevision).toBeGreaterThan(F.takes.A.sceneRevision);
  });

  it("accepts a claim that names the canonical fixture", () => {
    expect(fixtureClaimProblems({ sceneId: "authored-museum", takeId: "take-a", sceneRevision: 7, ids: q1Identities().objects as string[], rate: { num: 24, den: 1 } })).toEqual([]);
    // 48/2 is the same rate as 24/1.
    expect(fixtureClaimProblems({ sceneId: "authored-museum", takeId: "take-b", sceneRevision: 8, ids: [], rate: { num: 48, den: 2 } })).toEqual([]);
  });

  it("rejects mixing S09's older playback fixture with the Q1 receipt", () => {
    const scene = threeRoomScene();
    const score = threeRoomScore();
    const problems = fixtureClaimProblems({
      sceneId: scene.id, takeId: "take-a", sceneRevision: scene.revision,
      ids: ["room-a", "route-visit", "cam-1"], rate: { num: score.frameRate.num, den: score.frameRate.den },
    });
    expect(problems).toContain("scene scene-three-room is not authored-museum");
    expect(problems.some((p) => p.startsWith("room-a comes from S09"))).toBe(true);
    expect(problems.some((p) => p.startsWith("route-visit comes from S09"))).toBe(true);
    expect(problems).toContain("rate 25/1 fps is not the Q1 24/1 fps");
  });

  it("rejects a take paired with the other take's revision, and unknown takes", () => {
    expect(fixtureClaimProblems({ sceneId: "authored-museum", takeId: "take-a", sceneRevision: 8, ids: [] })).toEqual(["take take-a is revision 7, claim says 8"]);
    expect(fixtureClaimProblems({ sceneId: "authored-museum", takeId: "take-c", sceneRevision: 9, ids: [] })[0]).toMatch(/neither take-a nor take-b/);
  });

  it("no retired ID is also a canonical ID", () => {
    const canonical = new Set<string>(Object.values(q1Identities()).flat());
    expect(RETIRED_FOR_Q1.filter((r) => canonical.has(r.value))).toEqual([]);
  });
});
