import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

/** #374: what a take keeps is readable without JSON, and looking at an older take leaves the scene alone. */
for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`an older take lists what it keeps at ${size.width}px, and the scene stays as it is`, async ({ page, context }, info) => {
    test.setTimeout(120_000);
    await page.setViewportSize(size);
    await fixtureOwner(context, `take-contents-${size.width}`);
    const api = context.request;
    const project = await (await api.post('/api/projects', { data: { title: 'Take contents', category: 'stage-design', chatType: 'concept' } })).json();
    const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Hall', bounds: { width: 12, depth: 10, height: 6 } } })).json();
    const box = (id: string, name: string, x: number) => ({ type: 'add', object: {
      id, name, kind: 'box', params: {}, position: { x, y: 0.5, z: 0 }, rotation: { x: 0, y: 0, z: 0 },
      size: { width: 1, height: 1, depth: 1 }, parentId: null, group: 'set', role: 'plinth', status: 'draft', notes: '', locked: false, visible: true, material: null, asset: null,
    } });
    const edit = async (...ops: unknown[]) => {
      const { revision } = await (await api.get(`/api/scenes/${scene.id}`)).json();
      const result = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: revision, ops } });
      expect(result.status(), await result.text()).toBe(200);
    };
    await edit(box('plinth', 'Plinth', -2), box('bench', 'Bench', 2));
    const take = await (await api.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'First' } })).json();
    await edit({ type: 'remove', id: 'bench' }, box('screen', 'Screen', 3));
    const before = await (await api.get(`/api/scenes/${scene.id}`)).json();

    await page.goto(`/studio/${scene.id}?take=${take.id}`);
    const sheet = page.getByRole('dialog', { name: 'Takes' });
    await sheet.locator(`[data-take-row="${take.id}"]`).click();
    const opener = sheet.getByText('What this take keeps', { exact: true });
    await opener.press('Enter');
    const list = sheet.getByLabel('What this take keeps');
    await expect(list).toContainText('Sizes and settings kept, no file needed · 2');
    await expect(list).toContainText('Bench, Plinth');
    await expect(list).not.toContainText('Screen');
    await expect(sheet.getByText('This take cannot change. Looking at it does not change your scene.')).toBeVisible();
    expect(await list.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await list.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`take-contents-${size.width}.png`), mask: [page.getByText(/@example\.test/i)], maskColor: '#10141a' });
    expect(await (await api.get(`/api/scenes/${scene.id}`)).json()).toEqual(before);
  });
}
