import { expect, test, type BrowserContext, type Locator } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput } from '../../shared/scene';

// #10, #19: Share offers the scene as it is now, once, and hands its take to Export and back.
const box = (id: string, name: string, x: number): SceneObjectInput => ({
  id, parentId: null, name, group: 'set', role: 'platform', kind: 'box', params: {},
  position: { x, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 },
  status: 'draft', asset: null, material: null, notes: null, visible: true, locked: false,
});
/** The current take holds one bench; the live scene has a second one since. */
async function changedScene(context: BrowserContext, group: string) {
  await fixtureOwner(context, group);
  const project = await (await context.request.post('/api/projects', { data: { title: 'Synthetic gallery', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Synthetic gallery' } })).json() as Scene;
  const add = async (baseRevision: number, object: SceneObjectInput) => {
    const res = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision, ops: [{ type: 'add', object }] } });
    expect(res.status()).toBe(200);
  };
  await add(scene.revision, box('one', 'Bench 1', -2));
  const take = await (await context.request.post(`/api/scenes/${scene.id}/takes`, { data: {} })).json() as { id: string; number: number };
  await add((await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene).revision, box('two', 'Bench 2', 2));
  return { id: scene.id, take };
}
const settled = (dialog: Locator) => dialog.evaluate(async root => {
  await Promise.all(root.getAnimations({ subtree: true }).map(a => a.finished.catch(() => undefined)));
});

for (const viewport of [{ name: '1440', width: 1440, height: 900 }, { name: '390', width: 390, height: 844 }]) {
  test(`the scene as it is now is shared by keyboard with one take and one link, although both answers were lost, at ${viewport.name}`, async ({ page, context }, info) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const { id, take } = await changedScene(context, `share-now-${viewport.name}`);
    const read = async (path: string) => (await context.request.get(`/api/scenes/${id}/${path}`)).json();
    // The server does the work, then the first answer to each is dropped.
    for (const path of ['takes', 'review-links']) {
      let drop = true;
      await page.route(`**/api/scenes/${id}/${path}`, async route => {
        if (route.request().method() !== 'POST' || !drop) return route.continue();
        drop = false;
        await route.fetch();
        await route.abort();
      });
    }
    await page.goto(`/studio/${id}`);
    const opener = page.getByRole('button', { name: 'Share', exact: true });
    await opener.focus();
    await page.keyboard.press('Enter');
    const sheet = page.getByRole('dialog', { name: 'Share for review' });
    await expect(sheet.getByText('Your newer changes are not in this link.', { exact: true })).toBeVisible();
    await settled(sheet);
    const next = take.number + 1, list = sheet.getByTestId('share-take'), create = sheet.getByTestId('share-create');
    await expect(create).toHaveText('Create link');
    await list.focus();
    await page.keyboard.press('Enter');
    const entry = page.getByRole('option', { name: `The scene as it is now · saves Take ${next}`, exact: true });
    await expect(entry).toBeVisible();
    await page.keyboard.press('Home');
    await expect(entry).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(list).toBeFocused();
    await expect(list).toContainText(`saves Take ${next}`);
    await expect(create).toHaveText(`Save Take ${next} and create its link`);
    await expect(sheet.getByTestId('share-left-out')).toHaveCount(0);
    expect(await sheet.evaluate(root => root.scrollWidth <= root.clientWidth)).toBe(true);
    expect((await new AxeBuilder({ page }).include('[data-testid=share-sheet]').analyze()).violations.filter(v => ['serious', 'critical'].includes(v.impact ?? ''))).toEqual([]);
    await info.attach(`share-now-${viewport.name}`, { body: await page.screenshot({ path: process.env.SHOT ? `${process.env.SHOT}-${viewport.name}.png` : undefined }), contentType: 'image/png' });

    await create.focus();
    await page.keyboard.press('Enter');
    await expect(sheet.getByRole('alert')).toContainText(`Take ${next} is saved.`);
    await expect(create).toHaveText('Retry');
    await expect(create).toBeFocused();
    // A try that is refused in between does not lose track of the link already made.
    await page.route(`**/api/scenes/${id}/review-links`, route => route.fulfill({ status: 429, json: { error: 'Too many requests' } }), { times: 1 });
    await page.keyboard.press('Enter');
    await expect(sheet.getByRole('alert')).toHaveText('Too many requests.');
    await expect(create).toBeFocused();
    await page.keyboard.press('Enter');
    const url = await sheet.getByLabel('Created review link').inputValue();
    expect((await read('takes')).takes).toHaveLength(next);
    expect(await read('review-links')).toHaveLength(1);
    await expect(sheet.getByTestId('share-link-row')).toHaveCount(1);
    const shown = await (await context.request.get(`/api${new URL(url).pathname}`)).json() as { scene: Scene };
    expect(shown.scene.objects.map(o => o.name).sort()).toEqual(['Bench 1', 'Bench 2']);

    // The older take goes to Export, back to Share, and focus ends where it began.
    await list.focus();
    await page.keyboard.press('Enter');
    await page.getByRole('option', { name: new RegExp(`^Take ${take.number} `) }).click();
    await expect(sheet.getByText('Your newer changes are not in this link.', { exact: true })).toBeVisible();
    await sheet.getByRole('button', { name: 'Export files instead', exact: true }).press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Export', exact: true });
    await expect(dialog.getByTestId('export-source')).toHaveValue(take.id);
    await expect(sheet).toHaveCount(0);
    await settled(dialog);
    const back = dialog.getByRole('button', { name: 'Share a link instead', exact: true });
    await back.scrollIntoViewIfNeeded();
    expect(await dialog.evaluate(root => root.scrollWidth <= root.clientWidth)).toBe(true);
    await info.attach(`export-to-share-${viewport.name}`, { body: await page.screenshot({ path: process.env.SHOT ? `${process.env.SHOT}-export-${viewport.name}.png` : undefined }), contentType: 'image/png' });
    await back.press('Enter');
    await expect(list).toContainText(`Take ${take.number} ·`);
    await expect(dialog).toHaveCount(0);
    await settled(sheet);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(opener).toBeFocused();
  });
}
