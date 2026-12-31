import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { Scene, SceneObjectInput, SceneOp } from '../../shared/scene';
import type { MessageList } from '../../shared/session-api';
import { fixtureOwner } from './fixture-auth';
import { openRow, studioActions, toAdvanced } from './simple-studio';

/** Questions the scene itself answers (#1368), with the real local server. Synthetic scenes only. */
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } });
const object = (id: string, name: string, over: object): SceneObjectInput => ({ id, name, parentId: null, group: 'set', role: '', kind: 'box', params: {}, position: { x: 0, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 0.5 },
  rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false, ...over } as SceneObjectInput);
const params = { section: 'Stalls', rows: 8, seatsPerRow: 15, rowSpacing: 0.9, seatSpacing: 0.6, floorLevel: 0, risePerRow: 0.3, eyeHeight: 1.2, firstRow: 'A', firstSeat: 1 };
const seats = object('stalls', 'Stalls', { kind: 'seating_block', group: 'people', params, position: { x: 0, y: 1.6, z: 11 }, size: { width: 9, height: 3.3, depth: 7.2 } });

async function stage(context: BrowserContext, group: string, ...objects: SceneObjectInput[]) {
  await fixtureOwner(context, `studio-answers-${group}`);
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Stage left', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const made = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Main stage', discipline: 'stage', bounds: { width: 12, depth: 8, height: 6 } } })).json() as Scene;
  const read = async () => await (await api.get(`/api/scenes/${made.id}`)).json() as Scene;
  const change = async (...ops: SceneOp[]) => {
    const reply = await api.post(`/api/scenes/${made.id}/ops`, { data: { baseRevision: (await read()).revision, ops } });
    expect(reply.status(), await reply.text()).toBe(200);
  };
  await change(...[object('door', 'Doorway', { position: { x: 0.5, y: 1.25, z: -2 }, size: { width: 2.4, height: 2.5, depth: 0.3 } }), object('column', 'Column', { position: { x: -3, y: 2.5, z: 3 }, size: { width: 0.6, height: 5, depth: 0.6 } }), ...objects].map((o) => ({ type: 'add' as const, object: o })));
  return { path: `/studio/${made.id}`, read, change, said: async (id: string) => (await (await api.get(`/api/sessions/${id}/messages`)).json() as MessageList).items };
}
const parts = (page: Page) => ({
  command: page.getByRole('combobox', { name: 'Command' }), status: page.getByTestId('ask-status'), bar: page.getByTestId('ask-bar'), look: page.getByTestId('seat-look'),
  show: page.getByTestId('ask-bar').getByRole('button', { name: 'Show the worst seat' }), said: page.getByRole('list', { name: 'What was said' }), talk: page.getByRole('button', { name: 'Conversation', exact: true }),
});
const ask = async (page: Page, words: string) => { const { command } = parts(page); await command.fill(words); await command.press('Enter'); };
const drawn = (page: Page) => page.locator('[data-testid="guided-scene"] canvas').first().getAttribute('data-view');
const ESTIMATE = 'An estimate from the boxes and sizes in this scene, for what is 1.0 m above the floor, with everyone seated upright. It was not checked in the theatre and is not a certification.';
const clean = async (page: Page) => {
  expect((await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.html.slice(0, 200)) }))).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
};
const shot = async (page: Page, name: string) => { if (process.env.STUDIO_SHOTS) await page.screenshot({ path: `${process.env.STUDIO_SHOTS}/${name}.png` }); };

