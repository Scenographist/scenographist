import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { objectRow, pickObject, simpleStudio, sizePanel, studioActions, unobstructedScene } from './simple-studio';
import type { Scene, SceneObjectInput } from '../../shared/scene';

// The disposable server funds nobody and sells nothing: the balance, the packs, the plan and their prices are made up.
// Editing, asking, takes, Share and Export are the local server's own. No Stripe page is opened.
test.use({ storageState: { cookies: [], origins: [] } });

const bench: SceneObjectInput = {
  id: 'bench', name: 'Bench', parentId: null, group: 'set', role: '', kind: 'box', params: {},
  position: { x: 0, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 0.5 }, rotation: { x: 0, y: 0, z: 0 },
  status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false,
};
const empty = { status: 'funded', unit: 'microcredits', available: 0, reserved: 0, spent: 5_000_000, debt: 0, frozen: false, lots: [], held: { count: 0 } };
const offers = { offered: true, reason: 'ok', expiresAfterDays: null, packs: [{ id: 'made-up', credits: 50, amount: 400, currency: 'usd' }] };
const plan = { id: 'made-up-studio', name: 'studio', description: null, active: true, metadata: { tier: 'studio' },
  prices: [{ id: 'made-up-price', unit_amount: 1200, currency: 'usd', active: true, lookup_key: 'studio', recurring: { interval: 'month' } }] };
const PAID = /\/(dress|dress-all|split|image-layouts|worlds|retry|regenerate|commands\/apply)$/;
const WORDS = 'No credits are left. Generating needs credits. Editing and asking for changes still work.';

