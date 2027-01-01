import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { Scene, SceneObjectInput } from '../../shared/scene';
import type { MessageList, OpenSession, SessionList } from '../../shared/session-api';
import { fixtureOwner } from './fixture-auth';
import { recordAnswers } from './recorded-session';
import { pickObject, simpleStudio, studioActions, toolsButton, unobstructedScene } from './simple-studio';

/** A session inside the Studio (#1368, #1389), with the real local server. Synthetic scenes only. */
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } });
const box = (id: string, name: string, x: number): SceneObjectInput => ({ id, name, parentId: null, group: 'set', role: '', kind: 'box', params: {}, position: { x, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 0.5 },
  rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false });

async function gallery(context: BrowserContext, group: string) {
  await fixtureOwner(context, `studio-session-${group}`);
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Gallery study', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const made = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Gallery A' } })).json() as Scene;
  const read = async () => await (await api.get(`/api/scenes/${made.id}`)).json() as Scene;
  expect((await api.post(`/api/scenes/${made.id}/ops`, { data: { baseRevision: made.revision, ops: [box('opening', 'Opening', 0), box('b1', 'Bench', -4), box('b2', 'Bench', 4)].map((object) => ({ type: 'add', object })) } })).status()).toBe(200);
  return {
    id: made.id, path: `/studio/${made.id}`,
    width: async () => (await read()).objects.find((o) => o.id === 'opening')!.size.width,
    start: async (title: string) => (await (await api.post('/api/sessions', { data: { operationId: crypto.randomUUID(), projectId: project.id, sceneId: made.id, title } })).json() as OpenSession).session.id,
    list: async () => (await (await api.get(`/api/sessions?sceneId=${made.id}`)).json() as SessionList).items,
    open: async (id: string) => await (await api.get(`/api/sessions/${id}`)).json() as OpenSession,
    said: async (id: string) => (await (await api.get(`/api/sessions/${id}/messages`)).json() as MessageList).items.map((m) => m.text),
    draft: async (id: string) => (await (await api.get(`/api/sessions/${id}/draft`)).json() as { draft: { text: string } }).draft.text,
  };
}
const parts = (page: Page) => ({
  command: page.getByRole('combobox', { name: 'Command' }), status: page.getByTestId('ask-status'), name: page.getByTestId('session-name'), notice: page.getByTestId('session-notice'),
  talk: page.getByRole('button', { name: 'Conversation', exact: true }), panel: page.getByRole('complementary', { name: 'Conversation' }), said: page.getByRole('list', { name: 'What was said' }),
});
const ask = async (page: Page, words: string) => { const { command } = parts(page); await command.fill(words); await command.press('Enter'); };
const preview = 'Preview. Nothing has changed yet. Opening: width 2.0 m → 2.2 m';
const sessionOf = (page: Page) => new URL(page.url()).searchParams.get('session')!;
const clean = async (page: Page) => {
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.html.slice(0, 200)) }))).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
};
const shot = async (page: Page, name: string) => { if (process.env.STUDIO_SHOTS) await page.screenshot({ path: `${process.env.STUDIO_SHOTS}/${name}.png` }); };
/** The other window or device gets the focus. */
const comeBack = (page: Page) => page.evaluate(() => { dispatchEvent(new Event('focus')); });

