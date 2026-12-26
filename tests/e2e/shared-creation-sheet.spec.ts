import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #353: Projects, Scenes (dashboard) and Studio open one shared creation
// sheet. Start blank and Try a sample are both free; one action opens one
// saved scene, Cancel leaves no orphan, reload shows that scene and no
// priced request is sent.

const sheet = (page: Page) => page.getByRole('dialog', { name: 'New scene' });
const panel = (page: Page) => sheet(page).getByTestId('creation-panel');
const countOpens = (page: Page) => page.addInitScript(() => {
  (window as unknown as { opens: number }).opens = 0;
  window.addEventListener('scenographist:new-scene', () => { (window as unknown as { opens: number }).opens++; });
});
const opens = (page: Page) => page.evaluate(() => (window as unknown as { opens: number }).opens);
function watchWrites(page: Page) {
  const writes: string[] = [];
  page.on('request', (r) => {
    const path = new URL(r.url()).pathname;
    if (r.method() !== 'GET' && /^\/api\/(projects|scenes|breakdowns|generate|generations|jobs|images|stripe)(\/|$)/.test(path)) writes.push(`${r.method()} ${path}`);
  });
  return writes;
}

test('every entry opens the same free sheet; Cancel writes nothing; one Try a sample creates one saved scene that survives reload', async ({ page, context }) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 's353-entries');
  await countOpens(page);
  const writes = watchWrites(page);
  const entries: [string, () => Promise<void>][] = [
    ['Projects button', async () => { await page.goto('/projects'); await page.getByRole('button', { name: 'New scene · free' }).click(); }],
    ['Projects N', async () => { await page.goto('/projects'); await page.getByRole('button', { name: 'New scene · free' }).waitFor(); await page.keyboard.press('n'); }],
    // #362: a newcomer's Scenes page offers Start blank beside Try a sample.
    ['Scenes', async () => { await page.goto('/dashboard'); await page.getByTestId('first-run').getByRole('button', { name: /^Start blank/ }).click(); }],
    ['Studio', async () => { await page.goto('/studio'); await page.getByRole('button', { name: 'Create project and scene · 0 credits' }).click(); }],
  ];
  for (const [name, enter] of entries) {
    await enter();
    await expect(panel(page), name).toBeVisible();
    // Each entry loads its page afresh and dispatches the one shared open event once.
    expect(await opens(page), name).toBe(1);
    // Zero projects: the project and scene are proposed together, both free.
    await expect(panel(page).getByText('Proposed together · no project to pick')).toBeVisible();
    await expect(panel(page).getByText('Free · 0 credits')).toHaveCount(2);
    await expect(panel(page).getByRole('button', { name: /^Create project and scene/ })).toBeEnabled();
    await expect(sheet(page).getByLabel('Design brief or script page')).toHaveCount(0);
    await panel(page).getByRole('button', { name: /^Cancel/ }).click();
    await expect(sheet(page)).toHaveCount(0);
  }
  expect(writes).toEqual([]);
  expect(await (await context.request.get('/api/projects')).json()).toEqual([]);

  await page.goto('/projects');
  await page.getByRole('button', { name: 'New scene · free' }).click();
  await panel(page).getByRole('radio', { name: /Try a sample/ }).check();
  await expect(panel(page).getByLabel('Scene name', { exact: true })).toHaveValue('Harbour light exhibition');
  await panel(page).getByLabel('Project name', { exact: true }).fill('Synthetic sample project');
  const create = panel(page).getByRole('button', { name: /^Create project and scene/ });
  await create.dblclick();
  await expect(page).toHaveURL(/\/studio\//);
  const sceneId = new URL(page.url()).pathname.split('/').pop()!;
  // Sample rooms are dressable, so Studio quotes a price with POST …/estimate.
  // That quote creates no job and charges nothing.
  await expect(page.getByRole('treeitem', { name: /^Arrival Hide/ })).toBeVisible();
  expect(writes.filter((write) => write !== `POST /api/scenes/${sceneId}/estimate`)).toEqual(['POST /api/scenes/create']);
  const projects = await (await context.request.get('/api/projects')).json() as { id: string; title: string }[];
  expect(projects.map((p) => p.title)).toEqual(['Synthetic sample project']);
  const scenes = await (await context.request.get(`/api/projects/${projects[0].id}/scenes`)).json() as { id: string }[];
  expect(scenes.map((s) => s.id)).toEqual([sceneId]);
  await page.reload();
  for (const room of ['Arrival', 'Archive', 'Reveal']) await expect(page.getByRole('treeitem', { name: new RegExp(`^${room} Hide`) })).toBeVisible();
  expect(await (await context.request.get(`/api/scenes/${sceneId}/jobs`)).json()).toBeNull();
  const usage = await (await context.request.get('/api/usage/scenes')).json() as { rows: { sceneId: string; credits: number | null }[] };
  expect(usage.rows.find((r) => r.sceneId === sceneId)).toMatchObject({ credits: null });
});

