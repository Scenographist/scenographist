import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput } from '../../shared/scene';
import { PLAYBACK_SETTINGS_KEY, emptyScore } from '../../shared/playback/score';
import { TICKS_PER_SECOND } from '../../shared/playback/ticks';

// #137 Session 1 design pass: one object list kept in step with the plan, the
// inspector and the cue captions, operable while the 3D view is paused, and a
// recovery that keeps the revision, the edit, the camera and focus. Guided is
// the default for a browser with no stored workspace choice.
test.use({ storageState: { cookies: [], origins: [] } });

const box = (id: string, name: string, x: number, z: number, width: number, depth: number, height: number): SceneObjectInput => ({
  id, parentId: null, name, group: 'set', role: 'platform', kind: 'box', params: {},
  position: { x, y: height / 2, z }, size: { width, depth, height }, rotation: { x: 0, y: 0, z: 0 },
  status: 'draft', asset: null, material: null, notes: null, visible: true, locked: false,
});

async function harbour(context: BrowserContext, group: string) {
  await fixtureOwner(context, group);
  const project = await (await context.request.post('/api/projects', { data: { title: 'Harbour light exhibition', category: 'stage-design', chatType: 'concept' } })).json();
  let scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Harbour light exhibition', discipline: 'stage', bounds: { width: 20, depth: 12, height: 6 } } })).json() as Scene;
  const score = emptyScore();
  score.tracks = [{ id: 'bench-light', label: 'Bench 2 light', target: { kind: 'object', id: 'bench-2' }, param: 'intensity', base: 0 }];
  score.cues = [
    { id: 'arrival', label: 'Arrival', order: 0, trigger: { type: 'time', at: 0 }, changes: [] },
    { id: 'archive', label: 'Archive', order: 1, trigger: { type: 'time', at: 2 * TICKS_PER_SECOND }, changes: [{ trackId: 'bench-light', curve: 'step', points: [{ at: 0, value: 1 }] }] },
  ];
  const ops = [
    ...[
      box('bench-1', 'Bench 1', -6, 2, 1.8, 0.5, 0.45),
      box('bench-2', 'Bench 2', -1, 2, 1.8, 0.5, 0.45),
      box('bench-3', 'Bench 3', 5, 2, 1.8, 0.5, 0.45),
      box('opening-b', 'Opening B', 2.8, 2, 2.2, 0.2, 2.4),
    ].map(object => ({ type: 'add', object })),
    { type: 'set scene setting', key: PLAYBACK_SETTINGS_KEY, value: score },
  ];
  const added = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops } });
  expect(added.status()).toBe(200);
  scene = await added.json() as Scene;
  return scene;
}
const read = async (context: BrowserContext, id: string) => await (await context.request.get(`/api/scenes/${id}`)).json() as Scene;
const bench = async (context: BrowserContext, id: string) => (await read(context, id)).objects.find(o => o.id === 'bench-2')!;

async function loseContext(page: Page) {
  return page.locator('[data-testid="guided-scene"] canvas').evaluate((canvas: HTMLCanvasElement) => {
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    const extension = gl?.getExtension('WEBGL_lose_context');
    extension?.loseContext();
    return !!extension;
  });
}

/** Share of pixels that differ between two PNG screenshots of the same size. */
async function pixelChange(page: Page, a: Buffer, b: Buffer) {
  return page.evaluate(async ([first, second]) => {
    const pixels = async (base64: string) => {
      const bytes = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(image.width, image.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height).data;
    };
    const [p, q] = await Promise.all([pixels(first), pixels(second)]);
    let changed = 0;
    for (let i = 0; i < p.length; i += 4)
      if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) > 30) changed++;
    return changed / (p.length / 4);
  }, [a.toString('base64'), b.toString('base64')] as const);
}

