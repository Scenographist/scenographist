import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import type { Scene, SceneObjectInput } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';
import { pickObject, sizePanel, studioActions } from './simple-studio';

/** Ask and typing on a phone, and the simple Studio on a tablet. Synthetic scenes; proposals are recorded, so no model runs. */
test.use({ storageState: { cookies: [], origins: [] }, hasTouch: true });
const opening: SceneObjectInput = { id: 'opening', name: 'Opening', parentId: null, group: 'set', role: '', kind: 'box', params: {}, position: { x: 0, y: 1, z: 0 }, size: { width: 2, height: 1.5, depth: 0.1 },
  rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false };

async function open(page: Page, context: BrowserContext, group: string, [width, height]: readonly [number, number]) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width, height });
  await fixtureOwner(context, `studio-phone-${group}`);
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Gallery study', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const made = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Gallery A', bounds: { width: 8, depth: 6, height: 4 } } })).json() as Scene;
  const read = async () => await (await api.get(`/api/scenes/${made.id}`)).json() as Scene;
  expect((await api.post(`/api/scenes/${made.id}/ops`, { data: { baseRevision: made.revision, ops: [{ type: 'add', object: opening }] } })).status()).toBe(200);
  const sent: string[] = [];
  page.on('request', (request) => { if (request.method() === 'POST' && /\/commands\/|\/ops$/.test(request.url())) sent.push(request.url().split('/').pop()!); });
  await page.route('**/commands/propose', async (route) => { const size = { width: 2.2, height: 1.5, depth: 0.1 };
    await route.fulfill({ json: { revision: (await read()).revision, discarded: 0, rows: [{ kind: 'operation', index: 0, call: { tool: 'resize', input: { id: 'opening', size } }, tool: 'resize', objectId: 'opening', objectName: 'Opening',
      op: { type: 'resize', id: 'opening', size }, changes: [{ field: 'width', before: 2, after: 2.2, unit: 'm' }], credits: 0, free: true }] } }); });
  await page.goto(`/studio/${made.id}`);
  await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
  return { sent, width: async () => (await read()).objects[0].size.width, scene: page.getByTestId('guided-scene'), command: page.getByRole('combobox', { name: 'Command' }), said: page.getByTestId('ask-status') };
}
/** Wholly on the screen, at least 44 px high, and hit at its middle. */
async function thumb(control: Locator) {
  await expect(control).toBeInViewport({ ratio: 0.98 });
  expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(43.9);
  expect(await control.evaluate((el) => { const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !!hit && (el.contains(hit) || hit.contains(el)); })).toBe(true);
}