test('several projects: the most recent is selected, Change picks another, Enter creates and Esc returns focus to New scene', async ({ page, context }) => {
  test.setTimeout(90_000);
  await fixtureOwner(context, 's353-several');
  const make = async (title: string) => (await (await context.request.post('/api/projects', { data: { title, category: 'stage-design', chatType: 'concept' } })).json()) as { id: string };
  const older = await make('Synthetic harbour exhibition');
  await make('Synthetic mirror pavilion');
  const writes = watchWrites(page);
  await page.goto('/projects');
  const opener = page.getByTestId('button-new-project');
  await opener.click();
  await expect(panel(page).getByTestId('creation-destination')).toHaveText('Synthetic mirror pavilion');
  await expect(panel(page).getByRole('combobox', { name: 'Project' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(opener).toBeFocused();
  expect(writes).toEqual([]);

  await opener.click();
  await panel(page).getByRole('button', { name: 'Change' }).click();
  const picker = panel(page).getByRole('combobox', { name: 'Project' });
  await expect(picker).toBeFocused();
  await picker.selectOption(older.id);
  await expect(panel(page).getByTestId('creation-destination')).toHaveText('Synthetic harbour exhibition');
  const name = panel(page).getByLabel('Scene name', { exact: true });
  await name.fill('Synthetic second scene');
  await name.press('Enter');
  await expect(page).toHaveURL(/\/studio\//);
  const secondSceneId = new URL(page.url()).pathname.split('/').pop()!;
  expect(writes.filter((write) => write !== `POST /api/scenes/${secondSceneId}/estimate`)).toEqual(['POST /api/scenes/create']);
  const scenes = await (await context.request.get(`/api/projects/${older.id}/scenes`)).json() as { title: string }[];
  expect(scenes.map((s) => s.title)).toEqual(['Synthetic second scene']);
  expect(await (await context.request.get('/api/projects')).json()).toHaveLength(2);
});

test('an interrupted creation keeps its choices, says so in text, and one retry opens the one saved scene', async ({ page, context }) => {
  test.setTimeout(90_000);
  await fixtureOwner(context, 's353-interrupted');
  let dropped = false;
  await page.route('**/api/scenes/create', async (route) => {
    // Lost before reaching the server: nothing is saved.
    if (!dropped) { dropped = true; await route.abort('internetdisconnected'); } else await route.continue();
  });
  await page.goto('/projects');
  await page.getByRole('button', { name: 'New scene · free' }).click();
  await panel(page).getByRole('button', { name: /^Create project and scene/ }).click();
  const interrupted = sheet(page).getByTestId('creation-interrupted');
  await expect(interrupted.getByRole('status')).toContainText(/Not confirmed · connection lost \d/);
  await expect(interrupted).toContainText('Start blank · Free');
  await expect(interrupted).toContainText('My first project · new');
  expect(await (await context.request.get('/api/projects')).json()).toEqual([]);
  await interrupted.getByRole('button', { name: 'Retry once' }).click();
  await expect(page).toHaveURL(/\/studio\//);
  const projects = await (await context.request.get('/api/projects')).json() as { id: string }[];
  expect(projects).toHaveLength(1);
  expect(await (await context.request.get(`/api/projects/${projects[0].id}/scenes`)).json()).toHaveLength(1);
  await page.reload();
  await expect(page.getByTestId('blockout-empty')).toBeVisible();
});

test('phone: 44 px targets, no sideways scroll, and a keyboard-only pass from the sheet to a saved scene', async ({ page, context }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await fixtureOwner(context, 's353-phone');
  await page.goto('/projects');
  await page.getByRole('button', { name: 'New scene · free' }).focus();
  await page.keyboard.press('Enter');
  await expect(panel(page)).toBeVisible();
  for (const target of [
    panel(page).locator('label').filter({ has: page.getByRole('radio', { name: /Start blank/ }) }),
    panel(page).locator('label').filter({ has: page.getByRole('radio', { name: /Try a sample/ }) }),
    panel(page).getByRole('button', { name: /^Create project and scene/ }),
    panel(page).getByRole('button', { name: /^Cancel/ }),
    panel(page).getByText('More options'),
  ]) expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  // Keyboard only: arrows move within Start from, Enter creates.
  await panel(page).getByRole('radio', { name: /Start blank/ }).focus();
  await page.keyboard.press('ArrowDown');
  await expect(panel(page).getByRole('radio', { name: /Try a sample/ })).toBeChecked();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/studio\//);
  const sceneId = new URL(page.url()).pathname.split('/').pop()!;
  expect(((await (await context.request.get(`/api/scenes/${sceneId}`)).json()) as { objects: unknown[] }).objects).toHaveLength(10);
});
