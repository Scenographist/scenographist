import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import type { Scene, SceneObjectInput, SceneOp } from '../../shared/scene';
import { exhibitionBounds, seedExhibition } from '../fixtures/experience/second-revision';
import { PLAYBACK_SETTINGS_KEY, type Score } from '../../shared/playback/score';
import { seconds } from '../../shared/playback/ticks';
import { fixtureOwner } from './fixture-auth';
import { openRow, openTools, toolsButton, unobstructedScene } from './simple-studio';

/** Finish, Lights and cues, and what changed under a stale preview, in the simple Studio. Synthetic scenes; the prices are recorded, and no provider runs. */
test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1440, height: 900 } });
const box = (id: string, name: string, x: number): SceneObjectInput => ({ id, name, parentId: null, kind: 'box', group: 'set', role: 'platform', params: {}, position: { x, y: 0.25, z: 1 }, size: { width: 2, height: 0.5, depth: 0.8 },
  rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false });

async function open(page: Page, context: BrowserContext, group: string, ops: SceneOp[], options: { discipline?: string; bounds?: object } = {}) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, `precision-tools-${group}`);
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Gallery study', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const made = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Gallery A', discipline: options.discipline ?? 'stage', bounds: options.bounds ?? { width: 12, depth: 8, height: 6 } } })).json() as Scene;
  const read = async () => await (await api.get(`/api/scenes/${made.id}`)).json() as Scene;
  const write = async (next: SceneOp[]) => expect((await api.post(`/api/scenes/${made.id}/ops`, { data: { baseRevision: (await read()).revision, ops: next } })).status()).toBe(200);
  await write(ops);
  // Whatever could start, save or be paid for.
  const sent: string[] = [];
  page.on('request', (request) => { const path = new URL(request.url()).pathname; if (request.method() !== 'GET' && /^\/api\/(scenes|jobs|commands|generate|sessions\/)/.test(path) && !/\/(estimate|draft)$/.test(path)) sent.push(path.split('/').pop()!); });
  await page.route('**/estimate', async (route) => {
    const { objects } = route.request().postDataJSON() as { objects: { objectId: string; quality: 'draft' | 'final' }[] };
    const priced = objects.map((o) => ({ ...o, provider: 'fixture', credits: o.quality === 'draft' ? 7 : 30, minutes: 2 }));
    await route.fulfill({ json: { unit: 'credits', objects: priced, totalCredits: priced.reduce((sum, o) => sum + o.credits, 0), totalMinutes: 2 } });
  });
  await page.goto(`/studio/${made.id}`);
  await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
  await expect(page.getByTestId('guided-scene').locator('canvas')).toHaveCount(1);
  return { read, write, sent };
}
async function select(page: Page, name: string) {
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByPlaceholder('Find a command').fill(name);
  await page.getByRole('dialog').getByRole('option', { name: new RegExp(`^${name}`) }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}
const fits = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
const axe = async (page: Page, scope: string) => expect((await new AxeBuilder({ page }).include(scope).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.html.slice(0, 160)) }))).toEqual([]);
/** Pictures of what a person sees, kept only when a folder for them is named. */
const shot = async (page: Page, name: string) => { if (process.env.STUDIO_SHOTS) await page.screenshot({ path: `${process.env.STUDIO_SHOTS}/${name}.png` }); };
/** The row at the top of what scrolls, without moving the page around it. */
const toTop = (row: Element) => { const box = row.closest('[class*=overflow-y-auto]')!; box.scrollTop += row.getBoundingClientRect().top - box.getBoundingClientRect().top; };
const settle = (sheet: Locator) => sheet.evaluate(async (el) => { await Promise.all(el.getAnimations().map((animation) => animation.finished)); });
/** The cue comes after a minute, so playback still runs when a slow machine looks. */
const lateCue = seedExhibition().map((op): SceneOp => {
  if (op.type !== 'set scene setting' || op.key !== PLAYBACK_SETTINGS_KEY) return op;
  const score = op.value as Score;
  return { ...op, value: { ...score, durationTicks: seconds(90), cues: score.cues.map((cue) => ({ ...cue, trigger: { type: 'manual', at: seconds(60) } })) } };
});
const pieces: SceneOp[] = [box('bench-1', 'Bench 1', -2.5), box('bench-2', 'Bench 2', 2.5), { ...box('plinth', 'Plinth', 0), kind: 'column', size: { width: 0.6, height: 1, depth: 0.6 }, position: { x: 0, y: 0.5, z: -2 } }].map((object) => ({ type: 'add', object }));

