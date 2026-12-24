import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import type { Scene } from '../../shared/scene';
import { exhibitionBounds, exhibitionTitle, seedExhibition } from '../fixtures/experience/second-revision';
import { fixtureOwner } from './fixture-auth';

// Guided's sheets on a phone (#5, #137, #543): over the object list, with the
// scene whole above them, and closed with a swipe. Synthetic scene, Chromium's touch.
test.use({ storageState: { cookies: [], origins: [] } });
async function swipe(page: Page, on: Locator, by: number) {
  const at = (await on.boundingBox())!, x = at.x + 20, y = at.y + 12, cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  // At a finger's speed, and still at the end: Chromium takes the next tap after a fling as stopping it.
  for (let i = 1; i <= 8; i++) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (by * Math.min(i, 6)) / 6 }] }); await page.waitForTimeout(30); }
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

test('on a phone the size panel, Scene tools and the revision path leave the scene whole, and a swipe closes them', async ({ browser }, info) => {
  test.setTimeout(180_000);
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  try {
    await fixtureOwner(context, 'guided-phone-sheets');
    const api = context.request;
    const project = await (await api.post('/api/projects', { data: { title: exhibitionTitle, category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
    const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: exhibitionTitle, bounds: exhibitionBounds } })).json() as Scene;
    const read = async () => await (await api.get(`/api/scenes/${scene.id}`)).json() as Scene;
    const send = async (ops: unknown[]) => expect((await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: (await read()).revision, ops } })).status()).toBe(200);
    await send(seedExhibition());
    expect((await api.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Opening night' } })).status()).toBe(201);
    await send([{ type: 'resize', id: 'opening', size: { width: 2.2, depth: 0.1, height: 1.5 } }]);
    const page = await context.newPage();
    const shot = (name: string) => page.screenshot().then(body => info.attach(name, { body, contentType: 'image/png' }));
    await page.goto(`/studio/${scene.id}?workspace=guided`);
    const area = page.getByTestId('guided-scene'), dock = page.getByTestId('guided-sheet'), list = page.getByTestId('guided-object-list'), nav = page.getByRole('navigation', { name: 'Guided actions' });
    const panel = page.getByRole('complementary', { name: 'Arrival graphic size and position' }), tools = page.getByRole('region', { name: 'Scene tools' }), path = page.getByTestId('guided-path');
    /** The scene is above the sheet, not under it, and what is beside the sheet still answers. */
    const whole = async (sheet: Locator, share: number) => {
      await expect(sheet).toBeVisible();await expect(list).toBeHidden();
      const [a, d, n] = [(await area.boundingBox())!, (await dock.boundingBox())!, (await nav.boundingBox())!], size = page.viewportSize()!;
      if (d.x > a.x + 1) expect(d.x).toBeGreaterThanOrEqual(a.x + a.width - 1);
      else { expect(d.y).toBeGreaterThanOrEqual(a.y + a.height - 1); expect(a.height / size.height).toBeGreaterThanOrEqual(share); }
      expect(d.y + d.height).toBeLessThanOrEqual(n.y + 1);
      // All of what is left of the scene is in reach, down to its lower edge, and what lies there is the scene's.
      expect(await area.evaluate(el => { const r = el.getBoundingClientRect(); return [0.5, 0.97].map(part => !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height * part)?.closest('[data-testid="guided-scene"]')); })).toEqual([true, true]);
    };
    const option = page.getByRole('option', { name: 'Arrival graphic', exact: true });

    await option.tap();
    await whole(panel, 0.3);await shot('phone-size');
    expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.html) }))).toEqual([]);
    // A short drag springs back; a longer one closes, and keeps what was typed.
    await swipe(page, panel, 30);await expect(panel).toBeVisible();
    await panel.getByLabel('Length', { exact: true }).fill('3');
    await swipe(page, panel, 150);
    await expect(panel).toHaveCount(0);await expect(list).toBeVisible();
    await expect.poll(async () => (await read()).objects.find(o => o.id === 'graphic')!.size.width).toBe(3);
    await expect.poll(() => page.evaluate(() => document.activeElement !== document.body)).toBe(true);

    await nav.getByRole('button', { name: 'Scene tools' }).tap();
    await whole(tools, 0.3);await shot('phone-tools');
    await swipe(page, tools, 150);await expect(tools).toHaveCount(0);await expect(nav.getByRole('button', { name: 'Scene tools' })).toBeFocused();

    await page.getByRole('navigation', { name: 'Guided path' }).getByRole('button').tap();
    await whole(path, 0.3);await shot('phone-path');
    await swipe(page, path, 150);await expect(path).toHaveCount(0);await expect(list).toBeVisible();

    // On its side the sheet is beside the scene; on a small phone some scene stays.
    await nav.getByRole('button', { name: 'Adjust' }).tap();
    await page.setViewportSize({ width: 844, height: 390 });await whole(panel, 0);await shot('phone-side');
    await page.setViewportSize({ width: 320, height: 568 });await whole(panel, 0.15);await shot('phone-small');
    await expect(panel.getByLabel('Length', { exact: true })).toBeFocused();
  } finally { await context.close(); }
});
