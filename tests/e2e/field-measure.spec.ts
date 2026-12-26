import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { Scene, SceneObjectInput } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';

// Measuring in Field (#156): picks snap, the result names what it is between,
// and its line stays drawn. Synthetic scene only.
test.use({ storageState: { cookies: [], origins: [] } });

const box = (id: string, name: string, x: number, height: number): SceneObjectInput => ({
  id, name, parentId: null, kind: 'box', group: 'set', role: 'platform', params: {},
  position: { x, y: height / 2, z: 0 }, size: { width: 2, height, depth: 6 }, rotation: { x: 0, y: 0, z: 0 },
  status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false,
});
async function gallery(context: BrowserContext) {
  await fixtureOwner(context, 'field-measure');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Measured gallery', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Measured gallery', bounds: { width: 24, depth: 18, height: 12 } } })).json() as Scene;
  // Different heights: a distance seen from above must not include them.
  const added = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [box('v', 'Vitrine 4', -4, 1), box('s', 'Screen', 4, 4)].map(object => ({ type: 'add', object })) } });
  expect(added.status()).toBe(200);
  const read = async () => await (await api.get(`/api/scenes/${scene.id}`)).json() as Scene;
  return { scene: await read(), read };
}
const drawing = (page: Page) => expect(page.getByLabel('Scene viewport').first()).toHaveAttribute('data-render-stats', /^[1-9]\d* fps/);
const label = (page: Page) => page.locator('[data-testid="canvas-names"] [data-kind="measure"]').first();
const action = (page: Page, name: string) => page.getByRole('navigation', { name: 'Field actions' }).getByRole('button', { name: new RegExp(`^${name}`) });
/** A tap or click on the plan, in metres from its middle. */
async function pick(page: Page, touch: boolean, x: number, z: number) {
  const canvas = page.getByTestId('field-viewport').locator('canvas'), at = (await canvas.boundingBox())!, px = at.height / (24 * 1.3);
  const position = { x: at.width / 2 + x * px, y: at.height / 2 + z * px };
  await (touch ? canvas.tap({ position }) : canvas.click({ position }));
}

for (const phone of [false, true]) test(`Field measures between objects by name, and keeps the line, ${phone ? 'by touch on a phone' : 'with a mouse'}`, async ({ browser }, info) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, reducedMotion: 'reduce', ...(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1280, height: 800 } }) });
  try {
    const { scene, read } = await gallery(context), page = await context.newPage();
    const writes: string[] = [];
    page.on('request', r => { if (r.method() !== 'GET' && r.url().includes('/api/scenes/')) writes.push(r.url()); });
    const shot = (name: string) => page.screenshot().then(body => info.attach(`${name}-${phone ? 390 : 1280}`, { body, contentType: 'image/png' }));
    const result = page.getByTestId('field-measurement'), sheet = page.getByRole('dialog', { name: 'Measure scene distance' });
    await page.goto(`/studio/${scene.id}?field=1`);
    const view = page.getByRole('group', { name: 'Field view' });
    await view.getByRole('button', { name: 'Plan', exact: true }).click();
    await drawing(page);

    // Two picks that are not quite on the edges. The first is kept through a save by someone else.
    await action(page, 'Measure').click();
    await sheet.getByRole('button', { name: 'Pick in viewport', exact: true }).click();
    await expect(sheet).toHaveCount(0);
    await pick(page, phone, -3.3, 0);
    const now = await read();
    expect((await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: now.revision, ops: [{ type: 'rename', id: 's', name: 'Screen 1' }] } })).status()).toBe(200);
    await expect(page.locator('[data-testid="canvas-names"] [data-kind="object"]').filter({ hasText: 'Screen 1' })).toBeVisible();
    await drawing(page);
    await pick(page, phone, 3.3, 0);
    // From above: between the facing sides, whatever their heights.
    await expect(result).toHaveText('Vitrine 4 → Screen 1 · 6.00 m');
    await expect(label(page)).toHaveText('6.00 m');await expect(label(page)).toBeVisible();
    await shot('measured-plan');
    if (phone) expect((await page.getByTestId('field-viewport').boundingBox())!.height / 844).toBeGreaterThanOrEqual(0.55);

    // It stays drawn in 3D, in the sheet, and with the names hidden.
    await view.getByRole('button', { name: '3D', exact: true }).click();
    await expect(label(page)).toHaveText('6.00 m');await expect(label(page)).toBeVisible();await expect(result).toContainText('6.00 m');
    // The 3D camera is its own: Plan's, far above, made the scene a speck.
    for (const name of ['Vitrine 4', 'Screen 1']) await expect(page.locator('[data-testid="canvas-names"] [data-kind="object"]').filter({ hasText: name })).toBeVisible();
    const [from, to] = await Promise.all(['Vitrine 4', 'Screen 1'].map(name => page.locator('[data-testid="canvas-names"] [data-kind="object"]').filter({ hasText: name }).boundingBox()));
    expect(Math.hypot(from!.x - to!.x, from!.y - to!.y)).toBeGreaterThan(60);
    await shot('measured-3d');
    await action(page, 'Measure').click();
    await expect(page.getByTestId('field-measure-result')).toContainText('Seen from above · edge to edge, snapped');
    await sheet.evaluate(async el => { await Promise.all(el.getAnimations({ subtree: true }).map(a => a.finished.catch(() => undefined))); });
    expect((await new AxeBuilder({ page }).analyze()).violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.html) }))).toEqual([]);
    expect(await sheet.locator('button, select, summary').evaluateAll(all => all.filter(e => e.getClientRects().length && !/Close/.test(e.textContent!)).map(e => [e.textContent!.slice(0, 30), Math.round(e.getBoundingClientRect().height)] as const).filter(([, h]) => h < 44))).toEqual([]);
    await shot('measured-sheet');
    await sheet.getByRole('button', { name: 'Keep measurement', exact: true }).click();
    await expect(result).toContainText('6.00 m');

    // By name, without a pointer: the clear gap from the selected object.
    await action(page, 'Select').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Vitrine 4', exact: true }).click();
    await action(page, 'Measure').click();
    await expect(sheet).toContainText('Vitrine 4 · W 2.00 m · D 6.00 m · H 1.00 m');
    await sheet.getByRole('combobox', { name: 'From Vitrine 4 to' }).selectOption({ label: 'Screen 1' });
    await expect(page.getByTestId('field-measure-result')).toContainText('Clear gap in plan, between their footprints');
    await expect(page.getByTestId('field-measure-result')).toContainText('6.00 m');
    await shot('measured-gap');
    await sheet.getByRole('button', { name: 'Add to note', exact: true }).click();
    await expect(page.getByLabel('Draft note', { exact: true })).toHaveValue('Measured Vitrine 4 → Screen 1 · 6.00 m');
    await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);

    // Guided still draws it; measuring again clears it.
    await page.getByRole('button', { name: 'Back to Studio', exact: true }).click();
    await expect(page.getByTestId('studio-field-mode')).toHaveCount(0);
    await expect(label(page)).toHaveText('6.00 m');
    await shot('measured-guided');
    await page.locator('body').press('Shift+B');
    await expect(result).toContainText('6.00 m');
    await action(page, 'Measure').click();
    await sheet.getByRole('button', { name: 'Measure again', exact: true }).click();
    await expect(result).toHaveCount(0);await expect(label(page)).toHaveCount(0);
    expect(writes).toEqual([]);
    expect((await read()).objects.map(({ name: _, ...o }) => o)).toEqual(scene.objects.map(({ name: _, ...o }) => o));
  } finally { await context.close(); }
});

