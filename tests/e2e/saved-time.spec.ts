import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { Scene, SceneLog, SceneObjectInput } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';
import { objectRow, openObjects } from './simple-studio';

// When the scene was saved, and the take it came from (#5, #156, #543). Synthetic scene only.
test.use({ storageState: { cookies: [], origins: [] }, locale: 'en-GB', timezoneId: 'Europe/Paris' });
const box: SceneObjectInput = { id: 'bench', name: 'Bench 1', parentId: null, kind: 'box', group: 'set', role: 'platform', params: {},
  position: { x: 0, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false };
/** With or without the day (this may run over midnight), and after a phone's short copy, which is hidden from screen readers. */
const said = (before: string, time: string, after = '') => new RegExp(`${before} (?:.{0,24} )?${clock(time)}${after}`);
const clock = (time: string) => new Date(time).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' });

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 320, height: 568 }]) test(`the saved time is the server's, in Guided, Field and Advanced at ${size.width}`, async ({ page, context }, info) => {
  test.setTimeout(90_000);
  const phone = size.width < 640, small = size.width < 360;
  await page.setViewportSize(size);await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, `saved-time-${size.width}`);
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Saved time', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Saved time', bounds: { width: 12, depth: 10, height: 6 } } })).json() as Scene;
  expect((await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'add', object: box }] } })).status()).toBe(200);
  const take = async () => await (await api.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Kept' } })).json() as { number: number };
  const kept = await take();
  const last = async () => ((await (await api.get(`/api/scenes/${scene.id}/ops?since=0`)).json()) as SceneLog[]).at(-1)!;
  const asked: string[] = [];
  page.on('request', (r) => { if (r.method() === 'GET' && /\/ops\?since=|\/takes$/.test(r.url())) asked.push(r.url()); });
  const logs = () => asked.filter((url) => url.includes('/ops?since='));
  const shot = (name: string) => page.screenshot().then((body) => info.attach(`${name}-${size.width}`, { body, contentType: 'image/png' }));
  const state = page.getByTestId('guided-save-state');

  // As the server saved it, though this page did not see it happen.
  await page.goto(`/studio/${scene.id}?workspace=guided`);
  await expect(state).toContainText(said('All changes saved', (await last()).time, ` · from take ${kept.number}`));
  expect(logs()).toHaveLength(1);
  await shot('guided');
  // The narrowest phone keeps its line for the selection.
  if (phone) await expect(state.getByText(clock((await last()).time), { exact: true }).first()).toBeVisible({ visible: !small });
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.html) }))).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);

  await state.getByRole('status').evaluate((el) => { const heard: string[] = [];(window as any).heard = heard;new MutationObserver(() => heard.push(el.textContent!)).observe(el, { childList: true, characterData: true, subtree: true }); });
  const spoken = () => page.evaluate(() => (window as any).heard as string[]);
  // Somebody else's edit, and a new take: both bring their own time, and nothing more is asked for.
  await expect(page.locator('[data-render-stats]').first()).toBeAttached();
  const now = await (await api.get(`/api/scenes/${scene.id}`)).json() as Scene;
  expect((await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: now.revision, ops: [{ type: 'rename', id: 'bench', name: 'Bench one' }] } })).status()).toBe(200);
  await openObjects(page);
  await expect(objectRow(page, 'Bench one')).toBeVisible();
  const next = await take();
  await expect(state).toContainText(said('All changes saved', (await last()).time, ` · from take ${next.number}`));
  expect(logs()).toHaveLength(1);
  // Nobody here did anything: nothing is announced.
  expect(await spoken()).toEqual([]);

  await page.goto(`/studio/${scene.id}?field=1`);
  const when = state.getByText(new RegExp(clock((await last()).time)));
  // A phone's header has the scene's name in its place.
  await expect(when).toHaveCount(1);await expect(when).toBeVisible({ visible: !phone });
  if (phone) expect(await page.getByRole('heading', { level: 1 }).evaluate((el) => el.clientWidth)).toBeGreaterThanOrEqual(small ? 60 : 120);
  await shot('field');
  if (!phone) {
    asked.length = 0;
    await page.goto(`/studio/${scene.id}?workspace=advanced`);
    await expect(page.getByTestId('studio-saved')).toHaveText(said('Saved', (await last()).time, '$'));
    // The history on the page has the time, and the take is said once Takes has been open: no request of its own.
    expect(asked.filter((url) => !url.endsWith('?since=0'))).toEqual([]);
    await page.keyboard.press('t');await expect(page.getByRole('dialog')).toBeVisible();await page.keyboard.press('Escape');
    await expect(page.getByTestId('studio-saved')).toHaveText(said('Saved', (await last()).time, ` · from take ${next.number}`));
    await shot('advanced');
    // The row keeps its height through an edit, or the canvas jumps.
    for (const width of [1024, 1200, 1280, 1366]) {
      await page.setViewportSize({ width, height: 800 });
      const row = page.getByTestId('studio-saved').locator('..'), idle = (await row.boundingBox())!.height;
      await page.getByTestId('studio-saved').evaluate((el) => { el.style.display = 'none'; });
      expect((await row.boundingBox())!.height, `${width}`).toBe(idle);
      await page.getByTestId('studio-saved').evaluate((el) => { el.style.display = ''; });
    }
  }
});
