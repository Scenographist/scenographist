import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene } from '../../shared/scene';
import { experienceOp } from '../../shared/lens/experience/saved';
import { savedPreset } from '../fixtures/experience/saved-preset';

// #138: a reviewer's comment on journey stop two, through a refused save, a
// retry after reconnecting, a lost acknowledgement, a stop switch while the
// save is pending, and a link revoked or expired under a pending submit. Each
// step compares the open page with what the Worker stored and what a second,
// independent read sees. Real local Worker, D1, Durable Object and WebSocket;
// anonymous reviewer contexts; only fixture setup uses an owner. No retry or
// idempotency policy is assumed beyond what the app ships today.

interface Thread { id: string; stopId: string | null; takeId: string | null; objectId: string | null; body: string; stop: { id: string; number: number } | null }
async function fixture(owner: BrowserContext, group: string, expiresInHours?: number) {
  await fixtureOwner(owner, group);
  const project = await (await owner.request.post('/api/projects', { data: { title: 'Synthetic submit fixture', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await owner.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Synthetic hall' } })).json() as Scene;
  const { revision } = await (await owner.request.get(`/api/scenes/${scene.id}`)).json() as Scene;
  expect((await owner.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: revision, ops: [experienceOp(savedPreset(scene))] } })).status()).toBe(200);
  const saved = await owner.request.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Synthetic take' } });
  expect(saved.status()).toBe(201); const take = await saved.json() as { id: string };
  const created = await owner.request.post(`/api/scenes/${scene.id}/review-links`, { data: { access: 'comment', takeId: take.id, ...(expiresInHours ? { expiresInHours } : {}) } });
  expect(created.status()).toBe(201);
  const link = await created.json() as { token: string; link: { id: string } };
  return { scene, take, token: link.token, linkId: link.link.id };
}
/** An independent read of the stored threads, outside the reviewer's page. */
async function stored(reader: BrowserContext, token: string) {
  const r = await reader.request.get(`/api/review/${token}/comments`);
  expect(r.status()).toBe(200);
  return (await r.json() as { threads: Thread[] }).threads;
}
async function open(reviewer: BrowserContext, token: string) {
  const page = await reviewer.newPage();
  let navigations = 0;
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
  await page.goto(`/review/${token}`);
  await page.getByLabel('Your name', { exact: true }).fill('Synthetic reviewer');
  const form = page.getByRole('form', { name: 'Comment on a journey stop' });
  return { page, form, stop: form.getByLabel('Journey stop to comment on'), text: form.getByLabel('Comment on journey stop'), submit: form.getByRole('button'), navigations: () => navigations };
}
const commentsPath = (token: string) => new RegExp(`/api/review/${token}/comments$`);
const shown = (page: Page) => page.getByTestId('stop-label');

test('a refused save and a retry after reconnecting store one comment on stop two', async ({ context, browser, baseURL }) => {
  const f = await fixture(context, 'stop-submit-retry');
  const reviewer = await browser.newContext({ baseURL }), second = await browser.newContext({ baseURL });
  try {
    const r = await open(reviewer, f.token);
    await r.stop.selectOption('stop-immersive');
    await r.text.fill('Stop two needs a clearer arrival cue');
    // 1. The Worker refuses the save.
    await r.page.route(commentsPath(f.token), route => route.request().method() === 'POST'
      ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic refusal' }) }) : route.fallback(), { times: 1 });
    await r.submit.click();
    await expect(r.submit).toHaveText('Retry');
    await expect(r.page.getByText('Synthetic refusal')).toBeVisible();
    await expect(r.text).toHaveValue('Stop two needs a clearer arrival cue');
    await expect(r.stop).toHaveValue('stop-immersive');
    await expect(r.page.getByRole('heading', { name: 'Comments · 0 open', exact: true })).toBeVisible();
    expect(await stored(second, f.token)).toEqual([]);
    // 2. The connection drops; the retry fails without storing anything.
    await reviewer.setOffline(true);
    await r.submit.click();
    await expect(r.submit).toHaveText('Retry');
    await expect(r.text).toHaveValue('Stop two needs a clearer arrival cue');
    expect(await stored(second, f.token)).toEqual([]);
    // 3. Reconnected, the retry stores exactly one comment on stop two.
    await reviewer.setOffline(false);
    await r.submit.click();
    await expect(r.page.getByRole('heading', { name: 'Comments · 1 open', exact: true })).toBeVisible();
    await expect(r.text).toHaveValue('');
    await expect(r.submit).toHaveText('Comment on stop');
    const [thread, ...rest] = await stored(second, f.token);
    expect(rest).toEqual([]);
    expect(thread).toMatchObject({ stopId: 'stop-immersive', takeId: f.take.id, objectId: null, body: 'Stop two needs a clearer arrival cue', stop: { id: 'stop-immersive', number: 2 } });
    await expect(shown(r.page)).toHaveText(['Stop 2 · Immersive room / Exit']);
    // A second viewer and a reload both read the same single comment.
    const other = await second.newPage();
    await other.goto(`/review/${f.token}`);
    await expect(shown(other)).toHaveText(['Stop 2 · Immersive room / Exit']);
    await r.page.reload();
    await expect(shown(r.page)).toHaveText(['Stop 2 · Immersive room / Exit']);
    expect(await stored(second, f.token)).toEqual([thread]);
    expect(r.navigations()).toBe(2); // the initial load and the explicit reload only
  } finally { await reviewer.close(); await second.close(); }
});

test('after a lost acknowledgement the open page lists exactly what the Worker stored', async ({ context, browser, baseURL }) => {
  const f = await fixture(context, 'stop-submit-lost-ack');
  const reviewer = await browser.newContext({ baseURL }), second = await browser.newContext({ baseURL });
  try {
    const r = await open(reviewer, f.token);
    await r.stop.selectOption('stop-immersive');
    await r.text.fill('Acknowledgement lost');
    // The Worker commits, but the response never reaches the page.
    let acknowledge!: () => void;
    const committed = new Promise<void>(resolve => { acknowledge = resolve; });
    await r.page.route(commentsPath(f.token), async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      await route.fetch();
      acknowledge();
      await route.abort('connectionreset');
    }, { times: 1 });
    await r.submit.click();
    await committed; // the click resolves before the Worker has stored the comment
    const [thread, ...rest] = await stored(second, f.token);
    expect(rest).toEqual([]);
    expect(thread).toMatchObject({ stopId: 'stop-immersive', takeId: f.take.id, body: 'Acknowledgement lost', stop: { number: 2 } });
    // The live frame still brings the stored comment into the open page.
    await expect(r.page.getByRole('heading', { name: 'Comments · 1 open', exact: true })).toBeVisible();
    await expect(shown(r.page)).toHaveText(['Stop 2 · Immersive room / Exit']);
    // What the form offers next is an unspecified policy (see #138): not asserted.
  } finally { await reviewer.close(); await second.close(); }
});

test('switching stops while a save is pending cannot move the comment off stop two', async ({ context, browser, baseURL }) => {
  const f = await fixture(context, 'stop-submit-switch');
  const reviewer = await browser.newContext({ baseURL }), second = await browser.newContext({ baseURL });
  try {
    const r = await open(reviewer, f.token);
    await r.stop.selectOption('stop-immersive');
    await r.text.fill('Written for stop two');
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await r.page.route(commentsPath(f.token), async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      await held; await route.continue();
    }, { times: 1 });
    await r.submit.click();
    await expect(r.submit).toHaveText('Posting…');
    await expect(r.stop).toBeDisabled();
    // Stop keys and a forced change while the save is in flight.
    await r.page.keyboard.press('3');
    await r.page.keyboard.press('ArrowRight');
    await r.stop.selectOption('stop-return', { force: true }).catch(() => {});
    release();
    await expect(r.page.getByRole('heading', { name: 'Comments · 1 open', exact: true })).toBeVisible();
    const threads = await stored(second, f.token);
    expect(threads.map(t => [t.stopId, t.stop?.number, t.body])).toEqual([['stop-immersive', 2, 'Written for stop two']]);
    await expect(shown(r.page)).toHaveText(['Stop 2 · Immersive room / Exit']);
  } finally { await reviewer.close(); await second.close(); }
});

