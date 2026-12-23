import { expect, test, type Page } from '@playwright/test';
import { release } from 'node:os';
import { seedScene } from './scene-fixture';
import { sha256 } from '../e2e/measurement-fixtures';

// Opt in on the reference workstation described in docs/ci.md.
const referenceBudget = {
  transferBytes: { cold: 1_400_000, warm: 35_000 },
  frameP95Ms: 67,
  rendererJsHeapBytes: 150_000_000,
};

async function sampleFrames(page: Page, delayMs: number) {
  return page.evaluate(async (delay) => {
    const times: number[] = [];
    let previous = await new Promise<number>(requestAnimationFrame);
    for (let frame = 0; frame < 60; frame++) {
      if (delay) {
        const end = performance.now() + delay;
        while (performance.now() < end) { /* controlled long task */ }
      }
      const next = await new Promise<number>(requestAnimationFrame);
      times.push(next - previous);
      previous = next;
    }
    times.sort((a, b) => a - b);
    return times[Math.ceil(times.length * 0.95) - 1];
  }, delayMs);
}

test('500 objects: cold and warm transfer, frame p95, renderer JavaScript heap', async ({ page, context, browser }, info) => {
  test.setTimeout(150_000);
  const budget = process.env.SCENOGRAPHIST_ADVISORY_BUDGET === '1' ? referenceBudget : null;
  const environment = {
    browser: browser.version(), platform: process.platform, architecture: process.arch, kernel: release(),
  };
  if (budget) {
    expect(environment, 'reference environment for the 500-object budget').toEqual({
      browser: '159.0.8154.6', platform: 'darwin', architecture: 'arm64', kernel: '25.5.0',
    });
  }
  const scene = await seedScene(context, 500, '500-object baseline');
  const session = await context.newCDPSession(page);
  const observations = [];
  for (const phase of ['cold', 'warm'] as const) {
    if (phase === 'cold') await page.goto(`/studio/${scene.id}`); else await page.reload();
    await expect(page.getByRole('button', { name: 'Exhibit 500', exact: true })).toBeEnabled();
    await expect(page.getByLabel('Scene viewport').getByText(/fps/).first()).toBeVisible();
    const frameP95Ms = await sampleFrames(page, 0);
    const { usedSize } = await session.send('Runtime.getHeapUsage');
    const { transfers, entries } = await page.evaluate(() => {
      const timing = performance.getEntriesByType('navigation').concat(performance.getEntriesByType('resource')) as PerformanceResourceTiming[];
      return { transfers: timing.reduce((sum, entry) => sum + entry.transferSize, 0), entries: timing.length };
    });
    expect(transfers).toBeGreaterThan(0);
    observations.push({ phase, transferBytes: transfers, timingEntries: entries, frameP95Ms, rendererJsHeapBytes: usedSize });
  }
  // Measurement-only runs use a per-run ceiling. The reference check always
  // tests the delayed control against the same fixed limit as the normal runs.
  const controlCeilingMs = budget?.frameP95Ms ?? Math.max(...observations.map((record) => record.frameP95Ms)) + 20;
  const slowedControlMs = await sampleFrames(page, Math.ceil(controlCeilingMs + 20));
  const receipt = {
    ...environment,
    fixture: { objects: scene.objects.length, idsDigest: sha256(scene.objects.map((object) => object.id).join('\n')) },
    observations, budget, controlCeilingMs, slowedControlMs,
  };
  console.log(JSON.stringify(receipt));
  await info.attach('scene-measurements', { body: JSON.stringify(receipt), contentType: 'application/json' });
  expect(slowedControlMs, 'deliberately delayed frame p95').toBeGreaterThan(controlCeilingMs);
  if (budget) {
    for (const observation of observations) {
      expect(observation.transferBytes, `${observation.phase} transfer bytes`).toBeLessThanOrEqual(budget.transferBytes[observation.phase]);
      expect(observation.frameP95Ms, `${observation.phase} frame p95`).toBeLessThanOrEqual(budget.frameP95Ms);
      expect(observation.rendererJsHeapBytes, `${observation.phase} renderer JS heap`).toBeLessThanOrEqual(budget.rendererJsHeapBytes);
    }
  }
});
