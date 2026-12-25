import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { expertWorkspace } from './expert-workspace';
import { fixtureOwner } from './fixture-auth';
import { checkedScene } from './scene-read';
import type { Scene, SceneObjectInput } from '../../shared/scene';

// #156 Session 1 design pass: Field is one canvas with a Plan/3D switch, a
// slim Back and saved header, thumb actions Select, Measure, Note and More,
// and temporary sheets. Synthetic scene only.
// Frames are being drawn: the viewport's own frame count over the last 0.75 s.
// Field shows no frame rate (#156), so it is read from the element.
const drawing = (page: Page) => expect(page.getByLabel('Scene viewport').first()).toHaveAttribute('data-render-stats', /^[1-9]\d* fps/);
let group = 0;
async function fixture(context: BrowserContext) {
  await fixtureOwner(context, `field-design-${group++}`);
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Field design pass', category: 'stage-design', chatType: 'concept' } })).json();
  const response = await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Harbour light exhibition', bounds: { width: 24, depth: 18, height: 12 } } });
  expect(response.status()).toBe(201);
  let scene = await response.json() as Scene;
  const objects: SceneObjectInput[] = ['Vitrine 4', 'Bench'].map((name, i) => ({
    id: name.replace(' ', '-'), name, parentId: null, kind: 'box', group: 'set', role: 'platform', params: {},
    position: { x: i ? -3 : 3, y: 0.55, z: 0 }, size: { width: 1.2, height: 1.1, depth: 0.6 },
    rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false,
  }));
  const added = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: objects.map(object => ({ type: 'add', object })) } });
  expect(added.status()).toBe(200);scene = await added.json() as Scene;
  const read = async () => checkedScene(await api.get(`/api/scenes/${scene.id}`), scene.id);
  return { scene: await read(), read };
}
const actions = (page: Page) => page.getByRole('navigation', { name: 'Field actions' });
const action = (page: Page, name: string) => actions(page).getByRole('button', { name: new RegExp(`^${name}`) });
const settle = (page: Page) => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
async function escape(page: Page) {
  const dialog = page.getByRole('dialog');
  await expect.poll(() => dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
  await settle(page);await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
}
const hitTested = (control: Locator) => control.evaluate(el => { const r = el.getBoundingClientRect();const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);return !!hit && (hit === el || el.contains(hit)); });