test('the first question makes the session; the question, the text and the proposal are there after a reload, and Undo is in the conversation', async ({ page, context }) => {
  test.setTimeout(120_000);
  const scene = await gallery(context, 'reload');
  await page.goto(scene.path);
  const { command, status, name, talk, panel, said } = parts(page);
  await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
  await expect(name).toHaveCount(0);
  await talk.click();
  await expect(panel).toContainText('Nothing was asked here yet.');
  await command.fill('widen the opening by 20');
  await page.waitForTimeout(2500);
  // Opening a scene and typing make nothing.
  expect(await scene.list()).toEqual([]);
  await ask(page, 'widen the opening by 20 cm');
  await expect(status).toHaveText(preview);
  await expect(name).toHaveText('Session: Widen the opening by 20 cm');
  const id = sessionOf(page);
  expect((await scene.list()).map((s) => [s.id, s.title, s.waiting])).toEqual([[id, 'Widen the opening by 20 cm', true]]);
  await expect(page.getByTestId(`rail-session-${id}`).or(page.getByRole('button', { name: 'Menu' })).first()).toBeVisible();
  await command.fill('then turn it');
  await command.blur();
  await expect.poll(() => scene.draft(id)).toBe('then turn it');

  await page.reload();
  await expect(command).toHaveValue('then turn it');
  await expect(status).toHaveText(preview);
  expect(await scene.width()).toBe(2);
  await talk.press('Enter');
  await expect(panel.getByRole('heading', { name: 'Conversation' })).toBeFocused();
  await expect(said.getByRole('listitem')).toHaveCount(2);
  await expect(said).toContainText('waiting for you');
  expect(await unobstructedScene(page), 'with the conversation open').toBeGreaterThanOrEqual(0.5);
  await clean(page);
  await shot(page, 'studio-session-1440');
  await page.getByRole('button', { name: /^Apply/ }).click();
  await expect(status).toHaveText('Applied. Saved as a take: “Opening, width 2 m to 2.2 m”.');
  await expect(command).toHaveValue('then turn it');
  expect(await scene.width()).toBe(2.2);

  // The header's Undo knows only this visit. The conversation has it after a reload too.
  await page.reload();
  await expect(command).toHaveValue('then turn it');
  await expect(status).toHaveText('');
  await talk.click();
  await said.getByRole('button', { name: 'Undo Applied: Opening, width 2 m to 2.2 m' }).click();
  await expect(status).toHaveText('Undone. Only that request was reversed.');
  await expect.poll(scene.width).toBe(2);
  await expect(said.getByRole('listitem')).toHaveCount(4);
  await expect(said.getByRole('button', { name: /^Undo/ })).toHaveCount(0);

  // Precision and the conversation share one place.
  await toolsButton(page).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByRole('complementary', { name: 'Precision' })).toBeVisible();
  await talk.click();
  await expect(page.getByRole('complementary', { name: 'Precision' })).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(talk).toBeFocused();
  await pickObject(page, 'Opening');
  // The full workspace has the same session.
  await page.locator('body').press('Shift+G');
  await expect(command).toHaveValue('then turn it');
  await expect(page.getByText('Session Widen the opening by 20 cm')).toBeVisible();
  await ask(page, 'widen it by 20 cm');
  await expect(page.getByRole('region', { name: 'Proposed operations' })).toContainText('width 2.0 m → 2.2 m');
  await page.getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByRole('region', { name: 'Proposed operations' })).toHaveCount(0);
  expect((await scene.open(id)).proposal).toBeNull();
  expect(await scene.list()).toHaveLength(1);
  // No key of its own in the browser.
  expect(await page.evaluate((key) => Object.entries(localStorage).filter(([k, v]) => /draft|proposal/i.test(k) && /session/i.test(k) || v.includes('then turn') || (v.includes(key) && !v.includes('/studio/'))), id)).toEqual([]);
});

