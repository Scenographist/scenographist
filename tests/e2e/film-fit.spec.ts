import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput } from '../../shared/scene';

// Component-sheet drift "Film - Cam A": at 1440 × 900 the right camera panel
// must fit, with no horizontal page scroll and no control cut off at the edge.
test('Film Shoot panel with a selected camera fits a 1440 × 900 window', async ({ page, context }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, 'film-fit');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Film fit', category: 'film-scenography', chatType: 'concept' } })).json();
  let scene: Scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Film fit', discipline: 'film', bounds: { width: 24, depth: 18, height: 12 } } })).json();
  const camera: SceneObjectInput = {
    id: 'camera-a', parentId: null, name: 'Camera A', group: 'cameras', role: 'camera', kind: 'camera',
    params: { sensorFormat: 'Full frame', sensorWidth: 36, sensorHeight: 24, focalLength: 35, focusDistance: 7, aperture: 2.8, aspect: '2.39:1' },
    position: { x: 3, y: 1.6, z: 6 }, size: { width: 0.2, depth: 0.3, height: 0.2 }, rotation: { x: 0, y: 0, z: 0 },
    status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false,
  };
  const added = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'add', object: camera }] } });
  expect(added.ok()).toBe(true);
  scene = await added.json();
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button', { name: 'Shoot 4', exact: true }).click();
  await page.getByRole('button', { name: 'Camera A', exact: true }).click();
  await expect(page.getByLabel('Focal length (mm)', { exact: true })).toBeVisible();
  const fit = await page.evaluate(() => {
    const root = document.documentElement;
    const offenders = [...document.querySelectorAll<HTMLElement>('input,select,button,[role=slider]')]
      .filter((el) => el.offsetParent !== null)
      .map((el) => ({ label: el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 40) ?? el.tagName, right: el.getBoundingClientRect().right }))
      .filter((el) => el.right > window.innerWidth + 0.5);
    return { scrollWidth: root.scrollWidth, width: window.innerWidth, offenders };
  });
  expect(fit.offenders).toEqual([]);
  expect(fit.scrollWidth).toBeLessThanOrEqual(fit.width);
});
