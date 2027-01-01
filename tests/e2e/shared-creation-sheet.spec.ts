import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { blankButton, brief, briefField, byEnter, chooseProject, expectProject, form, listParts, openForm, projectName, sampleButton, sceneName, sheet, startBlank, toReview, trySample } from './new-scene';

// #353: Projects, Scenes (dashboard) and Studio open one shared creation
// sheet. Start blank and Try a sample are both free; one action opens one
// saved scene, Cancel leaves no orphan, reload shows that scene and no
// priced request is sent.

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

test('every entry opens the same free sheet; closing writes nothing; one press on the free sample creates one saved scene that survives reload', async ({ page, context }) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 's353-entries');
  await countOpens(page);
  const writes = watchWrites(page);
  const entries: [string, () => Promise<void>][] = [
    ['Projects button', async () => { await page.goto('/projects'); await page.getByRole('button', { name: 'New scene · free' }).click(); }],
    ['Projects N', async () => { await page.goto('/projects'); await page.getByRole('button', { name: 'New scene · free' }).waitFor(); await page.keyboard.press('n'); }],
    // #362: a newcomer's Scenes page offers Start blank beside Try a sample.
    ['Scenes', async () => { await page.goto('/dashboard'); await page.getByTestId('first-run').getByRole('button', { name: /^Start blank/ }).click(); }],
    ['The old Studio address', async () => { await page.goto('/studio'); await page.getByTestId('first-run').getByRole('button', { name: /^Start blank/ }).click(); }],
  ];
  for (const [name, enter] of entries) {
    await enter();
    await expect(form(page), name).toBeVisible();
    // Each entry loads its page afresh and dispatches the one shared open event once.
    expect(await opens(page), name).toBe(1);
    // Zero projects: a new one is named and made with the scene. Both ways to a scene are free.
    await expect(projectName(page)).toHaveValue('My first project');
    await expect(blankButton(page)).toBeEnabled();
    await expect(sampleButton(page)).toBeEnabled();
    await expect(briefField(page)).toHaveValue('');
    await sheet(page).getByRole('button', { name: 'Close', exact: true }).click();
    await expect(sheet(page)).toHaveCount(0);
  }
  expect(writes).toEqual([]);
  expect(await (await context.request.get('/api/projects')).json()).toEqual([]);

  await page.goto('/projects');
  await page.getByRole('button', { name: 'New scene · free' }).click();
  await projectName(page).fill('Synthetic sample project');
  await trySample(page, (create) => create.dblclick());
  await expect(page).toHaveURL(/\/studio\//);
  const sceneId = new URL(page.url()).pathname.split('/').pop()!;
  // Sample rooms are dressable, so Studio quotes a price with POST …/estimate.
  // That quote creates no job and charges nothing.
  await expect(page.getByRole('treeitem', { name: /^Arrival Hide/ })).toBeVisible();
  expect(writes.filter((write) => write !== `POST /api/scenes/${sceneId}/estimate`)).toEqual(['POST /api/scenes/create']);
  const projects = await (await context.request.get('/api/projects')).json() as { id: string; title: string }[];
  expect(projects.map((p) => p.title)).toEqual(['Synthetic sample project']);
  const scenes = await (await context.request.get(`/api/projects/${projects[0].id}/scenes`)).json() as { id: string; title: string }[];
  expect(scenes.map((s) => [s.id, s.title])).toEqual([[sceneId, 'Harbour light exhibition']]);
  await page.reload();
  for (const room of ['Arrival', 'Archive', 'Reveal']) await expect(page.getByRole('treeitem', { name: new RegExp(`^${room} Hide`) })).toBeVisible();
  expect(await (await context.request.get(`/api/scenes/${sceneId}/jobs`)).json()).toBeNull();
  const usage = await (await context.request.get('/api/usage/scenes')).json() as { rows: { sceneId: string; credits: number | null }[] };
  expect(usage.rows.find((r) => r.sceneId === sceneId)).toMatchObject({ credits: null });
});