for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]] as const) test(`Finish at ${width} × ${height}: one object with its own price, or Dress all, and nothing starts by itself`, async ({ page, context }) => {
  await page.setViewportSize({ width, height });
  const { sent } = await open(page, context, `finish-${width}`, pieces), phone = width < 768;
  await select(page, 'Bench 1');
  await openRow(page, 'Finish');
  const tools = await openTools(page), prompt = tools.getByLabel('Object prompt');
  await expect(tools.getByText('7 credits · ~2 min · fixture')).toBeVisible();
  await expect(tools.getByText('0 of 3 dressed')).toBeVisible();
  await prompt.fill('dark limewash');
  if (width === 1440) expect(await unobstructedScene(page), 'Precision open').toBeGreaterThanOrEqual(0.5);
  await fits(page);
  await axe(page, phone ? '[data-testid="guided-sheet"]' : 'aside[aria-label="Precision"]');
  // The hidden file field takes the keyboard, and the page stays where it is.
  await tools.locator('input[type=file]').focus();
  if (!phone) await expect(toolsButton(page)).toBeInViewport({ ratio: 1 });
  await tools.locator('input[type=file]').blur();
  await tools.getByRole('button', { name: /^Finish/ }).evaluate(toTop);
  await shot(page, `studio-finish-${width}`);

  await page.keyboard.press('Shift+D');
  const sheet = page.getByRole('dialog', { name: 'Dress all' }), start = sheet.getByRole('button', { name: 'Start · 21 credits' });
  await expect(start).toBeEnabled();
  await settle(sheet);
  await fits(page);
  const area = (await sheet.boundingBox())!;
  expect(area.x).toBeGreaterThanOrEqual(0);
  // Each price can be read, also on a phone.
  expect(await sheet.evaluate((el) => el.querySelector('table')!.getBoundingClientRect().right - (el.getBoundingClientRect().right - parseFloat(getComputedStyle(el).paddingRight)))).toBeLessThanOrEqual(0);
  for (const cell of await sheet.locator('tbody tr td:last-child').all()) { const at = (await cell.boundingBox())!; expect(at.x + at.width).toBeLessThanOrEqual(area.x + area.width); }
  await sheet.getByLabel('Bench 2 quality').selectOption('final');
  await expect(sheet.getByRole('button', { name: 'Start · 44 credits' })).toBeEnabled();
  await axe(page, '[role="dialog"]');
  await shot(page, `studio-dress-all-${width}`);
  await sheet.getByRole('button', { name: 'Close' }).click();
  await expect(sheet).toHaveCount(0);

  // Closed, the row has no key, and what was typed is there again.
  await toolsButton(page).click();
  await page.locator('body').press('Shift+D');
  await expect(sheet).toHaveCount(0);
  await openRow(page, 'Finish');
  await expect(prompt).toHaveValue('dark limewash');
  expect(sent).toEqual([]);
});

test('a typed prompt goes along when a tablet is turned to a phone and back', async ({ page, context }) => {
  await page.setViewportSize({ width: 820, height: 1180 });
  const { sent } = await open(page, context, 'turn', pieces), prompt = page.getByLabel('Object prompt');
  await select(page, 'Plinth');
  await openRow(page, 'Finish');
  await prompt.fill('white oak');
  await prompt.blur();
  await page.setViewportSize({ width: 390, height: 844 });
  await openRow(page, 'Finish');
  await expect(prompt).toHaveValue('white oak');
  await prompt.fill('white oak, waxed');
  await page.setViewportSize({ width: 820, height: 1180 });
  await expect(prompt).toBeFocused();
  await expect(prompt).toHaveValue('white oak, waxed');
  expect(sent).toEqual([]);
});

