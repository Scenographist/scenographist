import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { openObjects } from './simple-studio';
import type { Scene } from '../../shared/scene';

// #149, #156: a session that ends away from Studio. Back and a reload both lead
// to the same scene with the same object selected once the person is signed in.
test.use({ storageState: { cookies: [], origins: [] } });

for (const [width, height] of [[1440, 900], [390, 844]] as const)
  test(`a session that ends while on Connect keeps the scene and selection through Back and a reload at ${width}x${height}`, async ({ page, context }) => {
    test.setTimeout(90_000);
    page.setDefaultTimeout(8_000);
    await page.setViewportSize({ width, height });
    await fixtureOwner(context, `session-return-${width}`);
    const session = await context.cookies();
    const api = context.request;
    const project = await (await api.post('/api/projects', { data: { title: 'Harbour light', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
    const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'North quay', discipline: 'stage' } })).json() as Scene;
    expect((await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: ['Bench', 'Screen'].map((name, i) => ({ type: 'add', object: {
      id: name.toLowerCase(), parentId: null, name, group: 'set', role: 'platform', kind: 'box', params: {}, position: { x: i * 5, y: 0.5, z: 0 }, size: { width: 3, depth: 2, height: 1 },
      rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false } })) } })).status()).toBe(200);

    await page.goto(`/studio/${scene.id}`);
    await openObjects(page);
    const chosen = page.getByRole('option', { name: /^Screen/, selected: true });
    await page.getByRole('option', { name: /^Screen/ }).click();
    await page.keyboard.press('Escape');
    await openObjects(page);
    await expect(chosen).toBeVisible();
    await page.getByRole('button', { name: /Switch workspace$/ }).click();
    await page.getByTestId('link-workspace-connect').click();
    await expect(page).not.toHaveURL(new RegExp(scene.id));

    await context.clearCookies();
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`/studio/${scene.id}`));
    // What was loaded stays, and the page says the session ended.
    await expect(page.getByTestId('connection-status')).toContainText('Session expired', { timeout: 20_000 });
    await openObjects(page);
    await expect(chosen).toBeVisible();

    // A reload has nothing to show without a session, and names no scene.
    await page.reload();
    await expect(page.getByText('Sign in to continue')).toBeVisible();
    await expect(page.getByText('North quay')).toHaveCount(0);
    expect(new URL(page.url()).pathname).toBe(`/studio/${scene.id}`);

    await context.addCookies(session);
    await page.reload();
    await expect(page.getByTestId('connection-status')).toContainText('Signed in', { timeout: 30_000 });
    await openObjects(page);
    await expect(chosen).toBeVisible();
  });