test('several projects: the most recent is selected, another can be chosen, Enter on Start blank creates and Esc returns focus to New scene', async ({ page, context }) => {
  test.setTimeout(90_000);
  await fixtureOwner(context, 's353-several');
  const make = async (title: string) => (await (await context.request.post('/api/projects', { data: { title, category: 'stage-design', chatType: 'concept' } })).json()) as { id: string };
  const older = await make('Synthetic harbour exhibition');
  await make('Synthetic mirror pavilion');
  const writes = watchWrites(page);
  await page.goto('/projects');
  const opener = page.getByTestId('button-new-scene-header');
  await opener.click();
  await expectProject(page, 'Synthetic mirror pavilion');
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(opener).toBeFocused();
  expect(writes).toEqual([]);

  await opener.click();
  await chooseProject(page, older.id);
  await expectProject(page, 'Synthetic harbour exhibition');
  const name = await sceneName(page);
  await name.fill('Synthetic second scene');
  // Enter in a field makes nothing; the button does.
  await name.press('Enter');
  await expect(form(page)).toBeVisible();
  expect(writes).toEqual([]);
  await startBlank(page, byEnter);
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
  await startBlank(page);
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
  await expect(form(page)).toBeVisible();
  for (const target of [
    blankButton(page),
    sampleButton(page),
    ...await form(page).getByRole('group', { name: 'Or start from' }).getByRole('button').all(),
    form(page).getByRole('button', { name: 'Review brief · free' }),
    form(page).getByText('More options'),
  ]) expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  // Keyboard only: from the brief, Tab reaches the free sample, and Enter on it creates.
  await expect(briefField(page)).toBeFocused();
  for (let tabs = 0; tabs < 12 && !(await sampleButton(page).evaluate((el) => el === document.activeElement)); tabs++) await page.keyboard.press('Tab');
  await expect(sampleButton(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/studio\//);
  const sceneId = new URL(page.url()).pathname.split('/').pop()!;
  expect(((await (await context.request.get(`/api/scenes/${sceneId}`)).json()) as { objects: unknown[] }).objects).toHaveLength(10);
});

test('typed words stay: an old parts list never takes their place, and the free sample leaves them as a draft', async ({ page, context }) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 's353-words-stay');
  const make = async (title: string) => (await (await context.request.post('/api/projects', { data: { title, category: 'stage-design', chatType: 'concept' } })).json()) as { id: string };
  const older = await make('Synthetic older hall');
  await make('Synthetic newer hall');
  // An unfinished list in the older project.
  await openForm(page);
  await chooseProject(page, older.id);
  await listParts(page, 'manual');
  await sheet(page).getByLabel('Element 1', { exact: true }).fill('Old bench');
  await sheet(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(sheet(page)).toHaveCount(0);

  const words = 'A private hall with one long table.';
  await page.getByTestId('button-new-scene-header').click();
  await expectProject(page, 'Synthetic newer hall');
  await (await brief(page)).fill(words);
  await chooseProject(page, older.id);
  await sheet(page).getByRole('button', { name: 'Open the unfinished parts list' }).click();
  await expect(sheet(page).getByLabel('Element 1', { exact: true })).toHaveValue('Old bench');
  await expect(await brief(page)).toHaveValue(words);
  // The review offers that list too, before a new one could take its place.
  await toReview(page);
  await expect(sheet(page).getByRole('button', { name: 'List the parts yourself · free' })).toHaveCount(0);
  await sheet(page).getByRole('button', { name: 'Open the unfinished parts list' }).click();
  await expect(sheet(page).getByLabel('Element 1', { exact: true })).toHaveValue('Old bench');
  await brief(page);

  // The sample opens after a template smaller than its rooms. It carries none of the words, and they wait on Scenes, also after a reload.
  const sent = page.waitForRequest((r) => r.url().endsWith('/api/scenes/create'));
  await form(page).getByRole('button', { name: /^Fair stand/ }).click();
  await trySample(page);
  expect((await sent).postData()).not.toContain('private hall');
  await expect(page).toHaveURL(/\/studio\//);
  await page.goto('/dashboard');
  await expect(page.getByTestId('input-brief')).toHaveValue(words);
});