for (const ending of ['revoked', 'expired'] as const) {
  test(`a link ${ending} under a pending submit refuses it and stores nothing`, async ({ context, browser, baseURL }) => {
    test.setTimeout(90_000);
    const f = await fixture(context, `stop-submit-${ending}`, ending === 'expired' ? 20 / 3600 : undefined);
    const reviewer = await browser.newContext({ baseURL });
    try {
      const r = await open(reviewer, f.token);
      await r.stop.selectOption('stop-immersive');
      await r.text.fill(`Pending when the link is ${ending}`);
      let release!: () => void;
      const held = new Promise<void>(resolve => { release = resolve; });
      let status = 0;
      await r.page.route(commentsPath(f.token), async route => {
        if (route.request().method() !== 'POST') return route.fallback();
        await held; await route.continue();
      }, { times: 1 });
      r.page.on('response', response => { if (response.request().method() === 'POST' && commentsPath(f.token).test(response.url())) status = response.status(); });
      await r.submit.click();
      await expect(r.submit).toHaveText('Posting…');
      if (ending === 'revoked') expect((await context.request.delete(`/api/review-links/${f.linkId}`)).status()).toBe(204);
      // The open page closes in place over its WebSocket lease.
      await expect(r.page.getByRole('alert')).toContainText(ending === 'revoked' ? /revoked/i : /expired/i, { timeout: 30_000 });
      release();
      await expect.poll(() => status).toBe(410);
      expect((await reviewer.request.get(`/api/review/${f.token}/comments`)).status()).toBe(410);
      // The owner's own read shows nothing was stored.
      const owner = await (await context.request.get(`/api/scenes/${f.scene.id}/review`)).json() as { threads: Thread[] };
      expect(owner.threads).toEqual([]);
      await expect(r.page.getByRole('form', { name: 'Comment on a journey stop' })).toHaveCount(0);
      expect(r.navigations()).toBe(1);
    } finally { await reviewer.close(); }
  });
}

