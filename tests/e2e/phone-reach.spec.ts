import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { blankButton, form, sampleButton } from './new-scene';
import { sizePanel, studioActions } from './simple-studio';
import type { Scene, SceneObjectInput } from '../../shared/scene';

// #543 F9–F11: on a phone the status line, the primary actions and every
// target named there are measured, on screen, and hit where they are drawn.
// Synthetic scenes only.
type Layout = 'guided' | 'advanced';
const phones = [[320, 568], [390, 844], [844, 390]] as const;

async function open(browser: Browser, baseURL: string, [width, height]: readonly [number, number], layout: Layout = 'guided', touch = true) {
  const context = await browser.newContext({ baseURL, viewport: { width, height }, hasTouch: touch, isMobile: touch, reducedMotion: 'reduce',
    storageState: { cookies: [], origins: [{ origin: baseURL, localStorage: [{ name: 'scenographist.studio-workspace', value: layout }] }] } });
  return { context, page: await context.newPage() };
}
async function makeScene(context: BrowserContext) {
  const project = await (await context.request.post('/api/projects', { data: { title: 'Phone reach', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Harbour light exhibition', bounds: { width: 24, depth: 18, height: 12 } } })).json() as Scene;
  const object: SceneObjectInput = {
    id: 'bench', name: 'Bench', parentId: null, kind: 'box', group: 'set', role: 'platform', params: {},
    position: { x: 0, y: 0.55, z: 0 }, size: { width: 1.2, height: 1.1, depth: 0.6 }, rotation: { x: 0, y: 0, z: 0 },
    status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false,
  };
  const added = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'add', object }] } });
  expect(added.status()).toBe(200);
  return await added.json() as Scene;
}
/** Inside the window (half a pixel may round away), and the point at its centre hits it. */
async function inView(control: Locator, name: string) {
  // A panel or dialog opens from 95% of its size: measure it once it is still.
  await expect.poll(() => control.evaluate((el) => (el.closest('[role=dialog]')?.getAnimations() ?? []).every((a) => a.playState === 'finished')), { message: `${name} has settled` }).toBe(true);
  await expect(control, name).toBeInViewport({ ratio: .98 });
  expect(await control.evaluate((el) => {
    const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    // A disabled button lets the hit through to its parent.
    return !!hit && (el.contains(hit) || ((el as HTMLButtonElement).disabled && hit.contains(el)));
  }), `${name} is hit at its centre`).toBe(true);
}
async function thumb(control: Locator, name: string) {
  await inView(control, name);
  const box = (await control.boundingBox())!;
  expect(box.width, `${name} width`).toBeGreaterThanOrEqual(43.9);
  expect(box.height, `${name} height`).toBeGreaterThanOrEqual(43.9);
}
/** The Close button's target covers no words and no other control. */
async function closeIsClear(dialog: Locator, name: string) {
  const close = dialog.getByRole('button', { name: 'Close', exact: true }).last();
  await thumb(close, `${name} Close`);
  expect(await dialog.evaluate((root) => {
    const button = [...root.querySelectorAll('button')].reverse().find((b) => b.textContent === 'Close')!;
    const c = button.getBoundingClientRect(), covered: string[] = [];
    const over = (r: DOMRect) => r.width > 1 && r.height > 1 && r.right > c.left + .5 && r.left < c.right - .5 && r.bottom > c.top + .5 && r.top < c.bottom - .5;
    const words = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = words.nextNode(); node; node = words.nextNode()) {
      if (!node.textContent!.trim() || button.contains(node) || node.parentElement!.closest('.sr-only')) continue;
      const range = document.createRange();range.selectNodeContents(node);
      if ([...range.getClientRects()].some(over)) covered.push(node.textContent!.trim());
    }
    for (const el of root.querySelectorAll('button, input, select, textarea, a, summary')) if (el !== button && over(el.getBoundingClientRect())) covered.push(el.outerHTML.slice(0, 80));
    return covered;
  }), `${name}: under Close`).toEqual([]);
}
/** The connection drops and comes back, which asks for the session again. */
async function recheck(page: Page) {
  await page.evaluate(() => dispatchEvent(new Event('offline')));
  await expect(page.getByTestId('connection-status')).toContainText('Offline');
  await page.evaluate(() => dispatchEvent(new Event('online')));
}
const settle = (page: Page) => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));

