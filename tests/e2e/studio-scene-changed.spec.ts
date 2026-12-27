import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { Scene, SceneObjectInput, SceneOp } from '../../shared/scene';
import type { MessageList, OpenSession } from '../../shared/session-api';
import { fixtureOwner } from './fixture-auth';
import { pickObject, unobstructedScene } from './simple-studio';

/** The scene changed while a proposal waited (#1389), with the real local server and two pages of one account. Synthetic scenes only. */
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } });
const box = (id: string, name: string, x: number): SceneObjectInput => ({ id, name, parentId: null, group: 'set', role: '', kind: 'box', params: {}, position: { x, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 0.5 },
  rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false });

async function gallery(context: BrowserContext, group: string) {
  await fixtureOwner(context, `scene-changed-${group}`);
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Gallery study', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const { id } = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Gallery A' } })).json() as Scene;
  const read = async () => await (await api.get(`/api/scenes/${id}`)).json() as Scene;
  const write = async (...ops: SceneOp[]) => expect((await api.post(`/api/scenes/${id}/ops`, { data: { baseRevision: (await read()).revision, ops } })).status()).toBe(200);
  await write(...[box('opening', 'Opening', 0), box('bench', 'Bench 2', 4)].map((object) => ({ type: 'add' as const, object })));
  return {
    read, write, path: (session: string) => `/studio/${id}?session=${session}`, revision: async () => (await read()).revision,
    object: async (name: string) => (await read()).objects.find((o) => o.id === name)!,
    start: async (title: string) => (await (await api.post('/api/sessions', { data: { operationId: crypto.randomUUID(), projectId: project.id, sceneId: id, title } })).json() as OpenSession).session.id,
    waiting: async (session: string) => (await (await api.get(`/api/sessions/${session}`)).json() as OpenSession).proposal?.words ?? null,
    outcomes: async (session: string) => (await (await api.get(`/api/sessions/${session}/messages`)).json() as MessageList).items.flatMap((m) => m.event?.kind === 'proposal' ? [m.event.outcome] : []),
  };
}
const parts = (page: Page) => ({
  command: page.getByRole('combobox', { name: 'Command' }), said: page.getByTestId('ask-status'), halves: page.getByTestId('stale-proposal'), changed: page.getByTestId('what-changed'),
  apply: page.getByRole('button', { name: /^Apply/ }), button: (name: string | RegExp) => page.getByTestId('ask-bar').getByRole('button', { name }),
});
const ask = async (page: Page, words: string, change: string) => { const { command, said } = parts(page); await command.fill(words); await command.press('Enter'); await expect(said).toContainText(change); };
const move = (x: number): SceneOp => ({ type: 'move', id: 'bench', position: { x, y: 0.5, z: 0 } });
const clean = async (page: Page) => {
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.html.slice(0, 200)) }))).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
};
/** Pictures of what a person sees, kept only when a folder for them is named. */
const shot = async (page: Page, name: string) => { if (process.env.STUDIO_SHOTS) await page.screenshot({ path: `${process.env.STUDIO_SHOTS}/${name}.png` }); };