// #138 (composed with #264's walkthrough): a submission that was refused stays
// tied to the stop it was written for. Walking to another stop with the
// walkthrough keys moves the walkthrough, not the unsent comment; the form says
// where Retry will post. Only the composer's own stop control retargets it.
test('a refused comment stays on its stop while the walkthrough moves, and Retry posts there', async ({ context, browser, baseURL }) => {
  const f = await fixture(context, 'stop-submit-pinned');
  const reviewer = await browser.newContext({ baseURL }), second = await browser.newContext({ baseURL });
  try {
    const r = await open(reviewer, f.token);
    const walkthrough = r.page.getByRole('navigation', { name: 'Journey walkthrough' });
    await r.stop.selectOption('stop-immersive');
    await r.text.fill('Written for stop two');
    await r.page.route(commentsPath(f.token), route => route.request().method() === 'POST'
      ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic refusal' }) }) : route.fallback(), { times: 1 });
    await r.submit.click();
    await expect(r.submit).toHaveText('Retry');
    const target = r.form.getByRole('status');
    await expect(target).toHaveText('Not posted · Retry posts to Stop 2 · Immersive room / Exit');
    // Walk to stop three with the keyboard: the walkthrough moves, the comment does not.
    await r.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await r.page.keyboard.press('3');
    await expect(walkthrough.locator('[aria-current="step"]')).toHaveAttribute('data-review-stop', 'stop-return');
    await expect(r.stop).toHaveValue('stop-immersive');
    await expect(r.text).toHaveValue('Written for stop two');
    await expect(target).toHaveText('Not posted · Retry posts to Stop 2 · Immersive room / Exit');
    await r.submit.click();
    await expect(r.page.getByRole('heading', { name: 'Comments · 1 open', exact: true })).toBeVisible();
    expect((await stored(second, f.token)).map(t => [t.stopId, t.stop?.number, t.body])).toEqual([['stop-immersive', 2, 'Written for stop two']]);
    await expect(target).toHaveText('');
    // With nothing unsent, the composer follows the walkthrough again.
    await r.page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await r.page.keyboard.press('1');
    await expect(r.stop).toHaveValue('stop-arrival');
  } finally { await reviewer.close(); await second.close(); }
});

test('while a comment is posting the form shows its own stop, and only the stop control retargets a refused one', async ({ context, browser, baseURL }) => {
  const f = await fixture(context, 'stop-submit-retarget');
  const reviewer = await browser.newContext({ baseURL }), second = await browser.newContext({ baseURL });
  try {
    const r = await open(reviewer, f.token);
    await r.stop.selectOption('stop-immersive');
    await r.text.fill('Moved on purpose');
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await r.page.route(commentsPath(f.token), async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      await held;
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic refusal' }) });
    }, { times: 1 });
    await r.submit.click();
    await expect(r.form.getByRole('status')).toHaveText('Posting to Stop 2 · Immersive room / Exit');
    await r.page.keyboard.press('3');
    await r.page.keyboard.press('ArrowRight');
    await expect(r.stop).toHaveValue('stop-immersive'); // not the walked-to stop
    release();
    await expect(r.submit).toHaveText('Retry');
    // An explicit choice in the composer's own stop control retargets the comment.
    await r.stop.selectOption('stop-return');
    await expect(r.form.getByRole('status')).toHaveText('Not posted · Retry posts to Stop 3 · Entry');
    await r.submit.click();
    await expect(r.page.getByRole('heading', { name: 'Comments · 1 open', exact: true })).toBeVisible();
    expect((await stored(second, f.token)).map(t => [t.stopId, t.stop?.number, t.body])).toEqual([['stop-return', 3, 'Moved on purpose']]);
  } finally { await reviewer.close(); await second.close(); }
});

