import { expect, test, type Page } from '@playwright/test';
import type { Scene } from '../../shared/scene';
import { exhibitionBounds, exhibitionTitle, seedExhibition } from '../fixtures/experience/second-revision';
import { fixtureOwner } from './fixture-auth';

// Names on the Studio canvas, and rooms, route and stops in plan (#5, #156, #543). Synthetic data only.
const shown = (page: Page) => page.getByTestId('canvas-names').first().evaluate((layer) => {
  const area = layer.getBoundingClientRect();
  const measures = Array.from(layer.parentElement!.querySelectorAll<HTMLElement>('[data-dimension]')).filter((e) => e.style.display !== 'none' && e.style.visibility !== 'hidden');
  return [...Array.from(layer.children) as HTMLElement[], ...measures].filter((e) => e.style.display !== 'none').map((e) => {
    const r = e.getBoundingClientRect();
    return { kind: e.dataset.kind ?? 'measure', text: e.textContent!, x: r.x - area.x, y: r.y - area.y, w: r.width, h: r.height, inside: r.x >= area.x - 1 && r.y >= area.y - 1 && r.right <= area.right + 1 && r.bottom <= area.bottom + 1 };
  });
});
/** Everything written can be read: on the canvas, and not over anything else that is written. */
async function legible(page: Page) {
  const names = await shown(page);
  expect(names.filter((n) => !n.inside)).toEqual([]);
  for (const [i, a] of names.entries()) for (const b of names.slice(i + 1))
    expect(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h, `${a.text} over ${b.text}`).toBe(false);
  return names;
}

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`the canvas names objects, rooms, stops and the route at ${size.width}`, async ({ page, context }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize(size);
  await fixtureOwner(context, 'canvas-names');
  const project = await (await context.request.post('/api/projects', { data: { title: exhibitionTitle, category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: exhibitionTitle, bounds: exhibitionBounds } })).json() as Scene;
  expect((await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: seedExhibition() } })).status()).toBe(200);
  const writes: string[] = [];
  page.on('request', (r) => { if (r.method() !== 'GET' && r.url().includes('/api/')) writes.push(r.url()); });
  const shot = (name: string) => page.screenshot().then((body) => info.attach(`${name}-${size.width}`, { body, contentType: 'image/png' }));
  await page.goto(`/studio/${scene.id}?workspace=guided`);
  await expect(page.getByTestId('guided-scene').locator('canvas')).toHaveCount(1);
  // A phone keeps its screen for the scene: the names are in the list right below.
  const phone = size.width < 640;
  if (phone) expect(await shown(page)).toEqual([]);
  else await expect.poll(async () => (await shown(page)).length).toBeGreaterThan(3);
  expect((await legible(page)).every((n) => n.kind === 'object'), '3D has object names only').toBe(true);
  await expect(page.getByTestId('canvas-caption')).toHaveCount(0);
  await shot('names-3d');

  await page.getByRole('group', { name: 'View', exact: true }).getByRole('button', { name: 'Plan', exact: true }).click();
  await expect(page.getByTestId('canvas-caption')).toHaveText(/^\d rooms · 1 route · 4 stops$/);
  await expect.poll(async () => (await shown(page)).filter((n) => n.kind === 'stop').map((n) => n.text)).toContain('1');
  const plan = await legible(page);
  // Room 1's name is wider than Room 1: Room 2 still has its own.
  expect(plan.filter((n) => n.kind === 'room').map((n) => n.text.slice(0, 6))).toEqual(['Room 1', 'Room 2', 'Room 3']);
  await shot('names-plan');

  // The selection is always named, and its measurements never lie over each other.
  await page.getByRole('listbox', { name: 'Scene objects' }).getByRole('option', { name: 'Display aperture', exact: true }).focus();
  await page.keyboard.press('Space');
  for (const view of ['Plan', '3D']) {
    await page.getByRole('group', { name: 'View', exact: true }).getByRole('button', { name: view, exact: true }).click();
    await expect.poll(async () => (await shown(page)).filter((n) => n.kind === 'selected').map((n) => n.text).join()).toMatch(/^Display aperture/);
    await legible(page);
    expect(await page.locator('[data-kind="selected"]').first().evaluate((e) => e.scrollWidth <= e.clientWidth), 'written in full').toBe(true);
    await shot(`names-selected-${view}`);
  }
  // They are written beside a list that has them all, so nothing is read out twice.
  await expect(page.getByTestId('canvas-names').first()).toHaveAttribute('aria-hidden', 'true');

  // Field has them too, and one command hides them everywhere.
  await page.goto(`/studio/${scene.id}?field=1`);
  await expect.poll(async () => (await shown(page)).length).toBeGreaterThan(3);
  await legible(page);
  await shot('names-field');
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByPlaceholder('Find a command').fill('hide names on the canvas');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('canvas-names')).toHaveCount(0);
  await page.goto(`/studio/${scene.id}?workspace=guided`);
  await expect(page.getByTestId('guided-scene').locator('canvas')).toHaveCount(1);
  await expect(page.getByTestId('canvas-names')).toHaveCount(0);
  expect(writes).toEqual([]);
});