test('two sessions in two pages: the other one’s edit is named, the proposal is checked again, waits over a reload, and is applied to the revision shown', async ({ page, context }) => {
  test.setTimeout(120_000);
  const scene = await gallery(context, 'two'), mine = await scene.start('Check the sightline'), theirs = await scene.start('The reveal');
  await page.goto(scene.path(mine));
  const here = parts(page);
  await ask(page, 'move bench 2 0.6 m stage right', 'Bench 2: x 4.0 m → 3.4 m');
  await expect(here.halves).toHaveCount(0);
  const since = await scene.revision();

  const other = await context.newPage();
  await other.goto(scene.path(theirs));
  await ask(other, 'widen the opening by 20 cm', 'width 2.0 m → 2.2 m');
  await parts(other).apply.click();
  await expect(parts(other).said).toHaveText(/^Applied\./);

  const now = await scene.revision(), fits = `Checked on revision ${now}: it still fits. Nothing is applied until you choose.`;
  await expect(here.said).toHaveText(fits);
  await expect(here.halves).toContainText(`What changed since revision ${since}`);
  await expect(here.changed.getByRole('listitem')).toHaveCount(1);
  await expect(here.changed).toContainText(new RegExp(`Revision ${since + 1}, .*, from “The reveal” · Resize Opening to 2.2 m`));
  await expect(here.halves).toContainText('White outline: the old place of Opening.');
  await expect(here.halves.getByRole('region', { name: 'Your proposal, checked again' })).toContainText('It still fits. Bench 2: x 4.0 m → 3.4 m');
  await expect(here.apply).toHaveText(new RegExp(`^Apply to revision ${now}`));
  expect(await unobstructedScene(page), 'with both halves').toBeGreaterThanOrEqual(0.6);
  await clean(page);

  await here.button('Decide later').click();
  await expect(here.said).toHaveText('The proposal waits in this session, and is checked again when you come back.');
  await expect(here.said).toBeFocused();
  await expect(here.apply).toHaveCount(0);
  await page.keyboard.press('Escape');
  await here.button('Show it again').click();
  await expect(here.said).toHaveText(fits);
  await here.button('Decide later').click();
  await page.reload();
  // This page never saw the scene as it was: the old place comes from the scene's own list of edits.
  await expect(here.said).toHaveText(fits);
  await expect(here.changed).toContainText('from “The reveal”');
  await expect(here.halves).toContainText('White outline: the old place of Opening.');
  await expect(here.apply).toBeEnabled();
  await shot(page, 'scene-changed-1440');
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(here.apply).toBeInViewport({ ratio: 1 });
  expect((await page.getByTestId('guided-scene').boundingBox())!.height).toBeGreaterThanOrEqual(280);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await shot(page, 'scene-changed-1024');
  expect([await scene.waiting(mine), (await scene.object('bench')).position.x]).toEqual(['move bench 2 0.6 m stage right', 4]);
  await here.apply.click();
  await expect(here.said).toHaveText(/^Applied\./);
  expect((await scene.object('bench')).position.x).toBeCloseTo(3.4);
  await other.close();
});

test('a new result, a refusal and a deleted object each say so, and only a change that fits can be applied', async ({ page, context }) => {
  test.setTimeout(120_000);
  const scene = await gallery(context, 'results'), id = await scene.start('Check the sightline');
  await page.goto(scene.path(id));
  const { said, halves, changed, apply, button, command } = parts(page);
  await ask(page, 'move bench 2 0.6 m stage right', 'Bench 2: x 4.0 m → 3.4 m');
  // Edits from elsewhere, made in no session: nobody is named.
  await scene.write(move(5));
  await expect(halves.getByRole('region', { name: 'A new proposal' })).toContainText('Your words now give another change. Bench 2: x 5.0 m → 4.4 m');
  await expect(changed).not.toContainText('from');
  await expect(button('Decide later')).toBeVisible();
  await scene.write({ type: 'set locked', id: 'bench', locked: true });
  await expect(halves.getByRole('region', { name: 'Your proposal no longer fits' })).toContainText('Bench 2 is locked: move refused');
  await expect(changed.getByRole('listitem')).toHaveCount(2);
  await expect(apply).toHaveCount(0);
  await expect(button('Decide later')).toHaveCount(0);
  await expect(button('Reject')).toBeVisible();
  await clean(page);
  await scene.write({ type: 'set locked', id: 'bench', locked: false }, { type: 'remove', id: 'bench' });
  await expect(halves).toContainText('Bench 2 is not in the scene any more.');
  await expect(changed.getByRole('listitem').first()).toContainText('Remove Bench 2');
  await page.reload();
  await expect(halves).toContainText('Bench 2 is not in the scene any more.');
  await button('Reject').click();
  await expect(said).toHaveText('Rejected. Nothing was applied.');
  expect(await scene.waiting(id)).toBeNull();

  await ask(page, 'widen the opening by 20 cm', '2.0 m → 2.2 m');
  await scene.write({ type: 'add', object: box('second', 'Opening', -4) });
  await expect(halves.getByRole('region', { name: 'Your proposal has to be asked again' })).toContainText('More than one object fits these words now.');
  await button('Ask again').click();
  await expect(page.getByText('Several objects are called Opening. Which one?')).toBeVisible();
  await expect(command).toHaveValue('widen the opening by 20 cm');
});

