import { expect, test } from '@playwright/test';
import { unzipSync } from 'fflate';
import type { Scene } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';

test('a free first scene keeps the same object and revision in a frozen review and downloaded handoff', async ({ page, context, browser, baseURL }) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 'free-frozen-handoff');
  const studioPosts: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST') studioPosts.push(new URL(request.url()).pathname);
  });

  await page.goto('/projects/new');
  const sheet = page.getByRole('dialog', { name: 'New scene' });
  await sheet.getByRole('button', { name: 'Create empty scene', exact: true }).click();
  await expect(page).toHaveURL(/\/studio\//);
  const sceneId = new URL(page.url()).pathname.split('/').pop()!;
  await page.getByRole('toolbar', { name: 'Blockout tools' }).getByRole('button', { name: /^volume/i }).click();
  await page.getByRole('button', { name: 'Place volume' }).click();
  const width = page.getByLabel('Width', { exact: true });
  await width.fill('2');
  await width.press('Tab');

  const api = context.request;
  const readScene = async (): Promise<Scene> => {
    const reply = await api.get(`/api/scenes/${sceneId}`);
    expect(reply.status()).toBe(200);
    return reply.json();
  };
  await expect.poll(async () => (await readScene()).objects[0]?.size.width).toBe(2);
  const frozen = await readScene();
  const object = frozen.objects[0];
  const take = await api.post(`/api/scenes/${sceneId}/takes`, { data: { name: 'Free handoff take' } });
  expect(take.status()).toBe(201);
  const takeId = (await take.json()).id as string;

  const link = await api.post(`/api/scenes/${sceneId}/review-links`, { data: { takeId, access: 'view' } });
  expect(link.status()).toBe(201);
  const token = (await link.json()).token as string;
  await width.fill('3');
  await width.press('Tab');
  await expect.poll(async () => (await readScene()).objects[0]?.size.width).toBe(3);

  const reviewer = await browser.newContext({ baseURL });
  try {
    const reviewPage = await reviewer.newPage();
    const opened = reviewPage.waitForResponse(reply => new URL(reply.url()).pathname === `/api/review/${token}`);
    await reviewPage.goto(`/review/${token}`);
    const reply = await opened;
    expect(reply.status()).toBe(200);
    expect(await reply.json()).toMatchObject({
      link: { takeId },
      scene: { id: sceneId, revision: frozen.revision, objects: [{ id: object.id, size: { width: 2 } }] },
    });
  } finally {
    await reviewer.close();
  }

  const queued = await api.post(`/api/scenes/${sceneId}/exports`, {
    data: { kind: 'engine', options: { takeId, blockout: 'boxes' } },
  });
  expect(queued.status()).toBe(202);
  const pack = (await queued.json()).id as string;
  await expect.poll(async () => (await (await api.get(`/api/exports/${pack}`)).json()).status, { timeout: 30_000 }).toBe('succeeded');
  const archive = await api.get(`/api/exports/${pack}/archive`);
  expect(archive.status()).toBe(200);
  const files = unzipSync(await archive.body());
  const glb = Buffer.from(files['engine/scene.glb']);
  const jsonLength = glb.readUInt32LE(12);
  const model = JSON.parse(glb.subarray(20, 20 + jsonLength).toString('utf8'));
  expect(model.extras).toMatchObject({ sceneId, revision: frozen.revision, units: 'metres' });
  expect(model.nodes).toContainEqual(expect.objectContaining({ extras: expect.objectContaining({ id: object.id }) }));
  expect(await (await api.get(`/api/scenes/${sceneId}/jobs`)).json()).toBeNull();
  const usage = await (await api.get('/api/usage/scenes')).json();
  expect(usage.rows.find((row: { sceneId: string }) => row.sceneId === sceneId)).toMatchObject({ credits: null });
  // The estimate is a read-only POST. Any submission through the Studio page
  // would appear as an additional request, even if the server refused it.
  const expectedPosts = new Set(['/api/scenes/create', `/api/scenes/${sceneId}/ops`, `/api/scenes/${sceneId}/estimate`]);
  expect(studioPosts.filter(path => !expectedPosts.has(path))).toEqual([]);
});
