import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput } from '../../shared/scene';

interface Thread {
  id: string; pinNumber: number; createdAt: string; resolvedAt: string | null;
  objectId: string; anchor: { x: number; y: number; z: number }; body: string;
  replies: { id: string; createdAt: string; body: string }[];
}
async function fixture(owner: BrowserContext, group: string) {
  await fixtureOwner(owner, group);
  const project = await (await owner.request.post('/api/projects', { data: { title: 'Synthetic reopen fixture', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await owner.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Synthetic review fixture' } })).json() as Scene;
  const object: SceneObjectInput = { id: 'review-deck', parentId: null, name: 'Review deck', group: 'set', role: 'platform', kind: 'box', params: {}, position: { x: 0, y: .5, z: 0 }, size: { width: 2, height: 1, depth: 2 }, rotation: { x: 0, y: 0, z: 0 }, status: 'draft', asset: null, material: null, notes: null, visible: true, locked: false };
  expect((await owner.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'add', object }] } })).status()).toBe(200);
  const saved = await owner.request.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Synthetic review take' } });
  expect(saved.status()).toBe(201); const take = await saved.json();
  const createLink = async (access: 'view' | 'comment') => {
    const response = await owner.request.post(`/api/scenes/${scene.id}/review-links`, { data: { access, takeId: take.id } });
    expect(response.status()).toBe(201); return await response.json() as { token: string; link: { id: string } };
  };
  return { scene, object, comment: await createLink('comment'), view: await createLink('view') };
}
function observe(page: Page) {
  const frames: { type: string; threads?: Thread[] }[] = [];
  let commentReads = 0, navigations = 0;
  page.on('websocket', socket => socket.on('framereceived', ({ payload }) => frames.push(JSON.parse(payload.toString()))));
  page.on('request', request => { if (request.method() === 'GET' && /\/api\/review\/[^/]+\/comments$/.test(request.url())) commentReads++; });
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
  return { frames, reads: () => commentReads, navigations: () => navigations };
}
async function thread(context: BrowserContext, token: string): Promise<Thread> {
  const response = await context.request.get(`/api/review/${token}/comments`);
  expect(response.status()).toBe(200);
  const data = await response.json() as { threads: Thread[] };
  expect(data.threads).toHaveLength(1); return data.threads[0];
}