test('with the dock expanded before, Field keeps 55% of 390×844 for the model; select, measure, draft, rotate and Back keep everything', async ({ browser }, info) => {
  test.setTimeout(150_000);
  const context = await expertWorkspace(await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 3, reducedMotion: 'reduce' }));
  try {
    const page = await context.newPage();const f = await fixture(context);
    await page.goto(`/studio/${f.scene.id}`);
    // The PR #540 case: the Scene dock open on Console before Field.
    await page.getByRole('button', { name: 'Console', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Console dock contents' })).toBeVisible();
    await page.getByRole('button', { name: 'Field mode', exact: true }).click();
    await expect(page.getByTestId('studio-field-mode')).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    // Field draws no dock, JSON or generation panel; the header is Back, the name and the saved state.
    await expect(page.getByRole('region', { name: /dock contents$/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Back to Studio', exact: true })).toBeVisible();
    await expect(page.getByTestId('studio-field-mode').getByRole('status').filter({ hasText: 'Saved' })).toBeVisible();
    const viewport = page.getByTestId('field-viewport'), canvas = viewport.locator('canvas');
    await drawing(page);
    await expect.poll(async () => {
      const [rendered, area] = await Promise.all([canvas.boundingBox(), viewport.boundingBox()]);
      return !!rendered && !!area && Math.abs(rendered.height - area.height) < 1 && rendered.y >= 0 && rendered.y + rendered.height <= 844;
    }).toBe(true);
    // Usable model height: the canvas less the overlays drawn on it (the Plan/3D switch row).
    const box = (await canvas.boundingBox())!, view = (await page.getByRole('group', { name: 'Field view' }).boundingBox())!;
    const usable = box.y + box.height - (view.y + view.height);
    expect(box.height / 844).toBeGreaterThanOrEqual(.6);
    expect(usable / 844).toBeGreaterThanOrEqual(.55);
    await expect(canvas).toBeInViewport({ ratio: 1 });
    const backing = await canvas.evaluate((element: HTMLCanvasElement) => ({
      width: element.width, height: element.height, cssWidth: element.clientWidth, cssHeight: element.clientHeight,
    }));
    expect(backing.width).toBe(Math.floor(backing.cssWidth * 1.5));
    expect(backing.height).toBe(Math.floor(backing.cssHeight * 1.5));
    await info.attach('field-390', { body: await page.screenshot({ scale: 'css' }), contentType: 'image/png' });
    for (const control of [action(page, 'Select'), action(page, 'Measure'), action(page, 'Note'), action(page, 'More'),
      page.getByRole('button', { name: 'Plan', exact: true }), page.getByRole('button', { name: '3D', exact: true }), page.getByRole('button', { name: 'Back to Studio', exact: true })]) {
      const b = (await control.boundingBox())!;
      expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(44);expect(b.y + b.height).toBeLessThanOrEqual(844);
      if (await control.isEnabled()) expect(await hitTested(control)).toBe(true);
    }
    await info.attach('field-390x844-dock-was-open', { body: JSON.stringify({ canvas: box, backing, usable, ratio: usable / 844 }), contentType: 'application/json' });

    // Select a fixture by name (keyboard and touch alternative to picking on the canvas).
    await action(page, 'Select').click();
    await page.getByRole('dialog', { name: 'Choose an object' }).getByRole('button', { name: 'Vitrine 4', exact: true }).click();
    const strip = page.getByTestId('field-selection');
    await expect(strip).toContainText('Vitrine 4 · selected');await expect(strip).toContainText('1.2 m × 0.6 m × 1.1 m');
    await expect(action(page, 'Select')).toBeFocused();
    // Measure by coordinates; the result stays when the sheet closes.
    await page.locator('body').press('m');
    const measure = page.getByRole('dialog', { name: 'Measure scene distance' });
    for (const [label, value] of [['Point A x', '0 m'], ['Point A y', '0 m'], ['Point A z', '0 m'], ['Point B x', '3 m'], ['Point B y', '4 m'], ['Point B z', '0 m']]) {
      const input = measure.getByLabel(label, { exact: true });await input.fill(value);await input.press('Tab');
    }
    await measure.getByRole('button', { name: 'Measure coordinates', exact: true }).click();
    await expect(page.getByTestId('field-measurement')).toHaveText('Scene distance 5.00 m');await expect(action(page, 'Measure')).toBeFocused();
    await page.locator('body').press('m');await expect(page.getByTestId('field-measure-result')).toContainText('5.00 m');
    // Add to note: the Note sheet opens with the distance, and typing is the draft.
    await page.getByRole('button', { name: 'Add to note', exact: true }).click();
    const note = page.getByRole('dialog', { name: 'Note on Vitrine 4' });await expect(note).toBeVisible();
    const draft = note.getByLabel('Draft note', { exact: true });await expect(draft).toBeFocused();await expect(draft).toHaveValue('Measured 5.00 m');
    await page.keyboard.press('Enter');await page.keyboard.type('Move 0.30 m west for turning space.');
    await expect(note.getByTestId('field-note-state')).toHaveText('Draft · not posted · kept on this device');
    await new AxeBuilder({ page }).analyze().then(r => expect(r.violations.map(v => v.id)).toEqual([]));
    // Rotate mid-task: the sheet, draft, selection and measurement stay.
    await page.setViewportSize({ width: 844, height: 390 });
    await expect(draft).toHaveValue('Measured 5.00 m\nMove 0.30 m west for turning space.');await expect(draft).toBeFocused();
    await page.setViewportSize({ width: 390, height: 844 });
    await escape(page);await expect(action(page, 'Note')).toBeFocused();
    await expect(strip).toContainText('Vitrine 4 · selected');await expect(strip).toContainText('draft note');
    await expect(page.getByTestId('field-measurement')).toHaveText('Scene distance 5.00 m');
    // N reopens the same draft; V switches the one canvas to Plan.
    await page.locator('body').press('n');await expect(page.getByLabel('Draft note', { exact: true })).toHaveValue(/turning space/);await escape(page);
    await page.locator('body').press('v');await expect(page.getByRole('button', { name: 'Plan', exact: true })).toHaveAttribute('aria-pressed', 'true');
    expect((await f.read()).objects).toEqual(f.scene.objects);
    // Back restores the desktop workspace as it was: dock open on Console.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole('button', { name: 'Back to Studio', exact: true }).click();
    await expect(page.getByTestId('studio-field-mode')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Console dock contents' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Field mode', exact: true })).toBeFocused();
    const notice = page.getByTestId('field-return-notice');
    await expect(notice).toHaveText(/Back from Field · Vitrine 4 selected, 5\.00 m measurement, 1 draft note kept/);
    await notice.getByRole('button', { name: 'Dismiss' }).click();await expect(notice).toHaveCount(0);
    // Field again: the selection and draft are still there.
    await page.locator('body').press('Shift+B');await expect(page.getByTestId('field-selection')).toContainText('Vitrine 4 · selected');
    await expect(page.getByTestId('field-measurement')).toContainText('Scene distance');
    // A reload keeps the draft on this device.
    await page.reload();await expect(page.getByTestId('studio-field-mode')).toBeVisible();
    await page.locator('body').press('q');await page.getByRole('dialog', { name: 'Choose an object' }).getByRole('button', { name: 'Vitrine 4', exact: true }).click();
    await page.locator('body').press('n');await expect(page.getByLabel('Draft note', { exact: true })).toHaveValue(/turning space/);await escape(page);
    expect((await f.read()).objects).toEqual(f.scene.objects);
  } finally { await context.close(); }
});

test('320×568 and landscape keep the model and the four thumb actions; More holds Undo, Find object and full Studio', async ({ browser }, info) => {
  const context = await expertWorkspace(await browser.newContext({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' }));
  try {
    const page = await context.newPage();const f = await fixture(context);
    await page.goto(`/studio/${f.scene.id}?field=1`);await expect(page.getByTestId('studio-field-mode')).toBeVisible();
    await action(page, 'Select').tap();await page.getByRole('dialog').getByRole('button', { name: 'Vitrine 4', exact: true }).tap();
    for (const [width, height] of [[320, 568], [844, 390]] as const) {
      await page.setViewportSize({ width, height });
      const canvas = page.getByTestId('field-viewport').locator('canvas');
      await drawing(page);
      await expect.poll(async () => { const b = await canvas.boundingBox();return !!b && b.y + b.height <= height + .5 && b.height / height >= .55; }).toBe(true);
      for (const name of ['Select', 'Measure', 'Note', 'More']) {
        const button = action(page, name);await expect(button).toBeInViewport({ ratio: 1 });
        const b = (await button.boundingBox())!;expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(44);
        expect(await hitTested(button)).toBe(true);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await info.attach(`field-${width}x${height}`, { body: JSON.stringify(await canvas.boundingBox()), contentType: 'application/json' });
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await action(page, 'More').tap();const more = page.getByRole('dialog', { name: 'More tools' });
    await expect(more.getByRole('group', { name: 'Scene history' })).toBeVisible();
    await expect(more.getByRole('button', { name: /^Full Studio/ })).toBeVisible();
    await more.getByRole('button', { name: /^Find object/ }).tap();
    await expect(page.getByRole('dialog', { name: 'Choose an object' })).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).tap();await expect(action(page, 'Select')).toBeFocused();
    // Dimensions opens on the sizes; All properties goes on to the inspector,
    // and closing either returns focus to Dimensions.
    const dimensions = page.getByTestId('field-selection').getByRole('button', { name: 'Dimensions', exact: true });
    await dimensions.tap();
    const sizes = page.getByRole('dialog', { name: 'Dimensions of Vitrine 4' });
    await expect(sizes.getByLabel('Width', { exact: true })).toBeFocused();
    await expect(sizes.getByLabel('Name', { exact: true })).toHaveCount(0);
    for (const [label, value] of [['Width', '1.2'], ['Depth', '0.6'], ['Height', '1.1']]) {
      await expect(sizes.getByLabel(label, { exact: true })).toHaveValue(value);
      await expect(sizes.getByLabel(label, { exact: true })).toBeInViewport({ ratio: 1 });
    }
    await sizes.getByRole('button', { name: 'Close', exact: true }).tap();await expect(dimensions).toBeFocused();
    await dimensions.tap();await sizes.getByRole('button', { name: 'All properties', exact: true }).tap();
    await expect(page.getByRole('dialog', { name: 'More tools' }).getByLabel('Name', { exact: true })).toHaveValue('Vitrine 4');
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).tap();await expect(dimensions).toBeFocused();
    expect((await f.read()).objects).toEqual(f.scene.objects);
  } finally { await context.close(); }
});

test('Field from Guided keeps Plan/3D and returns to Guided', async ({ browser }) => {
  // A new user: no stored workspace choice, so Studio opens in Guided.
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce', storageState: { cookies: [], origins: [] } });
  try {
    const page = await context.newPage();const f = await fixture(context);
    await page.goto(`/studio/${f.scene.id}`);
    const guidedPlan = page.getByRole('group', { name: 'View', exact: true }).getByRole('button', { name: 'Plan', exact: true });
    await guidedPlan.click();await expect(guidedPlan).toHaveAttribute('aria-pressed', 'true');
    await page.locator('body').press('Shift+B');await expect(page.getByTestId('studio-field-mode')).toBeVisible();
    const fieldPlan = page.getByRole('group', { name: 'Field view' }).getByRole('button', { name: 'Plan', exact: true });
    await expect(fieldPlan).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('group', { name: 'Field view' }).getByRole('button', { name: '3D', exact: true }).click();
    await page.getByRole('button', { name: 'Back to Studio', exact: true }).click();
    await expect(page.getByTestId('field-return-notice')).toContainText('Back from Field · 3D');
    await expect(page.getByRole('group', { name: 'View', exact: true }).getByRole('button', { name: '3D', exact: true })).toHaveAttribute('aria-pressed', 'true');
    // Leaving Field never stores a workspace choice for a new user.
    expect(await page.evaluate(() => localStorage.getItem('scenographist.studio-workspace'))).toBeNull();
  } finally { await context.close(); }
});