test('changing the same object by hand sets the proposal aside and keeps the words, and another object does not', async ({ page, context }) => {
  test.setTimeout(120_000);
  const scene = await gallery(context, 'hand'), id = await scene.start('Check the sightline');
  await page.goto(scene.path(id));
  const { said, halves, apply, command, button } = parts(page), right = page.getByRole('button', { name: 'Move right 0.1 m' });
  await ask(page, 'move bench 2 0.6 m stage right', 'Bench 2: x 4.0 m → 3.4 m');
  await pickObject(page, 'Opening');
  await right.click();
  await expect(said).toContainText('it still fits');
  expect(await scene.waiting(id)).not.toBeNull();
  await command.fill('');
  await pickObject(page, 'Bench 2');
  await right.click();
  await expect(said).toHaveText('Bench 2 was changed by hand. The proposal was made for how it was before, so it was set aside. Your words are in the field, to ask again.');
  await expect(halves).toHaveCount(0);
  await expect(apply).toHaveCount(0);
  await expect(command).toHaveValue('move bench 2 0.6 m stage right');
  expect([await scene.waiting(id), await scene.outcomes(id)]).toEqual([null, ['set-aside']]);
  expect((await scene.object('bench')).position.x).toBeCloseTo(4.1);
  await button('Ask').click();
  await expect(said).toContainText('Bench 2: x 4.1 m → 3.5 m');
});

test('what is typed while the proposal is being set aside stays, and an undone move by hand from before it counts for nothing', async ({ page, context }) => {
  test.setTimeout(120_000);
  const scene = await gallery(context, 'typed'), id = await scene.start('Check the sightline');
  await page.goto(scene.path(id));
  const { said, halves, command } = parts(page), right = page.getByRole('button', { name: 'Move right 0.1 m' }), x = async () => (await scene.object('bench')).position.x;
  await pickObject(page, 'Bench 2');
  await right.click();
  await expect.poll(x).toBeCloseTo(4.1);
  await page.getByRole('button', { name: 'Undo scene edit' }).click();
  await expect.poll(x).toBe(4);
  await ask(page, 'move bench 2 0.6 m stage right', 'Bench 2: x 4.0 m → 3.4 m');
  // The same move, made elsewhere.
  await scene.write(move(4.1));
  await expect(halves.getByRole('region', { name: 'A new proposal' })).toContainText('Bench 2: x 4.1 m → 3.5 m');
  expect(await scene.outcomes(id)).toEqual([null]);

  await command.fill('');
  let letGo!: () => void;
  const typed = new Promise<void>((resolve) => { letGo = resolve; });
  await page.route('**/proposal/reject', async (route) => { await typed; await route.continue(); });
  const leaving = page.waitForRequest('**/proposal/reject');
  await right.click();
  await leaving;
  await command.fill('raise the opening');
  letGo();
  await expect(said).toHaveText('Bench 2 was changed by hand. The proposal was made for how it was before, so it was set aside. Your words are in the conversation.');
  await expect(command).toHaveValue('raise the opening');
  expect(await scene.outcomes(id)).toEqual(['set-aside']);
});

test('a question that fails while the proposal is checked again does not lose that check', async ({ page, context }) => {
  const scene = await gallery(context, 'check'), id = await scene.start('Check the sightline');
  await page.goto(scene.path(id));
  const { halves, command, apply } = parts(page);
  await ask(page, 'move bench 2 0.6 m stage right', 'Bench 2: x 4.0 m → 3.4 m');
  let letGo!: () => void;
  const failed = new Promise<void>((resolve) => { letGo = resolve; });
  await page.route('**/proposal/recheck', async (route) => { await failed; await route.continue(); });
  await page.route(/\/sessions\/[^/]+\/ask$/, (route) => route.abort());
  const checking = page.waitForRequest('**/proposal/recheck');
  await scene.write(move(5));
  await checking;
  const lost = page.waitForEvent('requestfailed', (request) => request.url().endsWith('/ask'));
  await command.fill('widen the opening by 20 cm');
  await command.press('Enter');
  await lost;
  letGo();
  await expect(halves.getByRole('region', { name: 'A new proposal' })).toContainText('Bench 2: x 5.0 m → 4.4 m');
  await expect(apply).toBeEnabled();
  await expect(command).toHaveValue('widen the opening by 20 cm');
});

