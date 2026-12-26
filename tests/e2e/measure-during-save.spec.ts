import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

test('a save that lands between the two measure picks keeps the first one', async ({ page, context }) => {
  const api = context.request;
  await fixtureOwner(context, 'measure-save');
  const project = await (await api.post('/api/projects', { data: { title: 'Measure during a save', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Measure', discipline: 'film', bounds: { width: 24, depth: 18, height: 12 } } })).json();
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button', { name: 'Dress 2', exact: true }).click();

  // Hold the reply to the units save until the first point is picked.
  let release = () => {};
  const released = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/api/scenes/*/ops', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    await released;
    await route.fulfill({ response });
  });
  const units = page.getByLabel('Display units', { exact: true });
  await units.selectOption('imperial');
  await expect(units).toBeDisabled();

  await page.getByRole('button', { name: 'measure M', exact: true }).click();
  const canvas = page.getByLabel('Scene viewport').locator('canvas');
  const box = (await canvas.boundingBox())!;
  const pick = (x: number) => canvas.click({ position: { x: box.width * x, y: box.height * .7 } });
  const distance = page.getByText(/^Distance · /);
  await pick(.4);
  release();
  await expect(units).toBeEnabled();
  await pick(.6);
  await expect(distance).toBeVisible();

  // Leaving the tool drops an unfinished measurement: the next pick starts a new one.
  await pick(.4);
  await expect(distance).toBeHidden();
  await page.getByRole('button', { name: 'select Q', exact: true }).click();
  await page.getByRole('button', { name: 'measure M', exact: true }).click();
  await pick(.6);
  await expect(page.getByText('Measure · pick two points')).toBeVisible();
  await pick(.4);
  await expect(distance).toBeVisible();
});
