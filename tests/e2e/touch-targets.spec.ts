import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #155: target size on landing, queue, Voice and Draw at 320, 390 and 844x390.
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

  test(`queue and Voice have no small targets at ${width}x${height}`, async ({ page, context }) => {
    await page.setViewportSize({ width, height });
    await fixtureOwner(context, 'touch-targets');
    await page.goto('/queue');
    const dashboard = page.getByRole('link', { name: 'Go to the dashboard' });
    if (await dashboard.count()) expect((await dashboard.boundingBox())!.height).toBeGreaterThanOrEqual(24);
    await noTargetSizeViolations(page);

    await page.goto('/voice');
    const brief = page.getByRole('textbox', { name: 'Scene brief' });
    const box = (await brief.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    if (width < 640) expect(box.width).toBeGreaterThanOrEqual(width - 64);
    for (const name of ['Send', 'Start voice input']) {
      const b = (await page.getByRole('button', { name }).boundingBox())!;
      expect(Math.min(b.width, b.height), name).toBeGreaterThanOrEqual(40);
    }
    // Disabled controls let the pointer through by design; the sidebar scrolls under its footer.
    await hitsItself(page, 'main button:not([disabled])');
    await noTargetSizeViolations(page);
  });

  test(`Draw has no small or overlapped targets at ${width}x${height}`, async ({ page, context }) => {
    await page.setViewportSize({ width, height });
    await fixtureOwner(context, 'touch-targets');
    await page.goto('/draw');
    await expect(page.locator('main canvas').first()).toBeVisible();
    // Every control is on screen: the rail never scrolls a control under its scrollbar.
    const rail = page.getByRole('toolbar', { name: 'Drawing tools' });
    expect(await rail.evaluate((el) => el.scrollHeight <= el.clientHeight && el.scrollWidth <= el.clientWidth)).toBe(true);
    await hitsItself(page, 'main button:not([disabled])');
    await noTargetSizeViolations(page);
  });
}
