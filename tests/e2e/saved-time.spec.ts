import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { Scene, SceneLog, SceneObjectInput } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';

// When the scene was saved, and the take it came from (#5, #156, #543). Synthetic scene only.
test.use({ storageState: { cookies: [], origins: [] }, locale: 'en-GB', timezoneId: 'Europe/Paris' });
const box: SceneObjectInput = { id: 'bench', name: 'Bench 1', parentId: null, kind: 'box', group: 'set', role: 'platform', params: {},
  position: { x: 0, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false };
const clock = (time: string) => new Date(time).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' });

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 320, height: 568 }]) test(`the saved time is the server's, in Guided, Field and Advanced at ${size.width}`, async ({ page, context }, info) => {
  test.setTimeout(90_000);
  const phone = size.width < 640, small = size.width < 360;
  await page.setViewportSize(size);await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, 'saved-time');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Saved time', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Saved time', bounds: { width: 12, depth: 10, height: 6 } } })).json() as Scene;
  expect((await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'add', object: box }] } })).status()).toBe(200);
  const take = async () => await (await api.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Kept' } })).json() as { number: number };
  const kept = await take();
  const last = async () => ((await (await api.get(`/api/scenes/${scene.id}/ops?since=0`)).json()) as SceneLog[]).at(-1)!;
  const asked: string[] = [];
  page.on('request', (r) => { if (r.method() === 'GET' && r.url().includes('/ops?since=')) asked.push(r.url()); });
  const shot = (name: string) => page.screenshot().then((body) => info.attach(`${name}-${size.width}`, { body, contentType: 'image/png' }));
  const state = page.getByTestId('guided-save-state');

  // As the server saved it, though this page did not see it happen.
  await page.goto(`/studio/${scene.id}?workspace=guided`);
  await expect(state).toContainText(`All changes saved ${clock((await last()).time)} · from take ${kept.number}`);
  expect(asked).toHaveLength(1);
  await shot('guided');
  if (phone) expect(await state.evaluate((el) => (el.querySelector('[aria-hidden][title]') as HTMLElement).innerText.trim())).toBe(small ? 'Saved' : `Saved ${clock((await last()).time)}`);
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.html) }))).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);

  // Somebody else's edit, and a new take: both bring their own time, and nothing more is asked for.
  await expect(page.locator('[data-render-stats]').first()).toBeAttached();
  const now = await (await api.get(`/api/scenes/${scene.id}`)).json() as Scene;
  expect((await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: now.revision, ops: [{ type: 'rename', id: 'bench', name: 'Bench one' }] } })).status()).toBe(200);
  await expect(page.getByRole('option', { name: 'Bench one', exact: true })).toBeVisible();
  const next = await take();
  await expect(state).toContainText(`All changes saved ${clock((await last()).time)} · from take ${next.number}`);
  expect(asked.length).toBeLessThanOrEqual(2);

  await page.goto(`/studio/${scene.id}?field=1`);
  await expect(state).toContainText(clock((await last()).time));
  await shot('field');
  if (!phone) {
    await page.goto(`/studio/${scene.id}?workspace=advanced`);
    await expect(page.getByTestId('studio-saved')).toHaveText(`Saved ${clock((await last()).time)} · from take ${next.number}`);
    await shot('advanced');
  }
});