for (const [width, height] of [[1440, 900], [390, 844]] as const) test(`Lights and cues at ${width} × ${height}: a moved bar keeps its aim, a cue plays only on Play and stops with its row`, async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width, height });
  const focus = { x: 0, y: 1, z: -1 };
  const { read, sent } = await open(page, context, `lights-${width}`, [...lateCue, { type: 'add', object: { ...box('spot', 'Spot', 0), kind: 'fixture', group: 'lights', position: { x: -0.5, y: 2.75, z: 3 }, size: { width: 0.3, height: 0.4, depth: 0.3 },
    params: { type: 'profile', mode: '1ch', channel: 2, universe: 1, address: 2, colour: '#fff1d6', purpose: 'Opening', positionId: 'gallery-bar', offset: 0.5, focus, beamAngle: 26 } } }], { bounds: exhibitionBounds });
  const phone = width < 768, bar = (await read()).objects.find((o) => o.id === 'gallery-bar')!;
  await openRow(page, 'Lights and cues');
  const tools = await openTools(page), row = page.getByTestId('lights-row');
  await expect(row.getByTestId('stage-light-panel')).toBeVisible();
  await expect(row.getByRole('region', { name: 'Rehearsal', exact: true })).toContainText('Simulation only');
  await expect(row.getByTestId('rehearsal-status')).toHaveText('');
  expect(sent).toEqual([]);
  await select(page, 'Gallery bar');
  await expect(row.getByTestId('lighting-position-inspector')).toContainText('focus points stay where they are');
  await fits(page);
  await axe(page, phone ? '[data-testid="guided-sheet"]' : 'aside[aria-label="Precision"]');
  if (!phone) {
    expect(await unobstructedScene(page), 'Precision open').toBeGreaterThanOrEqual(0.5);
    const floor = tools.getByLabel('From floor', { exact: true });
    await floor.fill('2.5');
    await floor.press('Enter');
    const spot = async () => (await read()).objects.find((o) => o.id === 'spot')!;
    await expect.poll(async () => (await spot()).position.y).toBeLessThan(2.75);
    expect((await spot()).params.focus).toEqual(focus);
    await page.getByRole('button', { name: 'Undo scene edit' }).click();
    await expect.poll(async () => (await read()).objects.find((o) => o.id === 'gallery-bar')!.position.y).toBe(bar.position.y);
    await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
  }
  await select(page, 'Spot');
  await expect(row.getByTestId('pool-size')).toContainText('pool ⌀');
  await tools.getByRole('button', { name: /^Lights and cues/ }).evaluate(toTop);
  await shot(page, `studio-lights-${width}`);
  await row.getByRole('table', { name: 'Patch table' }).evaluate(toTop);
  await shot(page, `studio-patch-${width}`);
  await row.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(row.getByTestId('rehearsal-status')).toHaveText('Playing');
  await shot(page, `studio-cues-${width}`);
  await tools.getByRole('button', { name: /^Lights and cues/ }).click();
  await expect(row).toBeHidden();
  await tools.getByRole('button', { name: /^Lights and cues/ }).click();
  await expect(row.getByTestId('rehearsal-status')).toHaveText(/^Paused at/);
  expect(sent.filter((path) => path !== 'ops' && path !== 'undo')).toEqual([]);
});