test('the draft and the proposal go to another device, two texts are both shown, and a decision there is seen here', async ({ page, context, browser }) => {
  test.setTimeout(120_000);
  const scene = await gallery(context, 'devices'), id = await scene.start('The reveal');
  await page.goto(`${scene.path}?session=${id}`);
  const here = parts(page);
  await expect(here.name).toHaveText('Session: The reveal');
  await ask(page, 'widen the opening by 20 cm');
  await expect(here.status).toHaveText(preview);
  await here.command.blur();
  await expect.poll(() => scene.draft(id)).toBe('widen the opening by 20 cm');

  const laptop = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: { width: 1024, height: 768 } });
  await laptop.addCookies(await context.cookies());
  const other = await laptop.newPage(), there = parts(other);
  await other.goto(`${scene.path}?session=${id}`);
  await expect(there.command).toHaveValue('widen the opening by 20 cm');
  await expect(there.status).toHaveText(preview);
  await there.command.fill('turn the opening by 10 degrees');
  await there.command.blur();
  await expect.poll(() => scene.draft(id)).toBe('turn the opening by 10 degrees');

  await here.command.fill('raise the opening by 10 cm');
  await here.command.blur();
  const both = page.getByTestId('draft-conflict');
  await expect(both).toContainText('Typed here: raise the opening by 10 cm');
  await expect(both).toContainText('Typed there: turn the opening by 10 degrees');
  await clean(page);
  await shot(page, 'studio-session-draft-1440');
  expect(await scene.draft(id)).toBe('turn the opening by 10 degrees');
  await both.getByRole('button', { name: 'Keep this one' }).click();
  await expect(both).toHaveCount(0);
  await expect.poll(() => scene.draft(id)).toBe('raise the opening by 10 cm');
  await comeBack(other);
  await expect(there.command).toHaveValue('raise the opening by 10 cm');

  await there.command.fill('');
  await other.getByRole('button', { name: 'Reject' }).click();
  await expect(there.status).toHaveText('Rejected. Nothing changed.');
  await comeBack(page);
  await expect(here.status).toContainText('decided in another window');
  await expect(page.getByRole('button', { name: /^Apply/ })).toHaveCount(0);
  await laptop.close();
});

test('two sessions on one scene stay apart, also while a question waits for its answer', async ({ page, context }) => {
  test.setTimeout(120_000);
  const scene = await gallery(context, 'two'), one = await scene.start('The reveal'), two = await scene.start('The benches');
  await page.goto(`${scene.path}?session=${one}`);
  const { command, status, name } = parts(page);
  await expect(name).toHaveText('Session: The reveal');
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/sessions/*/ask', async (route) => { const response = await route.fetch(); await held; await route.fulfill({ response }); }, { times: 1 });
  await ask(page, 'widen the opening by 20 cm');
  await expect(status).toContainText('Working on “widen the opening by 20 cm”');
  await page.getByTestId(`rail-session-${two}`).click();
  await expect(name).toHaveText('Session: The benches');
  await expect(command).toHaveValue('');
  await expect(status).toHaveText('');
  await command.fill('turn the bench');
  release();
  await expect.poll(async () => (await scene.open(one)).proposal?.words).toBe('widen the opening by 20 cm');
  await expect(command).toHaveValue('turn the bench');
  await expect(status).toHaveText('');
  await page.getByTestId(`rail-session-${one}`).click();
  await expect(command).toHaveValue('widen the opening by 20 cm');
  await expect(status).toHaveText(preview);
  await page.getByTestId(`rail-session-${two}`).click();
  await expect(command).toHaveValue('turn the bench');
  await expect.poll(() => scene.draft(two)).toBe('turn the bench');
  expect(await scene.said(two)).toEqual([]);
});

test('a question that asks back is still there after a reload, and an answer without a change leaves the proposal waiting', async ({ page, context }) => {
  test.setTimeout(120_000);
  const scene = await gallery(context, 'question');
  await page.goto(scene.path);
  const { status, command } = parts(page), pick = page.getByRole('button', { name: 'Bench · x 4.0 m' });
  await ask(page, 'widen the bench by 20 cm');
  await expect(page.getByText('Several objects are called Bench. Which one?')).toBeVisible();
  await expect(pick).toBeVisible();
  await command.blur();
  await expect.poll(() => scene.draft(sessionOf(page))).toBe('widen the bench by 20 cm');
  await page.reload();
  await pick.click();
  const change = 'Preview. Nothing has changed yet. Bench: width 2.0 m → 2.2 m';
  await expect(status).toHaveText(change);
  await ask(page, 'what does the last row see?');
  await expect(status).toContainText('The change proposed before still waits');
  await expect(page.getByTestId('ask-bar')).not.toContainText(/model|token|credit|price/i);
  await page.getByTestId('ask-bar').getByRole('button', { name: 'Close' }).click();
  await expect(status).toHaveText(change);
  await expect(command).toHaveValue('what does the last row see?');
});

test('a lost answer, a lost connection and a refused save lose nothing', async ({ page, context }) => {
  test.setTimeout(120_000);
  const scene = await gallery(context, 'lost');
  await page.goto(scene.path);
  const { command, status } = parts(page);
  // The session is made, and the answer to that never comes.
  await page.route('**/api/sessions', async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });
  await ask(page, 'widen the opening by 20 cm');
  await expect(page.getByRole('alert')).toContainText('Your text is kept');
  // Then the question is answered, and that is lost too.
  await page.route('**/api/sessions/*/ask', async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });
  await page.getByRole('button', { name: 'Ask again' }).click();
  await expect(page.getByRole('alert')).toContainText('Your text is kept');
  await page.getByRole('button', { name: 'Ask again' }).click();
  await expect(status).toHaveText(preview);
  const id = sessionOf(page);
  expect((await scene.list()).map((s) => s.id)).toEqual([id]);
  expect(await scene.said(id)).toHaveLength(2);

  await page.route('**/api/sessions/*/proposal/apply', async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });
  await page.getByRole('button', { name: /^Apply/ }).click();
  await expect(status).toContainText('this may already be applied');
  expect(await scene.width()).toBe(2.2);
  await page.reload();
  await expect(status).toHaveText('');
  await expect(command).toHaveValue('widen the opening by 20 cm');
  expect(await scene.width()).toBe(2.2);

  await page.route('**/draft', (route) => route.fulfill({ status: 429, json: { error: 'Too many requests' } }));
  await command.fill('raise the opening by 10 cm');
  await command.blur();
  await expect(status).toContainText('What you typed is not saved in the session yet');
  await page.unroute('**/draft');
  await comeBack(page);
  await expect(status).toHaveText('');
  await expect.poll(() => scene.draft(id)).toBe('raise the opening by 10 cm');
});

