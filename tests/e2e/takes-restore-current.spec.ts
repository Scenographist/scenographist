import { test, expect } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene } from '../../shared/scene';

// #846: the current take is a saved snapshot; the working scene can move on from it.
test('restores the current take over a changed scene after a confirmation, in both tabs and after a reload', async ({ page, context }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, 'takes-restore-current');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Restore current take', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'One deck', bounds: { width: 20, depth: 20, height: 8 } } })).json() as Scene;
  const read = async () => await (await api.get(`/api/scenes/${scene.id}`)).json() as Scene;
  const write = async (ops: unknown[]) => expect((await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: (await read()).revision, ops } })).status()).toBe(200);
  const width = async () => (await read()).objects.find(o => o.id === 'deck')!.size.width;
  const deck = { id: 'deck', name: 'Deck', kind: 'platform', group: 'set', role: 'platform', parentId: null, params: { deckThickness: 0.02 }, position: { x: 0, y: 0.5, z: 0 }, size: { width: 4, depth: 2, height: 1 }, rotation: { x: 0, y: 0, z: 0 }, asset: null, material: null, notes: null, visible: true, locked: false, status: 'blockout' };
  await write([{ type: 'add', object: deck }]);
  expect((await api.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Four metre deck' } })).status()).toBe(201);
  await write([{ type: 'resize', id: 'deck', size: { width: 6, depth: 2, height: 1 } }]);

  const other = await context.newPage();
  for (const p of [page, other]) await p.goto(`/studio/${scene.id}`);
  const field = (p: typeof page) => p.getByLabel('Width', { exact: true });
  for (const p of [page, other]) {
    await p.getByRole('button', { name: /^Deck/ }).first().click();
    await expect(field(p)).toHaveValue(/^6/);
  }
  const openTakes = async () => {
    await page.getByRole('button', { name: /^Takes/ }).first().click();
    return page.getByRole('list', { name: 'Take tree' }).getByRole('listitem').filter({ hasText: 'Four metre deck' });
  };
  let row = await openTakes();
  await expect(row.getByText('Working scene changed')).toBeVisible();
  await expect(row.getByTestId('working-scene-changes')).toContainText('resized deck to 6.0');
  const restore = row.getByRole('button', { name: 'Restore', exact: true });
  await restore.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(restore).toBeFocused();
  expect(await width()).toBe(6);
  await restore.click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Restore without saving' }).click();
  await expect(restore).toBeDisabled();
  await expect(row.getByText('Working scene changed')).toHaveCount(0);
  expect(await width()).toBe(4);
  await page.keyboard.press('Escape');
  for (const p of [page, other]) await expect(field(p)).toHaveValue(/^4/);
  await page.reload();
  await page.getByRole('button', { name: /^Deck/ }).first().click();
  await expect(field(page)).toHaveValue(/^4/);

  // Keeping the working scene first leaves it in the tree.
  await write([{ type: 'resize', id: 'deck', size: { width: 8, depth: 2, height: 1 } }]);
  row = await openTakes();
  await row.getByRole('button', { name: 'Restore', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Save a take, then restore' }).click();
  await expect(page.getByRole('list', { name: 'Take tree' }).getByRole('listitem')).toHaveCount(3);
  await expect(row.getByText('Current', { exact: true })).toBeVisible();
  expect(await width()).toBe(4);
});
