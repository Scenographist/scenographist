import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import type { Scene, SceneObjectInput } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';

// Field's sheets and notes (#156): the scene stays in use above an open sheet,
// a swipe down closes it, and a note is posted without typing it again.
// Synthetic scene only; Chromium's touch, not a device.
test.use({ storageState: { cookies: [], origins: [] } });

const box = (id: string, name: string, x: number): SceneObjectInput => ({
  id, name, parentId: null, kind: 'box', group: 'set', role: 'platform', params: {},
  position: { x, y: 1, z: 0 }, size: { width: 6, height: 2, depth: 8 }, rotation: { x: 0, y: 0, z: 0 },
  status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false,
});
async function gallery(context: BrowserContext) {
  await fixtureOwner(context, 'field-sheets');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Sheet gallery', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Sheet gallery', bounds: { width: 24, depth: 18, height: 12 } } })).json() as Scene;
  const added = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [box('v', 'Vitrine 4', -5), box('s', 'Screen 1', 5)].map(object => ({ type: 'add', object })) } });
  expect(added.status()).toBe(200);
  expect((await api.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Site visit' } })).status()).toBe(201);
  const read = async () => await (await api.get(`/api/scenes/${scene.id}`)).json() as Scene;
  return { scene: await read(), read };
}
const phone = { storageState: { cookies: [], origins: [] }, viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' as const };
const action = (page: Page, name: string) => page.getByRole('navigation', { name: 'Field actions' }).getByRole('button', { name: new RegExp(`^${name}`) });
const field = (page: Page) => page.getByTestId('field-viewport');
/** The middle of the control is what a finger there would touch. */
const reachable = (control: Locator) => control.evaluate(el => { const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !!hit && (hit === el || el.contains(hit)); });
async function swipe(page: Page, on: Locator, by: number) {
  const at = (await on.boundingBox())!, x = at.x + 40, y = at.y + at.height / 2, cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
  for (let i = 1; i <= 5; i++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: y + (by * i) / 5 }] });
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await cdp.detach();
}

test('on a phone the scene and the thumb actions stay in use with a sheet open, and a swipe down closes it', async ({ browser }, info) => {
  test.setTimeout(120_000);
  const context = await browser.newContext(phone);
  try {
    const { scene, read } = await gallery(context), page = await context.newPage();
    const shot = (name: string) => page.screenshot().then(body => info.attach(name, { body, contentType: 'image/png' }));
    await page.goto(`/studio/${scene.id}?field=1`);
    await page.getByRole('group', { name: 'Field view' }).getByRole('button', { name: 'Plan', exact: true }).tap();
    const canvas = field(page).locator('canvas');
    const tap = async (x: number) => { const at = (await canvas.boundingBox())!; await canvas.tap({ position: { x: at.width / 2 + x * at.height / (24 * 1.3), y: at.height / 2 } }); };
    await tap(-5);
    await expect(page.getByTestId('field-selection')).toContainText('Vitrine 4 · selected');

    for (const [name, title] of [['Measure', 'Measure scene distance'], ['Note', 'Note on Vitrine 4'], ['More', 'More tools'], ['Select', 'Choose an object']] as const) {
      // From one sheet straight to the next.
      await action(page, name).tap();
      const sheet = page.getByRole('dialog', { name: title });
      await expect(sheet).toBeVisible();await expect(page.getByRole('dialog')).toHaveCount(1);
      await expect.poll(() => sheet.evaluate(el => el.contains(document.activeElement))).toBe(true);
      const [area, at] = [(await field(page).boundingBox())!, (await sheet.boundingBox())!];
      expect(area.height / 844, `scene above ${title}`).toBeGreaterThanOrEqual(0.3);
      expect(at.y).toBeGreaterThanOrEqual(area.y + area.height - 1);
      for (const control of ['Select', 'Measure', 'Note', 'More']) expect(await reachable(action(page, control)), `${control} with ${title}`).toBe(true);
      expect(await reachable(canvas)).toBe(true);
      expect((await new AxeBuilder({ page }).analyze()).violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.html) }))).toEqual([]);
      await shot(`sheet-${name}`);
    }
    // The control that opened it closes it too.
    await action(page, 'Select').tap();await expect(page.getByRole('dialog')).toHaveCount(0);await expect(action(page, 'Select')).toBeFocused();

    // A size typed and not left belongs to the object it was typed for, when another is tapped.
    await page.getByRole('button', { name: 'Dimensions', exact: true }).tap();
    await page.getByRole('dialog', { name: 'Dimensions of Vitrine 4' }).getByLabel('Width', { exact: true }).fill('4');
    await tap(5);
    await expect(page.getByRole('dialog', { name: 'Dimensions of Screen 1' })).toBeVisible();
    await expect.poll(async () => (await read()).objects.map(o => [o.id, o.size.width])).toEqual([['v', 4], ['s', 6]]);
    await expect(page.getByRole('dialog').getByLabel('Width', { exact: true })).toHaveValue(/^6/);

    // A short drag springs back; a longer one closes, and saves like Close does.
    const top = page.getByTestId('field-sheet-top');
    await swipe(page, top, 30);await expect(page.getByRole('dialog')).toBeVisible();
    expect(await page.getByRole('dialog').evaluate(el => el.style.transform)).toBe('');
    await page.getByRole('dialog').getByLabel('Width', { exact: true }).fill('5');
    await swipe(page, top, 140);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Dimensions', exact: true })).toBeFocused();
    await expect.poll(async () => (await read()).objects.map(o => o.size.width)).toEqual([4, 5]);

    // On its side the sheet is beside the scene.
    await page.setViewportSize({ width: 844, height: 390 });
    await action(page, 'Note').tap();
    const note = page.getByRole('dialog', { name: 'Note on Screen 1' });await expect(note).toBeVisible();
    await expect.poll(async () => { const a = (await field(page).boundingBox())!, b = (await note.boundingBox())!, c = (await action(page, 'More').boundingBox())!; return a.width >= 844 * 0.35 && b.x >= a.x + a.width - 1 && c.x >= b.x + b.width - 1; }).toBe(true);
    await shot('sheet-landscape');

    // A small phone: Save draft and some of the scene, before and with a keyboard.
    for (const height of [568, 308]) {
      await page.setViewportSize({ width: 320, height });
      for (const target of [note.getByLabel('Draft note', { exact: true }), note.getByRole('button', { name: 'Save draft', exact: true })]) await expect(target).toBeInViewport({ ratio: 1 });
      expect((await note.boundingBox())!.y - (await field(page).boundingBox())!.y).toBeGreaterThanOrEqual(height === 568 ? 80 : 16);
      await shot(`sheet-320x${height}`);
    }
  } finally { await context.close(); }
});

