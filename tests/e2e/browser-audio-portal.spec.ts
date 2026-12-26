import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import type { browserPortalFixture } from "../fixtures/sound/browser-portal";

// The page only holds the test's own code, which is written into it: the app's content policy forbids that (#1266).
test.use({ bypassCSP: true });
test("native audio renders the gated doorway impulse at the independently expected sample and gain", async ({ page, browser }, info) => {
  const bundle = await build({
    entryPoints: ["tests/fixtures/sound/browser-portal.ts"], bundle: true, write: false,
    platform: "browser", format: "iife", globalName: "NativePortalFixture",
  });
  await page.goto("/");
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const result = await page.evaluate(() =>
    (window as unknown as { NativePortalFixture: { browserPortalFixture: typeof browserPortalFixture } })
      .NativePortalFixture.browserPortalFixture());
  expect(result.rate).toBe(48000);
  expect(result.renders.map(({ path, basis, onset, audibleSamples }) => [path, basis, onset, audibleSamples])).toEqual([
    ["through_opening", "none", 5640, 1], ["through_closed_leaf", "authored", 5640, 1],
  ]);
  expect(Math.abs(result.renders[0].peak - 1 / 6)).toBeLessThan(1e-6);
  expect(Math.abs(result.renders[1].peak - 1 / 60)).toBeLessThan(1e-6);
  expect(Math.abs(result.relativeDb - (-20))).toBeLessThan(0.01);
  await info.attach("doorway-software-evidence", { contentType: "application/json", body: JSON.stringify({
    browser: browser.version(), expected: { onset: 5640, onsetToleranceSamples: 0, relativeDb: -20, gainToleranceDb: 0.01 },
    observed: result, physicalListening: false, venueMeasurement: false,
  }) });
});