test('a pick that is not finished is dropped when it would give a wrong distance', async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({ storageState: { cookies: [], origins: [] }, reducedMotion: 'reduce', viewport: { width: 1280, height: 800 } });
  try {
    const { scene, read } = await gallery(context), page = await context.newPage();
    const result = page.getByTestId('field-measurement'), sheet = page.getByRole('dialog', { name: 'Measure scene distance' });
    await page.goto(`/studio/${scene.id}?field=1`);
    await page.getByRole('group', { name: 'Field view' }).getByRole('button', { name: 'Plan', exact: true }).click();
    await drawing(page);
    await action(page, 'Select').click();await page.getByRole('dialog').getByRole('button', { name: 'Vitrine 4', exact: true }).click();
    await action(page, 'Measure').click();await sheet.getByRole('button', { name: 'Pick in viewport', exact: true }).click();
    // Someone moves the object after the first pick: the next pick begins again.
    await pick(page, false, -3.3, 0);
    expect((await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: (await read()).revision, ops: [{ type: 'move', id: 'v', position: { x: -8, y: 0.5, z: 0 } }, { type: 'rename', id: 'v', name: 'Vitrine 5' }] } })).status()).toBe(200);
    await expect(page.getByTestId('field-selection')).toContainText('Vitrine 5');await drawing(page);
    await pick(page, false, 3.3, 0);
    await expect(result).toHaveCount(0);
    await pick(page, false, -7.3, 0);
    await expect(result).toHaveText('Screen → Vitrine 5 · 10.00 m');
    // So does a result from the sheet, or Measure again. The list works with the keyboard.
    await pick(page, false, 3.3, 0);await expect(result).toHaveCount(0);
    await action(page, 'Measure').click();
    const list = sheet.getByRole('combobox', { name: 'From Vitrine 5 to' });
    await list.selectOption({ label: 'Screen' });await expect(list).toHaveValue('s');
    await sheet.getByRole('button', { name: 'Measure again', exact: true }).click();
    await pick(page, false, -7.3, 0);
    await expect(result).toHaveCount(0);
    await pick(page, false, 3.3, 0);
    await expect(result).toHaveText('Vitrine 5 → Screen · 10.00 m');
    // With the names hidden the length stays on its line.
    await page.keyboard.press('ControlOrMeta+k');await page.getByPlaceholder('Find a command').fill('hide names on the canvas');await page.keyboard.press('Enter');
    await expect(page.locator('[data-testid="canvas-names"] [data-kind="object"]')).toHaveCount(0);await expect(label(page)).toHaveText('10.00 m');
    // Guided keeps the tool: it answers in the same place.
    await page.getByRole('button', { name: 'Back to Studio', exact: true }).click();
    await expect(page.getByText('Measured · Vitrine 5 → Screen · 10.00 m')).toBeVisible();
  } finally { await context.close(); }
});
