import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Locator } from '@playwright/test';
import type { Scene } from '../../shared/scene';
import type { Take } from '../../shared/takes';
import { exhibitionBounds, exhibitionTitle, seedExhibition } from '../fixtures/experience/second-revision';
import { fixtureOwner } from './fixture-auth';
import { openObjects, sizePanel } from './simple-studio';

// The guided path for a second revision (#543): resume, change, compare, visit, hand off. Synthetic data only.
async function revised(context: BrowserContext, { edit = true, take = true } = {}) {
  const project = await (await context.request.post('/api/projects', { data: { title: exhibitionTitle, category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: exhibitionTitle, bounds: exhibitionBounds } })).json() as Scene;
  const ops = async (list: unknown[]) => {
    const now = await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene;
    const res = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: now.revision, ops: list } });
    expect(res.status(), await res.text()).toBe(200);
  };
  await ops(seedExhibition());
  if (take) expect((await context.request.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'A' } })).status()).toBe(201);
  if (edit) await ops([{ type: 'resize', id: 'opening', size: { width: 2.2, height: 1.5, depth: .1 } }]);
  return scene.id;
}

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`a second revision goes from resume to hand off at ${size.width}`, async ({ browser, baseURL }, info) => {
  test.setTimeout(120_000);
  const phone = size.width < 640;
  const context = await browser.newContext({ baseURL, viewport: size, hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    await fixtureOwner(context, 'guided-path');
    const id = await revised(context);
    const writes: string[] = [];
    page.on('request', (r) => { if (r.method() !== 'GET' && r.url().includes('/api/')) writes.push(`${r.method()} ${new URL(r.url()).pathname}`); });
    const shot = (name: string) => page.screenshot().then((body) => info.attach(`${name}-${size.width}`, { body, contentType: 'image/png' }));
    const checked = async () => {
      expect((await new AxeBuilder({ page }).include('[data-testid="guided-path"]').analyze()).violations.map((v) => v.id)).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
      if (!phone) return;
      for (const control of await panel.getByRole('button').all()) expect((await control.boundingBox())!.height, await control.innerText()).toBeGreaterThanOrEqual(44);
      // The scene stays in view above the sheet.
      const scene = (await page.getByTestId('guided-scene').boundingBox())!, sheet = (await panel.boundingBox())!;
      expect((sheet.y - scene.y) / size.height).toBeGreaterThanOrEqual(.4);
    };
    await page.goto(`/studio/${id}?workspace=guided`);
    const path = page.getByRole('navigation', { name: 'Guided path' }), panel = page.getByTestId('guided-path');
    // The change is made already, so Compare is next.
    await expect(path.locator('[aria-current="step"]')).toContainText('Compare');
    if (!phone) await expect(path.getByRole('button')).toHaveText([/Resume/, /Opening/, /Compare/, /Visit/, /Hand off/]);
    await expect(panel).toHaveCount(0);

    await path.getByRole('button', { name: /Compare/ }).click();
    await expect(panel.getByRole('heading', { name: 'Compare A and B' })).toBeFocused();
    const table = panel.getByRole('table', { name: 'A and B' });
    const row = (name: string) => table.getByRole('row').filter({ has: page.getByRole('rowheader', { name, exact: true }) });
    await expect(row('Display aperture · size')).toContainText('2.00 m × 1.50 m');
    await expect(row('Display aperture · size')).toContainText('2.20 m × 1.50 m');
    await expect(row('Display frame · volume')).toContainText('0.300 m³');
    await expect(row('Display frame · volume')).toContainText('0.270 m³');
    await expect(row('Visitor route')).toContainText('Unchanged');
    await expect(row('Approval')).toContainText('Not approved');
    await shot('compare'); await checked();

    // Escape closes it and gives the focus back to its step.
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(path.getByRole('button', { name: /Compare/ })).toBeFocused();
    expect(writes).toEqual([]);
    await page.keyboard.press('Enter');
    // A double press keeps one take.
    await panel.getByRole('button', { name: 'Keep B, go to the visit' }).dblclick();
    await expect(panel.getByRole('heading', { name: 'Visit' })).toBeVisible();
    expect(writes).toEqual([`POST /api/scenes/${id}/takes`]);
    const takes = (await (await context.request.get(`/api/scenes/${id}/takes`)).json() as { takes: Take[] }).takes;
    // Take 1 is how the scene was made; A is 2.
    expect(takes.map((t) => t.number).sort()).toEqual([1, 2, 3]);

    // The visit plays here, with its captions.
    const captions = panel.getByRole('group', { name: 'Cue captions' });
    await expect(page.getByRole('group', { name: 'Cue captions' })).toHaveCount(1);
    await expect(captions.getByRole('button', { name: 'Play visit' })).toBeVisible();
    await shot('visit'); await checked();
    await panel.getByRole('button', { name: 'Continue to hand off' }).click();
    await expect(panel.getByRole('heading', { name: 'Hand off take 3' })).toBeFocused();
    await shot('handoff'); await checked();

    // Where the path was is kept for this version.
    await page.reload();
    await expect(path.locator('[aria-current="step"]')).toContainText('Hand off');
    await path.getByRole('button', { name: /Hand off/ }).click();
    await panel.getByRole('button', { name: 'Open Export' }).click();
    await expect(page.getByRole('dialog', { name: 'Export', exact: true })).toBeVisible();
    expect(writes.filter((w) => !w.endsWith('/exports/plan'))).toEqual([`POST /api/scenes/${id}/takes`]);
  } finally { await context.close(); }
});

