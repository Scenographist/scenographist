import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput } from '../../shared/scene';
import { experienceOp, reorderExperienceStops } from '../../shared/lens/experience/saved';
import { savedPreset } from '../fixtures/experience/saved-preset';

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
test('keyboard resolve–reopen–resolve preserves one thread and updates a second viewer live', { tag: '@portable-browser' }, async ({ context, browser, browserName, baseURL }) => {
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
    // #137 placed the keyboard pin composer between the filter and the threads,
    // matching their visual order; Tab walks through it to Reopen and back.
    const focusPath = [first.getByLabel('Object to comment on', { exact: true }), first.getByRole('button', { name: 'Pin comment', exact: true }), first.getByRole('button', { name: 'Reopen comment 1', exact: true })];
    await first.getByRole('button', { name: 'Hide resolved', exact: true }).focus();
    // On macOS WebKit, Option+Tab includes buttons in sequential navigation.
    const tab = browserName === 'webkit' && process.platform === 'darwin' ? 'Alt+Tab' : 'Tab';
    for (const stop of focusPath) { await first.keyboard.press(tab); await expect(stop).toBeFocused(); }
    await first.keyboard.press(`Shift+${tab}`);
    await expect(focusPath[1]).toBeFocused();
    await first.keyboard.press(tab);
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

// #138: an open reviewer request outlives its link. The owner revokes while a
// Reopen is held in flight; the page closes in place over the real WebSocket,
// the released request is refused by the real Worker, and nothing changes.
test('revoking during a held Reopen closes the page and leaves the thread resolved', async ({ context, browser, baseURL }) => {
  const data = await fixture(context, 'review-reopen-revoke');
  const reviewer = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  try {
    const created = await reviewer.request.post(`/api/review/${data.comment.token}/comments`, { data: { authorName: 'Synthetic reviewer', body: 'Held thread', objectId: data.object.id, anchor: { x: 0, y: .5, z: 0 } } });
    expect(created.status()).toBe(201); const id = (await created.json()).id;
    expect((await reviewer.request.post(`/api/review/${data.comment.token}/comments/${id}/resolve`)).status()).toBe(200);
    const resolved = await thread(reviewer, data.comment.token);
    const page = await reviewer.newPage();
    const live = observe(page);
    await page.goto(`/review/${data.comment.token}`);
    await expect.poll(() => live.frames.some(f => f.type === 'presence-state')).toBe(true);
    await page.getByRole('button', { name: 'Comments (0)', exact: true }).click();
    await page.getByRole('button', { name: 'Show resolved', exact: true }).click();
    let release!: () => void; const held = new Promise<void>(r => { release = r; });
    let refused = 0;
    await page.route(`**/api/review/${data.comment.token}/comments/${id}/reopen`, async route => { await held; await route.continue(); }, { times: 1 });
    page.on('response', r => { if (r.url().endsWith(`/comments/${id}/reopen`)) refused = r.status(); });
    await page.getByRole('button', { name: 'Reopen comment 1', exact: true }).focus();
    await page.keyboard.press('Enter');
    expect((await context.request.delete(`/api/review-links/${data.comment.link.id}`)).status()).toBe(204);
    await expect(page.getByRole('alert')).toContainText(/revoked/i);
    await expect(page.getByRole('button', { name: /^(Reopen|Resolve|Retry reopening) comment/ })).toHaveCount(0);
    release();
    await expect.poll(() => refused).toBe(410);
    expect(live.navigations()).toBe(1);
    expect((await reviewer.request.get(`/api/review/${data.comment.token}/comments`)).status()).toBe(410);
    // The owner still sees the thread exactly as resolved before the revoke.
    const owner = (await (await context.request.get(`/api/scenes/${data.scene.id}/review`)).json()) as { threads: Thread[] };
    expect(owner.threads.find(t => t.id === id)).toMatchObject({ id, pinNumber: resolved.pinNumber, resolvedAt: resolved.resolvedAt, body: resolved.body });
    await page.reload();
    await expect(page.getByRole('alert')).toContainText(/revoked/i);
  } finally { await reviewer.close(); }
});

// #138: a thread on a journey stop that moves between frozen takes keeps its
// id, stop id, own-take number and latest-take position through resolve,
// reopen, a second live viewer and a reload of the reviewer's page.
test('a stop thread keeps its identity across takes, resolve, reopen and reload', async ({ context, browser, baseURL }) => {
  await fixtureOwner(context, 'review-reopen-stops');
  const project = await (await context.request.post('/api/projects', { data: { title: 'Synthetic stop fixture', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Synthetic hall' } })).json() as Scene;
  const plan = savedPreset(scene);
  const freeze = async (next: typeof plan, name: string) => {
    const { revision } = await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene;
    const ops = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: revision, ops: [experienceOp(next)] } });
    expect(ops.status()).toBe(200);
    const take = await context.request.post(`/api/scenes/${scene.id}/takes`, { data: { name } });
    expect(take.status()).toBe(201); return (await take.json()) as { id: string };
  };
  const first = await freeze(plan, 'Synthetic take one');
  const link = await context.request.post(`/api/scenes/${scene.id}/review-links`, { data: { access: 'comment', takeId: first.id } });
  expect(link.status()).toBe(201); const { token } = await link.json() as { token: string };
  const reviewer = await browser.newContext({ baseURL }), observer = await browser.newContext({ baseURL });
  try {
    const created = await reviewer.request.post(`/api/review/${token}/comments`, { data: { authorName: 'Synthetic reviewer', body: 'Too dark at this stop', stopId: 'stop-immersive' } });
    expect(created.status()).toBe(201); const id = (await created.json()).id as string;
    // Revised take: the return visit now comes before the immersive room.
    await freeze(reorderExperienceStops(plan, 'route-journey', ['stop-arrival', 'stop-return', 'stop-immersive']), 'Synthetic take two');
    type StopThread = Thread & { stopId: string | null; stop: { id: string; number: number; latestNumber: number | null; moved: boolean; removed: boolean } | null };
    const read = async () => {
      const r = await reviewer.request.get(`/api/review/${token}/comments`); expect(r.status()).toBe(200);
      const t = ((await r.json()) as { threads: StopThread[] }).threads; expect(t).toHaveLength(1); return t[0];
    };
    const before = await read();
    expect(before).toMatchObject({ id, stopId: 'stop-immersive', objectId: null, anchor: null, stop: { id: 'stop-immersive', number: 2, latestNumber: 3, moved: true, removed: false } });
    const page = await reviewer.newPage(), watcher = await observer.newPage();
    const live = observe(watcher);
    await Promise.all([page.goto(`/review/${token}`), watcher.goto(`/review/${token}`)]);
    await expect.poll(() => live.frames.some(f => f.type === 'presence-state')).toBe(true);
    const label = (p: Page) => p.getByTestId('stop-label');
    for (const p of [page, watcher]) {
      await expect(label(p)).toHaveCount(1);
      await expect(label(p)).toContainText('Stop 2 · Immersive room / Exit');
      await expect(label(p)).toContainText('now stop 3');
    }
    await page.getByLabel('Your name', { exact: true }).fill('Synthetic reviewer');
    await page.getByRole('button', { name: 'Resolve comment 1', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(watcher.getByRole('heading', { name: 'Comments · 0 open', exact: true })).toBeVisible();
    const resolved = await read();
    expect(resolved).toEqual({ ...before, resolvedAt: resolved.resolvedAt });
    await page.getByRole('button', { name: 'Show resolved', exact: true }).click();
    await page.getByRole('button', { name: 'Reopen comment 1', exact: true }).focus();
    await page.keyboard.press('Space');
    await expect(watcher.getByRole('heading', { name: 'Comments · 1 open', exact: true })).toBeVisible();
    await expect.poll(() => live.frames.some(f => f.type === 'comments' && f.threads?.some(t => t.id === id && t.resolvedAt === null))).toBe(true);
    expect(await read()).toEqual(before);
    await page.reload();
    await expect(label(page)).toContainText('Stop 2 · Immersive room / Exit');
    await expect(label(page)).toContainText('now stop 3');
    await expect(page.getByRole('button', { name: 'Resolve comment 1', exact: true })).toBeVisible();
    expect(await read()).toEqual(before);
  } finally { await reviewer.close(); await observer.close(); }
});
