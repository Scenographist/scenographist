import { expect, test, type BrowserContext, type Page } from '@playwright/test';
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

async function exhibition(context: BrowserContext) {
  const project = await (await context.request.post('/api/projects', { data: { title: exhibitionTitle, category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: exhibitionTitle, bounds: exhibitionBounds } })).json() as Scene;
  expect((await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: seedExhibition() } })).status()).toBe(200);
  return scene;
}

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`the canvas names objects, rooms, stops and the route at ${size.width}`, async ({ page, context }, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize(size);
  await fixtureOwner(context, 'canvas-names');
  const scene = await exhibition(context);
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
  // In the title row on a wide screen, where the object list would lie over it.
  await expect(page.getByTestId('canvas-caption')).toHaveText(/\d rooms · 1 route · 4 stops$/);
  if (!phone) await expect(page.getByRole('region', { name: 'Guided Studio' }).locator('header').getByTestId('canvas-caption')).toBeVisible();
  await expect.poll(async () => (await shown(page)).filter((n) => n.kind === 'stop').map((n) => n.text)).toEqual(['1', '2', '3', '4']);
  const plan = await legible(page);
  // Room 1's name is wider than Room 1: Room 2 still has its own.
  expect(plan.filter((n) => n.kind === 'room').map((n) => n.text.slice(0, 6))).toEqual(['Room 1', 'Room 2', 'Room 3']);
  await shot('names-plan');

  // The selection is always named, and its measurements never lie over each other.
  await page.getByRole('listbox', { name: 'Scene objects' }).getByRole('option', { name: 'Display aperture', exact: true }).focus();
  await page.keyboard.press('Space');
  for (const view of ['Plan', '3D']) {
    await page.getByRole('group', { name: 'View', exact: true }).getByRole('button', { name: view, exact: true }).click();
    await expect.poll(async () => (await shown(page)).filter((n) => n.kind === 'selected').map((n) => n.text).join()).toMatch(/^\u2068?Display aperture/);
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

test('names follow a drag, stay with rooms in view, and give the measurements back when hidden', async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, 'canvas-names-move');
  const scene = await exhibition(context);
  await page.goto(`/studio/${scene.id}?workspace=guided`);
  await page.getByRole('group', { name: 'View', exact: true }).getByRole('button', { name: 'Plan', exact: true }).click();
  await page.getByRole('listbox', { name: 'Scene objects' }).getByRole('option', { name: 'Display stand', exact: true }).focus();
  await page.keyboard.press('Space');
  const name = page.locator('[data-kind="selected"]');
  await expect(name).toContainText('Display stand');
  await page.waitForTimeout(500);
  const start = (await name.boundingBox())!, centre = { x: start.x + start.width / 2, y: start.y - 25 };
  await page.mouse.move(centre.x, centre.y); await page.mouse.down();
  await page.mouse.move(centre.x + 60, centre.y + 60, { steps: 6 }); await page.mouse.move(centre.x + 120, centre.y + 90, { steps: 6 });
  await page.waitForTimeout(300);
  const during = (await name.boundingBox())!;
  await page.mouse.up();
  expect(Math.hypot(during.x + during.width / 2 - start.x - start.width / 2, during.y - start.y), 'moved with it, before release').toBeGreaterThan(40);
  await legible(page);

  // Off to one side, a room out of view is not named at the edge.
  for (let i = 0; i < 4; i++) await page.getByRole('button', { name: 'Zoom in' }).click();
  await page.waitForTimeout(400);
  const area = (await page.getByTestId('guided-scene').boundingBox())!;
  await page.mouse.move(area.x + 900, area.y + 700); await page.mouse.down({ button: 'right' });
  await page.mouse.move(area.x + 100, area.y + 700, { steps: 8 }); await page.mouse.up({ button: 'right' });
  await page.waitForTimeout(400);
  expect((await legible(page)).filter((n) => n.kind === 'room').map((n) => n.text.slice(0, 6))).not.toContain('Room 1');
  await page.getByRole('button', { name: 'Fit', exact: true }).click();

  // A small object's measurements are in one line with its name; without names they are drawn again.
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByPlaceholder('Find a command').fill('hide names on the canvas');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('canvas-names')).toHaveCount(0);
  await expect.poll(() => page.locator('[data-dimension]').evaluateAll((els) => els.filter((e) => (e as HTMLElement).style.visibility === 'hidden').length)).toBe(0);
});

test('a take thumbnail has none of what Plan draws', async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, 'canvas-names-takes');
  const pictures: Buffer[] = [];
  for (const view of ['3D', 'Plan']) {
    const scene = await exhibition(context);
    expect((await context.request.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Kept' } })).status()).toBe(201);
    await page.goto(`/studio/${scene.id}?workspace=guided`);
    await page.getByRole('group', { name: 'View', exact: true }).getByRole('button', { name: view, exact: true }).click();
    await expect(page.getByTestId('canvas-caption')).toHaveCount(view === 'Plan' ? 1 : 0);
    await page.getByRole('button', { name: /^Takes/ }).first().click();
    const kept = async () => (await (await context.request.get(`/api/scenes/${scene.id}/takes`)).json() as { takes: { name: string; thumbnailUrl: string | null }[] }).takes.find((t) => t.name === 'Kept')!.thumbnailUrl;
    await expect.poll(kept, { timeout: 30_000 }).toBeTruthy();
    pictures.push(await (await context.request.get((await kept())!)).body());
  }
  expect(pictures[1].equals(pictures[0])).toBe(true);
});
