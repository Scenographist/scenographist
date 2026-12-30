import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { briefField, sheet } from './new-scene';

// #155: target size on landing, queue and Voice at 320, 390 and 844x390.
// Draw's landscape controls are rewritten in #164 and are checked after it lands.
test.use({ isMobile: true, hasTouch: true, screenshot: 'off', trace: 'off' });

const sizes = [[320, 844], [390, 844], [844, 390]] as const;

async function noTargetSizeViolations(page: Page) {
  const result = await new AxeBuilder({ page }).withRules(['target-size']).analyze();
  expect(result.violations.flatMap((v) => v.nodes.map((n) => n.target.join(' ')))).toEqual([]);
}

/** The point at a control's centre must hit that control, not a neighbour. */
async function hitsItself(page: Page, selector: string) {
  const misses = await page.locator(selector).evaluateAll((els) => els.filter((el) => {
    const r = el.getBoundingClientRect();
    // Only what is on screen now; scrolled-away and off-canvas controls are checked when shown.
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    if (!r.width || x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false;
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !hit || !(el === hit || el.contains(hit));
  }).map((el) => el.getAttribute('aria-label') ?? el.textContent));
  expect(misses).toEqual([]);
}

for (const [width, height] of sizes) {
  test(`landing image selectors are thumb-sized at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    const dots = page.getByRole('group', { name: 'Choose image' }).getByRole('button');
    await expect(dots.first()).toBeVisible();
    for (const box of await dots.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON()))) {
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(24);
    }
    await dots.first().scrollIntoViewIfNeeded();
    await hitsItself(page, '[aria-label="Choose image"] button');
    await dots.nth(2).tap();
    await expect(dots.nth(2)).toHaveAttribute('aria-pressed', 'true');
    await noTargetSizeViolations(page);
  });

  test(`the queue and the spoken brief have no small targets at ${width}x${height}`, async ({ page, context }) => {
    await page.setViewportSize({ width, height });
    await fixtureOwner(context, 'touch-targets');
    await page.goto('/queue');
    await page.getByRole('button', { name: 'All job details' }).tap();
    const dashboard = page.getByRole('link', { name: 'Go to the dashboard' });
    await expect(dashboard).toBeVisible();
    expect((await dashboard.boundingBox())!.height).toBeGreaterThanOrEqual(24);
    await noTargetSizeViolations(page);

    // Speaking a brief is part of New scene; the old address opens it there.
    await page.goto('/voice');
    const brief = briefField(page);
    // At rest: while the sheet still slides in, a button's centre can be right on the edge of the window.
    await expect.poll(async () => (await sheet(page).boundingBox())!.x).toBe(0);
    const box = (await brief.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    for (const name of ['Voice', 'Draw']) {
      const b = (await page.getByRole('button', { name, exact: true }).boundingBox())!;
      expect(Math.min(b.width, b.height), name).toBeGreaterThanOrEqual(width < 640 ? 44 : 24);
    }
    // Disabled controls let the pointer through by design; the sidebar scrolls under its footer.
    await hitsItself(page, '[role="dialog"] button:not([disabled])');
    await noTargetSizeViolations(page);
  });
}
