import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput } from '../../shared/scene';

// #137: the recovery button and the list while the 3D view is lost. Synthetic scene only.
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
/** Every corner and the centre of the control answer a pointer there. */
const uncovered = (control: Locator) => control.evaluate(el => {
  const r = el.getBoundingClientRect();
  return [[2, 2], [r.width - 2, 2], [2, r.height - 2], [r.width - 2, r.height - 2], [r.width / 2, r.height / 2]].every(([x, y]) => {
    const hit = document.elementFromPoint(r.x + x, r.y + y);
    return !!hit && (hit === el || el.contains(hit));
  });
});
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
