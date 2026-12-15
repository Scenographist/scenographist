import { expect, test, type Page } from '@playwright/test';
import { seedScene } from './scene-fixture';
import { sha256 } from '../e2e/measurement-fixtures';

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
  const scene = await seedScene(context, 500, '500-object baseline');
  const session = await context.newCDPSession(page);
  const observations = [];
  for (const phase of ['cold', 'warm']) {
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
  // Sensitivity check with a per-run reference, before proposing a product budget.
  const controlCeilingMs = Math.max(...observations.map((record) => record.frameP95Ms)) + 20;
  const slowedControlMs = await sampleFrames(page, Math.ceil(controlCeilingMs + 20));
  expect(slowedControlMs).toBeGreaterThan(controlCeilingMs);
  const receipt = {
    browser: browser.version(), platform: process.platform, architecture: process.arch,
    fixture: { objects: scene.objects.length, idsDigest: sha256(scene.objects.map((object) => object.id).join('\n')) },
    observations, controlCeilingMs, slowedControlMs,
  };
  console.log(JSON.stringify(receipt));
  await info.attach('scene-measurements', { body: JSON.stringify(receipt), contentType: 'application/json' });
});