for (const size of phones) test(`the status line leaves the scene its height in every state at ${size.join('x')}`, async ({ browser, baseURL }, info) => {
  test.setTimeout(120_000);
  for (const layout of ['advanced', 'guided'] as const) {
    const { context, page } = await open(browser, baseURL!, size, layout);
    try {
      // Its own account: with the target tests below, one would pass 100 requests in a minute and be refused.
      await fixtureOwner(context, 'phone-status');
      const scene = await makeScene(context), field = layout === 'advanced', [, height] = size;
      let session = 200;
      await page.route('**/api/auth/user', (route) => session === 200 ? route.continue() : route.fulfill({ status: session, json: { error: 'Unavailable' } }));
      await page.goto(`/studio/${scene.id}${field ? '?field=1' : ''}`);
      const area = page.getByTestId(field ? 'field-viewport' : 'guided-scene').locator('canvas');
      const footer = page.getByRole('contentinfo', { name: 'Workspace status' }), words = page.getByTestId('connection-status');
      const details = page.getByTestId('button-status-details'), panel = page.getByRole('dialog', { name: 'Workspace status details' });
      const shares: Record<string, number> = {};
      const measure = async (state: string) => {
        await settle(page);
        const share = async () => (await area.boundingBox())!.height / height;
        // Field keeps 60% everywhere (#156); Guided its approved 55% at 390x844 (#5).
        const least = field ? .6 : height === 844 ? .55 : 0;
        if (least) await expect.poll(share, { message: `${layout} canvas, ${state}` }).toBeGreaterThanOrEqual(least);
        shares[state] = await share();
        const box = (await footer.boundingBox())!;
        expect(box.y + box.height, state).toBeLessThanOrEqual(height + .5);
      };
      /** One line in words, one tap to the full words and 44 px actions. */
      const states = async (state: string, line: string, full: string, actions: string[]) => {
        await expect(words).toHaveText(full);
        await expect(words).toHaveAttribute('aria-live', 'polite');
        await expect(details).toContainText(line);
        expect(await details.locator('span').first().evaluate((e) => e.scrollWidth <= e.clientWidth), `"${line}" is not cut`).toBe(true);
        await expect(details.locator('svg').first()).toBeVisible();
        const box = (await details.boundingBox())!;
        // The shortest phones keep the plain bar's height, at full width.
        expect(box.height, state).toBeGreaterThanOrEqual(height === 568 ? 24 : 43.9);
        expect(box.width).toBeGreaterThanOrEqual(300);
        await inView(details, state);
        await measure(state);
        await details.tap();
        await expect(panel).toContainText(full);
        for (const name of actions) {
          const action = panel.getByRole(/^Sign in/.test(name) ? 'link' : 'button', { name, exact: true });
          await inView(action, name);
          expect((await action.boundingBox())!.height, name).toBeGreaterThanOrEqual(43.9);
        }
        if (state === 'expired') await info.attach(`${layout}-${state}`, { body: await page.screenshot(), contentType: 'image/png' });
        // The panel handles Esc from the frame after it takes focus: one sent in the same frame is ignored.
        await expect.poll(() => panel.evaluate((e) => e.contains(document.activeElement))).toBe(true);
        await settle(page);
        await page.keyboard.press('Escape');
        await expect(panel).toHaveCount(0);
        await expect(details).toBeFocused();
      };
      await expect(words).toHaveText('Signed in');
      await expect(details).toHaveCount(0);
      await measure('signed in');

      session = 503;
      await recheck(page);
      await states('stale', 'Account not refreshed', 'Signed in · could not refresh your account; showing what was loaded', ['Try again']);
      session = 401;
      await recheck(page);
      await states('expired', 'Session expired · sign in', 'Session expired · this page and your edits stay open; sign in again to save', ['Sign in in a new tab', 'Check again']);
      // The same panel from the command palette.
      await page.getByRole('button', { name: /^Open commands/ }).tap();
      await page.getByRole('dialog', { name: 'Commands' }).getByRole('combobox').fill('Workspace status');
      await page.getByRole('option', { name: /^Workspace status/ }).tap();
      await expect(panel.getByRole('link', { name: 'Sign in in a new tab' })).toBeVisible();
      await expect.poll(() => panel.evaluate((e) => e.contains(document.activeElement))).toBe(true);
      await settle(page);
      await page.keyboard.press('Escape');
      await expect(panel).toHaveCount(0);
      await context.setOffline(true);
      await states('offline', 'Offline · reconnect to save', 'Offline · this page stays open; reconnect to save', []);
      if (field) {
        // An edit that is not saved is counted on the line itself.
        await page.getByRole('button', { name: /^Select/ }).tap();
        await page.getByRole('dialog').getByRole('button', { name: 'Bench', exact: true }).tap();
        await page.getByRole('button', { name: 'Dimensions', exact: true }).tap();
        const sheet = page.getByRole('dialog', { name: 'Dimensions of Bench' }), width = sheet.getByLabel('Width', { exact: true });
        await width.fill('2');await width.press('Enter');
        await expect(words).toContainText('1 change not saved yet');
        await sheet.getByRole('button', { name: 'Close', exact: true }).tap();
        await expect(sheet).toHaveCount(0);
        await states('offline with an edit', 'Offline · 1 not saved', 'Offline · 1 change not saved yet; kept here and sent when you reconnect', []);
        await page.route('**/ops', (route) => route.fulfill({ status: 401, json: { error: 'Unauthorized' } }));
        await context.setOffline(false);
        await states('expired with an edit', 'Session expired · 1 not saved', 'Session expired · 1 change not saved yet; sign in again to save it', ['Sign in in a new tab', 'Check again']);
        // Signed in again: the panel stays to say so, and keeps focus.
        await details.tap();
        session = 200;
        await page.unroute('**/ops');
        await panel.getByRole('button', { name: 'Check again' }).tap();
        await expect(words).toHaveText(/^Signed in/);
        await expect(panel).toContainText('Signed in');
        await expect.poll(() => panel.evaluate((e) => e.contains(document.activeElement))).toBe(true);
        await settle(page);
        await page.keyboard.press('Escape');
        await expect(details).toHaveCount(0);
        await expect.poll(async () => (await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene).objects[0].size.width).toBe(2);
        await measure('saved again');
      }
      await info.attach(`${layout}-canvas-share`, { body: JSON.stringify(shares), contentType: 'application/json' });
    } finally { await context.close(); }
  }
});

