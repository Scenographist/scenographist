import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput } from '../../shared/scene';

// #5 / #137: a Studio edit refused for a revision conflict, in two local
// sessions on one saved scene, followed through the inspector, outliner,
// read-only Scene JSON, History and selection; then refusal during the WebGL
// fallback, and an uncommitted field cancelled with Escape. The refused edit
// waits in a card until the person saves it or keeps the newer version (#552).

const object = (id: string, x: number): SceneObjectInput => ({
  id, parentId: null, name: id, group: 'set', role: 'platform', kind: 'box', params: {},
  position: { x, y: 1, z: 0 }, size: { width: 1, height: 2, depth: 1 },
  rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null,
  notes: null, visible: true, locked: false,
});
let group = 0;
async function create(context: BrowserContext) {
  await fixtureOwner(context, `studio-conflict-${group++}`);
  const project = await (await context.request.post('/api/projects', { data: { title: 'Conflict', category: 'stage-design', chatType: 'concept' } })).json();
  let scene = (await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Conflict, main stage', bounds: { width: 24, depth: 18, height: 12 } } })).json()) as Scene;
  const added = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [object('Target', 0), object('Other', -6)].map((o) => ({ type: 'add', object: o })) } });
  expect(added.status()).toBe(200);
  scene = (await added.json()) as Scene;
  return scene;
}
const server = async (context: BrowserContext, scene: Scene) => (await (await context.request.get(`/api/scenes/${scene.id}`)).json()) as Scene;