for (const [width, height] of [[390, 844], [320, 568]] as const) test(`Ask on a ${width} × ${height} phone: a sheet that keeps its text and its proposal while closed, turned and offline`, async ({ page, context }, info) => {
  test.setTimeout(120_000);
  const { sent, width: saved, scene, command, said } = await open(page, context, `ask-${width}`, [width, height]);
  const ask = studioActions(page).getByRole('button', { name: /^Ask/ });
  await expect(command).toBeHidden();
  await thumb(ask);
  await ask.tap();
  await expect(command).toBeFocused();
  // Under 16 px an iPhone would zoom the page in.
  expect(await command.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);
  await command.fill('widen by 20 cm');
  // No connection: it says so, sends nothing and keeps the words.
  await page.evaluate(() => dispatchEvent(new Event('offline')));
  await expect(said).toContainText('No connection.');
  await expect(page.getByRole('button', { name: 'Ask', exact: true }).first()).toBeDisabled();
  await command.press('Enter');
  await page.getByRole('button', { name: 'Close', exact: true }).tap();
  await expect(ask).toBeFocused();
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await page.setViewportSize({ width: height, height: width });
  await page.locator('body').press('c');
  await expect(command).toHaveValue('widen by 20 cm');
  await page.setViewportSize({ width, height });
  expect(sent).toEqual([]);
  await command.press('Enter');
  await expect(said).toHaveText('Preview. Nothing has changed yet. Opening: width 2.0 m → 2.2 m');
  const apply = page.getByRole('button', { name: 'Apply', exact: true });
  for (const control of [apply, page.getByRole('button', { name: 'Reject' })]) { await control.scrollIntoViewIfNeeded(); await thumb(control); }
  expect((await scene.boundingBox())!.height).toBeGreaterThanOrEqual(height * 0.15);
  await info.attach(`ask-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.html) }))).toEqual([]);
  await page.getByRole('button', { name: 'Close', exact: true }).tap();
  await expect(ask).toHaveText('Ask · 1 waiting');
  await thumb(ask);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await ask.tap();
  await apply.tap();
  await expect(said).toContainText('Applied. Saved as a take');
  await expect(ask).toHaveText('Ask');
  expect(await saved()).toBe(2.2);
  await studioActions(page).getByRole('button', { name: 'Undo scene edit' }).tap();
  await expect.poll(saved).toBe(2);
  expect(sent).toEqual(['propose', 'apply', 'undo']);
});

test('a size typed on a phone: field, name and scene stay above the keyboard, and it survives a turn and a lost connection', async ({ page, context }, info) => {
  const { sent, width: saved, scene } = await open(page, context, 'typing', [390, 844]);
  const sheet = await pickObject(page, 'Opening'), width = sheet.getByLabel('Width', { exact: true }), nav = studioActions(page);
  await expect(width).toHaveAttribute('inputmode', 'decimal');
  await width.tap();
  const up = async () => {
    await expect(nav).toHaveCount(0);
    await width.fill('2,22');
    const set = sheet.getByRole('button', { name: 'Set width 2.22 m' }), back = sheet.getByRole('button', { name: 'Back to 2.00 m' });
    for (const control of [set, back]) await thumb(control);
    await expect(width).toBeInViewport({ ratio: 0.9 });
    await expect(sheet.getByRole('heading', { name: 'Opening' })).toBeInViewport({ ratio: 1 });
    expect((await scene.boundingBox())!.height).toBeGreaterThanOrEqual(100);
    return { set, back };
  };
  // A phone that makes the page shorter for its keyboard.
  await page.setViewportSize({ width: 390, height: 499 });
  await up();
  await info.attach('typing', { body: await page.screenshot(), contentType: 'image/png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(nav).toBeVisible();
  // One that keeps the page and shows less of it, as an iPhone does.
  const shown = (height: number) => page.evaluate((value) => {
    Object.defineProperty(visualViewport, 'height', { value, configurable: true });
    visualViewport!.dispatchEvent(new Event('resize'));
  }, height);
  await shown(499);
  const { set } = await up();
  expect((await set.boundingBox())!.y + 44).toBeLessThanOrEqual(499);
  await shown(844);
  // Turned, and with the connection gone, it is still there and still not sent.
  await page.setViewportSize({ width: 844, height: 390 });
  await page.evaluate(() => dispatchEvent(new Event('offline')));
  await expect(width).toHaveValue('2,22');
  await expect(width).toBeFocused();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await expect(width).toHaveValue('2,22');
  expect(sent).toEqual([]);
  await sheet.getByRole('button', { name: 'Back to 2.00 m' }).tap();
  await expect(width).toHaveValue('2');
  expect(sent).toEqual([]);
  await width.fill('2.22');
  await sheet.getByRole('button', { name: 'Set width 2.22 m' }).tap();
  await expect.poll(saved).toBe(2.22);
  expect(sent).toEqual(['ops']);
});

test('Scene tools on a phone: the next action, Measure and Note open where they are used', async ({ page, context }) => {
  await open(page, context, 'tools', [390, 844]);
  const tools = page.getByRole('region', { name: 'Scene tools' }), button = studioActions(page).getByRole('button', { name: 'Scene tools' });
  await button.tap();
  await thumb(tools.getByRole('button', { name: 'Walk the stage' }));
  await expect(tools.getByRole('button', { name: /^Note/ })).toBeDisabled();
  await tools.getByRole('button', { name: /^Measure/ }).tap();
  await expect(page.getByRole('dialog', { name: 'Measure scene distance' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Back to Studio' }).tap();
  await pickObject(page, 'Opening');
  await button.tap();
  await tools.getByRole('button', { name: /^Note/ }).tap();
  await expect(page.getByRole('dialog', { name: 'Note on Opening' })).toBeVisible();
});

for (const [width, height] of [[834, 1112], [768, 1024]] as const) test(`a ${width} × ${height} tablet has the scene, the ask bar and Precision ${width > 819 ? 'beside' : 'under'} it`, async ({ page, context }, info) => {
  const { scene, command } = await open(page, context, `tablet-${width}`, [width, height]);
  const precision = page.getByRole('button', { name: 'Precision', exact: true }), panel = page.getByRole('complementary', { name: 'Precision' });
  await expect(studioActions(page)).toHaveCount(0);
  await command.fill('widen it');
  await precision.tap();
  await expect(panel.getByRole('heading', { name: 'Precision' })).toBeFocused();
  await expect(panel.getByRole('heading', { name: 'Precision' })).toBeInViewport({ ratio: 1 });
  await expect.poll(async () => (await panel.boundingBox())!.width).toBe(width > 819 ? 340 : width);
  const [over, at] = [(await scene.boundingBox())!, (await panel.boundingBox())!];
  expect(over.height).toBeGreaterThanOrEqual(280);
  if (width > 819) expect(at.x).toBeGreaterThanOrEqual(over.x + over.width - 1); else expect(at.y).toBeGreaterThanOrEqual(over.y + over.height);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  await pickObject(page, 'Opening');
  await expect(sizePanel(page, 'Opening').getByLabel('Width', { exact: true })).toHaveValue('2');
  for (const control of await panel.getByRole('button').or(panel.getByRole('option')).filter({ visible: true }).all()) expect((await control.boundingBox())!.height, (await control.textContent()) ?? '').toBeGreaterThanOrEqual(43.9);
  const full = panel.getByRole('button', { name: /^Full workspace/ });
  await full.scrollIntoViewIfNeeded(); await thumb(full);
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.html) }))).toEqual([]);
  await info.attach(`tablet-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
  await page.getByRole('button', { name: 'Close Precision' }).tap();
  await expect(command).toHaveValue('widen it');
});