test('a session that is unknown, archived, deleted or somebody else’s opens the scene and says so', async ({ page, context, browser }) => {
  test.setTimeout(150_000);
  const scene = await gallery(context, 'gone'), archived = await scene.start('Old work');
  expect((await context.request.patch(`/api/sessions/${archived}`, { data: { state: 'archived' } })).ok()).toBe(true);
  const neighbour = await browser.newContext({ storageState: { cookies: [], origins: [] } });
  const theirs = await gallery(neighbour, 'neighbour'), foreign = await theirs.start('Their secret');
  const { notice, name, command, status } = parts(page);
  for (const [id, words] of [['session-never', 'This session is not available.'], [foreign, 'This session is not available.'], [archived, 'This session is archived']] as const) {
    await page.goto(`${scene.path}?session=${id}`);
    await expect(notice).toContainText(words);
    await expect(notice).toContainText('Your next question starts a new session.');
    await expect(name).toHaveCount(0);
    await expect(simpleStudio(page)).toBeVisible();
    await expect(page.locator('body')).not.toContainText('Their secret');
  }
  await clean(page);
  expect(await scene.list()).toEqual([]);
  await ask(page, 'widen the opening by 20 cm');
  await expect(status).toHaveText(preview);
  await expect(notice).toHaveCount(0);
  expect(sessionOf(page)).not.toBe(archived);
  expect(await scene.said(archived)).toEqual([]);

  // Another account signs in to this browser: its session list gets nothing, and the text stays on the page.
  const mine = sessionOf(page), before = await scene.said(mine), owner = await context.cookies();
  await context.clearCookies();
  await context.addCookies(await neighbour.cookies());
  await command.fill('my own words');
  await command.blur();
  await expect(notice).toContainText('This session is not available.');
  await expect(command).toHaveValue('my own words');
  await command.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Your text is kept');
  expect((await theirs.list()).map((s) => s.title)).toEqual(['Their secret']);
  await context.clearCookies();
  await context.addCookies(owner);
  await comeBack(page);
  await expect(name).toHaveText('Session: Widen the opening by 20 cm');
  await expect.poll(() => scene.draft(mine)).toBe('my own words');
  expect(await scene.said(mine)).toEqual(before);
  await neighbour.close();
});