for (const size of phones) test(`first run: Try a sample, the free sample's button, the action row and a refusal are in view at ${size.join('x')}`, async ({ browser, baseURL }, info) => {
  const { context, page } = await open(browser, baseURL!, size);
  try {
    await fixtureOwner(context, 'phone-first-run');
    await page.goto('/dashboard');
    const sample = page.getByTestId('button-try-sample');
    // The first question comes before the sample: it is in view as the page opens, with each way to answer it.
    const question = page.getByTestId('start-row');
    await expect(question.getByRole('textbox', { name: 'What do you want to make?' })).toBeInViewport({ ratio: 1 });
    for (const name of ['Attach', 'Voice', 'Draw']) await thumb(question.getByRole('button', { name, exact: true }), name);
    await thumb(question.getByRole('button', { name: /^Review brief/ }), 'Review brief');
    // The sample has the focus wherever its button is in view with it.
    await expect(sample).toBeVisible();
    if (await sample.evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight)) await expect(sample).toBeFocused();
    await sample.scrollIntoViewIfNeeded();
    await thumb(sample, 'Try a sample');
    // The sample's rooms, drawn as its plan (#362).
    await expect(page.getByTestId('sample-plan').getByRole('img', { name: /plan: Arrival, Archive, Reveal,/ })).toBeVisible();
    await info.attach('first-run', { body: await page.screenshot(), contentType: 'image/png' });
    await sample.tap();
    const sheet = page.getByRole('dialog', { name: 'New scene' }), create = sampleButton(page);
    await expect(create).toBeEnabled();
    // The slide-in is over once the sheet stands at the left edge.
    await expect.poll(async () => (await sheet.boundingBox())!.x).toBe(0);
    // Asked for on the page, the sample's button is brought into view with the focus on it.
    await expect(create).toBeFocused();
    await thumb(create, 'Open the free sample');
    // From the top of the form, the two ways on stay in view with Close.
    await sheet.evaluate((e) => { e.scrollTop = 0; });
    await thumb(blankButton(page), 'Start blank');
    await thumb(sheet.getByRole('button', { name: 'Review brief · free' }), 'Review brief · free');
    await closeIsClear(sheet, 'New scene');
    // The action row covers no field that has focus.
    const row = sheet.getByTestId('creation-actions');
    await sheet.locator('summary', { hasText: 'More options' }).tap();
    for (const name of ['Name of the new project', 'Scene width', 'Brief', 'Scene name']) {
      await sheet.evaluate((e) => { e.scrollTop = 0;(document.activeElement as HTMLElement)?.blur(); });
      const field = sheet.getByLabel(name, { exact: true });
      await field.focus();
      // A text area scrolls clear of the row with the first key.
      await page.keyboard.press('End');
      const box = (await field.boundingBox())!;
      expect(box.y, name).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height, `${name} is above the action row`).toBeLessThanOrEqual((await row.boundingBox())!.y + .5);
    }
    // Every choice still scrolls into view above the row.
    const more = sheet.locator('summary', { hasText: 'More options' });
    await more.focus();
    await inView(more, 'More options');

    // Each refusal is said once, in view, with focus on Create.
    await page.evaluate(() => {
      (window as unknown as { alerts: number }).alerts = 0;
      new MutationObserver((all) => all.forEach((m) => m.addedNodes.forEach((n) => {
        if (n instanceof HTMLElement) (window as unknown as { alerts: number }).alerts += (n.matches('[role=alert]') ? 1 : 0) + n.querySelectorAll('[role=alert]').length;
      }))).observe(document.body, { childList: true, subtree: true });
    });
    await page.route('**/api/scenes/create', (route) => route.fulfill({ status: 422, json: { error: 'The sample does not fit these scene dimensions' } }));
    for (const attempt of [1, 2]) {
      await create.tap();
      const alert = sheet.getByRole('alert');
      await expect.poll(() => page.evaluate(() => (window as unknown as { alerts: number }).alerts)).toBe(attempt);
      await expect(alert).toContainText('does not fit');
      await inView(alert, 'refusal');
      await expect(create).toBeFocused();
      await settle(page);
      expect((await alert.boundingBox())!.y + (await alert.boundingBox())!.height).toBeLessThanOrEqual((await row.boundingBox())!.y + .5);
    }
    await info.attach('refused', { body: await page.screenshot(), contentType: 'image/png' });
    expect((await new AxeBuilder({ page }).analyze()).violations.map((v) => v.id)).toEqual([]);
  } finally { await context.close(); }
});

