import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import type { Scene, SceneObjectInput } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';

// The start point and the reach check (#1228), in a real browser with its real worker. Synthetic data only.
for (const phone of [false, true]) test(`a start point is kept and an unreachable object is named ${phone ? 'on a phone' : 'on a desktop'}`, async ({ browser, baseURL }, info) => {
  const context = await browser.newContext({ baseURL, viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    await fixtureOwner(context, `walk-reach-${phone}`);
    const project = await (await context.request.post('/api/projects', { data: { title: 'Synthetic reach', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
    const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Synthetic reach', bounds: { width: 14, depth: 14, height: 6 } } })).json() as Scene;
    const object = (id: string, name: string, x: number, y: number, z: number) => ({ type: 'add', object: { id, name, parentId: null, kind: 'box', group: 'props', role: '', params: {}, position: { x, y, z }, size: { width: 1, height: 1, depth: 1 },
      rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false } as SceneObjectInput });
    const res = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [object('plinth', 'Plinth', 2, .5, -2), object('cloud', 'Cloud', 0, 5.4, 0)] } });
    expect(res.status(), await res.text()).toBe(200);
    const open = async () => {
      await page.goto(`/studio/${scene.id}?workspace=guided`);
      await expect(page.getByTestId('guided-scene').locator('canvas')).toHaveCount(1);
      await page.getByRole('button', { name: 'Scene tools', exact: true }).click();
      await page.getByRole('region', { name: 'Scene tools' }).getByRole('button', { name: 'Walk', exact: true }).click();
      if (phone) await page.getByRole('button', { name: 'Place and view' }).tap();
    };
    await open();
    const walk = page.getByRole('group', { name: 'Walking the scene' }), reach = walk.getByRole('group', { name: 'Start point and reach' });
    await expect(reach).toContainText('No start point is set');
    const workers = page.waitForEvent('worker');
    await reach.getByRole('button', { name: 'Check what can be reached' }).click();
    expect((await workers).url()).toContain('reach');
    await expect(reach.getByTestId('reach-report')).toContainText('1 of 2 objects cannot be reached.');
    await expect(reach.getByRole('list', { name: 'Not reached' })).toHaveText('Cloud: no way found');
    await info.attach(`walk-reach-${phone ? 390 : 1440}`, { body: await page.screenshot(), contentType: 'image/png' });
    // Two steps in and a turn, then kept.
    for (const name of ['Walk forward', 'Walk forward', 'Turn left']) { const pad = walk.getByRole('button', { name }); if (phone) await pad.tap(); else await pad.click(); }
    await reach.getByRole('button', { name: 'Start walks here' }).click();
    await expect(reach.getByRole('button', { name: 'Remove start point' })).toBeVisible();
    const stored = async () => (await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene).settings['play-start'] as { z: number; yaw: number } | null;
    await expect.poll(async () => (await stored())?.z ?? 99).toBeLessThan(6);
    expect((await stored())!.yaw).toBeGreaterThan(0);
    if (phone) for (const control of await walk.getByRole('button').all()) { const b = await control.boundingBox(); if (b) expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(44); }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone ? 390 : 1440);
    expect((await new AxeBuilder({ page }).include('[data-testid=scene-walk]').analyze()).violations).toEqual([]);
    await open();
    await expect(reach).toContainText('This scene has its own start point.');
    await reach.getByRole('button', { name: 'Remove start point' }).click();
    await expect.poll(stored).toBeNull();
  } finally { await context.close(); }
});