test('on a phone the conversation is in the Ask sheet, and goes beside the scene when it is turned to a tablet', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const scene = await gallery(context, 'phone'), id = await scene.start('The reveal');
  await page.goto(`${scene.path}?session=${id}`);
  await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
  const { command, status, talk, said, panel } = parts(page), nav = studioActions(page).getByRole('button', { name: /^Ask/ });
  await nav.click();
  await ask(page, 'widen the opening by 20 cm');
  await expect(status).toHaveText(preview);
  await talk.click();
  await expect(page.getByRole('heading', { name: 'Conversation' })).toBeFocused();
  await expect(said.getByRole('listitem')).toHaveCount(2);
  await expect(command).toBeHidden();
  expect((await page.getByTestId('guided-scene').boundingBox())!.height).toBeGreaterThanOrEqual(844 * 0.15);
  await clean(page);
  await shot(page, 'studio-session-390');
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(panel).toBeVisible();
  await expect(status).toHaveText(preview);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(said).toBeVisible();
  await page.getByRole('button', { name: 'Back to Ask' }).click();
  await expect(command).toBeFocused();
  await expect(status).toHaveText(preview);
  await page.getByRole('button', { name: 'Close', exact: true }).first().click();
  await expect(nav).toHaveText('Ask · 1 waiting');
});

test('older messages come page by page', async ({ page, context }) => {
  test.setTimeout(120_000);
  const scene = await gallery(context, 'pages'), id = await scene.start('Long talk');
  for (let n = 1; n <= 17; n++) expect((await context.request.post(`/api/sessions/${id}/ask`, { data: { operationId: crypto.randomUUID(), text: `note ${n}` } })).status()).toBe(200);
  await page.goto(`${scene.path}?session=${id}`);
  const { talk, said, panel } = parts(page);
  await talk.click();
  await expect(said.getByRole('listitem')).toHaveCount(30);
  await expect(said.getByText('note 17', { exact: true })).toBeInViewport();
  await panel.getByRole('button', { name: 'Show earlier messages' }).click();
  await expect(said.getByRole('listitem')).toHaveCount(34);
  await expect(said.getByText('note 1', { exact: true })).toBeAttached();
  await expect(panel.getByRole('button', { name: 'Show earlier messages' })).toHaveCount(0);
});

test('a proposal with several changes is applied as a whole', async ({ page, context }) => {
  const scene = await gallery(context, 'whole');
  await page.goto(scene.path);
  const row = (index: number, id: string) => ({ kind: 'operation', index, call: { tool: 'rotate', input: { id, rotation: { x: 0, y: 45, z: 0 } } }, tool: 'rotate', objectId: id, objectName: id,
    op: { type: 'rotate', id, rotation: { x: 0, y: 45, z: 0 } }, changes: [{ field: 'rotation y', before: 0, after: 45, unit: '°' }], credits: 0, free: true });
  await recordAnswers(page, context, () => [row(0, 'b1'), row(1, 'b2')]);
  await ask(page, 'turn both benches');
  const second = page.getByRole('checkbox', { name: 'rotate b2' });
  await second.click({ force: true });
  await expect(second).toBeChecked();
  await expect(page.getByRole('button', { name: /^Apply selected · 2/ })).toBeEnabled();
});

