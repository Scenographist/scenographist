import { test, expect } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { readFile } from 'node:fs/promises';
import { unzipSync, strFromU8 } from 'fflate';

const HEIGHT = 'Position Y';
/** Fixture centres in metres from the downloaded MVR, read without the app's own reader. */
const centres = (bytes: Uint8Array) => {
  const xml = strFromU8(unzipSync(bytes)['GeneralSceneDescription.xml']);
  return Array.from(xml.matchAll(/<Fixture name="([^"]+)"[^>]*>\s*<Matrix>([^<]+)<\/Matrix>/g), m => {
    const origin = Array.from(m[2].matchAll(/\{([^}]+)\}/g), g => g[1]).at(-1)!;
    const [x, y, z] = origin.split(',').map(Number);
    return { name: m[1], x: x / 1000, y: z / 1000, z: -y / 1000 };
  });
};

test('lowering a bar takes its height and fixtures along, everywhere, and a locked fixture stops it', async ({ page, context }) => {
  const api = context.request;
  await fixtureOwner(context, 'lighting-bar');
  const project = await (await api.post('/api/projects', { data: { title: 'Bar moves', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Rig', discipline: 'stage', bounds: { width: 12, depth: 8, height: 4 } } })).json();
  const read = async () => await (await api.get(`/api/scenes/${scene.id}`)).json();
  const rig = async () => {
    const objects = (await read()).objects as any[];
    const bar = objects.find(o => o.kind === 'lighting_position');
    return { bar, fixtures: objects.filter(o => o.kind === 'fixture') };
  };
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button', { name: 'Light 3', exact: true }).click();
  await page.getByRole('button', { name: 'Add bar', exact: true }).click();
  await expect.poll(async () => !!(await rig()).bar).toBe(true);
  await page.getByRole('button', { name: /LX 1/ }).first().click();
  await page.getByRole('button', { name: 'profile', exact: true }).click();
  await expect.poll(async () => (await rig()).fixtures.length).toBe(1);
  await page.getByRole('button', { name: 'fresnel', exact: true }).click();
  await expect.poll(async () => (await rig()).fixtures.length).toBe(2);
  const start = await rig();
  // A new bar hangs just under the top of this 4 m playing area (#849).
  expect(start.bar).toMatchObject({ position: { y: 3.95 }, params: { height: 3.95 } });
  expect(start.fixtures.map(f => f.position.y)).toEqual([3.7, 3.7]);

  const section = page.getByTestId('lighting-position-inspector');
  await expect(section).toContainText('Carries 2 fixtures.');
  const height = page.getByLabel(HEIGHT, { exact: false }).first();
  await height.fill('3'); await height.press('Enter');
  await expect.poll(async () => (await rig()).fixtures.map(f => f.position.y)).toEqual([2.75, 2.75]);
  const low = await rig();
  expect(low.bar).toMatchObject({ position: { y: 3 }, params: { height: 3 } });
  expect(low.fixtures.map(f => f.params)).toEqual(start.fixtures.map(f => f.params));
  await expect(section.getByRole('status')).toHaveCount(0);

  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Rig MVR', exact: true }).click();
  const placed = centres(await readFile((await (await downloading).path())!));
  expect(placed).toHaveLength(2);
  for (const f of low.fixtures) {
    const at = placed.find(p => p.name === f.name)!;
    for (const axis of ['x', 'y', 'z'] as const) expect(Math.abs(at[axis] - f.position[axis])).toBeLessThan(1e-3);
  }

  await page.getByRole('button', { name: /^Undo/ }).first().click();
  await expect.poll(async () => (await rig()).fixtures.map(f => f.position.y)).toEqual([3.7, 3.7]);
  expect((await rig()).bar.params.height).toBe(3.95);

  // Reload, lock one fixture, and try again: nothing moves and the reason is on screen.
  const now = await read();
  expect((await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: now.revision, ops: [{ type: 'set locked', id: start.fixtures[1].id, locked: true }] } })).status()).toBe(200);
  await page.reload();
  await page.getByRole('button', { name: 'Light 3', exact: true }).click();
  await page.getByRole('button', { name: /LX 1/ }).first().click();
  const before = await read();
  await height.fill('3'); await height.press('Enter');
  await expect(page.getByText(/LX 1 was not moved: .* hangs on it and is locked/).first()).toBeVisible();
  expect(await read()).toEqual(before);
});