test('the path opens the changed object, follows a new edit, and is found in Commands', async ({ page, context }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, 'guided-path-edit');
  const id = await revised(context);
  await page.goto(`/studio/${id}?workspace=guided`);
  const path = page.getByRole('navigation', { name: 'Guided path' }), panel = page.getByTestId('guided-path');
  await path.getByRole('button', { name: /Opening/ }).click();
  await panel.getByRole('button', { name: 'Open Display aperture' }).click();
  const size = sizePanel(page, 'Display aperture');
  await expect(size.getByLabel('Length', { exact: true })).toBeFocused();
  await path.getByRole('button', { name: /Compare/ }).click();
  await size.getByLabel('Length', { exact: true }).fill('2.4');
  await size.getByLabel('Length', { exact: true }).press('Enter');
  await expect(panel.getByRole('table')).toContainText('2.40 m × 1.50 m');
  await panel.getByRole('button', { name: 'Close' }).click();
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByPlaceholder('Find a command').fill('compare');
  await page.keyboard.press('Enter');
  await expect(panel.getByRole('heading', { name: 'Compare A and B' })).toBeVisible();
});

test('a scene with no earlier take to compare has no path', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, 'guided-path-none');
  for (const options of [{ take: false }, { edit: false }]) {
    const id = await revised(context, options);
    await page.goto(`/studio/${id}?workspace=guided`);
    await expect(page.getByTestId('guided-scene').locator('canvas')).toHaveCount(1);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(500);
    await expect(page.getByRole('navigation', { name: 'Guided path' })).toHaveCount(0);
  }
});

for (const size of [{ width: 320, height: 568 }, { width: 667, height: 375 }, { width: 844, height: 390 }]) test(`every step can be read and used at ${size.width}x${size.height}`, async ({ browser, baseURL }, info) => {
  test.setTimeout(90_000);
  const context = await browser.newContext({ baseURL, viewport: size, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    await fixtureOwner(context, 'guided-path-small');
    const id = await revised(context);
    await page.goto(`/studio/${id}?workspace=guided`);
    const path = page.getByRole('navigation', { name: 'Guided path' }), panel = page.getByTestId('guided-path');
    const inside = async (what: Locator, name: string) => {
      await what.scrollIntoViewIfNeeded();
      const a = (await what.boundingBox())!, b = (await panel.boundingBox())!;
      expect(a.y, `${name} top`).toBeGreaterThanOrEqual(b.y - 1);
      expect(a.y + Math.min(a.height, 44), `${name} bottom`).toBeLessThanOrEqual(b.y + b.height + 1);
      expect(await what.evaluate((el) => { const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + Math.min(r.height, 44) / 2); return !!hit && (el.contains(hit) || hit.contains(el)); }), `${name} is on top`).toBe(true);
    };
    await path.getByRole('button').tap();
    await inside(panel.getByRole('rowheader', { name: 'Display aperture · size' }), 'first row');
    await inside(panel.getByRole('rowheader', { name: 'Approval' }), 'last row');
    await info.attach(`small-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
    await panel.getByRole('button', { name: 'Back' }).tap();
    await inside(panel.getByRole('button', { name: 'Open Display aperture' }), 'open');
    // Closing the object opened from here gives the focus back to the path's button.
    await panel.getByRole('button', { name: 'Open Display aperture' }).tap();
    await page.keyboard.press('Escape');
    await expect(path.getByRole('button')).toBeFocused();
    await panel.getByRole('button', { name: 'Go to Compare' }).tap();
    await inside(panel.getByRole('button', { name: 'Keep B, go to the visit' }), 'keep');
    await panel.getByRole('button', { name: 'Keep B, go to the visit' }).tap();
    await inside(panel.getByRole('button', { name: 'Play visit' }), 'play');
    await inside(panel.getByRole('button', { name: 'Continue to hand off' }), 'continue');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
  } finally { await context.close(); }
});

test('the visit keeps its place between the list and the path', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, 'guided-path-visit');
  await page.goto(`/studio/${await revised(context)}?workspace=guided`);
  const path = page.getByRole('navigation', { name: 'Guided path' }), panel = page.getByTestId('guided-path'), time = page.getByTestId('guided-visit-time');
  const slider = page.getByRole('slider', { name: 'Place in the visit' });
  await expect(path).toBeVisible();
  await openObjects(page);
  await slider.focus(); await page.keyboard.press('End');
  const at = await time.textContent();
  expect(at).not.toMatch(/^00:00/);
  await path.getByRole('button', { name: /Visit/ }).click();
  await expect(panel.getByTestId('guided-visit-time')).toHaveText(at!);
  await panel.getByRole('button', { name: 'Close' }).click();
  await expect(page.getByTestId('guided-object-list').getByTestId('guided-visit-time')).toHaveText(at!);
});