for (const [width, height] of [[1440, 900], [390, 844]] as const) test(`by keyboard at ${width} × ${height}: a light is aimed at an object in one step that Undo takes back, and a fade is set in seconds`, async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width, height });
  const focus = { x: 0, y: 1, z: -1 };
  const { read } = await open(page, context, `aim-${width}`, [...seedExhibition(), ...pieces.slice(0, 1), { type: 'add', object: { ...box('spot', 'Spot', 0), kind: 'fixture', group: 'lights', position: { x: -0.5, y: 2.75, z: 3 }, size: { width: 0.3, height: 0.4, depth: 0.3 },
    params: { type: 'profile', mode: '1ch', channel: 2, universe: 1, address: 2, colour: '#fff1d6', purpose: 'Opening', positionId: 'gallery-bar', offset: 0.5, focus, beamAngle: 26 } } }], { bounds: exhibitionBounds });
  const row = page.getByTestId('lights-row'), aimed = async () => (await read()).objects.find((o) => o.id === 'spot')!.params.focus;
  await openRow(page, 'Lights and cues');
  await select(page, 'Spot');
  const choice = row.getByLabel('Aim at', { exact: true });
  await choice.focus();
  await choice.press('B'); await choice.press('ArrowUp'); await choice.press('ArrowDown');
  await expect(choice).toHaveValue('bench-1');
  expect(await aimed()).toEqual(focus);
  await choice.press('Tab');
  await expect(row.getByRole('button', { name: 'Aim', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect.poll(aimed).toEqual({ x: -2.5, y: 0.25, z: 1 });
  await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
  await expect(row.getByRole('button', { name: 'Aim', exact: true })).toBeFocused();
  await expect(row.getByTestId('light-aim')).toHaveText('The focus is at the centre of Bench 1. The light does not follow if the object moves later.');
  await expect(row.getByLabel('Focus x (m)', { exact: true })).toHaveValue('-2.5');
  await fits(page);
  await choice.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await shot(page, `aim-light-${width}`);
  await page.getByRole('button', { name: 'Undo scene edit' }).click();
  await expect.poll(aimed).toEqual(focus);
  await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);

  await row.getByRole('button', { name: 'Timing and cue details' }).press('Enter');
  await row.getByRole('list', { name: 'Cues', exact: true }).getByRole('button').first().press('Enter');
  const three = row.getByRole('button', { name: '3 seconds', exact: true }), field = row.getByLabel('Fade time (seconds)'), frame = row.getByLabel('Point 1 frame');
  await three.press('Enter');
  await expect(three).toBeFocused();
  await expect(three).toHaveAttribute('aria-pressed', 'true');
  await expect(field).toHaveValue('3');
  const rate = ((await read()).settings[PLAYBACK_SETTINGS_KEY] as Score).frameRate;
  await expect(frame).toHaveValue(String(Math.round(3 * rate.num / rate.den)));
  await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
  await expect(field).toBeFocused();
  await field.fill('2.51');
  await field.press('Tab');
  await expect(row.getByLabel('Trigger')).toBeFocused();
  const kept = Math.round(2.51 * rate.num / rate.den);
  await expect(frame).toHaveValue(String(kept));
  await expect(row.getByTestId('fade-time-kept')).toContainText(`${kept} frames`);
  await fits(page);
  await axe(page, width < 768 ? '[data-testid="guided-sheet"]' : 'aside[aria-label="Precision"]');
  // Longer than this 3 s score: taken, and said beside the buttons.
  await row.getByRole('button', { name: '5 seconds', exact: true }).press('Enter');
  await expect(frame).toHaveValue(String(Math.round(5 * rate.num / rate.den)));
  await expect(row.getByTestId('fade-time-kept')).toContainText('The score is 3 s long');
  await field.fill('-1');
  await field.press('Enter');
  await expect(row.getByTestId('fade-time-refused')).toBeInViewport();
  await fits(page);
  await field.fill('2.51');
  await field.press('Enter');
  await expect(frame).toHaveValue(String(kept));
  await field.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  await shot(page, `fade-time-${width}`);
  await row.getByRole('button', { name: 'Save score' }).click();
  await expect(row.getByTestId('rehearsal-dock-message')).toHaveText('Score saved');
  const { cues } = (await read()).settings[PLAYBACK_SETTINGS_KEY] as Score;
  expect(cues.flatMap((cue) => cue.changes.map((change) => change.points.at(-1)!.at))).toContain(Math.round(kept * rate.den * seconds(1) / rate.num));
});

test('an unsaved cue goes along to Field mode and to Rehearsal in the full workspace, and is saved there; one for a light that is gone does not stop a save', async ({ page, context }) => {
  const { read, write, sent } = await open(page, context, 'kept-cue', seedExhibition(), { bounds: exhibitionBounds }), row = page.getByTestId('lights-row');
  const before = JSON.stringify((await read()).settings['playback-score'] ?? null), bar = seedExhibition().flatMap((op) => op.type === 'add' && op.object.id === 'gallery-bar' ? [op.object] : [])[0];
  await openRow(page, 'Lights and cues');
  await row.getByRole('button', { name: 'Add light fade' }).click();
  await expect(row.getByText('No unsaved changes')).toHaveCount(0);
  await page.locator('body').press('Shift+B');
  await expect(row).toHaveCount(0);
  await page.locator('body').press('Shift+B');
  await openRow(page, 'Lights and cues');
  await expect(row.getByRole('button', { name: 'Save score' })).toHaveAttribute('aria-disabled', 'false');
  // Somebody else changes the light bar for a new one, and a new fade goes on the same stop.
  await write([{ type: 'remove', id: bar.id }, { type: 'add', object: { ...bar, id: 'new-bar', name: 'New bar' } }]);
  await expect(row.getByRole('note')).toContainText('gallery-bar');
  await row.getByRole('button', { name: 'Add light fade' }).click();
  await (await openTools(page)).getByRole('button', { name: /^Rehearsal/ }).click();
  const dock = page.getByTestId('rehearsal-dock');
  await expect(dock.getByText('No unsaved changes')).toHaveCount(0);
  expect(JSON.stringify((await read()).settings['playback-score'] ?? null)).toBe(before);
  expect(sent).toEqual([]);
  await dock.getByRole('button', { name: 'Save score' }).click();
  await expect(dock.getByTestId('rehearsal-dock-message')).toContainText(/saved/i);
  const score = (await read()).settings['playback-score'] as { cues: { id: string }[] };
  expect(new Set(score.cues.map((c) => c.id)).size).toBe(score.cues.length);
  expect(score.cues.length).toBe(((JSON.parse(before) as typeof score | null)?.cues.length ?? 0) + 2);
});