test('desktop: open a bench by keyboard, edit it, dismiss the inspector, lose 3D, continue in the list and recover without losing work', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const scene = await harbour(context, 'object-list-desktop');
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`/studio/${scene.id}`);
  const list = page.getByRole('listbox', { name: 'Scene objects' });
  const row = (name: string) => list.getByRole('option', { name, exact: true });
  const announcer = page.getByTestId('guided-announcer');
  const panel = page.getByRole('complementary', { name: 'Bench 2 size and position' });
  await expect(row('Bench 1')).toHaveAttribute('tabindex', '0');

  // The list is one Tab stop: arrows select (no drag, no pointer) and say so.
  await row('Bench 1').focus();
  await page.keyboard.press('ArrowDown');
  await expect(row('Bench 2')).toBeFocused();
  await expect(row('Bench 2')).toHaveAttribute('aria-selected', 'true');
  await expect(row('Bench 1')).toHaveAttribute('tabindex', '-1');
  await expect(announcer).toHaveText('Bench 2, 1.8 m, 2 of 4.');
  await expect(page.getByTestId('guided-list-status')).toHaveText('Bench 2 selected · 2 of 4');
  // In step with the plan's selection bar; the inspector waits for Enter.
  await expect(page.getByTestId('guided-selection-bar')).toContainText('Selected Bench 2');
  await expect(panel).toHaveCount(0);
  // Status is text plus a mark, never colour alone.
  await expect(row('Bench 2')).toContainText('selected');

  // Enter opens the inspector on Length; Enter applies a typed dimension.
  await page.keyboard.press('Enter');
  const length = panel.getByLabel('Length', { exact: true });
  await expect(length).toBeFocused();
  await length.fill('2.4');
  await length.press('Enter');
  await expect.poll(async () => (await bench(context, scene.id)).size.width).toBe(2.4);
  await expect(page.getByTestId('guided-applied')).toContainText('Length 2.40 m applied · was 1.80 m');
  await expect(announcer).toHaveText('Length 2.40 m applied.');
  await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);

  // Esc dismisses the inspector; focus lands on the same row, still selected and marked edited.
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(row('Bench 2')).toBeFocused();
  await expect(row('Bench 2')).toHaveAttribute('aria-selected', 'true');
  await expect(row('Bench 2')).toContainText('edited');
  await expect(row('Bench 2')).toContainText('2.4 m');
  await expect(announcer).toHaveText('Inspector closed. Bench 2, selected.');
  await expect(page.getByTestId('guided-list-status')).toHaveText('Bench 2 selected · 2 of 4 · edited');

  // Options is the one disclosure: Measure to… (non-drag) and cue navigation by key.
  const options = page.getByRole('button', { name: 'Options' });
  await expect(options).toHaveAttribute('aria-expanded', 'false');
  await options.click();
  const region = page.getByRole('region', { name: 'Object options' });
  await region.getByLabel('Measure to…').selectOption({ label: 'Opening B' });
  await expect(page.getByTestId('guided-measure-result')).toHaveText('Clear gap in plan · Bench 2 to Opening B 1.5 m');
  await expect(region).toContainText('Studio plays none');
  const captions = page.getByRole('group', { name: 'Cue captions' });
  await expect(captions).toContainText('Cue 1 of 2 · Arrival');
  await region.getByLabel('Measure to…').press('Escape');
  await expect(region).toHaveCount(0);
  await expect(options).toBeFocused();
  await page.locator('body').press(']');
  await expect(captions).toContainText('Cue 2 of 2 · Archive');
  await expect(captions).toContainText('Captions only · no sound');
  await expect(captions.getByRole('button', { name: 'Bench 2 · selected' })).toHaveAttribute('aria-pressed', 'true');
  await expect(announcer).toHaveText('Cue 2 of 2, Archive: Bench 2.');
  await page.locator('body').press('[');
  await expect(captions).toContainText('Cue 1 of 2 · Arrival');

  // A camera the person moved, to check it survives the recovery.
  const header = page.getByRole('region', { name: 'Guided Studio' }).locator('header');
  const revision = Number((await header.textContent())!.match(/revision (\d+)/)![1]);
  await expect(header).toContainText('1 edited this visit');
  const canvas = page.locator('[data-testid="guided-scene"] canvas');
  const area = (await canvas.boundingBox())!;
  const clip = { x: area.x + area.width / 2 - 200, y: area.y + area.height / 2 - 150, width: 400, height: 300 };
  const defaultView = await page.screenshot({ clip });
  await page.mouse.move(area.x + area.width / 2, area.y + area.height / 2);
  await page.mouse.wheel(0, -500);
  await page.waitForTimeout(800);
  const keptView = await page.screenshot({ clip });
  expect(await pixelChange(page, defaultView, keptView), 'the zoom changed the view').toBeGreaterThan(0.05);

  // 3D lost: the notice says so in text, the outline plan follows the list, and work continues there.
  await row('Bench 2').focus();
  expect(await loseContext(page)).toBe(true);
  const notice = page.getByTestId('viewport-context-lost');
  await expect(notice).toBeVisible();
  await expect(notice).toHaveAttribute('role', 'alert');
  await expect(notice).toContainText('3D paused');
  await expect(notice).toContainText('Scene objects stay in the object list');
  await expect(notice).toContainText('Or wait: 3D returns by itself');
  await expect(row('Bench 2')).toBeFocused();
  const outline = page.getByTestId('outline-plan');
  await expect(outline.locator('[data-outline="bench-2"]')).toHaveAttribute('data-selected', 'true');
  await expect(outline).toContainText('Bench 2 · 2.4 m · selected');
  await page.keyboard.press('ArrowDown');
  await expect(row('Bench 3')).toHaveAttribute('aria-selected', 'true');
  await expect(outline.locator('[data-outline="bench-3"]')).toHaveAttribute('data-selected', 'true');
  await expect(outline.locator('[data-outline="bench-2"]')).not.toHaveAttribute('data-selected', 'true');
  await page.keyboard.press('ArrowUp');
  await expect(row('Bench 2')).toBeFocused();
  await expect(outline).toContainText('Bench 2 · 2.4 m · selected');
  // The inspector still opens and closes from the list while 3D is paused.
  await page.keyboard.press('Enter');
  await expect(panel.getByLabel('Length', { exact: true })).toHaveValue('2.4');
  await page.keyboard.press('Escape');
  await expect(row('Bench 2')).toBeFocused();

  // Recover by keyboard: the revision, the edit, the camera and focus are kept.
  await page.getByTestId('button-restart-viewport').focus();
  await page.keyboard.press('Enter');
  await expect(notice).toHaveCount(0);
  await expect(row('Bench 2')).toBeFocused();
  const restored = page.getByTestId('viewport-restored');
  await expect(restored).toHaveAttribute('role', 'status');
  await expect(restored).toContainText('3D restored. Nothing lost.');
  await expect(restored).toContainText(`revision ${revision}`);
  await expect(restored).toContainText('selection Bench 2');
  await expect(header).toContainText(`revision ${revision}`);
  await expect(header).toContainText('1 edited this visit');
  expect((await read(context, scene.id)).revision).toBe(revision);
  expect((await bench(context, scene.id)).size.width).toBe(2.4);
  await expect(row('Bench 2')).toContainText('edited');
  await expect.poll(async () => pixelChange(page, keptView, await page.screenshot({ clip })), { message: 'the camera is kept' }).toBeLessThan(0.01);
  expect(await page.locator('[data-testid="guided-scene"] canvas').evaluate((c: HTMLCanvasElement) => {
    const gl = c.getContext('webgl2') ?? c.getContext('webgl');
    return !!gl && !gl.isContextLost();
  })).toBe(true);
  await restored.getByRole('button', { name: 'Dismiss' }).click();
  await expect(restored).toHaveCount(0);

  const { default: AxeBuilder } = await import('@axe-core/playwright');
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(axe.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) }))).toEqual([]);
  expect(errors).toEqual([]);
});

