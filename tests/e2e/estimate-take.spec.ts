import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { PARTS_MATERIALS_KEY, type Scene, type SceneObjectInput, type SceneOp } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';

// #572: price the pieces of take A, move to take B, reprice the one that changed, decide. Synthetic scene only.
const chair = (n: number): SceneOp => ({ type: 'add', object: { id: `chair-${n}`, name: `Chair ${n}`, parentId: null, kind: 'box', group: 'props', role: 'chair', params: {},
  position: { x: n * 2 - 6, y: 0.5, z: 0 }, size: { width: 1, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: 'oak', notes: null, visible: true, locked: false } satisfies SceneObjectInput });
const materials = [{ id: 'oak', name: 'Oak', color: '#aa3300', roughness: 0.6, metalness: 0 }, { id: 'ash', name: 'Ash', color: '#ddccaa', roughness: 0.5, metalness: 0 }];

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`moves an estimate from take A to take B and approves it at ${size.width}`, async ({ page, context }, info) => {
  test.setTimeout(90_000); page.setDefaultTimeout(15_000);
  await page.setViewportSize(size); await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, `estimate-take-${size.width}`);
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Foyer', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Foyer', bounds: { width: 16, depth: 10, height: 6 } } })).json() as Scene;
  const edit = async (ops: SceneOp[]) => {
    const now = await (await api.get(`/api/scenes/${scene.id}`)).json() as Scene, res = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: now.revision, ops } });
    expect(res.status(), await res.text()).toBe(200);
  };
  await edit([{ type: 'set scene setting', key: PARTS_MATERIALS_KEY, value: { locked: false, materials } }, ...[1, 2, 3, 4, 5].map(chair)]);
  await api.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'All oak' } });
  await edit([{ type: 'set material', id: 'chair-3', material: 'ash' }]);
  await api.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'One in ash' } });

  await page.goto(`/projects/${project.id}/estimates`);
  await page.getByRole('button', { name: 'New estimate' }).click();
  await page.getByLabel('Internal estimate name').fill('Foyer A');
  await page.getByLabel('Estimate currency').fill('CAD');
  await page.getByText('Pieces of a take').press('Enter');
  const pieces = page.locator('details').filter({ hasText: /^Pieces of a take/ });
  const choose = async (name: string) => {
    const option = pieces.getByLabel('Take').getByRole('option', { name: new RegExp(name) });
    await expect(option).toBeAttached();
    await pieces.getByLabel('Take').selectOption(await option.getAttribute('value'));
  };
  await pieces.getByLabel('Scene').selectOption(scene.id);
  await choose('All oak');
  await page.getByRole('button', { name: 'Add pieces' }).press('Enter');
  await expect(page.getByText('5 lines added without a price.')).toBeVisible();
  const line = (name: string) => page.locator('details').filter({ has: page.locator('summary', { hasText: new RegExp(`^${name} ·`) }) }).last();
  const price = async (name: string, cost: string) => {
    await line(name).locator('summary').click();
    await line(name).getByLabel('Cost basis').selectOption('allowance');
    await line(name).getByLabel('Supplier unit cost').fill(cost);
    await line(name).getByLabel('Internal source reference').fill('Assumption');
    await line(name).locator('summary').click();
  };
  for (const n of [1, 2, 3, 4, 5]) await price(`Chair ${n}`, '100');
  await page.getByRole('button', { name: 'Save estimate version' }).click();
  await expect(page.getByRole('heading', { name: 'Foyer A' })).toBeVisible();
  const decision = page.getByRole('region', { name: 'Production decision' });
  await expect(decision.getByText('Waiting for a decision')).toBeVisible();
  await decision.getByLabel('Decision note').fill('Try one in ash');
  await decision.getByRole('button', { name: 'Send back' }).press('Enter');
  await expect(decision.getByRole('status')).toContainText('Sent back on');

  await page.getByRole('button', { name: 'Revise estimate' }).click();
  await page.getByLabel('Internal estimate name').fill('Foyer B');
  await page.getByText('Pieces of a take').press('Enter');
  await choose('One in ash');
  await page.getByRole('button', { name: 'Move to this take' }).press('Enter');
  await expect(page.getByText('4 lines kept with their terms. Price again, because the piece changed: Chair 3.')).toBeVisible();
  await expect(line('Chair 3').locator('summary')).toContainText('Unpriced');
  await info.attach(`moved-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
  await page.getByRole('button', { name: 'Save estimate version' }).click();
  await expect(page.getByRole('heading', { name: 'Foyer B' })).toBeVisible();
  await expect(decision.getByText('Not ready to approve. 1 line has no current price: Chair 3 (unquoted).')).toBeVisible();
  await expect(decision.getByRole('button', { name: 'Approve for production' })).toBeDisabled();

  await page.getByRole('button', { name: 'Revise estimate' }).click();
  await page.getByLabel('Internal estimate name').fill('Foyer B priced');
  await price('Chair 3', '130');
  await page.getByRole('button', { name: 'Save estimate version' }).click();
  await expect(page.getByText(/Total 530.00 CAD/)).toBeVisible();
  await expect(decision.getByRole('button', { name: 'Approve for production' })).toBeEnabled();
  await decision.getByRole('button', { name: 'Approve for production' }).press('Enter');
  await expect(decision.getByRole('status')).toContainText('Approved for production on');
  await expect(decision.getByRole('button', { name: 'Approve for production' })).toBeDisabled();
  await page.reload();
  const pick = async (name: RegExp) => page.getByLabel('Saved version').selectOption({ label: await page.getByRole('option', { name }).textContent() ?? '' });
  await pick(/Foyer A/);
  await expect(decision.getByRole('status')).toContainText('Sent back on');
  await pick(/Foyer B priced/);
  await expect(decision.getByRole('status')).toContainText('Approved for production on');
  await expect(page.getByRole('link', { name: 'Open the take these pieces come from' })).toHaveAttribute('href', new RegExp(`/studio/${scene.id}\\?take=`));
  await decision.getByText('1 decision', { exact: true }).click();
  await decision.scrollIntoViewIfNeeded();
  await info.attach(`decided-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
  const root = page.getByTestId('project-estimate-workspace');
  const check = await new AxeBuilder({ page }).include('[data-testid="project-estimate-workspace"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(check.violations.map(item => ({ id: item.id, targets: item.nodes.map(node => node.target) }))).toEqual([]);
  expect(await root.evaluate(node => node.scrollWidth)).toBeLessThanOrEqual(size.width);
});