test('Post to review carries the note to its review in this browser, and to no one else', async ({ browser }, info) => {
  test.setTimeout(120_000);
  const context = await browser.newContext(phone), other = await browser.newContext(phone);
  try {
    const { scene } = await gallery(context), page = await context.newPage(), text = 'Move 0.30 m west for turning space.';
    await page.goto(`/studio/${scene.id}?field=1`);
    await action(page, 'Select').tap();await page.getByRole('dialog').getByRole('button', { name: 'Vitrine 4', exact: true }).tap();
    await action(page, 'Note').tap();
    await page.getByLabel('Draft note', { exact: true }).fill(text);
    await page.getByRole('dialog').getByRole('button', { name: /^Post to review/ }).tap();
    const share = page.getByRole('dialog', { name: 'Share for review', exact: true });
    await expect(share.getByLabel('Your draft note')).toHaveText(text);
    await share.getByTestId('share-create').tap();
    const link = await share.getByLabel('Created review link').inputValue();
    expect(decodeURIComponent(link)).not.toContain('turning');

    const stranger = await other.newPage();await stranger.goto(link);
    await stranger.getByLabel('Your name').fill('Someone else');
    await stranger.getByRole('button', { name: /^Comments \(/ }).tap();
    await expect(stranger.getByRole('button', { name: 'Pin comment', exact: true })).toBeEnabled();
    await expect(stranger.getByText('turning space')).toHaveCount(0);await expect(stranger.getByLabel('Comment on pinned object')).toHaveCount(0);

    await page.goto(link);
    await expect(page.getByText('Your note on Vitrine 4 is ready to post. Type your name first.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open note' })).toBeDisabled();
    await info.attach('review-ready', { body: await page.screenshot(), contentType: 'image/png' });
    await page.getByLabel('Your name').fill('Field person');
    await page.getByRole('button', { name: 'Open note' }).tap();
    await expect(page.getByLabel('Comment on pinned object')).toHaveValue(text);
    await info.attach('review-note', { body: await page.screenshot(), contentType: 'image/png' });
    expect((await (await context.request.get(`/api/scenes/${scene.id}/review`)).json()).threads).toEqual([]);
    await page.getByRole('button', { name: 'Post', exact: true }).tap();
    await expect(page.getByRole('dialog').locator('article')).toContainText(text);
    expect((await (await context.request.get(`/api/scenes/${scene.id}/review`)).json()).threads).toEqual([expect.objectContaining({ objectId: 'v', body: text })]);

    // Posted: it is no longer a draft, and the link does not offer it again.
    await page.reload();await expect(page.getByLabel('Your name')).toBeVisible();await expect(page.getByText('is ready to post')).toHaveCount(0);
    await page.goto(`/studio/${scene.id}?field=1`);
    await expect(page.getByTestId('field-selection')).toContainText('Vitrine 4');await expect(page.getByTestId('field-selection')).not.toContainText('draft note');
  } finally { await context.close();await other.close(); }
});
