import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput } from '../../shared/scene';

// What a person keeps between Guided, Advanced, Field and a lost 3D view:
// #137 (the recovery button and the list), #156 (Plan zoom, drafts, landscape,
// the note above a keyboard) and #5 (the note on return). Synthetic scene only.
test.use({ storageState: { cookies: [], origins: [] } });

const box = (id: string, name: string, x: number, z: number, width: number): SceneObjectInput => ({
  id, parentId: null, name, group: 'set', role: 'platform', kind: 'box', params: {},
  position: { x, y: 0.25, z }, size: { width, depth: 0.6, height: 0.5 }, rotation: { x: 0, y: 0, z: 0 },
  status: 'draft', asset: null, material: null, notes: null, visible: true, locked: false,
});
async function harbour(context: BrowserContext, group: string) {
  await fixtureOwner(context, group);
  const project = await (await context.request.post('/api/projects', { data: { title: 'Harbour light exhibition', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Harbour light exhibition', discipline: 'stage', bounds: { width: 20, depth: 12, height: 6 } } })).json() as Scene;
  const names = ['Bench 1', 'Bench 2', 'Bench 3', 'Vitrine 4', 'Plinth 1', 'Opening A', 'Opening B', 'Screen 1', 'Projector 1'];
  const added = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision,
    ops: names.map((name, i) => ({ type: 'add', object: box(name.toLowerCase().replace(' ', '-'), name, -8 + i * 2, i % 2 ? 2 : -2, 1.8) })) } });
  expect(added.status()).toBe(200);
  return await added.json() as Scene;
}
const size = async (context: BrowserContext, id: string, object: string) =>
  ((await (await context.request.get(`/api/scenes/${id}`)).json()) as Scene).objects.find(o => o.id === object)!.size;
async function loseContext(page: Page) {
  expect(await page.locator('[aria-label="Scene viewport"] canvas').first().evaluate((canvas: HTMLCanvasElement) => {
    const extension = (canvas.getContext('webgl2') ?? canvas.getContext('webgl'))?.getExtension('WEBGL_lose_context');
    extension?.loseContext();
    return !!extension;
  })).toBe(true);
  await expect(page.getByTestId('viewport-context-lost')).toBeVisible();
}
const settled = (target: Locator) => target.evaluate(async el => { await Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished.catch(() => undefined))); });
/** Every corner and the centre of the control answer a pointer there. */
const uncovered = (control: Locator) => control.evaluate(el => {
  const r = el.getBoundingClientRect();
  return [[2, 2], [r.width - 2, 2], [2, r.height - 2], [r.width - 2, r.height - 2], [r.width / 2, r.height / 2]].every(([x, y]) => {
    const hit = document.elementFromPoint(r.x + x, r.y + y);
    return !!hit && (hit === el || el.contains(hit));
  });
});
const readout = (page: Page) => page.getByTestId('plan-zoom-readout');
const plan = (page: Page) => page.getByRole('button', { name: 'Plan', exact: true });
const threeD = (page: Page) => page.getByRole('button', { name: '3D', exact: true });
const workspace = (page: Page, name: 'Guided' | 'Advanced') => page.getByRole('group', { name: 'Studio workspace' }).getByRole('button', { name, exact: true });
const row = (page: Page, name: string) => page.getByRole('listbox', { name: 'Scene objects' }).getByRole('option', { name, exact: true });