test('a name typed while the live socket is still connecting neither breaks the page nor is lost', async ({ context, browser, baseURL }) => {
  // CI runs 48546150651 and 48549935564: on a slow runner the reviewer typed a
  // name before the page's live socket opened; send() threw InvalidStateError
  // and the error boundary replaced the review. Hold the handshake to make the
  // order certain.
  const f = await fixture(context, 'stop-submit-connecting');
  const reviewer = await browser.newContext({ baseURL }), peer = await browser.newContext({ baseURL });
  try {
    const page = await reviewer.newPage();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    let attempts = 0;
    await page.routeWebSocket(new RegExp(`/api/review/${f.token}/live`), async ws => { if (++attempts === 1) await held; ws.connectToServer(); });
    await page.goto(`/review/${f.token}`);
    await page.getByLabel('Your name', { exact: true }).fill('Early reviewer');
    await expect(page.getByRole('form', { name: 'Comment on a journey stop' })).toBeVisible();
    await expect(page.getByText('Something went wrong')).toHaveCount(0);
    const other = await peer.newPage();
    await other.goto(`/review/${f.token}`);
    release();
    // Once the socket opens, the name typed meanwhile reaches the other viewer.
    await expect(other.getByTestId('presence-names')).toHaveText('Also here: Early reviewer');
    expect(attempts).toBe(1);
    await expect(page.getByText('Something went wrong')).toHaveCount(0);
  } finally { await reviewer.close(); await peer.close(); }
});