// The browser contexts are genuinely anonymous. Only fixture setup uses an owner.
test('keyboard resolve–reopen–resolve preserves one thread and updates a second viewer live', async ({ context, browser, baseURL }) => {
  const data = await fixture(context, 'review-reopen-cycle');
  const author = await browser.newContext({ baseURL }), observer = await browser.newContext({ baseURL });
  try {
    const created = await author.request.post(`/api/review/${data.comment.token}/comments`, { data: { authorName: 'Synthetic reviewer', body: 'Check this clearance', objectId: data.object.id, anchor: { x: .1, y: .5, z: 0 } } });
    expect(created.status()).toBe(201); const id = (await created.json()).id;
    expect((await author.request.post(`/api/review/${data.comment.token}/comments`, { data: { parentId: id, authorName: 'Synthetic collaborator', body: 'Keep this reply attached' } })).status()).toBe(201);
    const original = await thread(author, data.comment.token);
    const first = await author.newPage(), second = await observer.newPage();
    const live = observe(second);
    await Promise.all([first.goto(`/review/${data.comment.token}`), second.goto(`/review/${data.comment.token}`)]);
    await expect.poll(() => live.frames.some(f => f.type === 'presence-state')).toBe(true);
    await expect(second.getByRole('heading', { name: 'Comments · 1 open', exact: true })).toBeVisible();
    await first.getByLabel('Your name', { exact: true }).fill('Synthetic reviewer');
    const reads = live.reads(), navigations = live.navigations();
    await first.getByRole('button', { name: 'Resolve comment 1', exact: true }).focus();
    await first.keyboard.press('Space');
    await expect(second.getByRole('heading', { name: 'Comments · 0 open', exact: true })).toBeVisible();
    const resolved = await thread(author, data.comment.token);
    expect(Date.parse(resolved.resolvedAt!)).toBeGreaterThanOrEqual(Date.parse(original.createdAt));
    // A view token cannot reopen a thread, including one on another link.
    expect((await observer.request.post(`/api/review/${data.view.token}/comments/${id}/reopen`)).status()).toBe(403);
    expect(await thread(author, data.comment.token)).toEqual(resolved);
    await first.getByRole('button', { name: 'Show resolved', exact: true }).click();
    await second.getByRole('button', { name: 'Show resolved', exact: true }).click();
    await first.getByRole('button', { name: 'Hide resolved', exact: true }).focus();
    await first.keyboard.press('Tab');
    await expect(first.getByRole('button', { name: 'Reopen comment 1', exact: true })).toBeFocused();
    await first.keyboard.press('Shift+Tab');
    await expect(first.getByRole('button', { name: 'Hide resolved', exact: true })).toBeFocused();
    await first.keyboard.press('Tab');
    await first.keyboard.press('Enter');
    await expect(second.getByRole('heading', { name: 'Comments · 1 open', exact: true })).toBeVisible();
    await expect.poll(() => live.frames.some(f => f.type === 'comments' && f.threads?.some(t => t.id === id && t.resolvedAt === null))).toBe(true);
    expect(await thread(author, data.comment.token)).toEqual({ ...original, resolvedAt: null });
    await expect(first.getByRole('button', { name: 'Resolve comment 1', exact: true })).toBeEnabled();
    await first.getByRole('button', { name: 'Resolve comment 1', exact: true }).focus();
    await first.keyboard.press('Space');
    await expect(second.getByRole('heading', { name: 'Comments · 0 open', exact: true })).toBeVisible();
    const final = await thread(author, data.comment.token);
    expect(Date.parse(final.resolvedAt!)).toBeGreaterThan(Date.parse(resolved.resolvedAt!));
    expect(final).toEqual({ ...original, resolvedAt: final.resolvedAt });
    expect((await author.request.post(`/api/review/${data.comment.token}/comments/${id}/resolve`)).status()).toBe(200);
    expect(await thread(author, data.comment.token)).toEqual(final); // repeated resolve keeps its first time
    expect(live.reads()).toBe(reads); expect(live.navigations()).toBe(navigations);
    await second.reload();
    await expect(second.getByRole('heading', { name: 'Comments · 0 open', exact: true })).toBeVisible();
    expect(await thread(observer, data.comment.token)).toEqual(final);
  } finally { await author.close(); await observer.close(); }
});

test('phone Reopen keeps a failed thread resolved and supports a keyboard retry', async ({ context, browser, baseURL }) => {
  const data = await fixture(context, 'review-reopen-retry');
  const reviewer = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  try {
    const response = await reviewer.request.post(`/api/review/${data.comment.token}/comments`, { data: { authorName: 'Synthetic reviewer', body: 'Phone thread', objectId: data.object.id, anchor: { x: 0, y: .5, z: 0 } } });
    expect(response.status()).toBe(201); const id = (await response.json()).id;
    expect((await reviewer.request.post(`/api/review/${data.comment.token}/comments/${id}/resolve`)).status()).toBe(200);
    const resolved = await thread(reviewer, data.comment.token);
    const page = await reviewer.newPage();
    await page.goto(`/review/${data.comment.token}`);
    await page.getByRole('button', { name: 'Comments (0)', exact: true }).click();
    await page.getByRole('button', { name: 'Show resolved', exact: true }).click();
    await page.route(`**/api/review/${data.comment.token}/comments/${id}/reopen`, route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic interrupted reopen' }) }), { times: 1 });
    await page.getByRole('button', { name: 'Reopen comment 1', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('thread-write-error')).toContainText('Not reopened · Synthetic interrupted reopen.');
    expect(await thread(reviewer, data.comment.token)).toEqual(resolved);
    const retry = page.getByRole('button', { name: 'Retry reopening comment 1', exact: true });
    await expect(retry).toBeEnabled(); await retry.focus(); await page.keyboard.press('Space');
    await expect(page.getByRole('heading', { name: 'Comments · 1 open', exact: true })).toBeVisible();
    await expect(page.getByTestId('thread-write-error')).toHaveCount(0);
    expect(await thread(reviewer, data.comment.token)).toEqual({ ...resolved, resolvedAt: null });
    await page.goto(`/review/${data.view.token}`);
    await page.getByRole('button', { name: 'Comments (0)', exact: true }).click();
    await expect(page.getByText('View-only link · comments are off', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /^(Reopen|Resolve|Retry reopening) comment/ })).toHaveCount(0);
  } finally { await reviewer.close(); }
});