test('phone 390 × 844 with touch and reduced motion: the list under the model, the sheet over it, and 3D loss continuing in the list', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    const scene = await harbour(context, 'object-list-phone');
    await page.goto(`/studio/${scene.id}`);
    const list = page.getByRole('listbox', { name: 'Scene objects' });
    const row = (name: string) => list.getByRole('option', { name, exact: true });
    const canvas = await page.locator('[data-testid="guided-scene"] canvas').boundingBox();
    expect(canvas!.height / 844, 'model height with sheets closed').toBeGreaterThanOrEqual(0.55);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    const objects = page.getByTestId('guided-object-list');
    for (const target of [page.getByLabel('Find objects by name'), objects.getByRole('button', { name: 'Options' }), row('Bench 1')])
      expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);

    // Tap a row: the inspector is a sheet over the list; edit, then Close.
    await row('Bench 2').tap();
    const sheet = page.getByRole('complementary', { name: 'Bench 2 size and position' });
    await expect(sheet).toBeVisible();
    await expect(page.getByTestId('guided-selection-bar')).toBeHidden();
    const length = sheet.getByLabel('Length', { exact: true });
    await length.fill('2.4');
    await length.press('Enter');
    await expect.poll(async () => (await bench(context, scene.id)).size.width).toBe(2.4);
    await sheet.getByRole('button', { name: 'Close' }).tap();
    await expect(sheet).toHaveCount(0);
    await expect(row('Bench 2')).toContainText('edited');

    // Options names the motion and sound state in words.
    await objects.getByRole('button', { name: 'Options' }).tap();
    const region = page.getByRole('region', { name: 'Object options' });
    await expect(region).toContainText('Reduced motion · on');
    for (const button of await region.getByRole('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await objects.getByRole('button', { name: 'Options' }).tap();

    // 3D lost: the canvas area becomes the notice and the list keeps working by touch.
    expect(await loseContext(page)).toBe(true);
    const notice = page.getByTestId('viewport-context-lost');
    await expect(notice).toContainText('3D paused');
    await row('Bench 3').tap();
    // Its sheet lies over the list now; the row under it is the selected one.
    await expect(page.locator('[data-object-list-row="bench-3"]')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('outline-plan').locator('[data-outline="bench-3"]')).toHaveAttribute('data-selected', 'true');
    const depth = page.getByRole('complementary', { name: 'Bench 3 size and position' }).getByLabel('Depth', { exact: true });
    await depth.fill('0.6');
    await depth.press('Enter');
    await expect.poll(async () => (await read(context, scene.id)).objects.find(o => o.id === 'bench-3')!.size.depth).toBe(0.6);
    await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
    await page.getByRole('complementary', { name: 'Bench 3 size and position' }).getByRole('button', { name: 'Close' }).tap();
    const { default: AxeBuilder } = await import('@axe-core/playwright');
    const lost = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
    expect(lost.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) }))).toEqual([]);

    const restart = page.getByTestId('button-restart-viewport');
    await restart.scrollIntoViewIfNeeded();
    await restart.tap();
    await expect(notice).toHaveCount(0);
    await expect(page.getByTestId('viewport-restored')).toContainText('3D restored. Nothing lost.');
    await expect(row('Bench 2')).toContainText('2.4 m');
    await expect(row('Bench 3')).toHaveAttribute('aria-selected', 'true');
  } finally { await context.close(); }
});