for (const [width, height] of [[1440, 900], [1024, 768], [390, 844], [320, 568], [844, 390]]) test(`the worst seat is named, shown and left again at ${width} x ${height}`, async ({ page, context }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width, height });
  const scene = await stage(context, `size-${width}`, seats), { status, show, look, said, talk, bar } = parts(page);
  await page.goto(scene.path);
  await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
  const phone = await studioActions(page).isVisible(), before = JSON.stringify(await scene.read());
  if (phone) await studioActions(page).getByRole('button', { name: /^Ask/ }).click();
  await ask(page, 'which seat sees least?');
  await expect(show).toBeVisible();
  await expect(status).toHaveText(/^Row [A-H], seat \d+ sees least: \d+% of the acting area\./);
  await expect(status).toContainText(ESTIMATE);
  await expect(status).toContainText(/Read from revision \d+\.$/);
  await expect(bar).not.toContainText(/token|credit|price|model/i);
  await clean(page);
  await shot(page, `stage-answer-bar-${width}`);

  await show.press('Enter');
  await expect(look).toContainText(/^Row [A-H], seat \d+ · eye/);
  await expect(bar.getByRole('button', { name: 'Back to your view' })).toBeFocused();
  await expect(status).toHaveText(/^You see the scene from row [A-H], seat \d+/);
  const back = look.getByRole('button', { name: 'Back to your view' });
  await back.click({ trial: true });
  await clean(page);
  if (!phone) await talk.click();
  // The canvas takes its new size in a later frame.
  await page.waitForTimeout(1500);
  await shot(page, `stage-answer-${width}`);
  if (!phone) await page.getByRole('button', { name: 'Close the conversation' }).click();
  await page.keyboard.press('Escape');
  await expect(look).toHaveCount(0);
  await expect(status).toHaveText('Back to the view you had.');

  // The conversation has the answer and the seat after a reload.
  await page.reload();
  if (phone) await studioActions(page).getByRole('button', { name: /^Ask/ }).click();
  await talk.click();
  await expect(said).toContainText('sees least');
  await expect(said).toContainText(/Read from revision \d+\./);
  await said.getByRole('button', { name: 'Show the worst seat' }).click();
  await expect(look).toBeVisible();
  await clean(page);
  await said.getByRole('button', { name: 'Back to your view' }).click();
  await expect(look).toHaveCount(0);
  await expect(said.getByRole('button', { name: 'Show the worst seat' })).toBeFocused();
  expect(JSON.stringify(await scene.read())).toBe(before);
});

test('it goes back to Plan or Front as they were, and picking another view leaves the seat', async ({ page, context }) => {
  test.setTimeout(120_000);
  const scene = await stage(context, 'views', seats), { show, look, status } = parts(page);
  await page.goto(scene.path);
  await ask(page, 'which seat sees least?');
  await expect(show).toBeVisible();
  // The long answer can make the bar higher and the scene lower than the line after it. Once there and back
  // first, so that the names below are compared in a scene of one height.
  await show.click();
  await look.getByRole('button').click();
  await expect(status).toHaveText('Back to the view you had.');
  for (const name of ['Plan', 'Front']) {
    await page.getByRole('button', { name, exact: true }).click();
    const kind = name.toLowerCase();
    await expect.poll(() => drawn(page)).toBe(kind);
    const canvas = page.locator('[data-testid="guided-scene"] canvas').first(), box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -400);
    await page.waitForTimeout(700);
    const label = () => page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('[data-testid="canvas-names"] [data-name]')).filter((e) => e.style.display !== 'none').map((e) => `${e.dataset.name} ${e.style.transform}`).sort().join());
    const were = await label();
    expect(were).toContain('translate');
    await show.click();
    await expect(look).toBeVisible();
    await expect.poll(() => drawn(page)).toBe('perspective');
    await look.getByRole('button').click();
    await expect.poll(() => drawn(page)).toBe(kind);
    await expect.poll(label, name).toBe(were);
    await expect(page.getByRole('button', { name, exact: true })).toHaveAttribute('aria-pressed', 'true');
  }
  await show.click();
  await expect(look).toBeVisible();
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await expect(look).toHaveCount(0);
  await expect.poll(() => drawn(page)).toBe('plan');
  await expect(status).toHaveText('');
});

test('it goes back to the seat that was open in the Sightlines panel', async ({ page, context }) => {
  const scene = await stage(context, 'panel', seats), { show, look, status } = parts(page), label = page.getByTestId('view-label');
  await page.goto(scene.path);
  await openRow(page, 'Lights and cues');
  await page.getByRole('tab', { name: 'Sightlines' }).click();
  await page.getByRole('button', { name: /^Stalls A8:/ }).press('Enter');
  await expect(label).toHaveText(/^Row A, seat 8 · eye/);
  await ask(page, 'which seat sees least?');
  await show.click();
  await expect(look).toBeVisible();
  await expect(label).toHaveCount(0);
  await look.getByRole('button', { name: 'Back to your view' }).click();
  await expect(look).toHaveCount(0);
  await expect(status).toHaveText('Back to the view you had.');
  await expect(label).toHaveText(/^Row A, seat 8 · eye/);
  await page.getByRole('button', { name: 'Leave seat view' }).click();
  await expect(label).toHaveCount(0);
});