async function setup(page: Page, context: BrowserContext, objects: SceneObjectInput[] = [bench]) {
  await fixtureOwner(context, 'studio-no-credits');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic set', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Gallery A' } })).json() as Scene;
  const read = async () => await (await api.get(`/api/scenes/${scene.id}`)).json() as Scene;
  expect((await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: objects.map((object) => ({ type: 'add', object })) } })).status()).toBe(200);
  const paid: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && PAID.test(new URL(r.url()).pathname)) paid.push(r.url()); });
  await page.route('**/api/billing/credits', (r) => r.fulfill({ json: empty }));
  await page.route('**/api/billing/credits/top-ups', (r) => r.fulfill({ json: offers }));
  await page.route('**/api/scenes/*/estimate', (r) => {
    const { objects } = r.request().postDataJSON() as { objects: object[] };
    return r.fulfill({ json: { unit: 'credits', totalCredits: 5 * objects.length, totalMinutes: 2, objects: objects.map((o) => ({ ...o, provider: 'meshy', credits: 5, minutes: 2 })) } });
  });
  await page.route('**/api/stripe/products', (r) => r.fulfill({ json: { data: [plan] } }));
  return { id: scene.id, read, paid, open: () => page.goto(`/studio/${scene.id}`), line: page.getByRole('region', { name: 'Credits', exact: true }), command: page.getByRole('combobox', { name: 'Command' }) };
}
const axe = async (page: Page) => expect((await new AxeBuilder({ page }).include('[data-testid="no-credits"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze()).violations.map((v) => v.id)).toEqual([]);
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

test('with no credits, editing, asking, Undo, a take, Share and Export work, and nothing paid is sent', async ({ page, context }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { read, paid, open, line, command } = await setup(page, context);
  await open();
  await expect(line.locator('p')).toHaveText(WORDS);
  await expect(page.getByTestId('guided-announcer')).toHaveText(WORDS);
  await expect(line.getByRole('link', { name: 'See plans' })).toHaveAttribute('href', '/settings/plans');
  await expect(line.getByRole('button', { name: 'Add credits' })).toBeVisible();
  await page.screenshot({ path: info.outputPath('no-credits-1440.png') });
  expect((await line.boundingBox())!.height).toBeLessThanOrEqual(48);
  expect(await unobstructedScene(page)).toBeGreaterThanOrEqual(0.6);
  await axe(page);

  // Nothing selected: the list. Then the size of what is selected, and Undo.
  await line.getByRole('button', { name: 'Edit by hand' }).press('Enter');
  await expect(page.getByRole('button', { name: /^Objects and layers/ })).toBeFocused();
  await objectRow(page, 'Bench').click();
  await line.getByRole('button', { name: 'Edit by hand' }).press('Enter');
  const width = sizePanel(page, 'Bench').getByLabel('Width', { exact: true });
  await expect(width).toBeFocused();
  await width.fill('3');
  await width.press('Enter');
  await expect.poll(async () => (await read()).objects[0].size.width).toBe(3);
  await page.getByRole('button', { name: 'Undo scene edit' }).click();
  await expect.poll(async () => (await read()).objects[0].size.width).toBe(2);

  // What has a price says why it waits.
  await page.getByRole('button', { name: /^Finish/ }).click();
  await expect(page.getByRole('group', { name: 'Generate' }).getByRole('button', { name: 'draft' })).toBeDisabled();
  await expect(page.getByTestId('no-credits-note')).toHaveText('No credits are left. This needs credits, so it cannot start now.');
  await page.getByRole('button', { name: 'Close Precision' }).click();

  await command.fill('move the bench 3 m stage left');
  await command.press('Enter');
  const bar = page.getByTestId('ask-bar');
  await bar.getByRole('button', { name: /^Apply/ }).click();
  await expect(page.getByTestId('ask-status')).toContainText('Saved as a take');
  expect((await read()).objects[0].position.x).toBe(3);

  await page.getByRole('button', { name: 'Share', exact: true }).first().click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+Shift+e');
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(paid).toEqual([]);
});

test('the purchase and the way back keep the selection and the typed request, and start nothing', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { id, paid, open, line, command } = await setup(page, context);
  await page.route('**/api/billing/credits/top-up', (r) => r.fulfill({ json: { url: '/settings?purchase=cancelled' } }));
  const asked: string[] = [];
  page.on('request', (r) => { if (/\/ask$|\/propose$/.test(r.url())) asked.push(r.url()); });
  await open();
  await pickObject(page, 'Bench');
  await command.fill('move the bench to x 3 m');
  await line.getByRole('button', { name: 'Add credits' }).press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Add credits' });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(line.getByRole('button', { name: 'Add credits' })).toBeFocused();
  await expect(command).toHaveValue('move the bench to x 3 m');
  await page.keyboard.press('Enter');
  let warned = false;
  page.on('dialog', (d) => { warned = true; void d.accept(); });
  await dialog.getByRole('button', { name: 'Continue to payment' }).click();
  await expect(page).toHaveURL(/\/settings\?purchase=cancelled$/);
  expect(warned).toBe(false);
  await page.goto(`/studio/${id}`);
  await expect(command).toHaveValue('move the bench to x 3 m');
  await expect(simpleStudio(page).getByRole('toolbar', { name: 'Bench' })).toBeVisible();
  await expect(line).toBeVisible();
  expect([asked, paid]).toEqual([[], []]);
});

for (const [width, height] of [[390, 844], [320, 640]] as const) test(`on a phone at ${width}x${height} the line is in Ask, also with text at 200%`, async ({ page, context }, info) => {
  await page.setViewportSize({ width, height });
  const { paid, open, line } = await setup(page, context);
  await open();
  const ask = studioActions(page).getByRole('button', { name: 'Ask', exact: true });
  await expect(ask).toBeVisible();
  await expect(line).toBeHidden();
  await ask.click();
  await expect(line.locator('p')).toHaveText(WORDS);
  await expect(line.getByRole('button', { name: 'Add credits' })).toBeVisible();
  await expect(line.getByRole('link', { name: 'See plans' })).toBeVisible();
  await page.screenshot({ path: info.outputPath(`no-credits-${width}.png`) });
  for (const target of await line.locator('button, a').all()) expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(36);
  await fits(page);
  await axe(page);
  await line.getByRole('button', { name: 'Edit by hand' }).click();
  await expect(objectRow(page, 'Bench')).toBeFocused();

  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await expect(page.locator(':root[data-large-text]')).toHaveCount(1);
  await ask.click();
  const byHand = line.getByRole('button', { name: 'Edit by hand' });
  await byHand.scrollIntoViewIfNeeded();
  await expect(byHand).toBeInViewport();
  await page.screenshot({ path: info.outputPath(`no-credits-${width}-200.png`) });
  await fits(page);
  const past = await line.evaluate((el) => [...el.querySelectorAll('*')].filter((x) => x.getBoundingClientRect().right > innerWidth + 1).length);
  expect(past).toBe(0);
  expect(paid).toEqual([]);
});

test('text at 200% on a small desktop leaves the field and the line in reach', async ({ page, context }, info) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  const { open, line, command } = await setup(page, context);
  await open();
  await expect(line).toBeVisible();
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await expect(page.locator(':root[data-large-text]')).toHaveCount(1);
  for (const target of [line.getByRole('button', { name: 'Edit by hand' }), line.getByRole('link', { name: 'See plans' }), command]) {
    await target.scrollIntoViewIfNeeded();
    await expect(target).toBeInViewport({ ratio: 1 });
  }
  await page.screenshot({ path: info.outputPath('no-credits-1280-200.png') });
  await fits(page);
});
