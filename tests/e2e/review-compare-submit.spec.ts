import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene } from '../../shared/scene';
import { experienceOp } from '../../shared/lens/experience/saved';
import { savedPreset } from '../fixtures/experience/saved-preset';

// #138 (composes #264's comparison with #284's held stop comment): a reviewer's
// unsent stop comment on the pinned source take, while they open a revised take,
// walk its stops and come back. The comment keeps its stop and its pinned take,
// the form says where it will post, and focus returns to a stop that exists.
// Real local Worker, D1, Durable Objects and WebSockets; synthetic fixtures;
// anonymous reviewer contexts; only fixture setup and revocation use the owner.

interface Thread { stopId: string | null; takeId: string | null; body: string; stop: { id: string; number: number } | null }

/** Source take: arrival, immersive, return. Revised take: arrival, late, immersive. */
async function fixture(owner: BrowserContext, group: string, expiresInHours?: number) {
  await fixtureOwner(owner, group);
  const api = owner.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic comparison submit', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Synthetic hall' } })).json() as Scene;
  const plan = savedPreset(scene);
  const write = async (value: typeof plan) => {
    const { revision } = await (await api.get(`/api/scenes/${scene.id}`)).json() as Scene;
    expect((await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: revision, ops: [experienceOp(value)] } })).status()).toBe(200);
  };
  await write(plan);
  const sourceTake = await (await api.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Source take' } })).json() as { id: string };
  const source = await (await api.post(`/api/scenes/${scene.id}/review-links`, { data: { access: 'comment', takeId: sourceTake.id, ...(expiresInHours ? { expiresInHours } : {}) } })).json() as { token: string; path: string; link: { id: string } };
  const revisedPlan = structuredClone(plan);
  revisedPlan.routes[0].stopIds = ['stop-arrival', 'stop-late', 'stop-immersive'];
  revisedPlan.routes[0].zoneIds = ['zone-entry', 'zone-entry', 'zone-immersive-exit'];
  await write(revisedPlan);
  const revisedTake = await (await api.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Revised take' } })).json() as { id: string };
  const revised = await (await api.post(`/api/scenes/${scene.id}/review-links`, { data: { access: 'view', takeId: revisedTake.id } })).json() as { path: string; link: { id: string } };
  return { scene, sourceTake, source, revised };
}
async function stored(reader: BrowserContext, token: string) {
  const r = await reader.request.get(`/api/review/${token}/comments`);
  expect(r.status()).toBe(200);
  return (await r.json() as { threads: Thread[] }).threads.map(t => [t.stopId, t.stop?.number, t.takeId, t.body]);
}
async function open(reviewer: BrowserContext, path: string) {
  const page = await reviewer.newPage();
  let navigations = 0;
  page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
  await page.goto(path);
  await page.getByLabel('Your name', { exact: true }).fill('Synthetic reviewer');
  const form = page.getByRole('form', { name: 'Comment on a journey stop' });
  return {
    page, form, stop: form.getByLabel('Journey stop to comment on'), text: form.getByLabel('Comment on journey stop'), submit: form.getByRole('button'), status: form.getByRole('status'),
    walk: (id: string) => page.locator(`[data-review-stop="${id}"]`),
    selected: page.getByRole('navigation', { name: 'Journey walkthrough' }).locator('[aria-current="step"]'),
    comparison: page.getByRole('region', { name: 'Take comparison', exact: true }),
    navigations: () => navigations,
  };
}
const commentsPath = (token: string) => new RegExp(`/api/review/${token}/comments$`);
const refuseOnce = (page: Page, token: string) => page.route(commentsPath(token), route => route.request().method() === 'POST'
  ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic refusal' }) }) : route.fallback(), { times: 1 });
const blur = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
const focusedStop = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.dataset.reviewStop ?? document.activeElement?.tagName);
const RETRY_STOP_TWO = 'Not posted · Retry posts to Stop 2 · Immersive room / Exit';

async function compareByKeyboard(page: Page, path: string) {
  await page.getByText('Compare a revised take', { exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Revised take review link', { exact: true })).toBeVisible();
  await page.getByLabel('Revised take review link', { exact: true }).focus();
  await page.keyboard.type(path);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region', { name: 'Take comparison', exact: true })).toBeVisible();
}
async function compareByPointer(page: Page, path: string) {
  await page.getByText('Compare a revised take', { exact: true }).click();
  await page.getByLabel('Revised take review link', { exact: true }).fill(path);
  await page.getByRole('button', { name: 'Compare take', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Take comparison', exact: true })).toBeVisible();
}

test('a refused comment keeps its stop and pinned take through a keyboard comparison round trip', async ({ context, browser, baseURL }) => {
  const f = await fixture(context, 'compare-submit-keys');
  const reviewer = await browser.newContext({ baseURL }), second = await browser.newContext({ baseURL });
  try {
    const r = await open(reviewer, f.source.path);
    await r.stop.selectOption('stop-immersive');
    await r.text.fill('Written for stop two of the source');
    await refuseOnce(r.page, f.source.token);
    await r.submit.click();
    await expect(r.status).toHaveText(RETRY_STOP_TWO);

    await compareByKeyboard(r.page, f.revised.path);
    // Writing waits for the source take; the unsent comment and its target stay.
    await expect(r.submit).toBeDisabled();
    await expect(r.status).toHaveText(RETRY_STOP_TWO);
    await blur(r.page);
    await r.page.keyboard.press('2'); // stop two of the revised take is a new stop
    await expect(r.selected).toHaveAttribute('data-review-stop', 'stop-late');
    await expect(r.comparison).toContainText('Compared stop 2 · Entry');
    await r.page.keyboard.press('ArrowRight'); // the source's stop two is stop three here
    await expect(r.selected).toHaveAttribute('data-review-stop', 'stop-immersive');
    await r.page.keyboard.press('ArrowLeft');
    await expect(r.selected).toHaveAttribute('data-review-stop', 'stop-late');
    await expect(r.stop).toHaveValue('stop-immersive');

    await r.page.getByRole('button', { name: 'Return to source take', exact: true }).focus();
    await r.page.keyboard.press('Enter');
    await expect(r.comparison).toHaveCount(0);
    // stop-late does not exist in the source take: the walkthrough and focus come
    // back to the reviewer's last source stop instead of an absent one.
    await expect(r.selected).toHaveAttribute('data-review-stop', 'stop-immersive');
    await expect.poll(() => focusedStop(r.page)).toBe('stop-immersive');
    await expect(r.stop).toHaveValue('stop-immersive');
    await expect(r.text).toHaveValue('Written for stop two of the source');
    await expect(r.status).toHaveText(RETRY_STOP_TWO);
    await expect(r.page.locator('header').first()).toContainText('Source take');
    await expect(r.page.getByTitle("Pinned take · later edits don't appear")).toBeVisible();

    await r.submit.focus();
    await r.page.keyboard.press('Enter');
    await expect(r.page.getByRole('heading', { name: 'Comments · 1 open', exact: true })).toBeVisible();
    expect(await stored(second, f.source.token)).toEqual([['stop-immersive', 2, f.sourceTake.id, 'Written for stop two of the source']]);
    expect(r.navigations()).toBe(1);
    // The owner reads the same stop: stop 2 of the source take, stop 3 in the latest (revised) take.
    const owner = await (await context.request.get(`/api/scenes/${f.scene.id}/review`)).json() as { threads: (Thread & { stop: { latestNumber: number; moved: boolean; zoneName: string } })[] };
    expect(owner.threads.map(t => [t.stopId, t.stop?.number, t.stop?.zoneName, t.stop?.latestNumber, t.stop?.moved, t.takeId, t.body]))
      .toEqual([['stop-immersive', 2, 'Immersive room / Exit', 3, true, f.sourceTake.id, 'Written for stop two of the source']]);
    const studio = await context.newPage();
    await studio.goto(`/studio/${f.scene.id}?share=1`);
    await expect(studio.getByTestId('review-thread')).toContainText('Stop 2 · Immersive room / Exit · now stop 3 · Synthetic reviewer: Written for stop two of the source');
    await studio.close();
  } finally { await reviewer.close(); await second.close(); }
});

test('a comment posting when the reviewer opens a comparison by pointer lands on its own stop', async ({ context, browser, baseURL }) => {
  const f = await fixture(context, 'compare-submit-pending');
  const reviewer = await browser.newContext({ baseURL }), second = await browser.newContext({ baseURL });
  try {
    const r = await open(reviewer, f.source.path);
    await r.walk('stop-immersive').click(); // the form follows the walkthrough while nothing is unsent
    await expect(r.stop).toHaveValue('stop-immersive');
    await r.text.fill('Pending across the comparison');
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await r.page.route(commentsPath(f.source.token), async route => {
      if (route.request().method() !== 'POST') return route.fallback();
      await held; await route.continue();
    }, { times: 1 });
    await r.submit.click();
    await expect(r.status).toHaveText('Posting to Stop 2 · Immersive room / Exit');

    await compareByPointer(r.page, f.revised.path);
    await r.walk('stop-late').click();
    await expect(r.selected).toHaveAttribute('data-review-stop', 'stop-late');
    await expect(r.status).toHaveText('Posting to Stop 2 · Immersive room / Exit');
    release();
    await expect.poll(() => stored(second, f.source.token)).toEqual([['stop-immersive', 2, f.sourceTake.id, 'Pending across the comparison']]);
    await expect(r.text).toHaveValue('');
    await expect(r.status).toHaveCount(0);
    // The stored source comment is listed against the compared take's numbering.
    await expect(r.page.getByTestId('compared-stop-thread')).toHaveCount(0); // filtered to the selected compared stop
    await r.walk('stop-immersive').click();
    await expect(r.page.getByTestId('compared-stop-thread')).toHaveText('Compared take: stop 3 · Immersive room / Exit');

    await r.page.getByRole('button', { name: 'Return to source take', exact: true }).click();
    await expect(r.comparison).toHaveCount(0);
    await expect(r.selected).toHaveAttribute('data-review-stop', 'stop-immersive');
    await expect(r.stop).toHaveValue('stop-immersive');
  } finally { await reviewer.close(); await second.close(); }
});

test('an unsent comment returns to the last source stop after comparing a stop the source lacks', async ({ context, browser, baseURL }) => {
  const f = await fixture(context, 'compare-submit-unsent');
  const reviewer = await browser.newContext({ baseURL }), second = await browser.newContext({ baseURL });
  try {
    const r = await open(reviewer, f.source.path);
    await r.walk('stop-return').click();
    await expect(r.stop).toHaveValue('stop-return');
    await r.text.fill('Draft for the return stop');
    await compareByPointer(r.page, f.revised.path);
    await r.walk('stop-late').click();
    await expect(r.selected).toHaveAttribute('data-review-stop', 'stop-late');
    await r.page.getByRole('button', { name: 'Return to source take', exact: true }).click();
    await expect(r.comparison).toHaveCount(0);
    // Not silently stop one: the last stop the reviewer chose in this take.
    await expect(r.selected).toHaveAttribute('data-review-stop', 'stop-return');
    await expect.poll(() => focusedStop(r.page)).toBe('stop-return');
    await expect(r.stop).toHaveValue('stop-return');
    await expect(r.text).toHaveValue('Draft for the return stop');
    await r.submit.click();
    await expect(r.page.getByRole('heading', { name: 'Comments · 1 open', exact: true })).toBeVisible();
    expect(await stored(second, f.source.token)).toEqual([['stop-return', 3, f.sourceTake.id, 'Draft for the return stop']]);
  } finally { await reviewer.close(); await second.close(); }
});

test('revoking the compared link in place keeps the refused comment, and an explicit retarget still works', async ({ context, browser, baseURL }) => {
  const f = await fixture(context, 'compare-submit-revoke');
  const reviewer = await browser.newContext({ baseURL }), second = await browser.newContext({ baseURL });
  try {
    const r = await open(reviewer, f.source.path);
    await r.stop.selectOption('stop-immersive');
    await r.text.fill('Kept when the comparison closes');
    await refuseOnce(r.page, f.source.token);
    await r.submit.click();
    await expect(r.status).toHaveText(RETRY_STOP_TWO);
    await compareByPointer(r.page, f.revised.path);
    await r.walk('stop-late').click();
    expect((await context.request.delete(`/api/review-links/${f.revised.link.id}`)).status()).toBe(204);
    await expect(r.comparison).toHaveCount(0, { timeout: 30_000 });
    await expect(r.page.getByRole('alert').filter({ hasText: /revoked|no longer available/i })).toBeVisible();
    await expect(r.selected).toHaveAttribute('data-review-stop', 'stop-immersive');
    await expect(r.submit).toBeEnabled();
    await expect(r.text).toHaveValue('Kept when the comparison closes');
    await expect(r.status).toHaveText(RETRY_STOP_TWO);
    await r.stop.selectOption('stop-return');
    await expect(r.status).toHaveText('Not posted · Retry posts to Stop 3 · Entry');
    await r.submit.click();
    await expect(r.page.getByRole('heading', { name: 'Comments · 1 open', exact: true })).toBeVisible();
    expect(await stored(second, f.source.token)).toEqual([['stop-return', 3, f.sourceTake.id, 'Kept when the comparison closes']]);
    expect(r.navigations()).toBe(1);
  } finally { await reviewer.close(); await second.close(); }
});

test('revoking the compared link before its live socket connects still closes the comparison and keeps the unsent comment', async ({ context, browser, baseURL }) => {
  // CI run 48519120391: the revocation landed before the comparison's socket
  // connected. The refused handshake looked like a dropped connection (1006),
  // so the page reconnected every 2 s and the comparison never closed. Hold
  // that handshake until after the revocation to make the order certain.
  const f = await fixture(context, 'compare-submit-revoke-early');
  const reviewer = await browser.newContext({ baseURL }), second = await browser.newContext({ baseURL });
  try {
    const r = await open(reviewer, f.source.path);
    const revisedToken = f.revised.path.split('/').pop()!;
    let attempts = 0, release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    await r.page.routeWebSocket(new RegExp(`/api/review/${revisedToken}/live`), async ws => {
      if (++attempts === 1) await held;
      ws.connectToServer();
    });
    await r.stop.selectOption('stop-immersive');
    await r.text.fill('Unsent while the comparison is revoked');
    await compareByPointer(r.page, f.revised.path);
    expect((await context.request.delete(`/api/review-links/${f.revised.link.id}`)).status()).toBe(204);
    release();
    await expect(r.comparison).toHaveCount(0);
    await expect(r.page.getByRole('alert').filter({ hasText: /revoked/i })).toBeVisible();
    expect(attempts).toBe(1);
    await expect(r.text).toHaveValue('Unsent while the comparison is revoked');
    await expect(r.stop).toHaveValue('stop-immersive');
    expect(await stored(second, f.source.token)).toEqual([]);
    expect(r.navigations()).toBe(1);
  } finally { await reviewer.close(); await second.close(); }
});

test('the source link expiring in place closes the page with the refused comment unsent', async ({ context, browser, baseURL }) => {
  test.setTimeout(90_000);
  const f = await fixture(context, 'compare-submit-expiry', 20 / 3600);
  const reviewer = await browser.newContext({ baseURL });
  try {
    const r = await open(reviewer, f.source.path);
    await r.stop.selectOption('stop-immersive');
    await r.text.fill('Unsent when the link expires');
    await refuseOnce(r.page, f.source.token);
    await r.submit.click();
    await expect(r.status).toHaveText(RETRY_STOP_TWO);
    await compareByPointer(r.page, f.revised.path);
    // Shipped behaviour: expiry removes the whole review, including the compared
    // take and the unsent text; there is no link left to post to.
    await expect(r.page.getByRole('alert')).toContainText(/expired/i, { timeout: 40_000 });
    await expect(r.form).toHaveCount(0);
    await expect(r.comparison).toHaveCount(0);
    expect((await reviewer.request.get(`/api/review/${f.source.token}/comments`)).status()).toBe(410);
    const owner = await (await context.request.get(`/api/scenes/${f.scene.id}/review`)).json() as { threads: Thread[] };
    expect(owner.threads).toEqual([]);
    expect(r.navigations()).toBe(1);
  } finally { await reviewer.close(); }
});

test('with nothing unsent, leaving a comparison focuses the selected source stop and the form follows it', async ({ context, browser, baseURL }) => {
  const f = await fixture(context, 'compare-submit-empty');
  const reviewer = await browser.newContext({ baseURL });
  try {
    const r = await open(reviewer, f.source.path);
    await r.walk('stop-immersive').click();
    await compareByPointer(r.page, f.revised.path);
    // A stop both takes have: return keeps it and focuses it.
    await r.walk('stop-immersive').click();
    await r.page.getByRole('button', { name: 'Return to source take', exact: true }).click();
    await expect(r.selected).toHaveAttribute('data-review-stop', 'stop-immersive');
    await expect.poll(() => focusedStop(r.page)).toBe('stop-immersive');
    await expect(r.stop).toHaveValue('stop-immersive');
    await expect(r.status).toHaveCount(0);
    // A revised-only stop: return goes to the last source stop, never to stop 1 by default.
    await compareByPointer(r.page, f.revised.path);
    await r.walk('stop-late').click();
    await expect(r.stop).toHaveValue('stop-immersive'); // the disabled form names the source stop while comparing
    await r.page.getByRole('button', { name: 'Return to source take', exact: true }).focus();
    await r.page.keyboard.press('Enter');
    await expect(r.selected).toHaveAttribute('data-review-stop', 'stop-immersive');
    await expect.poll(() => focusedStop(r.page)).toBe('stop-immersive');
    await expect(r.stop).toHaveValue('stop-immersive');
    // The walkthrough keys drive the form again.
    await blur(r.page);
    await r.page.keyboard.press('3');
    await expect(r.stop).toHaveValue('stop-return');
  } finally { await reviewer.close(); }
});

// Shipped behaviour, not a new contract: the review page keeps no unsent text
// and adds no history entry for a comparison, so browser Back leaves the review
// and discards an unsent or refused comment without storing it. Whether to warn
// or keep the text is an open product decision (#138).
test('browser Back from a comparison leaves the review and discards the unsent comment without storing it', async ({ context, browser, baseURL }) => {
  const f = await fixture(context, 'compare-submit-back');
  const reviewer = await browser.newContext({ baseURL }), second = await browser.newContext({ baseURL });
  try {
    const page = await reviewer.newPage();
    await page.goto('/');
    const origin = page.url();
    const dialogs: string[] = [];
    page.on('dialog', dialog => { dialogs.push(dialog.type()); void dialog.dismiss(); });
    await page.goto(f.source.path);
    await page.getByLabel('Your name', { exact: true }).fill('Synthetic reviewer');
    const form = page.getByRole('form', { name: 'Comment on a journey stop' });
    await form.getByLabel('Journey stop to comment on').selectOption('stop-immersive');
    await form.getByLabel('Comment on journey stop').fill('Unsent when Back is pressed');
    await refuseOnce(page, f.source.token);
    await form.getByRole('button').click();
    await expect(form.getByRole('status')).toHaveText(RETRY_STOP_TWO);
    await compareByPointer(page, f.revised.path);
    await page.goBack();
    await expect(page).toHaveURL(origin);
    expect(dialogs).toEqual([]);
    await page.goForward();
    const again = page.getByRole('form', { name: 'Comment on a journey stop' });
    await expect(again.getByLabel('Comment on journey stop')).toHaveValue('');
    await expect(again.getByRole('status')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Take comparison', exact: true })).toHaveCount(0);
    expect(await stored(second, f.source.token)).toEqual([]);
  } finally { await reviewer.close(); await second.close(); }
});
