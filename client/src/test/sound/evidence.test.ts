/** #387 spatial evidence (51–60): the committed offline fixture record is reproduced and its claims hold. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runOfflineFixture } from "@shared/sound/evidence";

const recordPath = resolve(
  import.meta.dirname,
  "../../../../docs/sound/2026-12-11-offline-spatial-fixture.json",
);
const record = JSON.parse(readFileSync(recordPath, "utf8"));
const run = runOfflineFixture();

describe("offline spatial fixture", () => {
  it("re-renders to exactly the committed record (59: replay)", () => {
    expect({ date: "2026-12-11", ...run }).toEqual(record);
    expect(run.replay).toEqual({
      toleranceAbs: 0,
      maxDifferenceLeft: 0,
      maxDifferenceRight: 0,
    });
  });

  it("is labelled as a fixture, separate from browser and physical measurement (60)", () => {
    expect(record).toMatchObject({
      kind: "offline-fixture",
      browserMeasured: false,
      physicalHeadphonesValidated: false,
      physicalSpeakersValidated: false,
      roomAcoustics: "unmeasured",
    });
    expect(record.notAcceptance).toMatch(
      /Not a browser measurement, not a physical speaker or headphone check/,
    );
    expect(record.signals).toMatch(/No music, recordings or tones/);
  });

  it("puts a left source on the left and its mirror on the right by the same amount (52–53)", () => {
    expect(run.leftRight.leftSource.balanceDb).toBeLessThan(-6);
    expect(run.leftRight.mirroredRightSource.balanceDb).toBeGreaterThan(6);
    expect(Math.abs(run.leftRight.mirrorErrorDb)).toBeLessThan(1e-6);
    expect(Math.abs(run.leftRight.bothSourcesBalanceDb)).toBeLessThan(1e-3);
  });

  it("matches the reference curve for near and far (54)", () => {
    // Inverse model, ref 1 m, rolloff 1: gain 1 at 1 m and 1/4 at 4 m, so energy ratio 16.
    expect(run.distance.expectedEnergyRatio).toBe(16);
    expect(Math.abs(run.distance.errorDb)).toBeLessThan(1e-4);
  });

  it("swings from right to left as the listener walks past both sources (55)", () => {
    const b = run.movingListener.quarters.map((q) => q.balanceDb);
    expect(b[0]).toBeGreaterThan(6);
    expect(b[3]).toBeLessThan(-6);
    expect(b).toEqual([...b].sort((x, y) => y - x));
  });

  it("fires the zone one-shot, the sync click and the post-seek click on their expected samples (48, 56–57)", () => {
    expect(run.zoneTrigger.entries).toBe(1);
    expect(run.zoneTrigger.observedSample).toBe(run.zoneTrigger.expectedSample);
    expect(run.syncClick).toEqual({
      expectedSample: 0,
      observedLeft: 0,
      observedRight: 0,
    });
    expect(run.seek.observedOffsetSamples).toBe(run.seek.expectedOffsetSamples);
    expect(run.seek.firedAfterSeek).toEqual(["click"]);
  });

  it("has no end-of-run drift after ten minutes at 44.1 kHz (58)", () => {
    expect(run.endOfRun.driftSamples).toBe(0);
    expect(run.endOfRun.expectedSample).toBe(
      Math.floor((143999999 * 44100) / 240000),
    );
  });
});
