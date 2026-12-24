import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { Scene } from '../../shared/scene';
import { exhibitionBounds, exhibitionTitle, seedExhibition } from '../fixtures/experience/second-revision';
import { fixtureOwner } from './fixture-auth';

// The object list by room, in the order of the visit (#137). Synthetic data only.
for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`the object list follows the visit at ${size.width}`, async ({ page, context }, info) => {
  test.setTimeout(120_000);
  const phone = size.width < 640;
  await page.setViewportSize(size);await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, 'object-list-rooms');
  const project = await (await context.request.post('/api/projects', { data: { title: exhibitionTitle, category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: exhibitionTitle, bounds: exhibitionBounds } })).json() as Scene;
  expect((await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: seedExhibition() } })).status()).toBe(200);
  const shot = (name: string) => page.screenshot().then((body) => info.attach(`${name}-${size.width}`, { body, contentType: 'image/png' }));
  await page.goto(`/studio/${scene.id}?workspace=guided`);
  const list = page.getByRole('listbox', { name: 'Scene objects' }), rooms = list.getByRole('group'), option = (name: string) => list.getByRole('option', { name, exact: true });
  const read = () => rooms.evaluateAll((all) => all.map((g) => [g.getAttribute('aria-label'), [...g.querySelectorAll('[role=option]')].map((o) => o.getAttribute('aria-label'))]));
  await expect(rooms.first()).toHaveAttribute('aria-label', 'Room 1 · Arrival stand · stop 1');
  const before = await read();
  expect(before.map(([label]) => label)).toEqual(['Room 1 · Arrival stand · stop 1', 'Room 2 · Experience stand · stops 2 and 4', 'Room 3 · Dwell · stop 3', ...(before.length > 3 ? ['Not in a room'] : [])]);
  expect(before[0][1]).toEqual(['Arrival graphic']);expect(before[2][1]).toEqual(['Audio speaker', 'Display stand']);
  await expect(page.getByTestId('guided-object-list')).toContainText('by route');
  await shot('rooms');
  expect((await new AxeBuilder({ page }).include('[data-testid="guided-object-list"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa', 'best-practice']).analyze()).violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.html) }))).toEqual([]);

  // The arrow keys go from room to room, and the room is said.
  await option('Arrival graphic').focus();
  await page.keyboard.press('ArrowDown');
  await expect(list.locator('[aria-selected=true]')).toHaveAttribute('aria-label', (before[1][1] as string[])[0]);
  await expect(page.getByTestId('guided-announcer')).toContainText('Room 2 · Experience stand');

  // A room's name finds what is in it.
  await page.getByLabel('Find objects by name or room').fill('dwell');
  await expect(list.getByRole('option')).toHaveCount(2);
  await option('Display stand').click();
  await expect(page.getByTestId('guided-room')).toHaveText('Room 3 · Dwell · stop 3');
  await shot('rooms-panel');
  await page.getByRole('complementary', { name: 'Display stand size and position' }).getByRole('button', { name: 'Close' }).click();
  await page.getByLabel('Find objects by name or room').fill('');

  // Moved to another room, it is listed there.
  const now = await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene;
  expect((await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: now.revision, ops: [{ type: 'move', id: 'stand', position: { x: -6, y: 0.5, z: -2 } }] } })).status()).toBe(200);
  await expect(rooms.first().getByRole('option')).toHaveCount(2);
  await page.goto(`/studio/${scene.id}?field=1`);
  await page.locator('body').press('q');
  await page.getByRole('dialog').getByRole('button', { name: 'Display stand', exact: true }).click();
  await expect(page.getByTestId('field-selection')).toContainText('Room 1 · Arrival stand · stop 1');
  await shot('rooms-field');
});