test('an Apply that loses the race applies nothing and says why, and a lost check is tried again', async ({ page, context }) => {
  test.setTimeout(120_000);
  const scene = await gallery(context, 'race'), id = await scene.start('Check the sightline');
  await page.goto(scene.path(id));
  const { said, halves, apply, button } = parts(page);
  await ask(page, 'move bench 2 0.6 m stage right', 'Bench 2: x 4.0 m → 3.4 m');
  // The other edit is saved while this Apply is on its way.
  const now = await scene.revision() + 1;
  await page.route('**/proposal/apply', async (route) => { await scene.write(move(5)); await route.continue(); }, { times: 1 });
  await apply.click();
  await expect(said).toHaveText(`The scene changed just before, so nothing was applied. Checked on revision ${now}: it is a new proposal. Nothing is applied until you choose.`);
  expect([await scene.revision(), (await scene.object('bench')).position.x]).toEqual([now, 5]);

  let lost = 0;
  await page.route('**/proposal/recheck', async (route) => { lost++; await route.abort(); }, { times: 1 });
  await scene.write(move(6));
  await expect(halves.getByRole('region', { name: 'Your proposal could not be checked' })).toBeVisible();
  expect(lost).toBe(1);
  await expect(apply).toBeDisabled();
  await button('Check again').click();
  await expect(halves).toContainText('Bench 2: x 6.0 m → 5.4 m');

  await context.setOffline(true);
  await expect(said).toContainText('No connection.');
  await expect(apply).toBeDisabled();
  await context.setOffline(false);
  await expect(apply).toBeEnabled();
  // Rejected in another window of the same session, and then pressed here.
  const other = await context.newPage();
  await other.goto(scene.path(id));
  await expect(parts(other).halves).toContainText('Bench 2: x 6.0 m → 5.4 m');
  await parts(other).button('Reject').click();
  await expect(parts(other).said).toHaveText('Rejected. Nothing was applied.');
  await apply.click();
  await expect(said).toContainText('decided in another window');
  await expect(apply).toHaveCount(0);
  expect((await scene.object('bench')).position.x).toBe(6);
  await other.close();
});

test('the full workspace shows both halves too', async ({ page, context }) => {
  const scene = await gallery(context, 'full'), id = await scene.start('Check the sightline');
  await page.goto(scene.path(id));
  await ask(page, 'move bench 2 0.6 m stage right', 'Bench 2: x 4.0 m → 3.4 m');
  await parts(page).command.blur();
  await page.locator('body').press('Shift+G');
  const card = page.getByTestId('command-rail').getByRole('region', { name: 'Proposed operations' });
  await expect(card.getByRole('button', { name: 'Discard' })).toBeVisible();
  await scene.write({ type: 'resize', id: 'opening', size: { width: 2.2, height: 1, depth: 0.5 } });
  await expect(card).toContainText('It still fits. Bench 2: x 4.0 m → 3.4 m');
  await expect(card).toContainText('Resize Opening');
  await card.getByRole('button', { name: 'Decide later' }).click();
  await page.getByRole('button', { name: 'Show it again' }).click();
  await card.getByRole('button', { name: /^Apply to revision/ }).click();
  await expect(card).toHaveCount(0);
  await expect.poll(async () => (await scene.object('bench')).position.x).toBeCloseTo(3.4);
});

test('on a phone both halves are in the Ask sheet, and the closed sheet says that the scene changed', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const scene = await gallery(context, 'phone'), id = await scene.start('Check the sightline');
  await page.goto(scene.path(id));
  await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
  const { halves, apply, button } = parts(page), nav = page.getByRole('navigation', { name: 'Studio actions' }).getByRole('button', { name: /^Ask/ });
  await nav.click();
  await ask(page, 'move bench 2 0.6 m stage right', 'Bench 2: x 4.0 m → 3.4 m');
  await page.getByRole('button', { name: 'Close', exact: true }).first().click();
  await scene.write({ type: 'resize', id: 'opening', size: { width: 2.2, height: 1, depth: 0.5 } });
  await expect(page.getByText('The scene changed. What your proposal means now is under Ask.')).toBeAttached();
  await expect(nav).toHaveText('Ask · 1 waiting');
  await nav.click();
  await expect(halves).toContainText('It still fits. Bench 2: x 4.0 m → 3.4 m');
  await expect(apply).toBeVisible();
  const sheet = page.getByTestId('guided-sheet').filter({ has: halves });
  await sheet.evaluate(async (el) => { await Promise.all(el.getAnimations().map((animation) => animation.finished)); });
  for (const one of [button('Reject'), button('Decide later'), apply]) expect((await one.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect((await page.getByTestId('guided-scene').boundingBox())!.height).toBeGreaterThanOrEqual(844 * 0.15);
  await clean(page);
  await shot(page, 'scene-changed-390');
});