for (const size of phones) test(`Studio targets are 44 px, on screen and clear of their neighbours at ${size.join('x')}`, async ({ browser, baseURL }, info) => {
  test.setTimeout(120_000);
  const { context, page } = await open(browser, baseURL!, size);
  try {
    await fixtureOwner(context, 'phone-reach');
    const scene = await makeScene(context), [width, height] = size;
    await page.goto(`/studio/${scene.id}`);
    await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
    const takes = page.getByRole('banner').getByRole('button', { name: /^Takes/ });
    await thumb(takes, 'Takes');
    const views = page.getByRole('group', { name: 'View', exact: true });
    for (const name of ['Plan', '3D']) await thumb(views.getByRole('button', { name, exact: true }), name);
    // Undo and Redo end before Scene tools starts, letters included.
    const actions = studioActions(page);
    const text = (name: string) => actions.getByRole('button', { name }).evaluate((e) => { const r = document.createRange();r.selectNodeContents(e);const b = r.getBoundingClientRect();return [b.left, b.right]; });
    const spans = [await text('Undo scene edit'), await text('Redo scene edit'), await text('Scene tools')];
    expect(spans[0][1]).toBeLessThanOrEqual(spans[1][0]);expect(spans[1][1]).toBeLessThanOrEqual(spans[2][0]);

    if (height > 500) {
      // The open size sheet covers none of its own controls.
      await page.getByRole('option', { name: 'Bench', exact: true }).tap();
      const sheet = sizePanel(page, 'Bench');
      await expect(sheet).toBeVisible();
      const place = sheet.getByRole('button', { name: /^Place/ });
      for (const control of [sheet.getByRole('button', { name: 'Close' }), ...await sheet.locator('input').all(), ...await sheet.getByRole('button', { name: /^Move / }).all(), place])
        await thumb(control, (await control.getAttribute('aria-label')) ?? 'sheet control');
      await info.attach('adjust', { body: await page.screenshot(), contentType: 'image/png' });
      const fields = sheet.getByRole('button', { name: /All fields$/ });
      await fields.scrollIntoViewIfNeeded();await inView(fields, 'Rotation, material and history');

      // Placing leaves plan to tap; Place stays in reach.
      await place.tap();
      await expect(place).toHaveAttribute('aria-pressed', 'true');
      const [plan, over] = [(await page.getByTestId('guided-scene').boundingBox())!, (await sheet.boundingBox())!];
      expect((over.y - plan.y) / plan.height, 'plan above the sheet while placing').toBeGreaterThanOrEqual(.39);
      await inView(place, 'Place while placing');
      await place.tap();

      // A refused edit: both answers are thumb-sized and on top.
      await page.route('**/ops', (route) => route.fulfill({ status: 422, json: { error: 'Object lies outside the footprint' } }));
      await sheet.getByRole('button', { name: /^Move left/ }).tap();
      const refused = page.getByRole('alert').filter({ hasText: 'Edit rolled back' });
      await thumb(refused.getByRole('button', { name: 'Open console' }), 'Open console');
      await thumb(refused.getByRole('button', { name: 'Dismiss' }), 'Dismiss');
      await refused.getByRole('button', { name: 'Dismiss' }).tap();
      await expect(refused).toHaveCount(0);
      await page.unroute('**/ops');
      await sheet.getByRole('button', { name: 'Close' }).tap();
    }

    // The shared sheet and dialog Close, wherever a phone meets it from here.
    const dialog = page.getByRole('dialog');
    const visit = async (name: string, enter: () => Promise<void>) => {
      await enter();
      await expect(dialog).toHaveCount(1);
      await settle(page);
      const close = dialog.getByRole('button', { name: 'Close', exact: true }).last();
      await expect.poll(async () => { const b = await close.boundingBox();await settle(page);const c = await close.boundingBox();return !!b && b.x === c?.x && b.y === c.y; }).toBe(true);
      await closeIsClear(dialog, name);
      await close.tap();
      await expect(dialog).toHaveCount(0);
    };
    await visit('Takes', () => takes.tap());
    await visit('Commands', () => page.getByRole('button', { name: /^Open commands/ }).tap());
    await visit('Shortcuts', () => page.locator('body').press('?'));
    const tools = page.getByRole('region', { name: 'Scene tools' });
    for (const name of ['Export', 'Share', 'New scene']) await visit(name, async () => {
      // The tools stay open behind what they opened.
      if (!await tools.isVisible()) await actions.getByRole('button', { name: 'Scene tools' }).tap();
      await tools.getByRole('button', { name: new RegExp(`^${name}`) }).tap();
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);

    // A scene that did not load.
    let failing = true;
    await page.route(`**/api/scenes/${scene.id}`, (route) => failing ? route.fulfill({ status: 503, json: { error: 'Unavailable' } }) : route.continue());
    await page.reload();
    const failed = page.getByRole('alert').filter({ has: page.getByRole('heading', { name: 'Scene could not be opened' }) });
    await expect(failed).toBeVisible({ timeout: 30_000 });
    await expect(failed.getByRole('button', { name: 'Retry', exact: true })).toBeEnabled();
    await thumb(failed.getByRole('button', { name: 'Retry', exact: true }), 'Retry');
    await thumb(failed.getByRole('button', { name: 'New empty scene' }), 'New empty scene');
    await thumb(failed.getByRole('link', { name: 'All scenes' }), 'All scenes');
    failing = false;
    await failed.getByRole('button', { name: 'Retry', exact: true }).tap();
    await expect(failed).toHaveCount(0);
  } finally { await context.close(); }
});

test('a desktop with a mouse keeps its compact controls and the status in one row', async ({ browser, baseURL }) => {
  const { context, page } = await open(browser, baseURL!, [1440, 900], 'guided', false);
  try {
    await fixtureOwner(context, 'phone-reach-desktop');
    const scene = await makeScene(context);
    await page.goto(`/studio/${scene.id}`);
    const takes = page.getByRole('banner').getByRole('button', { name: /^Takes/ });
    expect((await takes.boundingBox())!.height).toBe(32);
    await takes.click();
    const close = page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true });
    await expect.poll(async () => { const b = (await close.boundingBox())!;return [b.x, b.y, b.width, b.height]; }).toEqual([1440 - 32, 16, 16, 16]);
    await close.click();
    await page.getByRole('button', { name: /^Open commands/ }).click();
    // Past the dialog's zoom-in.
    await expect.poll(async () => { const b = (await close.boundingBox())!;return [b.width, b.height].map(Math.round); }).toEqual([24, 24]);
    await page.keyboard.press('Escape');
    await page.route('**/api/auth/user', (route) => route.fulfill({ status: 401, json: { error: 'Unauthorized' } }));
    await recheck(page);
    const footer = page.getByRole('contentinfo', { name: 'Workspace status' });
    await expect(footer.getByRole('link', { name: 'Sign in in a new tab' })).toBeVisible();
    await expect(footer.getByText('Session expired · this page and your edits stay open; sign in again to save')).toBeVisible();
    await expect(page.getByTestId('button-status-details')).toHaveCount(0);
    expect((await footer.boundingBox())!.height).toBeLessThanOrEqual(26);
  } finally { await context.close(); }
});
