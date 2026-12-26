import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene } from '../../shared/scene';
import { experienceOp } from '../../shared/lens/experience/saved';
import { savedPreset } from '../fixtures/experience/saved-preset';

// #138: a reviewer's Retry after a lost acknowledgement. The page sends one
// Idempotency-Key per submission and keeps it across Retry, so a comment the
// Worker stored before the response was lost is not stored twice. Real local
// Worker, D1, Durable Objects and WebSockets; synthetic fixtures; anonymous
// reviewer contexts; only fixture setup uses the owner.

interface Thread { id: string; stopId: string | null; body: string; replies: { body: string }[] }

async function fixture(owner: BrowserContext, group: string) {
  await fixtureOwner(owner, group);
  const api = owner.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic comment retry', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Synthetic hall' } })).json() as Scene;
  const { revision } = await (await api.get(`/api/scenes/${scene.id}`)).json() as Scene;
  expect((await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: revision, ops: [experienceOp(savedPreset(scene))] } })).status()).toBe(200);
  const take = await (await api.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Source take' } })).json() as { id: string };
  return await (await api.post(`/api/scenes/${scene.id}/review-links`, { data: { access: 'comment', takeId: take.id } })).json() as { token: string; path: string };
}
async function threads(reader: BrowserContext, token: string) {
  const r = await reader.request.get(`/api/review/${token}/comments`);
  expect(r.status()).toBe(200);
  return (await r.json() as { threads: Thread[] }).threads;
}
async function open(reviewer: BrowserContext, path: string) {
  const page = await reviewer.newPage();
  const keys: (string | undefined)[] = [];
  page.on('request', r => { if (r.method() === 'POST' && /\/comments$/.test(new URL(r.url()).pathname)) keys.push(r.headers()['idempotency-key']); });
  await page.goto(path);
  await page.getByLabel('Your name', { exact: true }).fill('Synthetic reviewer');
  const form = page.getByRole('form', { name: 'Comment on a journey stop' });
  return { page, form, text: form.getByLabel('Comment on journey stop'), submit: form.getByRole('button'), keys };
}
/** A stored thread as the comment list shows it (author, then body). */
const listed = (page: Page, body: string) => page.locator('p').filter({ hasText: new RegExp(`^Synthetic reviewer: ${body}$`) });
const commentsPath = (token: string) => new RegExp(`/api/review/${token}/comments$`);
/** The Worker stores the comment, then the response never reaches the page. */
const loseAckOnce = (page: Page, token: string) => page.route(commentsPath(token), async route => {
  if (route.request().method() !== 'POST') return route.fallback();
  const delivered = await route.fetch();
  expect(delivered.status()).toBe(201);
  await route.abort('failed');
}, { times: 1 });
const refuseOnce = (page: Page, token: string) => page.route(commentsPath(token), route => route.request().method() === 'POST'
  ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic refusal' }) }) : route.fallback(), { times: 1 });

test.describe('review comment retry (#138)', () => {
  test('a Retry after a lost acknowledgement stores one comment and clears the form', async ({ browser }) => {
    const owner = await browser.newContext(), reviewer = await browser.newContext();
    try {
      const link = await fixture(owner, 'review-comment-retry-lost');
      const r = await open(reviewer, link.path);
      await loseAckOnce(r.page, link.token);
      await r.text.fill('Synthetic: the exit sign is too dim');
      await r.submit.click();
      await expect(r.submit).toHaveText('Retry');
      await expect(r.text).toHaveValue('Synthetic: the exit sign is too dim');
      // The live frame already lists the stored comment.
      await expect(listed(r.page, 'Synthetic: the exit sign is too dim')).toHaveCount(1);
      await r.submit.click();
      await expect(r.submit).toHaveText('Comment on stop');
      await expect(r.text).toHaveValue('');
      expect((await threads(reviewer, link.token)).map(t => t.body)).toEqual(['Synthetic: the exit sign is too dim']);
      expect(r.keys).toHaveLength(2);
      expect(r.keys[0]).toMatch(/^[0-9a-f-]{36}$/);
      expect(r.keys[1]).toBe(r.keys[0]);
      await expect(listed(r.page, 'Synthetic: the exit sign is too dim')).toHaveCount(1);
    } finally { await owner.close(); await reviewer.close(); }
  });

  test('renaming between a lost acknowledgement and Retry posts again instead of refusing every Retry', async ({ browser }) => {
    const owner = await browser.newContext(), reviewer = await browser.newContext();
    try {
      const link = await fixture(owner, 'review-comment-retry-rename');
      const r = await open(reviewer, link.path);
      const statuses: number[] = [];
      r.page.on('response', res => { if (res.request().method() === 'POST' && commentsPath(link.token).test(res.url())) statuses.push(res.status()); });
      await loseAckOnce(r.page, link.token);
      await r.text.fill('Synthetic: renamed before Retry');
      await r.submit.click();
      await expect(r.submit).toHaveText('Retry');
      await expect(listed(r.page, 'Synthetic: renamed before Retry')).toHaveCount(1);
      // The Worker compares the author on a replay; a renamed Retry is a new submission.
      await r.page.getByLabel('Your name', { exact: true }).fill('Synthetic reviewer B');
      await r.submit.click();
      await expect(r.submit).toHaveText('Comment on stop');
      await expect(r.text).toHaveValue('');
      expect(statuses).toEqual([201]);
      expect(r.keys).toHaveLength(2);
      expect(r.keys[1]).not.toBe(r.keys[0]);
      expect((await threads(reviewer, link.token)).map(t => t.body)).toEqual(['Synthetic: renamed before Retry', 'Synthetic: renamed before Retry']);
    } finally { await owner.close(); await reviewer.close(); }
  });

  test('a refused post then Retry stores one comment; the same words again are a second comment', async ({ browser }) => {
    const owner = await browser.newContext(), reviewer = await browser.newContext();
    try {
      const link = await fixture(owner, 'review-comment-retry-refused');
      const r = await open(reviewer, link.path);
      await refuseOnce(r.page, link.token);
      await r.text.fill('Synthetic: more light at arrival');
      await r.submit.click();
      await expect(r.submit).toHaveText('Retry');
      await r.submit.click();
      await expect(r.submit).toHaveText('Comment on stop');
      expect(await threads(reviewer, link.token)).toHaveLength(1);
      // A deliberate repeat after the acknowledgement is a new submission.
      await r.text.fill('Synthetic: more light at arrival');
      await r.submit.click();
      await expect(r.submit).toHaveText('Comment on stop');
      expect((await threads(reviewer, link.token)).map(t => t.body)).toEqual(['Synthetic: more light at arrival', 'Synthetic: more light at arrival']);
      expect(r.keys).toHaveLength(3);
      expect(r.keys[1]).toBe(r.keys[0]);
      expect(r.keys[2]).not.toBe(r.keys[0]);
    } finally { await owner.close(); await reviewer.close(); }
  });

  test('a reply retried after a lost acknowledgement is stored once', async ({ browser }) => {
    const owner = await browser.newContext(), reviewer = await browser.newContext();
    try {
      const link = await fixture(owner, 'review-comment-retry-reply');
      const r = await open(reviewer, link.path);
      await r.text.fill('Synthetic: thread to answer');
      await r.submit.click();
      await expect(r.submit).toHaveText('Comment on stop');
      const reply = r.page.getByLabel('Reply to comment');
      await loseAckOnce(r.page, link.token);
      await reply.fill('Synthetic: agreed');
      await r.page.getByRole('button', { name: 'Reply', exact: true }).click();
      await expect(r.page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
      await r.page.getByRole('button', { name: 'Retry', exact: true }).click();
      await expect(reply).toHaveValue('');
      const [t] = await threads(reviewer, link.token);
      expect(t.replies.map(x => x.body)).toEqual(['Synthetic: agreed']);
      expect(r.keys[2]).toBe(r.keys[1]);
      expect(r.keys[1]).not.toBe(r.keys[0]);
    } finally { await owner.close(); await reviewer.close(); }
  });

  test('a comment list that answers late does not remove a newer thread or the reply being typed', async ({ browser }) => {
    const owner = await browser.newContext(), reviewer = await browser.newContext();
    try {
      const link = await fixture(owner, 'review-comment-late-list');
      let release!: () => void;
      const held = new Promise<void>(done => (release = done));
      // The page's first read is answered, still empty, only after the comment below is listed.
      await reviewer.route(commentsPath(link.token), async route => {
        if (route.request().method() !== 'GET') return route.fallback();
        const response = await route.fetch();
        await held;
        await route.fulfill({ response });
      }, { times: 1 });
      const r = await open(reviewer, link.path);
      await r.text.fill('Synthetic: thread to keep');
      await r.submit.click();
      await expect(listed(r.page, 'Synthetic: thread to keep')).toHaveCount(1);
      const reply = r.page.getByLabel('Reply to comment');
      await reply.fill('Synthetic: half written');
      const answered = r.page.waitForResponse(res => res.request().method() === 'GET' && commentsPath(link.token).test(res.url()));
      release();
      await (await answered).finished();
      await r.page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      await expect(reply).toHaveValue('Synthetic: half written', { timeout: 2000 });
      await r.page.getByRole('button', { name: 'Reply', exact: true }).click({ timeout: 5000 });
      await expect(reply).toHaveValue('');
      expect((await threads(reviewer, link.token))[0].replies.map(x => x.body)).toEqual(['Synthetic: half written']);
    } finally { await owner.close(); await reviewer.close(); }
  });

  test('a late first read keeps a newer decision, and a list delivered out of order hides no comment', async ({ browser }) => {
    const owner = await browser.newContext(), reviewer = await browser.newContext(), other = await browser.newContext();
    try {
      const link = await fixture(owner, 'review-order');
      let release!: () => void;
      const held = new Promise<void>(done => (release = done));
      await reviewer.route(commentsPath(link.token), async route => {
        if (route.request().method() !== 'GET') return route.fallback();
        const response = await route.fetch();
        await held;
        await route.fulfill({ response });
      }, { times: 1 });
      // The live messages reach the page through here, so an older one can be delivered again.
      let send!: (text: string) => void;
      const lists: string[] = [];
      await reviewer.routeWebSocket(/\/api\/review\/[^/]+\/live/, socket => {
        const server = socket.connectToServer();
        send = text => socket.send(text);
        server.onMessage(text => { if (JSON.parse(String(text)).type === 'comments') lists.push(String(text)); socket.send(text); });
      });
      const r = await open(reviewer, link.path), bar = r.page.getByRole('region', { name: 'Decision' });
      const post = async (path: string, data: object) => expect((await other.request.post(`/api/review/${link.token}/${path}`, { data })).status()).toBe(201);
      const stopId = 'stop-arrival';
      await post('comments', { authorName: 'Synthetic reviewer', body: 'Synthetic: first', stopId });
      await expect(listed(r.page, 'Synthetic: first')).toHaveCount(1);
      await post('comments', { authorName: 'Synthetic reviewer', body: 'Synthetic: second', stopId });
      await expect(listed(r.page, 'Synthetic: second')).toHaveCount(1);
      await post('decision', { decision: 'approved', reviewerName: 'Synthetic lead' });
      await expect(bar).toContainText('Synthetic lead');
      const answered = r.page.waitForResponse(res => res.request().method() === 'GET' && commentsPath(link.token).test(res.url()));
      release();
      await (await answered).finished();
      send(lists[0]);
      await r.page.evaluate(() => new Promise(done => setTimeout(done, 200)));
      await expect(bar).toContainText('Synthetic lead');
      await expect(listed(r.page, 'Synthetic: second')).toHaveCount(1);
    } finally { await owner.close(); await reviewer.close(); await other.close(); }
  });

  test('comments and a decision posted while the page was disconnected appear when it reconnects', async ({ browser }) => {
    const owner = await browser.newContext(), reviewer = await browser.newContext(), other = await browser.newContext();
    try {
      const link = await fixture(owner, 'review-reconnect');
      let refuse = false, drop!: () => Promise<void>;
      await reviewer.routeWebSocket(/\/api\/review\/[^/]+\/live/, socket => {
        if (refuse) { void socket.close({ code: 1011 }); return; }
        const server = socket.connectToServer();
        drop = async () => { refuse = true; await server.close(); await socket.close({ code: 1011 }); };
      });
      const r = await open(reviewer, link.path), bar = r.page.getByRole('region', { name: 'Decision' });
      await expect(r.submit).toBeVisible();
      await expect.poll(() => !!drop).toBe(true);
      await drop();
      await r.text.fill('Synthetic: still typing');
      for (const [path, data] of [['comments', { authorName: 'Synthetic reviewer', body: 'Synthetic: while away', stopId: 'stop-arrival' }], ['decision', { decision: 'changes_requested', note: 'Synthetic: widen it', reviewerName: 'Synthetic lead' }]] as const)
        expect((await other.request.post(`/api/review/${link.token}/${path}`, { data })).status()).toBe(201);
      await r.page.waitForTimeout(500);
      await expect(listed(r.page, 'Synthetic: while away')).toHaveCount(0);
      refuse = false;
      await expect(listed(r.page, 'Synthetic: while away')).toHaveCount(1, { timeout: 15_000 });
      await expect(bar).toContainText('Synthetic lead');
      await expect(r.text).toHaveValue('Synthetic: still typing');
    } finally { await owner.close(); await reviewer.close(); await other.close(); }
  });
});
