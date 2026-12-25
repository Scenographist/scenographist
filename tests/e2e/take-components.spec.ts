import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { PARTS_MATERIALS_KEY, type Scene, type SceneObjectInput, type SceneOp } from '../../shared/scene';
import type { Take } from '../../shared/takes';
import { fixtureOwner } from './fixture-auth';

// What changed on each piece between two takes (#572). Synthetic scene only.
const chair = (n: number): SceneOp => ({ type: 'add', object: { id: `chair-${n}`, name: `Chair ${n}`, parentId: null, kind: 'box', group: 'props', role: 'chair', params: {},
  position: { x: n * 2 - 6, y: 0.5, z: 0 }, size: { width: 1, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: 'oak', notes: null, visible: true, locked: false } satisfies SceneObjectInput });
const stair = (riser: number): SceneObjectInput => ({ id: 'stair', name: 'Main stair', parentId: null, kind: 'stair', group: 'set', role: 'stair', params: { riser, going: 0.3 },
  position: { x: 0, y: 0.5, z: -3 }, size: { width: 1, height: 1, depth: 2 }, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false });
const materials = [{ id: 'oak', name: 'Oak', color: '#aa3300', roughness: 0.6, metalness: 0 }, { id: 'ash', name: 'Ash', color: '#ddccaa', roughness: 0.5, metalness: 0 }];

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`one of five matching finishes is one line between two takes at ${size.width}`, async ({ page, context }, info) => {
  test.setTimeout(150_000);
  await page.setViewportSize(size);await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, 'take-components');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Foyer', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Foyer', bounds: { width: 16, depth: 10, height: 6 } } })).json() as Scene;
  const edit = async (ops: SceneOp[]) => {
    const now = await (await api.get(`/api/scenes/${scene.id}`)).json() as Scene, res = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: now.revision, ops } });
    expect(res.status(), await res.text()).toBe(200);
  };
  const take = async (name: string) => await (await api.post(`/api/scenes/${scene.id}/takes`, { data: { name } })).json() as Take;
  await edit([{ type: 'set scene setting', key: PARTS_MATERIALS_KEY, value: { locked: false, materials } }, ...[1, 2, 3, 4, 5].map(chair), { type: 'add', object: stair(0.2) }]);
  const a = await take('All oak');
  await edit([{ type: 'set material', id: 'chair-3', material: 'ash' }, { type: 'remove', id: 'stair' }, { type: 'add', object: stair(0.25) }]);
  const b = await take('One in ash');

  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button', { name: /^Takes/ }).first().click();
  await page.getByRole('button', { name: 'Contact sheet' }).click();
  for (const t of [a, b]) await page.getByLabel('Contact sheet').getByRole('button', { name: new RegExp(`^Take ${t.number} · `) }).click();
  await page.getByRole('button', { name: 'Compare selected' }).click();
  const list = page.getByTestId('component-changes');
  await expect(list).toContainText(`1 changed · 4 unchanged from Take ${a.number} to Take ${b.number}`);
  await expect(list.getByRole('list', { name: 'Components that differ' })).toContainText('Chair 3Finish · Oak → Ash');
  // The table of moves and sizes does not cover it, and says where it is.
  await expect(page.getByRole('table', { name: 'Differences' })).toContainText('under Components');
  // The same answer as the server's.
  const served = await (await api.get(`/api/takes/${a.id}/components/${b.id}`)).json();
  expect(served.counts).toEqual({ preserved: 4, changed: 1, added: 0, removed: 0 });
  await list.locator('summary').click();
  await expect(list.getByRole('list', { name: 'Unchanged components' }).getByRole('listitem')).toHaveCount(4);
  const building = page.getByTestId('building-changes');
  await expect(building).toContainText(`1 changed from Take ${a.number} to Take ${b.number}`);
  await expect(building.getByRole('list', { name: 'Building and stage elements that differ' })).toContainText('Main stairBuild · riser 200 mm → 250 mm');
  expect((await new AxeBuilder({ page }).include('[data-testid="building-changes"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => v.id)).toEqual([]);
  await building.scrollIntoViewIfNeeded();
  await info.attach(`building-${size.width}`, { body: await page.screenshot({ path: process.env.SHOT ? `${process.env.SHOT}-${size.width}.png` : undefined }), contentType: 'image/png' });
  await list.scrollIntoViewIfNeeded();
  await info.attach(`components-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
  expect((await new AxeBuilder({ page }).include('[data-testid="component-changes"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => v.id)).toEqual([]);
  expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  await list.getByRole('button', { name: 'Show in scene: Chair 3' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // Selected, with the scene in front.
  await expect(page.getByLabel('Scene viewport').first()).toBeVisible();
  if (size.width < 1024) await page.getByRole('button', { name: 'Outliner', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Chair 3', exact: true })).toHaveAttribute('aria-pressed', 'true');

  // With one chair alone in part view, another is still shown in the whole scene; and Field's open sheet gives way.
  const again = async () => {
    // The panel keeps its pair while the page is open.
    const start = page.getByRole('button', { name: 'Contact sheet' });
    await expect(start).toBeVisible();
    if (!await page.getByLabel('Compare takes').isVisible()) {
      await start.click();
      for (const t of [a, b]) await page.getByLabel('Contact sheet').getByRole('button', { name: new RegExp(`^Take ${t.number} · `) }).click();
      await page.getByRole('button', { name: 'Compare selected' }).click();
    }
    await list.getByRole('button', { name: 'Show in scene: Chair 3' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  };
  if (size.width >= 1024) {
    await page.getByRole('button', { name: 'Chair 1', exact: true }).dblclick();
    await expect(page.getByText('Chair 1 · Parts')).toBeVisible();
    await page.getByRole('button', { name: /^Takes/ }).first().click();await again();
    await expect(page.getByText('Chair 1 · Parts')).toHaveCount(0);
  }
  await page.goto(`/studio/${scene.id}?field=1`);
  await page.getByRole('navigation', { name: 'Field actions' }).getByRole('button', { name: /^More/ }).click();
  await expect(page.getByRole('dialog', { name: 'More tools' })).toBeVisible();
  await page.keyboard.press('t');await again();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('studio-field-mode')).toContainText('Chair 3');
});
