import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { authSlot, fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput, SceneOp } from '../../shared/scene';

// #543 (F2–F5): an edit is never lost to a dropped connection, a lost reply,
// an ended session or somebody else's edit, and undo then redo is kept in
// order. The server is the judge: each case reads what it holds afterwards.
// Cases share an account only in small groups: Studio's own requests and these
// reads together would pass the 100 a minute one account is allowed.

const bench: SceneObjectInput = {
  id: 'bench', parentId: null, name: 'Bench', group: 'set', role: 'platform', kind: 'box', params: {},
  position: { x: 0, y: 1, z: 0 }, size: { width: 1, height: 2, depth: 1 }, rotation: { x: 0, y: 0, z: 0 },
  status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false,
};
const RAW = /Failed to fetch|\b(401|503): ?\{|\{"/;
const post = (context: BrowserContext, scene: Scene, ops: SceneOp[]) =>
  context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops } });
async function create(context: BrowserContext) {
  const project = await (await context.request.post('/api/projects', { data: { title: 'Unsaved', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Unsaved edits', bounds: { width: 24, depth: 18, height: 12 } } })).json() as Scene;
  return await (await post(context, scene, [{ type: 'add', object: bench }])).json() as Scene;
}
/** A second browser of the same person: reads and edits while the page is offline. */
async function peerOf(context: BrowserContext, baseURL: string) {
  const peer = await context.browser()!.newContext({ baseURL });
  await peer.addCookies(await context.cookies());
  return peer;
}
const read = async (context: BrowserContext, scene: Scene) => await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene;
const width = async (context: BrowserContext, scene: Scene) => (await read(context, scene)).objects[0].size.width;
async function open(page: Page, scene: Scene, query = '') {
  await page.goto(`/studio/${scene.id}${query}`);
  await expect(page.getByLabel('Scene viewport').getByText(/fps/).first()).toBeVisible();
}
async function select(page: Page, scene: Scene) {
  await open(page, scene);
  await page.getByRole('button', { name: 'Dress 2', exact: true }).click();
  await page.getByRole('button', { name: 'Bench', exact: true }).click();
  await expect(page.getByLabel('size width', { exact: true })).toHaveValue('1');
}
async function commit(page: Page, value: string, field = 'size width') {
  const input = page.getByLabel(field, { exact: true });
  await input.fill(value);
  await input.press('Enter');
}
/** Whether a reload now would ask first. */
const warns = (page: Page) => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
const status = (page: Page) => page.getByTestId('connection-status');

test('edits made offline stay on screen, say they are not saved, and are saved in order after reconnecting', async ({ page, context, baseURL }, info) => {
  await fixtureOwner(context, 'unsaved-offline');
  const scene = await create(context), peer = await peerOf(context, baseURL!);
  await select(page, scene);
  // When it was saved goes with the connection, and is not asked for without one.
  const savedAt = page.getByTestId('studio-saved'), asked: string[] = [];
  await expect(savedAt).toBeVisible();
  page.on('request', (req) => { if (req.url().includes('/ops?since=')) asked.push(req.url()); });
  await context.setOffline(true);
  await commit(page, '2');
  await expect(status(page)).toHaveText('Offline · 1 change not saved yet; kept here and sent when you reconnect');
  await expect(page.getByText('Not saved yet', { exact: true })).toBeVisible();
  await commit(page, '3', 'size depth');
  await expect(status(page)).toContainText('2 changes not saved yet');
  await expect(page.getByLabel('size width', { exact: true })).toHaveValue('2');
  await expect(page.locator('body')).not.toContainText(RAW);
  await expect(savedAt).toHaveCount(0);expect(asked).toEqual([]);
  await info.attach('offline', { body: await page.screenshot(), contentType: 'image/png' });
  expect((await read(peer, scene)).revision).toBe(scene.revision);
  // Leaving Studio keeps them too; only a reload would not, and it warns.
  expect(await warns(page)).toBe(true);
  await context.setOffline(false);
  await expect(status(page)).toHaveText(/^Signed in/);
  await expect.poll(async () => (await read(peer, scene)).objects[0].size).toMatchObject({ width: 2, depth: 3 });
  expect((await read(peer, scene)).revision).toBe(scene.revision + 2);
  await expect.poll(() => warns(page)).toBe(false);
  await expect(savedAt).toBeVisible();
  await peer.close();
});

test('an edit that was saved but whose reply was lost is not applied twice', async ({ page, context }) => {
  await fixtureOwner(context, 'unsaved-replies');
  const scene = await create(context);
  await select(page, scene);
  let posts = 0;
  await page.route(`**/api/scenes/${scene.id}/ops`, async (route) => {
    posts++;
    if (posts > 1) return route.continue();
    await route.fetch();
    await route.abort('failed');
  });
  await commit(page, '2');
  await expect(status(page)).toHaveText('Signed in');
  await expect(page.getByLabel('size width', { exact: true })).toBeEnabled();
  await expect(page.getByLabel('size width', { exact: true })).toHaveValue('2');
  await expect(page.getByText(/Edit rolled back/)).toHaveCount(0);
  expect((await read(context, scene)).revision).toBe(scene.revision + 1);
  await commit(page, '4');
  await expect.poll(() => width(context, scene)).toBe(4);
  expect([(await read(context, scene)).revision, posts]).toEqual([scene.revision + 2, 2]);
});

test('undo does not overwrite an edit somebody else made before a lost reply was noticed', async ({ page, context }) => {
  await fixtureOwner(context, 'unsaved-peers');
  const scene = await create(context);
  await select(page, scene);
  let posts = 0;
  await page.route(`**/api/scenes/${scene.id}/ops`, async (route) => {
    if (++posts > 1) return route.continue();
    const saved = await (await route.fetch()).json() as Scene;
    const peer = await post(context, saved, [{ type: 'rename', id: 'bench', name: 'Peer name' }]);
    expect(peer.ok(), await peer.text()).toBe(true);
    await route.abort('failed');
  });
  await commit(page, '2');
  await expect(page.getByRole('button', { name: 'Peer name', exact: true })).toBeVisible();
  await expect(status(page)).toHaveText('Signed in');
  await expect(page.getByLabel('size width', { exact: true })).toHaveValue('2');
  await expect(page.getByRole('button', { name: 'Undo scene edit' })).toBeDisabled();
  await commit(page, '3', 'size depth');
  await expect.poll(async () => (await read(context, scene)).revision).toBe(scene.revision + 3);
  expect((await read(context, scene)).objects[0]).toMatchObject({ name: 'Peer name', size: { width: 2, depth: 3 } });
});

for (const end of ['conflict', 'refusal'] as const)
  test(`a held edit that ends in a ${end} on another page is said there, with a way back to the scene`, async ({ page, context, baseURL }, info) => {
    await fixtureOwner(context, 'unsaved-peers');
    const scene = await create(context), peer = await peerOf(context, baseURL!);
    await select(page, scene);
    await context.setOffline(true);
    await commit(page, '2');
    await expect(status(page)).toContainText('1 change not saved yet');
    await page.getByRole('link', { name: 'Scenes', exact: true }).first().click();
    await expect(page).toHaveURL(/\/dashboard$/);
    if (end === 'conflict') expect((await post(peer, scene, [{ type: 'rename', id: 'bench', name: 'Peer name' }])).ok()).toBe(true);
    else await page.route(`**/api/scenes/${scene.id}/ops`, (route) => route.fulfill({ status: 422, json: { error: 'Object lies outside the footprint' } }));
    await context.setOffline(false);
    const note = page.getByTestId('unsaved-elsewhere');
    await expect(note).toHaveText(end === 'conflict'
      ? '1 change to Unsaved edits not saved · the scene changed meanwhile'
      : '1 change to Unsaved edits not saved · Object lies outside the footprint');
    expect(await warns(page)).toBe(true);
    await info.attach(end, { body: await page.screenshot(), contentType: 'image/png' });
    await page.getByRole('link', { name: end === 'conflict' ? 'Open the scene to choose' : 'Open the scene to see it' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Resize' })).toContainText(end === 'conflict' ? 'Not saved · the scene changed' : 'Edit rolled back');
    await expect(note).toHaveText('');
    expect((await read(peer, scene)).objects[0].size.width).toBe(1);
    await peer.close();
  });

test('an expired session keeps the scene and the edit, and saves it after signing in from a new tab', async ({ page, context }, info) => {
  const account = { email: `unsaved-expired-${crypto.randomUUID()}@example.test`, password: 'test-password-123' };
  await authSlot();
  expect((await context.request.post('/api/auth/register', { data: account })).status()).toBe(201);
  const start = await create(context);
  const scene = await (await post(context, start, [{ type: 'add', object: { ...bench, id: 'stool', name: 'Stool', position: { x: 3, y: 1, z: 0 } } }])).json() as Scene;
  await select(page, scene);
  await context.clearCookies();
  await commit(page, '2');
  await expect(status(page)).toHaveText('Session expired · 1 change not saved yet; sign in again to save it');
  await expect(page.getByLabel('size width', { exact: true })).toHaveValue('2');
  await expect(page.getByLabel('Scene viewport')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Scene could not be opened' })).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(RAW);
  // Another object's history cannot load without a session either: it says so in words.
  await page.getByRole('button', { name: 'Stool', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Your session has ended. Sign in again.' }).first()).toBeVisible();
  await expect(page.locator('body')).not.toContainText(RAW);
  await info.attach('expired', { body: await page.screenshot(), contentType: 'image/png' });
  const [login] = await Promise.all([context.waitForEvent('page'), page.getByRole('link', { name: 'Sign in in a new tab' }).click()]);
  await login.waitForLoadState();
  await expect(login).toHaveURL(/\/login$/);
  await authSlot();
  expect((await login.request.post('/api/auth/login', { data: account })).ok()).toBe(true);
  await login.close();
  await page.bringToFront();
  await page.getByRole('button', { name: 'Check again' }).click({ timeout: 2000 }).catch(() => { /* already saved: returning to the tab checks by itself */ });
  await expect(status(page)).toHaveText(/^Signed in/);
  await expect.poll(() => width(context, scene)).toBe(2);
  expect((await read(context, scene)).revision).toBe(scene.revision + 1);
});

test('an edit made offline that meets a newer revision waits for a choice and overwrites nothing', async ({ page, context, baseURL }, info) => {
  await fixtureOwner(context, 'unsaved-offline');
  const scene = await create(context), peer = await peerOf(context, baseURL!);
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, scene);
  await page.getByRole('button', { name: 'Outliner', exact: true }).click();
  await page.getByRole('button', { name: 'Bench', exact: true }).click();
  await page.getByRole('button', { name: 'Inspector', exact: true }).click();
  await expect(page.getByTestId('studio-saved')).toHaveCount(1);
  await context.setOffline(true);
  await commit(page, '2');
  await expect(status(page)).toContainText('1 change not saved yet');
  expect((await post(peer, scene, [{ type: 'resize', id: 'bench', size: { width: 7, height: 2, depth: 1 } }])).ok()).toBe(true);
  await context.setOffline(false);
  const card = page.getByTestId('edit-conflict');
  await expect(card).toContainText('Not saved · the scene changed while your edit was waiting');
  await expect(card).toContainText('Resize Bench to 2');
  await expect(page.getByLabel('size width', { exact: true })).toHaveValue('7');
  expect(await width(peer, scene)).toBe(7);
  // Not "Saved 14:02" beside a change that is not.
  await expect(page.getByTestId('studio-saved')).toHaveCount(0);
  await info.attach('conflict', { body: await page.screenshot(), contentType: 'image/png' });
  await card.getByRole('button', { name: 'Save my change' }).click();
  await expect(card).toHaveCount(0);
  await expect(page.getByTestId('studio-saved')).toHaveCount(1);
  await expect.poll(() => width(peer, scene)).toBe(2);
  expect((await read(peer, scene)).revision).toBe(scene.revision + 2);
  await peer.close();
});

test('Field undoes and redoes with the keyboard while every sheet is closed', async ({ page, context }, info) => {
  await fixtureOwner(context, 'unsaved-field');
  const scene = await create(context);
  await select(page, scene);
  await commit(page, '2');
  await expect.poll(() => width(context, scene)).toBe(2);
  await page.getByRole('button', { name: 'Field mode', exact: true }).click();
  await expect(page.getByTestId('studio-field-mode')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const undo = page.getByRole('button', { name: 'Undo scene edit' }), redo = page.getByRole('button', { name: 'Redo scene edit' });
  await expect(undo).toBeEnabled();
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => width(context, scene)).toBe(1);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect.poll(() => width(context, scene)).toBe(2);
  for (const [w, h] of [[390, 844], [844, 390], [320, 568], [1440, 900]] as const) {
    await page.setViewportSize({ width: w, height: h });
    await expect.poll(async () => ((await page.getByTestId('field-viewport').boundingBox())!.height) / h).toBeGreaterThanOrEqual(0.6);
    for (const button of [undo, redo]) {
      const box = (await button.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
      expect(box.x + box.width).toBeLessThanOrEqual(w);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await info.attach(`field-${w}x${h}`, { body: await page.screenshot(), contentType: 'image/png' });
  }
  // The More sheet offers the same buttons, and the keys still act once.
  await page.locator('body').press('Shift+M');
  await expect(page.getByRole('dialog', { name: 'More tools' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await read(context, scene)).revision).toBe(scene.revision + 4);
  expect(await width(context, scene)).toBe(1);
});

test('redo pressed while the undo is still saving is kept and saved once, after it', async ({ page, context }) => {
  await fixtureOwner(context, 'unsaved-replies');
  const scene = await create(context);
  await select(page, scene);
  await commit(page, '2');
  await expect.poll(() => width(context, scene)).toBe(2);
  await expect(page.getByLabel('size width', { exact: true })).toBeEnabled();
  await page.locator('body').click({ position: { x: 1, y: 1 } });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  const sent: number[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route(`**/api/scenes/${scene.id}/ops`, async (route) => {
    sent.push(route.request().postDataJSON().ops[0].size.width);
    if (sent.length === 1) await gate;
    await route.continue();
  });
  await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(() => sent).toEqual([1]);
  await page.keyboard.press('ControlOrMeta+Shift+z');
  // The redo has not been sent at all yet: a reload would lose it.
  await expect(page.getByLabel('size width', { exact: true })).toHaveValue('2');
  expect(await warns(page)).toBe(true);
  release();
  await expect.poll(async () => (await read(context, scene)).revision).toBe(scene.revision + 3);
  expect(sent).toEqual([1, 2]);
  expect(await width(context, scene)).toBe(2);
  await expect(page.getByLabel('size width', { exact: true })).toHaveValue('2');
});

test('a scene that cannot be loaded says why in plain words', async ({ page, context }) => {
  await fixtureOwner(context, 'unsaved-replies');
  const scene = await create(context);
  await page.route(`**/api/scenes/${scene.id}`, (route) => route.fulfill({ status: 503, json: { detail: 'synthetic' } }));
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByRole('heading', { name: 'Scene could not be opened' })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('Scenographist is not answering right now.');
  await expect(page.locator('body')).not.toContainText(RAW);
  await page.unroute(`**/api/scenes/${scene.id}`);
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Unsaved edits', exact: true })).toBeVisible();
});

// Studio asks again by itself: when the live connection opens, and every five seconds without one.
for (const live of ['opens late', 'never opens']) test(`the page of a scene that cannot be loaded stays put when the live connection ${live}`, async ({ page, context }) => {
  await fixtureOwner(context, 'unsaved-replies');
  const scene = await create(context);
  let asked = 0, failing = true;
  await page.routeWebSocket(/\/live$/, async (ws) => {
    if (live === 'never opens') return void ws.close();
    await expect.poll(() => asked).toBe(1);
    await page.getByRole('button', { name: 'New empty scene' }).and(page.locator(':focus')).waitFor();
    ws.connectToServer();
  });
  await page.route(`**/api/scenes/${scene.id}`, async (route) => {
    asked++;
    if (!failing) return route.continue();
    // Long enough to see what the page shows meanwhile.
    if (asked > 1) await new Promise((done) => setTimeout(done, 500));
    await route.fulfill({ status: 503, json: { detail: 'synthetic' } });
  });
  await page.goto(`/studio/${scene.id}`);
  const heading = page.getByRole('heading', { name: 'Scene could not be opened' }), other = page.getByRole('button', { name: 'New empty scene' });
  await expect(heading).toBeVisible();
  await page.evaluate(() => {
    const w = window as unknown as { blinks: number };w.blinks = 0;
    new MutationObserver(() => { if (document.body.innerText.includes('Loading scene')) w.blinks++; }).observe(document.body, { subtree: true, childList: true });
  });
  await other.focus();
  const again = page.waitForResponse((r) => r.url().endsWith(`/api/scenes/${scene.id}`), { timeout: 15_000 });
  await again;
  await expect(heading).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { blinks: number }).blinks), 'times the page was replaced').toBe(0);
  await expect(other).toBeFocused();

  // Retry says so while it asks, and the scene opens once it can be read.
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await retry.click();
  await expect(page.getByRole('button', { name: 'Retrying…' })).toBeDisabled();
  await expect(retry).toBeEnabled();
  failing = false;
  await retry.click();
  await expect(heading).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Unsaved edits', exact: true })).toBeVisible();
});