/** Open Studio in Dress; `deaf` lets the page's live socket connect but drops every server message. */
async function open(page: Page, scene: Scene, deaf?: { on: boolean }) {
  if (deaf)
    await page.routeWebSocket(/\/live$/, (ws) => {
      const upstream = ws.connectToServer();
      upstream.onMessage((message) => { if (!deaf.on) ws.send(message); });
    });
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByRole('heading', { name: scene.title, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Dress 2', exact: true }).click();
  await expect(page.getByLabel('Scene viewport').getByText(/fps/).first()).toBeVisible();
  await page.getByRole('button', { name: 'Target', exact: true }).click();
  await expect(page.getByLabel('position x', { exact: true })).toHaveValue('0');
}
async function commit(page: Page, field: string, value: string) {
  const input = page.getByLabel(field, { exact: true });
  await input.fill(value);
  await input.press('Enter');
}
const saved = (page: Page) => expect(page.getByText('Saving…', { exact: true })).toHaveCount(0);
async function sceneJson(page: Page) {
  await page.getByRole('button', { name: 'Scene', exact: true }).click();
  return JSON.parse((await page.getByRole('region', { name: 'Scene dock contents' }).textContent()) ?? '{}') as Scene;
}
const target = (scene: Scene) => scene.objects.find((o) => o.id === 'Target')!;

test('a stale session refused for a revision conflict shows the authoritative scene, keeps its selection and its edit, and saves it when asked', async ({ page, context }) => {
  const scene = await create(context);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const deaf = { on: false };
  const peer = await context.newPage();
  peer.on('pageerror', (e) => errors.push(e.message));
  await open(page, scene);
  await open(peer, scene, deaf);

  // The peer stops hearing broadcasts; the first session's move is acknowledged.
  deaf.on = true;
  await commit(page, 'position x', '2');
  await saved(page);
  expect(target(await server(context, scene)).position.x).toBe(2);
  await expect(peer.getByLabel('position x', { exact: true })).toHaveValue('0');

  // The peer resizes from its stale revision: refused.
  await commit(peer, 'size width', '3');
  const alert = peer.getByRole('alert').filter({ hasText: 'Not saved · the scene changed' });
  await expect(alert).toContainText('Resize Target to 3');
  await saved(peer);
  // Authoritative values, not the stale ones and not the refused one.
  await expect(peer.getByLabel('position x', { exact: true })).toHaveValue('2');
  await expect(peer.getByLabel('size width', { exact: true })).toHaveValue('1');
  await expect(peer.getByRole('button', { name: 'Target', exact: true })).toHaveAttribute('aria-pressed', 'true');
  let authoritative = await server(context, scene);
  let shown = await sceneJson(peer);
  expect(shown.revision).toBe(authoritative.revision);
  expect(target(shown)).toEqual(target(authoritative));
  // History lists the other session's accepted move, not the refused resize.
  const history = peer.getByRole('heading', { name: 'History', exact: true }).locator('..');
  await expect(history).toContainText(/move|Moved|position/i);
  await expect(history).not.toContainText(/3\.0 m|width 3/);

  // Saved on the newer revision when asked, without typing it again, and it reaches the first session.
  await alert.getByRole('button', { name: 'Save my change' }).click();
  await saved(peer);
  await expect(alert).toHaveCount(0);
  authoritative = await server(context, scene);
  expect(target(authoritative).size.width).toBe(3);
  expect(target(authoritative).position.x).toBe(2);
  await expect(page.getByLabel('size width', { exact: true })).toHaveValue('3');
  shown = await sceneJson(peer);
  expect(shown.revision).toBe(authoritative.revision);

  // Reload keeps the saved state.
  deaf.on = false;
  await peer.reload();
  await peer.getByRole('button', { name: 'Target', exact: true }).click();
  await expect(peer.getByLabel('position x', { exact: true })).toHaveValue('2');
  await expect(peer.getByLabel('size width', { exact: true })).toHaveValue('3');
  expect(errors).toEqual([]);
});

test('during the WebGL fallback a refused edit is announced and the inspector shows the authoritative revision', async ({ page, context }) => {
  const scene = await create(context);
  const deaf = { on: false };
  const peer = await context.newPage();
  await open(page, scene);
  await open(peer, scene, deaf);
  await peer.getByLabel('Scene viewport').locator('canvas').first().evaluate((canvas: HTMLCanvasElement) => {
    (canvas.getContext('webgl2') ?? canvas.getContext('webgl'))?.getExtension('WEBGL_lose_context')?.loseContext();
  });
  await expect(peer.getByTestId('viewport-context-lost')).toBeVisible();
  deaf.on = true;
  await commit(page, 'size depth', '2');
  await saved(page);
  await commit(peer, 'position z', '3');
  const alert = peer.getByRole('alert').filter({ hasText: 'Not saved · the scene changed' });
  await expect(alert).toBeVisible();
  await expect(alert).toBeInViewport();
  await saved(peer);
  await expect(peer.getByLabel('position z', { exact: true })).toHaveValue('0');
  await expect(peer.getByLabel('size depth', { exact: true })).toHaveValue('2');
  const authoritative = await server(context, scene);
  expect((await sceneJson(peer)).revision).toBe(authoritative.revision);
  // Keeping the newer version drops the edit and sends nothing.
  await alert.getByRole('button', { name: 'Keep the newer version' }).click();
  await expect(alert).toHaveCount(0);
  expect((await server(context, scene)).revision).toBe(authoritative.revision);
  await expect(peer.getByTestId('viewport-context-lost')).toBeVisible();
});

test('Escape cancels an uncommitted length and sends nothing', async ({ page, context }) => {
  const scene = await create(context);
  await open(page, scene);
  const before = (await server(context, scene)).revision;
  let posts = 0;
  page.on('request', (r) => { if (r.method() === 'POST' && r.url().endsWith(`/api/scenes/${scene.id}/ops`)) posts++; });
  const x = page.getByLabel('position x', { exact: true });
  await x.fill('7');
  await x.press('Escape');
  await expect(x).toHaveValue('0');
  await page.getByRole('button', { name: 'Other', exact: true }).click();
  await page.getByRole('button', { name: 'Target', exact: true }).click();
  await expect(page.getByLabel('position x', { exact: true })).toHaveValue('0');
  expect(posts).toBe(0);
  expect((await server(context, scene)).revision).toBe(before);
});

test('while a save is pending the inspector cannot take a second commit, then accepts it once saved', async ({ page, context }) => {
  const scene = await create(context);
  await open(page, scene);
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let first = true;
  await page.route(`**/api/scenes/${scene.id}/ops`, async (route) => {
    if (first) { first = false; await gate; }
    await route.continue();
  });
  await commit(page, 'position x', '2');
  // The inspector disables every field until the save settles.
  await expect(page.getByText('Saving…', { exact: true })).toBeVisible();
  await expect(page.getByLabel('size width', { exact: true })).toBeDisabled();
  await expect(page.getByLabel('rotation y', { exact: true })).toBeDisabled();
  release();
  await saved(page);
  await commit(page, 'size width', '3');
  await saved(page);
  const authoritative = target(await server(context, scene));
  expect([authoritative.position.x, authoritative.size.width]).toEqual([2, 3]);
});
