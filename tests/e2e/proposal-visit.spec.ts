import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { Scene, SceneObjectInput } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';
import { pickObject, studioActions } from './simple-studio';

// A waiting proposal walked at eye height before anyone applies it. Synthetic data only; the local server reads the request.
test.use({ storageState: { cookies: [], origins: [] } });
const box = (id: string, name: string, x: number, width: number): SceneObjectInput => ({
  id, name, parentId: null, group: 'set', role: '', kind: 'box', params: {}, position: { x, y: .5, z: 0 }, size: { width, height: 1, depth: .5 }, rotation: { x: 0, y: 0, z: 0 },
  status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false,
});
async function setup(page: Page, context: BrowserContext, name: string) {
  await fixtureOwner(context, `proposal-visit-${name}`);
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic set', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const made = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Lobby' } })).json() as Scene, path = `/api/scenes/${made.id}`;
  const read = async () => await (await api.get(path)).json() as Scene;
  const write = async (ops: unknown[]) => expect((await api.post(`${path}/ops`, { data: { baseRevision: (await read()).revision, ops } })).status()).toBe(200);
  await write([box('bench', 'Bench', 0, 2), box('plinth', 'Plinth', -4, 1)].map((object) => ({ type: 'add', object })));
  // The session keeps the words in the field by itself.
  const sent: string[] = [];
  page.on('request', (r) => { if (r.method() !== 'GET' && /\/api\/(scenes|sessions)\//.test(r.url()) && !r.url().endsWith('/draft')) sent.push(r.url().split('/').pop()!); });
  await page.goto(`/studio/${made.id}`);
  await expect(page.getByTestId('guided-scene').locator('canvas')).toHaveCount(1);
  const bar = page.getByRole('region', { name: 'Ask for a change' }), said = bar.getByTestId('ask-status');
  const ask = async () => {
    const command = bar.getByRole('combobox', { name: 'Command' });
    await command.fill('move the bench 3 m stage left');
    await command.press('Enter');
    await expect(said).toContainText('Preview. Nothing has changed yet.');
    sent.length = 0;
    return bar.getByRole('button', { name: 'Show it as a visitor' });
  };
  return { bar, said, ask, sent, read, write, walk: page.getByRole('group', { name: 'Walking the proposal' }) };
}
// Where both boxes are, clear of the controls.
const shot = async (page: Page) => {
  const area = (await page.getByTestId('guided-scene').boundingBox())!;
  await page.waitForTimeout(400);
  return page.screenshot({ clip: { x: area.x + area.width * .2, y: area.y + area.height * .5, width: area.width * .6, height: area.height * .14 } });
};

test.describe('on a wide screen', () => {
  test.use({ viewport: { width: 1440, height: 900 }, contextOptions: { reducedMotion: 'reduce' } });

  test('the keyboard goes into a waiting proposal and back, and nothing is saved', async ({ page, context }, info) => {
    const { bar, ask, sent, read, walk } = await setup(page, context, 'wide'), { revision } = await read();
    await pickObject(page, 'Plinth');
    await page.keyboard.press('Shift+K');
    const button = await ask();
    // Another camera than the one the scene opens with.
    const area = (await page.getByTestId('guided-scene').boundingBox())!, x = area.x + area.width / 2, y = area.y + area.height * .8;
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 120, y - 30, { steps: 4 }); await page.mouse.up();
    const before = await shot(page);
    await button.press('Enter');
    await expect(walk.getByTestId('walk-proposal')).toHaveText('Proposal, not saved.');
    await expect(walk.getByRole('button', { name: 'Back to the proposal' })).toBeFocused();
    await expect(page.getByTestId('guided-announcer')).toContainText('Walking the proposal, which is not saved');
    await expect(walk.getByRole('button', { name: /Save this view|Start walks here/ })).toHaveCount(0);
    for (const name of ['Undo scene edit', 'Share', 'Takes T']) await expect(page.getByRole('button', { name, exact: true })).toBeDisabled();
    const inside = await shot(page);
    expect(inside.equals(before)).toBe(false);
    await page.keyboard.down('w'); await page.waitForTimeout(600); await page.keyboard.up('w');
    expect((await shot(page)).equals(inside)).toBe(false);
    for (const key of ['Control+z', 'Control+k', 'Delete']) await page.keyboard.press(key);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await info.attach('proposal-visit-1440', { body: await page.screenshot(), contentType: 'image/png' });
    expect((await new AxeBuilder({ page }).include('[data-testid="scene-walk"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations.map((v) => v.id)).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(walk).toHaveCount(0);
    await expect(button).toBeFocused();
    await expect(page.getByRole('button', { name: 'Takes T', exact: true })).toBeEnabled();
    await expect(page.getByTestId('guided-selection-bar')).toContainText('Plinth');
    await expect(bar.getByRole('button', { name: /^Apply/ })).toBeEnabled();
    expect((await shot(page)).equals(before), 'the camera and the outlines are back').toBe(true);
    expect([sent, (await read()).revision]).toEqual([[], revision]);
  });

  test('a change from another window ends the walk, and the proposal is checked again', async ({ page, context }) => {
    const { bar, said, ask, write, walk } = await setup(page, context, 'changed');
    await (await ask()).click();
    await expect(walk).toBeVisible();
    await write([{ type: 'move', id: 'plinth', position: { x: -5, y: .5, z: 0 } }]);
    await expect(walk).toHaveCount(0);
    await expect(page.getByTestId('visit-ended')).toHaveText('The walk ended: a newer revision was saved after the proposal you walked was made.');
    await expect(said).toContainText('it still fits');
    await page.getByRole('button', { name: 'Close the note about the walk' }).click();
    await expect(page.getByTestId('visit-ended')).toHaveCount(0);
    // Made again on the scene as it is now, and applied as always.
    await bar.getByRole('button', { name: 'Show it as a visitor' }).click();
    await walk.getByRole('button', { name: 'Back to the proposal' }).click();
    await bar.getByRole('button', { name: /^Apply/ }).click();
    await expect(said).toContainText('Applied.');
  });

  test('Search reaches nothing from the walk, and a take saved elsewhere ends it without the claim that the scene changed', async ({ page, context }) => {
    const { bar, ask, read, walk } = await setup(page, context, 'take');
    await (await ask()).click();
    await expect(walk).toBeVisible();
    // Search still opens, and nothing in it reaches the saved scene.
    await page.getByTestId('rail-search').click();
    const commands = page.getByRole('dialog', { name: 'Commands' });
    await expect(commands).toContainText('Commands are off until you leave the walk.');
    for (const name of ['takes', 'share']) {
      await commands.getByPlaceholder('Find a command').fill(name);
      await expect(commands.getByRole('option', { name: name === 'takes' ? /^Open Takes/ : /^Share for review/ })).toHaveAttribute('aria-disabled', 'true');
    }
    await commands.getByPlaceholder('Find a command').fill('plinth');
    await expect(commands.getByRole('option', { name: /Plinth/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(commands).toHaveCount(0);
    await expect(walk).toBeVisible();
    const { id } = await read();
    expect((await context.request.post(`/api/scenes/${id}/takes`, { data: {} })).ok()).toBe(true);
    await expect(page.getByTestId('visit-ended')).toHaveText('The walk ended: a newer revision was saved after the proposal you walked was made.');
    await expect(bar).toContainText('Nothing in the scene changed.');
  });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, contextOptions: { reducedMotion: 'reduce' } });

  test('the walk starts from the Ask sheet and comes back to it', async ({ page, context }, info) => {
    const { bar, ask, sent, walk } = await setup(page, context, 'phone');
    await studioActions(page).getByRole('button', { name: 'Ask', exact: true }).tap();
    const button = await ask();
    await button.tap();
    await expect(walk.getByTestId('walk-proposal')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Takes T', exact: true })).toBeDisabled();
    for (const control of await walk.getByRole('button').all()) { const b = (await control.boundingBox())!; expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(44); }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await info.attach('proposal-visit-390', { body: await page.screenshot(), contentType: 'image/png' });
    // Held sideways the words stay, and so does the way back.
    await page.setViewportSize({ width: 844, height: 390 });
    await walk.getByRole('button', { name: 'Place and view' }).tap();
    await expect(walk.getByTestId('walk-proposal')).toBeInViewport();
    await expect(walk.getByRole('button', { name: 'Back to the proposal' })).toBeInViewport();
    await info.attach('proposal-visit-844', { body: await page.screenshot(), contentType: 'image/png' });
    await page.setViewportSize({ width: 390, height: 844 });
    await walk.getByRole('button', { name: 'Back to the proposal' }).tap();
    await expect(button).toBeFocused();
    await expect(bar.getByRole('button', { name: /^Apply/ })).toBeVisible();
    await info.attach('proposal-back-390', { body: await page.screenshot(), contentType: 'image/png' });
    expect(sent).toEqual([]);
  });
});
