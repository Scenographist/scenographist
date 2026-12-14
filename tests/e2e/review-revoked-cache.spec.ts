import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { cubeGlb } from './fixture-glb';
import type { Scene, SceneObjectInput } from '../../shared/scene';

// #480 (CI audit B99): what a revoked review link prevents in a real browser.
// Contract: review assets may be stored but are revalidated on every use
// (`private, no-cache`), so once the link is revoked a reviewer whose browser
// already holds the model gets no asset from cache, and neither does a new
// profile or another signed-in account. On a live link, a reopen costs a 304.
test('a revoked review link stops a warm browser, a new profile and another account from loading its model', async ({ context, browser, baseURL }) => {
  await fixtureOwner(context, 'review-revoked-cache');
  const project = await (await context.request.post('/api/projects', { data: { title: 'Revocation fixture', category: 'stage-design', chatType: 'concept' } })).json();
  const scene: Scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Revoked review fixture' } })).json();
  const upload = await context.request.post('/api/assets', { data: cubeGlb(), headers: { 'Content-Type': 'model/gltf-binary' } });
  expect(upload.status()).toBe(201);
  const { key } = await upload.json() as { key: string };
  const cube: SceneObjectInput = { id: 'cube', parentId: null, name: 'Cube', group: 'props', role: 'prop', kind: 'box', params: {}, position: { x: 0, y: 0.5, z: 0 }, size: { width: 1, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 }, status: 'draft', asset: key, material: null, notes: null, visible: true, locked: false };
  expect((await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'add', object: cube }] } })).ok()).toBe(true);
  expect((await context.request.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'For review' } })).status()).toBe(201);
  const created = await context.request.post(`/api/scenes/${scene.id}/review-links`, { data: { access: 'view' } });
  expect(created.status()).toBe(201);
  const { token, link } = await created.json() as { token: string; link: { id: string } };

  const reviewer = await browser.newContext({ baseURL });
  try {
    const page = await reviewer.newPage();
    // The review page loads the model through the link's asset route.
    const loaded = page.waitForResponse((r) => r.url().includes(`/api/review/${token}/assets/`) && r.status() === 200);
    await page.goto(`/review/${token}`);
    await expect(page.getByRole('heading', { name: scene.title, exact: true })).toBeVisible();
    const first = await loaded;
    const assetUrl = first.url();
    expect(first.headers()['cache-control']).toBe('private, no-cache');
    const etag = first.headers()['etag'];
    expect(etag).toBeTruthy();

    // Live link, warm browser: the browser's own cache revalidates with the Worker,
    // which answers 304 (no body); the page still gets the full model.
    const revalidated = page.waitForResponse((r) => r.url() === assetUrl);
    const live = await page.evaluate(async (url) => { const r = await fetch(url); return { status: r.status, bytes: (await r.arrayBuffer()).byteLength }; }, assetUrl);
    expect(live.status).toBe(200);
    expect(live.bytes).toBeGreaterThan(0);
    const network = await revalidated;
    // The browser reused its stored copy only after asking with the stored validator.
    expect((await network.request().allHeaders())['if-none-match']).toBe(etag);
    const conditional = await reviewer.request.get(assetUrl, { headers: { 'If-None-Match': etag } });
    expect(conditional.status()).toBe(304);

    expect((await context.request.delete(`/api/review-links/${link.id}`)).status()).toBe(204);

    // Warm browser after revocation: its cached copy is not reused; the Worker refuses.
    const warm = await page.evaluate(async (url) => { const r = await fetch(url); return { status: r.status, type: r.headers.get('content-type') }; }, assetUrl);
    expect(warm.status).toBe(410);
    expect(warm.type ?? '').not.toContain('gltf');
    await page.reload();
    await expect(page.getByRole('alert')).toContainText(/revoked/i);

    // A new profile and another signed-in account are refused too.
    const fresh = await browser.newContext({ baseURL });
    try { expect((await fresh.request.get(assetUrl)).status()).toBe(410); } finally { await fresh.close(); }
    const otherAccount = await browser.newContext({ baseURL });
    try {
      await fixtureOwner(otherAccount, 'review-revoked-cache-other');
      expect((await otherAccount.request.get(assetUrl)).status()).toBe(410);
    } finally { await otherAccount.close(); }
  } finally { await reviewer.close(); }
});