test('daylight for an interior is a preview: it goes from the scene with its row, and nothing is saved', async ({ page, context }) => {
  const { sent } = await open(page, context, 'daylight', pieces, { discipline: 'interior' });
  await openRow(page, 'Lights and cues');
  const panel = page.getByTestId('arch-daylight-panel');
  await panel.getByLabel('Time of day').fill('540');
  await expect(panel).toContainText('09:00');
  await toolsButton(page).click();
  await expect(panel).toBeHidden();
  await openRow(page, 'Lights and cues');
  await expect(panel).toContainText('09:00');
  await shot(page, 'studio-daylight-1440');
  expect(sent).toEqual([]);
});

for (const [width, height] of [[1440, 900], [390, 844]] as const) test(`a stale preview at ${width} × ${height} says what changed, is checked again by itself, and can be rejected`, async ({ page, context }) => {
  await page.setViewportSize({ width, height });
  const { read, write, sent } = await open(page, context, `stale-${width}`, pieces), command = page.getByRole('combobox', { name: 'Command' }), phone = width < 768;
  await page.locator('body').press('c');
  await command.fill('move bench 1 0.5 m stage right');
  await command.press('Enter');
  const said = page.getByTestId('ask-status'), changed = page.getByTestId('what-changed'), bar = page.getByTestId('ask-bar');
  await expect(said).toContainText('Preview. Nothing has changed yet.');
  await expect(changed).toHaveCount(0);
  // An answer that has only the first of two edits is on its way until both are saved.
  let release: (() => void) | null = null, reads = 0;
  const both = new Promise<void>((done) => { release = done; });
  await page.route(`**/ops?since=${(await read()).revision}`, async (route) => {
    reads += 1;
    if (!release) return route.continue();
    const response = await route.fetch();
    await both;
    await route.fulfill({ response }).catch(() => {}); // The page may have stopped waiting for it.
  });
  // Somebody else's edits: the object that goes is still named.
  await write([{ type: 'resize', id: 'bench-2', size: { width: 2.2, height: 0.5, depth: 0.8 } }]);
  await expect.poll(() => reads).toBeGreaterThan(0);
  await write([{ type: 'remove', id: 'plinth' }]);
  await expect(said).toHaveText(`Checked on revision ${(await read()).revision}: it still fits. Nothing is applied until you choose.`);
  // Time for the second edit to reach the page before the old answer does.
  await page.waitForTimeout(500);
  release!();
  release = null;
  await expect(changed.getByRole('listitem')).toHaveCount(2);
  await expect(changed.getByRole('listitem').first()).toContainText('Remove Plinth');
  await expect(changed.getByRole('listitem').last()).toContainText('Resize Bench 2 to 2.2 m × 0.8 m × 0.5 m');
  await expect(changed).not.toContainText('Older edits');
  await fits(page);
  await axe(page, '[data-testid="ask-bar"]');
  await shot(page, `studio-stale-${width}`);
  // It was only checked again, once or for each edit: nothing has asked again or applied by itself.
  expect(sent.filter((path) => path !== 'recheck')).toEqual(['ask']);
  if (!phone) {
    expect(await unobstructedScene(page), 'with what changed').toBeGreaterThanOrEqual(0.6);
    await select(page, 'Bench 2');
    expect(await unobstructedScene(page), 'and the object bar').toBeGreaterThanOrEqual(0.6);
  }
  await write([{ type: 'move', id: 'bench-2', position: { x: 3, y: 0.25, z: 1 } }]);
  await expect(changed.getByRole('listitem')).toHaveCount(3);
  await bar.getByRole('button', { name: 'Reject' }).click();
  await expect(said).toHaveText('Rejected. Nothing was applied.');
  expect(sent.filter((path) => path !== 'recheck')).toEqual(['ask', 'reject']);
  expect((await read()).objects.find((o) => o.id === 'bench-1')!.position.x).toBe(-2.5);
});