for (const [width, height] of [[1440, 900], [1024, 768]] as const) test(`3D lost at ${width}×${height}: Restart takes a click with the object list open and with the size panel open`, async ({ page, context }, info) => {
  await page.setViewportSize({ width, height });
  const scene = await harbour(context, `kept-lost-${width}`);
  await page.goto(`/studio/${scene.id}`);
  const restart = page.getByTestId('button-restart-viewport'), notice = page.getByTestId('viewport-context-lost');
  for (const open of ['list', 'panel'] as const) {
    if (open === 'panel') { await row(page, 'Bench 2').click(); await expect(page.getByRole('complementary', { name: 'Bench 2 size and position' })).toBeVisible(); }
    else await expect(page.getByTestId('guided-object-list')).toBeVisible();
    await loseContext(page);
    await info.attach(`lost-${open}-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
    expect(await uncovered(restart)).toBe(true);
    // Not one line of the notice is under the list, the panel or the scene controls.
    for (const text of await notice.locator('p').all()) if (await text.isVisible() && await text.evaluate(el => el.getBoundingClientRect().bottom < el.closest('[data-testid="viewport-context-lost"]')!.getBoundingClientRect().bottom))
      expect(await uncovered(text), (await text.textContent())!).toBe(true);
    await restart.click();
    await expect(notice).toHaveCount(0);
    const restored = page.getByTestId('viewport-restored');
    await expect(restored).toBeVisible();expect(await uncovered(restored.getByRole('button', { name: 'Dismiss' }))).toBe(true);
    await restored.getByRole('button', { name: 'Dismiss' }).click();
  }
});

test('3D lost on a 390 × 844 phone: a compact notice, the list in the freed room, and a 44 px Restart also with the size sheet open', async ({ browser }, info) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    const scene = await harbour(context, 'kept-lost-phone');
    await page.goto(`/studio/${scene.id}`);
    const list = page.getByTestId('guided-object-list'), before = (await list.boundingBox())!.height;
    await loseContext(page);
    const restart = page.getByTestId('button-restart-viewport');
    await expect.poll(async () => (await list.boundingBox())!.height).toBeGreaterThan(before * 2);
    await info.attach('lost-phone', { body: await page.screenshot(), contentType: 'image/png' });
    const area = (await list.boundingBox())!;
    let rows = 0;
    for (const option of await list.getByRole('option').all()) { const b = (await option.boundingBox())!; if (b.y >= area.y && b.y + b.height <= area.y + area.height) rows++; }
    expect(rows, 'rows fully in view').toBeGreaterThanOrEqual(6);
    expect((await restart.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await uncovered(restart)).toBe(true);
    expect(await uncovered(page.getByText('3D paused', { exact: false }).first())).toBe(true);
    // The size sheet opens over the notice and leaves Restart in reach.
    await row(page, 'Bench 2').tap();
    const sheet = page.getByRole('complementary', { name: 'Bench 2 size and position' });
    await expect(sheet).toBeVisible();
    await sheet.getByLabel('Length', { exact: true }).fill('2.4');await page.keyboard.press('Enter');
    await expect.poll(async () => (await size(context, scene.id, 'bench-2')).width).toBe(2.4);
    await info.attach('lost-phone-sheet', { body: await page.screenshot(), contentType: 'image/png' });
    expect(await uncovered(restart)).toBe(true);
    await restart.tap();
    await expect(page.getByTestId('viewport-context-lost')).toHaveCount(0);
    await sheet.getByRole('button', { name: 'Close' }).tap();
    // The scene has its room back.
    await expect.poll(async () => (await list.boundingBox())!.height).toBeLessThanOrEqual(before + 1);
    const restored = page.getByTestId('viewport-restored');
    expect(await uncovered(restored.getByRole('button', { name: 'Dismiss' }))).toBe(true);
    expect((await restored.getByRole('button', { name: 'Dismiss' }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  } finally { await context.close(); }
});

test('3D lost at 320 × 568: Restart stays in reach with the size sheet open, and no label is left over the paused view', async ({ browser }, info) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    const scene = await harbour(context, 'kept-lost-320');
    await page.goto(`/studio/${scene.id}`);
    await plan(page).tap();
    await row(page, 'Bench 2').tap();
    const sheet = page.getByRole('complementary', { name: 'Bench 2 size and position' }), restart = page.getByTestId('button-restart-viewport');
    await expect(sheet).toBeVisible();
    await loseContext(page);await settled(sheet);
    await info.attach('lost-320-sheet', { body: await page.screenshot(), contentType: 'image/png' });
    expect((await restart.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect(await uncovered(restart)).toBe(true);
    await sheet.getByLabel('Length', { exact: true }).fill('2.4');await page.keyboard.press('Enter');
    await expect.poll(async () => (await size(context, scene.id, 'bench-2')).width).toBe(2.4);
    await expect(page.getByRole('group', { name: 'Scale bar' })).toHaveCount(0);
    for (const label of await page.getByRole('group', { name: /^Selection (width|depth|height)$/, includeHidden: true }).all()) await expect(label).toBeHidden();
    await restart.tap();
    await expect(page.getByTestId('viewport-context-lost')).toHaveCount(0);
    await expect(page.getByRole('group', { name: 'Scale bar' })).toBeVisible();
  } finally { await context.close(); }
});

for (const touch of [false, true]) test(`a long name in the selection bar leaves the Plan zoom free at 1024 × 768 (${touch ? 'touch' : 'mouse'})`, async ({ browser }, info) => {
  const context = await browser.newContext({ viewport: { width: 1024, height: 768 }, hasTouch: touch, isMobile: touch, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    const scene = await harbour(context, `kept-long-name-${touch}`);
    const name = 'Harbour entrance bench, north side, by the ticket desk window';
    expect(name).toHaveLength(61);
    expect((await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'rename', id: 'bench-2', name }] } })).status()).toBe(200);
    await page.goto(`/studio/${scene.id}`);await plan(page).click();
    await row(page, name).click();
    const panel = page.getByRole('complementary', { name: `${name} size and position` }), bar = page.getByTestId('guided-selection-bar');
    for (const open of [true, false]) {
      if (!open) { await panel.getByRole('button', { name: 'Close' }).click();await expect(bar.getByRole('button', { name: 'Adjust' })).toBeVisible(); }
      else await expect(panel).toBeVisible();
      await expect(bar).toContainText(name);
      await info.attach(`long-name-${touch}-${open}`, { body: await page.screenshot(), contentType: 'image/png' });
      for (const button of ['Zoom out', 'Zoom in', 'Fit']) expect(await uncovered(page.getByRole('button', { name: button, exact: true })), button).toBe(true);
      const scale = (await page.getByRole('group', { name: 'Scale bar' }).boundingBox())!;
      expect(scale.y + scale.height, 'the bar stays under the scale').toBeLessThanOrEqual((await bar.boundingBox())!.y);
    }
  } finally { await context.close(); }
});

test('Plan zoom: buttons, readout, keys and Fit, kept through 3D, Field, Back and Advanced', async ({ page, context }, info) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const scene = await harbour(context, 'kept-zoom');
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByTestId('plan-zoom')).toHaveCount(0);
  await plan(page).click();
  await expect(readout(page)).toHaveText('100%');
  const bar = page.getByRole('group', { name: 'Scale bar' });
  await expect(bar).toBeVisible();const wide = await bar.textContent();
  await page.getByRole('button', { name: 'Zoom in' }).click();await expect(readout(page)).toHaveText('125%');
  await page.locator('body').press('+');await page.locator('body').press('+');await expect(readout(page)).toHaveText('200%');
  await page.locator('body').press('+');await expect(readout(page)).toHaveText('300%');
  // The readout is the real view: the scale bar follows it.
  await expect(bar).not.toHaveText(wide!);
  await page.locator('body').press('_');await expect(readout(page)).toHaveText('200%');
  // The wheel reaches values between the steps.
  const canvas = page.locator('[data-testid="guided-scene"] canvas'), area = (await canvas.boundingBox())!;
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);await page.mouse.wheel(0, -200);
  await expect(readout(page)).not.toHaveText('200%');const zoom = (await readout(page).textContent())!;
  await info.attach('plan-zoom-1440', { body: await page.screenshot(), contentType: 'image/png' });

  await threeD(page).click();await expect(page.getByTestId('plan-zoom')).toHaveCount(0);
  await plan(page).click();await expect(readout(page)).toHaveText(zoom);
  await page.locator('body').press('Shift+B');await expect(page.getByTestId('studio-field-mode')).toBeVisible();
  await expect(readout(page)).toHaveText(zoom);
  await page.locator('body').press('v');await page.locator('body').press('v');await expect(readout(page)).toHaveText(zoom);
  await page.getByRole('button', { name: 'Back to Studio', exact: true }).click();
  await expect(page.getByTestId('field-return-notice')).toContainText(`Back from Field · Plan, zoom ${zoom}`);
  await expect(readout(page)).toHaveText(zoom);
  await workspace(page, 'Advanced').click();
  // Advanced's own Plan opens there too, and says so.
  await expect(page.getByText(`5 m majors · ${zoom}`)).toBeVisible();
  await workspace(page, 'Guided').click();await expect(readout(page)).toHaveText(zoom);
  // Fit shows the whole 20 m × 12 m scene: the bounds touch no edge.
  await page.getByRole('button', { name: 'Fit', exact: true }).click();await expect(readout(page)).not.toHaveText(zoom);
  const fitted = Number((await readout(page).textContent())!.replace('%', '')) / 100, half = 20 * 0.65 / fitted;
  expect(half).toBeGreaterThanOrEqual(6);expect(half * area.width / area.height).toBeGreaterThanOrEqual(10);
  expect(Math.min(half / 6, half * area.width / area.height / 10)).toBeLessThan(1.15);
  await page.locator('body').press('+');await page.locator('body').press('0');
  await expect(readout(page)).toHaveText(`${Math.round(fitted * 100)}%`);
});

test('the phone keeps its scene targets in Plan with the zoom controls drawn, and Field shows no technical lines', async ({ browser }, info) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    const scene = await harbour(context, 'kept-field-readouts');
    await page.goto(`/studio/${scene.id}`);
    const clear = (container: string) => page.evaluate((id) => {
      const canvas = document.querySelector(`[data-testid="${id}"] canvas`)!, area = canvas.getBoundingClientRect();
      let hits = 0, total = 0;
      for (let y = 2.5; y < innerHeight; y += 5) for (let x = 2.5; x < innerWidth; x += 5) {
        total++;
        if (x < area.left || x > area.right || y < area.top || y > area.bottom) continue;
        const over = [...document.querySelectorAll('body *')].some(el => el !== canvas && !el.contains(canvas) && (['BUTTON', 'SPAN', 'P'].includes(el.tagName)) && el.textContent!.trim()
          && (() => { const r = el.getBoundingClientRect(); return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom; })());
        if (!over) hits++;
      }
      return hits / total;
    }, container);
    await plan(page).tap();await expect(page.getByRole('group', { name: 'Scale bar' })).toBeVisible();
    await info.attach('guided-plan-390', { body: await page.screenshot(), contentType: 'image/png' });
    expect(await clear('guided-scene'), 'Guided, Plan, controls subtracted').toBeGreaterThanOrEqual(0.55);
    for (const name of ['Zoom out', 'Zoom in', 'Fit']) { const b = (await page.getByRole('button', { name, exact: true }).boundingBox())!; expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(44); }
    await page.goto(`/studio/${scene.id}?field=1`);await expect(page.getByTestId('studio-field-mode')).toBeVisible();
    await page.getByRole('navigation', { name: 'Field actions' }).getByRole('button', { name: /^Select/ }).tap();
    await page.getByRole('dialog').getByRole('button', { name: 'Bench 2', exact: true }).tap();
    const viewport = page.getByLabel('Scene viewport');
    for (const view of [threeD(page), plan(page)]) {
      await view.tap();
      await expect(viewport).toHaveAttribute('data-render-stats', /fps/);
      await expect(viewport.getByText(/fps|tris|grid|Selection ·/)).toHaveCount(0);
    }
    await expect(viewport.getByRole('group', { name: 'Scale bar' })).toBeVisible();
    const canvas = (await page.getByTestId('field-viewport').locator('canvas').boundingBox())!;
    expect(canvas.height / 844).toBeGreaterThanOrEqual(0.6);
    expect(await clear('field-viewport'), 'Field, Plan, controls subtracted').toBeGreaterThanOrEqual(0.55);
    await info.attach('field-plan-390', { body: await page.screenshot(), contentType: 'image/png' });
    // A pinch and the buttons read the same zoom.
    await page.getByRole('button', { name: 'Zoom in', exact: true }).tap();await expect(readout(page)).toHaveText('125%');
  } finally { await context.close(); }
});

test('Field at 844 × 390 closes the rail and reads the selection in full; leaving Field brings the rail back', async ({ browser }, info) => {
  const context = await browser.newContext({ viewport: { width: 844, height: 390 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    const scene = await harbour(context, 'kept-landscape');
    await page.goto(`/studio/${scene.id}`);
    const rail = page.getByRole('link', { name: /^Studio/ });
    await expect(rail).toBeInViewport();await expect(page.getByRole('region', { name: 'Guided Studio' })).toBeVisible();
    await page.locator('body').press('Shift+B');
    await page.getByRole('navigation', { name: 'Field actions' }).getByRole('button', { name: /^Select/ }).tap();
    await page.getByRole('dialog').getByRole('button', { name: 'Projector 1', exact: true }).tap();
    await expect(rail).not.toBeInViewport();
    const canvas = page.getByTestId('field-viewport').locator('canvas');
    await expect.poll(async () => (await canvas.boundingBox())!.width).toBeGreaterThanOrEqual(620);
    expect((await canvas.boundingBox())!.height / 390).toBeGreaterThanOrEqual(0.6);
    const strip = page.getByTestId('field-selection');
    await expect(strip).toContainText('Projector 1 · selected');await expect(strip).toContainText('1.8 m × 0.6 m × 0.5 m');
    expect(await strip.locator('span').evaluateAll(all => all.every(el => el.scrollWidth <= el.clientWidth + 1 || getComputedStyle(el).display === 'inline'))).toBe(true);
    for (const name of ['Select', 'Measure', 'Note', 'More']) expect(await uncovered(page.getByRole('navigation', { name: 'Field actions' }).getByRole('button', { name: new RegExp(`^${name}`) }))).toBe(true);
    expect(await uncovered(strip.getByRole('button', { name: 'Dimensions' }))).toBe(true);
    await info.attach('field-844x390', { body: await page.screenshot(), contentType: 'image/png' });
    // Larger text grows the strip; the column scrolls and nothing covers Dimensions.
    for (const text of ['150%', '175%', '200%']) {
      await page.evaluate(value => { document.documentElement.style.fontSize = value; }, text);
      const dimensions = strip.getByRole('button', { name: 'Dimensions' });
      await dimensions.scrollIntoViewIfNeeded();
      expect(await uncovered(dimensions), text).toBe(true);
    }
    await info.attach('field-844x390-200', { body: await page.screenshot(), contentType: 'image/png' });
    await strip.getByRole('button', { name: 'Dimensions' }).tap();
    const sizes = page.getByRole('dialog', { name: 'Dimensions of Projector 1' });
    await expect(sizes).toBeVisible();
    await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
    // A size the scene refuses says why on the sheet, where it was typed.
    await sizes.getByLabel('Width', { exact: true }).fill('99999');await page.keyboard.press('Enter');
    await expect(sizes.getByRole('alert')).toContainText('Change not saved');
    await expect(sizes.getByLabel('Width', { exact: true })).toHaveValue('1.8');
    // The browser's Back closes the sheet and saves the size being typed, as Close does.
    await sizes.getByLabel('Width', { exact: true }).fill('2.1');
    await page.goBack();await expect(sizes).toHaveCount(0);
    await expect.poll(async () => (await size(context, scene.id, 'projector-1')).width).toBe(2.1);
    // Leaving Field brings the rail back.
    await page.getByRole('button', { name: 'Back to Studio', exact: true }).tap();
    await expect(rail).toBeInViewport();
  } finally { await context.close(); }
});

test('at 320 × 568 with the keyboard open, the note, Save draft and a strip of the scene stay in view', async ({ browser }, info) => {
  const context = await browser.newContext({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    const scene = await harbour(context, 'kept-keyboard');
    await page.goto(`/studio/${scene.id}?field=1`);await expect(page.getByTestId('studio-field-mode')).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Field actions' });
    await nav.getByRole('button', { name: /^Select/ }).tap();
    await page.getByRole('dialog').getByRole('button', { name: 'Vitrine 4', exact: true }).tap();
    await nav.getByRole('button', { name: /^Note/ }).tap();
    const sheet = page.getByRole('dialog', { name: 'Note on Vitrine 4' }), save = sheet.getByRole('button', { name: 'Save draft', exact: true });
    await expect(save).toHaveCount(1);
    // The keyboard takes 260 px; Chromium has none here, so the window shrinks.
    await page.setViewportSize({ width: 320, height: 308 });await settled(sheet);
    const note = sheet.getByLabel('Draft note', { exact: true });
    await expect(note).toBeFocused();await note.fill('Move west for turning space.');
    for (const target of [note, save, sheet.getByText('Draft · not posted', { exact: false })]) await expect(target).toBeInViewport({ ratio: 1 });
    expect(await uncovered(save)).toBe(true);expect((await save.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const top = (await sheet.boundingBox())!.y, scene_ = (await page.getByTestId('field-viewport').boundingBox())!;
    expect(top - scene_.y, 'scene above the sheet').toBeGreaterThanOrEqual(16);
    await info.attach('note-keyboard-320', { body: await page.screenshot(), contentType: 'image/png' });
    await save.tap();await expect(sheet).toHaveCount(0);
    await page.setViewportSize({ width: 320, height: 568 });
    await expect(nav.getByRole('button', { name: /^Note/ })).toBeFocused();
    await expect(page.getByTestId('field-selection')).toContainText('draft note');
  } finally { await context.close(); }
});

for (const phone of [false, true]) test(`a Field draft and measurement are read in Guided and Advanced and opened from there (${phone ? 'phone' : 'desktop'})`, async ({ browser }, info) => {
  test.setTimeout(120_000);
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' } : { viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    const scene = await harbour(context, `kept-drafts-${phone}`);
    const posts: string[] = [];page.on('request', r => { if (r.method() !== 'GET' && r.postData()?.includes('turning space')) posts.push(r.url()); });
    await page.goto(`/studio/${scene.id}?field=1`);await expect(page.getByTestId('studio-field-mode')).toBeVisible();
    await page.locator('body').press('q');await page.getByRole('dialog').getByRole('button', { name: 'Vitrine 4', exact: true }).click();
    await page.locator('body').press('m');
    const measure = page.getByRole('dialog', { name: 'Measure scene distance' });
    for (const [label, value] of [['Point A x', '0'], ['Point A y', '0'], ['Point A z', '0'], ['Point B x', '3'], ['Point B y', '4'], ['Point B z', '0']]) await measure.getByLabel(label, { exact: true }).fill(value);
    await measure.getByLabel('Point B z', { exact: true }).press('Tab');
    await measure.getByRole('button', { name: 'Measure coordinates' }).click();await expect(measure).toHaveCount(0);
    await page.locator('body').press('n');await page.getByLabel('Draft note', { exact: true }).fill('Move 0.30 m west for turning space.');
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', { name: 'Back to Studio', exact: true }).click();
    await page.getByTestId('field-return-notice').getByRole('button', { name: 'Dismiss' }).click();
    // Guided: the list marks the object, its size panel has the text.
    if (!phone) await page.getByRole('complementary', { name: 'Vitrine 4 size and position' }).getByRole('button', { name: 'Close' }).click();
    await expect(row(page, 'Vitrine 4')).toContainText('note');
    await expect(row(page, 'Bench 1')).not.toContainText('note');
    await row(page, 'Vitrine 4').click();
    const panel = page.getByRole('complementary', { name: 'Vitrine 4 size and position' });
    for (const text of ['Measured in Field · 5.00 m', 'Move 0.30 m west for turning space.', 'Draft · not posted · kept in this browser']) await expect(panel.getByTestId('field-drafts')).toContainText(text);
    await info.attach(`drafts-guided-${phone}`, { body: await page.screenshot(), contentType: 'image/png' });
    await panel.getByRole('button', { name: 'Open in Field, draft note on Vitrine 4' }).click();
    await expect(page.getByLabel('Draft note', { exact: true })).toHaveValue('Move 0.30 m west for turning space.');
    await expect(page.getByLabel('Draft note', { exact: true })).toBeFocused();
    await page.getByLabel('Draft note', { exact: true }).fill('Move 0.40 m west for turning space.');
    await page.getByRole('button', { name: 'Save draft', exact: true }).click();await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', { name: 'Back to Studio', exact: true }).click();
    // Scene tools lists every draft, whatever is selected.
    await page.locator('body').press('Shift+K');
    await expect(page.getByRole('region', { name: 'Scene tools' }).getByTestId('field-drafts')).toContainText('Move 0.40 m west');
    await page.keyboard.press('Escape');
    // Advanced: beside the inspector.
    await page.locator('body').press('i');
    const drafts = page.getByTestId('field-drafts');
    await expect(drafts).toContainText('Move 0.40 m west for turning space.');await expect(drafts).toContainText('Measured in Field · 5.00 m');
    await expect(drafts).toBeInViewport({ ratio: 1 });
    await info.attach(`drafts-advanced-${phone}`, { body: await page.screenshot(), contentType: 'image/png' });
    const { default: AxeBuilder } = await import('@axe-core/playwright');
    expect((await new AxeBuilder({ page }).include('[data-testid="field-drafts"]').analyze()).violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.html) }))).toEqual([]);
    await drafts.getByRole('button', { name: 'Open in Field, the measurement' }).click();
    await expect(page.getByTestId('field-measure-result')).toContainText('5.00 m');
    // Moving something after the measurement makes it untrue: it goes, the draft stays.
    await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.locator('body').press('Shift+I');await page.getByRole('dialog').getByLabel('Width', { exact: true }).fill('2');await page.keyboard.press('Tab');
    await expect.poll(async () => (await size(context, scene.id, 'vitrine-4')).width).toBe(2);
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByRole('button', { name: 'Back to Studio', exact: true }).click();
    await expect(drafts).toContainText('Move 0.40 m west');await expect(drafts).not.toContainText('Measured in Field');
    expect(posts).toEqual([]);
  } finally { await context.close(); }
});

for (const phone of [false, true]) test(`back from Advanced, Guided says what was kept and what changed (${phone ? 'phone' : 'desktop'})`, async ({ browser }, info) => {
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' } : { viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    const scene = await harbour(context, `kept-return-${phone}`);
    await page.goto(`/studio/${scene.id}`);
    await row(page, 'Bench 2').click();
    const panel = page.getByRole('complementary', { name: 'Bench 2 size and position' });await expect(panel).toBeVisible();
    await workspace(page, 'Advanced').click();
    await page.locator('body').press('w');
    if (phone) await page.getByRole('button', { name: 'Inspector', exact: true }).click();
    const width = page.getByLabel('size width', { exact: true });await width.fill('2.4');await width.press('Tab');
    await expect.poll(async () => (await size(context, scene.id, 'bench-2')).width).toBe(2.4);
    await workspace(page, 'Guided').click();
    const notice = page.getByTestId('guided-return-notice');
    await expect(notice).toHaveAttribute('role', 'status');
    await expect(notice).toContainText('Back in Guided · Bench 2 still selected');
    await expect(notice).toContainText('Camera, Move tool and undo kept');
    await expect(notice).toContainText('Changed while in Advanced: Length 1.80 m → 2.40 m · Undo reverts your last edit');
    await expect(workspace(page, 'Guided')).toBeFocused();
    await info.attach(`back-in-guided-${phone}`, { body: await page.screenshot(), contentType: 'image/png' });
    // On the phone the scene stays in view: Adjust opens the sheet. The desktop panel is beside it.
    await expect(panel).toHaveCount(phone ? 0 : 1);
    expect(await uncovered(notice.getByRole('button', { name: 'Dismiss' }))).toBe(true);
    // It leaves the Plan zoom free, however long it stays.
    if (phone) {
      await plan(page).tap();await expect(notice).toBeVisible();
      for (const name of ['Zoom out', 'Zoom in', 'Fit']) expect(await uncovered(page.getByRole('button', { name, exact: true })), name).toBe(true);
    }
    if (!phone) await panel.getByRole('button', { name: 'Close' }).click();
    // An edit made in Advanced is marked in the list, with the whole name on the row.
    await expect(row(page, 'Bench 2')).toContainText('edited');
    expect(await row(page, 'Bench 2').locator('span').filter({ hasText: /^Bench 2$/ }).evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    if (phone) {
      await page.getByRole('button', { name: 'Adjust', exact: true }).tap();await expect(panel).toBeVisible();
      await panel.getByRole('button', { name: 'Close' }).tap();
    }
    // Undo reverts it, and the note, no longer true, goes.
    await page.getByRole('button', { name: 'Undo scene edit' }).click();
    await expect.poll(async () => (await size(context, scene.id, 'bench-2')).width).toBe(1.8);
    await expect(notice).toHaveCount(0);
    // Nothing changed this time; Dismiss returns focus.
    await workspace(page, 'Advanced').click();await workspace(page, 'Guided').click();
    await expect(notice).toContainText('Back in Guided');await expect(notice).not.toContainText('Changed while');
    await notice.getByRole('button', { name: 'Dismiss' }).click();
    await expect(notice).toHaveCount(0);await expect(workspace(page, 'Guided')).toBeFocused();
  } finally { await context.close(); }
});

/** Guided in Plan with Bench 2 selected, just back from Advanced, so the note is up. */
async function backInGuided(page: Page, scene: Scene) {
  await page.goto(`/studio/${scene.id}`);
  await plan(page).click();await row(page, 'Bench 2').click();
  await workspace(page, 'Advanced').click();await workspace(page, 'Guided').click();
  await expect(page.getByTestId('plan-zoom')).toBeVisible();
  const note = page.getByTestId('guided-return-notice');
  await expect(note).toContainText('Back in Guided · Bench 2 still selected');
  return note;
}
const press = (target: Locator, touch: boolean) => touch ? target.tap() : target.click();

for (const [width, height] of [[390, 844], [320, 568]] as const) for (const touch of [true, false]) test(`3D lost at ${width} × ${height} with the return note up: Restart is free, and the note comes back after it (${touch ? 'touch' : 'mouse'})`, async ({ browser }, info) => {
  const context = await browser.newContext({ viewport: { width, height }, isMobile: touch, hasTouch: touch, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    const note = await backInGuided(page, await harbour(context, `kept-both-${width}-${touch}`));
    await loseContext(page);
    const restart = page.getByTestId('button-restart-viewport');
    await expect(note).toHaveCount(0);
    await info.attach(`lost-with-note-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
    expect(await uncovered(page.getByText('3D paused', { exact: false }).first())).toBe(true);
    expect(await uncovered(restart)).toBe(true);
    await press(restart, touch);
    await expect(page.getByTestId('viewport-context-lost')).toHaveCount(0);
    // One note at a time: first that 3D is back, then what Guided kept.
    const restored = page.getByTestId('viewport-restored').getByRole('button', { name: 'Dismiss' });
    await expect(restored).toBeVisible();expect(await uncovered(restored)).toBe(true);
    await press(restored, touch);
    await expect(note).toContainText('Back in Guided · Bench 2 still selected');
    await press(note.getByRole('button', { name: 'Dismiss' }), touch);await expect(note).toHaveCount(0);
  } finally { await context.close(); }
});

for (const [width, height, touch] of [[768, 1024, true], [1024, 768, false]] as const) test(`the return note stays readable and covers no control with enlarged text at ${width} × ${height}`, async ({ browser }, info) => {
  const context = await browser.newContext({ viewport: { width, height }, isMobile: touch, hasTouch: touch, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    const note = await backInGuided(page, await harbour(context, `kept-large-text-${width}`));
    for (const text of ['100%', '150%', '200%']) {
      await page.evaluate(value => { document.documentElement.style.fontSize = value; }, text);
      await info.attach(`return-note-${width}-${text}`, { body: await page.screenshot(), contentType: 'image/png' });
      expect((await note.locator('p').first().boundingBox())!.width, text).toBeGreaterThanOrEqual(200);
      const free = [note.getByRole('button', { name: 'Dismiss' }), workspace(page, 'Guided'), workspace(page, 'Advanced'), ...['Zoom out', 'Zoom in', 'Fit'].map(name => page.getByRole('button', { name, exact: true }))];
      if (!touch) free.push(page.getByRole('complementary', { name: 'Bench 2 size and position' }).getByRole('button', { name: 'Close' }));
      for (const control of free) expect(await uncovered(control), `${text} ${control}`).toBe(true);
    }
  } finally { await context.close(); }
});

for (const [width, height, touch] of [[844, 390, true], [844, 390, false], [667, 375, true]] as const) {
  const how = `a phone held sideways, ${width} × ${height} (${touch ? 'touch' : 'mouse'})`;
  const options = { viewport: { width, height }, isMobile: touch, hasTouch: touch, reducedMotion: 'reduce' } as const;
  test(`${how}: the return note leaves the zoom and the workspace switch free`, async ({ browser }, info) => {
    const context = await browser.newContext(options);
    try {
      const page = await context.newPage();
      const note = await backInGuided(page, await harbour(context, `kept-sideways-${width}-${touch}`));
      await info.attach(`return-note-${width}x${height}`, { body: await page.screenshot(), contentType: 'image/png' });
      const over = (await note.boundingBox())!, zoom = (await page.getByTestId('plan-zoom').boundingBox())!;
      expect(over.y + over.height, 'the note ends above the zoom').toBeLessThanOrEqual(zoom.y);
      for (const name of ['Guided', 'Advanced'] as const) expect(await uncovered(workspace(page, name)), name).toBe(true);
    } finally { await context.close(); }
  });
  test(`${how}: with 3D lost the size sheet still edits, and Restart is free with it open or closed`, async ({ browser }, info) => {
    const context = await browser.newContext(options);
    try {
      const page = await context.newPage();
      const scene = await harbour(context, `kept-sideways-lost-${width}-${touch}`);
      await page.goto(`/studio/${scene.id}`);
      await press(row(page, 'Bench 2'), touch);
      const sheet = page.getByRole('complementary', { name: 'Bench 2 size and position' }), length = sheet.getByLabel('Length', { exact: true });
      const restart = page.getByTestId('button-restart-viewport');
      await expect(sheet).toBeVisible();await loseContext(page);await settled(sheet);
      await expect(page.getByTestId('viewport-context-lost')).toContainText('the size panel still edits');
      await length.scrollIntoViewIfNeeded();
      await info.attach(`lost-sheet-${width}x${height}`, { body: await page.screenshot(), contentType: 'image/png' });
      await expect(length).toBeInViewport({ ratio: 1 });expect(await uncovered(length)).toBe(true);
      await length.fill('2.4');await page.keyboard.press('Enter');
      await expect.poll(async () => (await size(context, scene.id, 'bench-2')).width).toBe(2.4);
      expect(await uncovered(restart), 'sheet open').toBe(true);
      await press(sheet.getByRole('button', { name: 'Close' }), touch);await expect(sheet).toHaveCount(0);
      // The list takes the freed room, but not Restart's.
      await expect.poll(() => uncovered(restart), 'sheet closed').toBe(true);
      await info.attach(`lost-list-${width}x${height}`, { body: await page.screenshot(), contentType: 'image/png' });
      await press(restart, touch);
      await expect(page.getByTestId('viewport-context-lost')).toHaveCount(0);
    } finally { await context.close(); }
  });
}