test('answers say when the scene has changed since, in both windows, and work without a connection for what is on the page', async ({ page, context }) => {
  test.setTimeout(120_000);
  const scene = await stage(context, 'windows', seats), { show, look, status, said, talk, command } = parts(page);
  await page.goto(scene.path);
  await ask(page, 'how big is the doorway?');
  await expect(status).toHaveText(/^Doorway is 2\.40 m wide, 0\.30 m deep and 2\.50 m high\. Read from revision \d+\.$/);
  const id = new URL(page.url()).searchParams.get('session')!, other = await context.newPage();
  await other.goto(`${scene.path}?session=${id}`);
  await parts(other).talk.click();
  await expect(parts(other).said).toContainText('Doorway is 2.40 m wide');
  await scene.change({ type: 'resize', id: 'door', size: { width: 3, height: 2.5, depth: 0.3 } });
  await expect(status).toHaveText(/Read from revision \d+\. The scene has changed since then\.$/);
  await expect(parts(other).said).toContainText(/Read from revision \d+\. The scene is at revision \d+ now, so this may be out of date\./);
  await ask(page, 'which seat sees least?');
  await expect(show).toBeVisible();
  await expect(status).toHaveText(/Read from revision \d+\.$/);
  await context.setOffline(true);
  await show.click();
  await expect(look).toBeVisible();
  await look.getByRole('button').click();
  await command.fill('how many objects are there?');
  await expect(status).toContainText('No connection. Asking and Apply wait for it');
  await context.setOffline(false);
  await expect(status).not.toContainText('No connection');
  await command.press('Enter');
  await expect(status).toHaveText(/^There are 3 objects in this scene\. Read from revision \d+\.$/);
  // Its answers are kept as answers, and the seats that are gone say so.
  await scene.change({ type: 'remove', id: 'stalls' });
  await talk.click();
  await expect(said).toContainText('Its seat is not in the scene any more.');
  await expect(said.getByRole('button', { name: 'Show the worst seat' })).toHaveCount(0);
  expect((await scene.said(id)).filter((m) => m.role === 'assistant').map((m) => m.event?.kind)).toEqual(['answer', 'answer', 'answer']);
  await other.close();
});

test('without seats it says so; it asks which of a change and a question comes first; and the full workspace keeps the answer on its card', async ({ page, context }) => {
  test.setTimeout(120_000);
  const scene = await stage(context, 'words'), { status, bar, command } = parts(page);
  await page.goto(scene.path);
  await ask(page, 'what does the last row see?');
  await expect(status).toHaveText(/^This scene has no seats, so there is no view to work out\. Add a seating block in Precision, Lights and cues, Sightlines\. Read from revision \d+\.$/);
  await ask(page, 'widen the doorway by 20 cm and what does the last row see?');
  await expect(status).toContainText('That is a change and a question in one.');
  await bar.getByRole('button', { name: 'widen the doorway by 20 cm' }).click();
  await expect(command).toHaveValue('widen the doorway by 20 cm');
  await command.press('Enter');
  await expect(status).toHaveText('Preview. Nothing has changed yet. Doorway: width 2.4 m → 2.6 m');
  await ask(page, 'what can you do here?');
  await expect(status).toHaveText(/^I can change the width, depth, .+ I can also say how many objects .+ Asking here makes nothing new\. .+still waits/);
  await expect(bar.getByRole('group', { name: 'Examples' }).getByRole('button')).toHaveCount(4);
  await clean(page);
  await bar.getByRole('button', { name: 'Close' }).click();
  await bar.getByRole('button', { name: 'Reject' }).click();
  await toAdvanced(page);
  await scene.change({ type: 'add', object: seats });
  await ask(page, 'which seat sees least?');
  await expect(page.getByRole('region', { name: 'Answer' })).toContainText(ESTIMATE);
  await clean(page);
});
