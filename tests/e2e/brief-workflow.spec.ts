import { expect, test, type Locator } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

/**
 * #6: the versioned brief workflow in one run, by keyboard and without a hosted
 * model. Missing scale is refused before anything is sent, a lost reply replays the same draft, another
 * tab's edit is not overwritten, a cancelled draft resumes, and a repeated
 * confirm keeps one scene.
 */
const ROOMS = (middle: string) => [
  'room: Entrance | set | 1 | 4m x 3m x 3m | painted plywood',
  `room: Projection | set | 1 | ${middle} | black fabric`,
  'room: Quiet exit | set | 1 | 4m x 3m x 3m | painted plywood',
].join('\n');

for (const width of [1440, 390]) test(`three rooms from an incomplete brief to one scene, by keyboard at ${width}px`, async ({ page, context, browser }) => {
  await page.setViewportSize({ width, height: 900 });
  await fixtureOwner(context, `brief-workflow-${width}`);
  const project = await (await context.request.post('/api/projects', { data: { title: 'Three rooms', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const sent: string[] = [];
  page.on('request', (r) => { const { pathname } = new URL(r.url()); if (r.method() === 'POST' && pathname.startsWith('/api/breakdowns')) sent.push(pathname); });
  const press = async (control: Locator) => { await expect(control).toBeEnabled(); await control.focus(); await expect(control).toBeFocused(); await page.keyboard.press('Enter'); };

  await page.goto('/projects/new');
  const sheet = page.getByRole('dialog', { name: 'New scene' });
  await press(sheet.getByText('More options'));
  await press(sheet.getByRole('button', { name: 'Write a brief instead' }));
  const destination = sheet.getByRole('combobox', { name: 'Project', exact: true });
  await destination.selectOption(project.id);

  // Unknown scale: the line is named and nothing is sent.
  const brief = sheet.getByRole('textbox', { name: 'Design brief or script page' });
  const parse = sheet.getByRole('button', { name: 'Parse explicit dimensions' });
  await brief.fill(ROOMS('6 x 4 x 3'));
  await press(parse);
  await expect(sheet.getByRole('alert').filter({ hasText: /Line 2/ })).toBeVisible();
  await expect(brief).toHaveValue(ROOMS('6 x 4 x 3'));
  expect(sent).toEqual([]);

  // Replay: the draft is stored, its reply is lost, and Retry returns the same one.
  await brief.fill(ROOMS('6m x 4m x 3m'));
  let stored = '';
  await page.route('**/api/breakdowns/deterministic', async (route) => {
    if (stored) return route.continue();
    stored = (await (await route.fetch()).json() as { id: string }).id;
    await route.abort('failed');
  });
  await press(parse);
  const replayed = page.waitForResponse((r) => r.url().endsWith('/api/breakdowns/deterministic') && r.ok());
  await press(sheet.getByRole('button', { name: 'Retry original draft' }));
  expect((await (await replayed).json() as { id: string }).id).toBe(stored);
  await expect(sheet.getByLabel('Element 2', { exact: true })).toHaveValue('Projection');

  // Another account cannot read or change it.
  const stranger = await browser.newContext({ baseURL: new URL(page.url()).origin });
  await fixtureOwner(stranger, 'brief-workflow-stranger');
  expect((await stranger.request.get(`/api/breakdowns/${stored}`)).status()).toBe(404);
  expect((await stranger.request.post(`/api/breakdowns/${stored}/confirm`, { data: {} })).status()).toBe(404);
  await stranger.close();

  // Stale: another tab renames a room, and this sheet's edit does not replace it.
  const draft = async () => await (await context.request.get(`/api/breakdowns/${stored}`)).json() as { rows: { element: string; source?: unknown; assumed?: unknown }[]; header: unknown; updatedAt: string };
  const seen = await draft();
  const rows = seen.rows.map(({ source, assumed, ...row }, i) => (i === 1 ? { ...row, element: 'Projection hall' } : row));
  expect((await context.request.patch(`/api/breakdowns/${stored}`, { data: { rows, header: seen.header, expectedUpdatedAt: seen.updatedAt } })).status()).toBe(200);
  await sheet.getByLabel('Element 2', { exact: true }).fill('Old name');
  await page.keyboard.press('Tab');
  await expect(sheet.getByRole('alert').filter({ hasText: /changed after you reviewed it/ })).toBeVisible();
  expect((await draft()).rows[1].element).toBe('Projection hall');

  // Interrupted and resumed: the other tab's version is the one that comes back.
  await page.reload();
  await press(page.getByTestId('button-new-scene-header'));
  await press(sheet.getByRole('button', { name: 'Change' }));
  await destination.selectOption(project.id);
  await expect(sheet.getByLabel('Element 2', { exact: true })).toHaveValue('Projection hall');

  // Confirm once, lose the reply, confirm again: one scene with three rooms.
  await press(sheet.getByRole('button', { name: 'Review confirmation' }));
  let lost = false;
  await page.route('**/confirm', async (route) => {
    if (lost) return route.continue();
    lost = true;
    expect((await route.fetch()).ok()).toBe(true);
    await route.abort('failed');
  });
  const draftBlockout = sheet.getByRole('button', { name: /Draft blockout/ });
  await press(draftBlockout);
  await expect(sheet.getByRole('alert').first()).toBeVisible();
  await expect(draftBlockout).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/studio\//);
  const scenes = await (await context.request.get(`/api/projects/${project.id}/scenes`)).json() as { id: string }[];
  expect(scenes).toHaveLength(1);
  const scene = await (await context.request.get(`/api/scenes/${scenes[0].id}`)).json() as { objects: { name: string }[] };
  expect(scene.objects.map((o) => o.name)).toEqual(['Entrance', 'Projection hall', 'Quiet exit']);
  // Never the hosted route.
  expect(sent).not.toContain('/api/breakdowns');
});