test('after a lost answer nothing old comes back, and what is said of an earlier change is true', async ({ page, context }) => {
  test.setTimeout(120_000);
  const scene = await gallery(context, 'late');
  await page.goto(scene.path);
  const { command, status } = parts(page), apply = page.getByRole('button', { name: /^Apply/ });
  await ask(page, 'widen the opening by 10 cm');
  await expect(status).toContainText('2.0 m → 2.1 m');
  await page.getByRole('button', { name: 'Reject' }).click();
  await expect(status).toHaveText('Rejected. Nothing changed.');
  const id = sessionOf(page);
  await command.fill('');
  await command.blur();
  await expect.poll(() => scene.draft(id)).toBe('');
  // The text is saved without an answer, and then applied: it is gone for good.
  let lost = 0;
  await page.route('**/draft', async (route) => {
    if (route.request().method() !== 'PUT' || lost) return route.fallback();
    lost++;
    await route.fetch();
    await route.abort();
  });
  await ask(page, 'widen the opening by 20 cm');
  await expect(status).toContainText(preview);
  await command.blur();
  await expect.poll(() => lost).toBe(1);
  await expect.poll(() => scene.draft(id)).toBe('widen the opening by 20 cm');
  await apply.click();
  await expect(command).toHaveValue('');
  await expect.poll(() => scene.draft(id), { timeout: 20_000 }).toBe('');
  await expect(command).toHaveValue('');

  // An Apply without an answer, then a question: the session knows that the change was applied.
  await ask(page, 'widen the opening by 30 cm');
  await expect(status).toContainText('2.2 m → 2.5 m');
  await page.route('**/api/sessions/*/proposal/apply', async (route) => { await route.fetch(); await route.abort(); }, { times: 1 });
  await apply.click();
  await expect(status).toContainText('this may already be applied');
  await ask(page, 'what does the last row see?');
  await expect(status).toContainText('The change that waited here was decided. The conversation says how.');
  await expect(status).not.toContainText(/still waits|Nothing has changed/);
  await page.getByTestId('ask-bar').getByRole('button', { name: 'Close' }).first().click();
  await expect(apply).toHaveCount(0);
  expect(await scene.width()).toBe(2.5);

  // Stop, and the answer comes after it.
  await ask(page, 'widen the opening by 20 cm');
  await expect(status).toContainText('2.5 m → 2.7 m');
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/sessions/*/ask', async (route) => { const response = await route.fetch(); await held; await route.fulfill({ response }); }, { times: 1 });
  await ask(page, 'widen the opening by 40 cm');
  await page.getByRole('button', { name: 'Stop' }).click();
  release();
  await expect(status).toContainText('The answer to your last question came: the change waits here now. Preview. Nothing has changed yet. Opening: width 2.5 m → 2.9 m');
});

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`the conversation opened from the full workspace goes back to it, and changes no choice, at ${size.width}`, async ({ page, context }) => {
  await page.setViewportSize(size);
  const scene = await gallery(context, `full-${size.width}`), id = await scene.start('The reveal');
  await page.goto(`${scene.path}?session=${id}`);
  await expect(simpleStudio(page)).toBeVisible();
  await page.locator('body').press('Shift+G');
  await expect(simpleStudio(page)).toHaveCount(0);
  const chosen = () => page.evaluate(() => localStorage.getItem('scenographist.studio-workspace'));
  expect(await chosen()).toBe('advanced');
  await page.locator('body').press('Control+k');
  await page.getByPlaceholder(/command/i).last().fill('open the conversation of this session');
  await page.getByRole('option', { name: /open the conversation of this session/ }).click();
  await expect(page.getByRole('heading', { name: 'Conversation' })).toBeFocused();
  expect(await chosen()).toBe('advanced');
  await page.keyboard.press('Escape');
  await expect(simpleStudio(page)).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Conversation' })).toHaveCount(0);
  expect(await chosen()).toBe('advanced');
  expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
});
