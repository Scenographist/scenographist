import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import type { browserFrozenOffset } from "../fixtures/sound/browser-frozen-offset";

// The page only holds the test's own code, which is written into it: the app's content policy forbids that (#1266).
test.use({ bypassCSP: true });
test("reopening a frozen stereo cue retains its gain, channel order and 480-sample reference delay after seek", async ({ page, browser }, info) => {
  const bundle = await build({
    entryPoints: ["tests/fixtures/sound/browser-frozen-offset.ts"], bundle: true, write: false,
    platform: "browser", format: "iife", globalName: "FrozenOffsetFixture",
  });
  const url = "http://localhost/frozen-offset";
  await page.route(url, route => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Frozen audio reference</title>" }));
  await page.goto(url);
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const result = await page.evaluate(() =>
    (window as unknown as { FrozenOffsetFixture: { browserFrozenOffset: typeof browserFrozenOffset } })
      .FrozenOffsetFixture.browserFrozenOffset());
  await info.attach("frozen-stereo-offset", { contentType: "application/json", body: JSON.stringify({
    browser: browser.version(), expected: { onsetSamples: 480, sampleTolerance: 0, gainTolerance: 1e-6 },
    observed: result, physicalListening: false, venueMeasurement: false,
  }, null, 2) });

  expect(result.distanceM).toBeCloseTo(3.43, 12);
  expect(result.path).toBe("through_opening");
  expect(result.sampleRate).toBe(48000);
  expect(result.onsetSamples).toBe(480);
  expect(result.fromStart.take).toEqual({ takeId: "take-a", sceneRevision: 5, digest: "a".repeat(64) });
  expect(result.reopenedAfterSeek.take).toEqual(result.fromStart.take);
  for (const [run, cueOffset] of [[result.fromStart, 48000], [result.reopenedAfterSeek, 100]] as const) {
    expect(run.gainDb).toBe(-6);
    expect(run.cues).toEqual([expect.objectContaining({ type: "start", cueId: "light", sample: 48000, offsetFrames: 0 })]);
    expect(run.channels.map(({ channel, impulses }) => [channel, impulses.map(({ sample }) => sample)])).toEqual([
      ["L", [cueOffset + 480]], ["R", [cueOffset + 481]],
    ]);
    for (const { decodedPeak, impulses: [{ peak }] } of run.channels) {
      // Decoders may normalize positive PCM16 by 32767 or 32768.
      expect(Math.abs(decodedPeak - 1)).toBeLessThanOrEqual(1 / 32768);
      expect(Math.abs(peak / decodedPeak - 10 ** (-6 / 20))).toBeLessThan(1e-6);
    }
  }
});
