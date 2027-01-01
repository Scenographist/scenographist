import { expect, test, type Page } from '@playwright/test';
import { openBrief } from './brief-destination';
import { fixtureOwner } from './fixture-auth';
import { brief as briefInSheet, projectName, projectPicker } from './new-scene';

// #514: the dashboard Brief starts only into a known destination. The real
// GET /api/projects is held, failed or answered; typing stays open, the
// button and ⌘/Ctrl+Enter share one guard, and nothing is written, quoted or
// created until the New scene flow sends something.

/** Every non-GET API request the page makes. */
function recordWrites(page: Page) {
  const writes: string[] = [];
  page.on('request', (r) => { if (r.method() !== 'GET' && new URL(r.url()).pathname.startsWith('/api/')) writes.push(`${r.method()} ${new URL(r.url()).pathname}`); });
  return writes;
}
/** Counts New scene flows opened from the page. */
async function countOpens(page: Page) {
  await page.evaluate(() => {
    (window as unknown as { opens: number }).opens = 0;
    window.addEventListener('scenographist:new-scene', () => { (window as unknown as { opens: number }).opens++; });
  });
  return () => page.evaluate(() => (window as unknown as { opens: number }).opens);
}

test('a held project list blocks click and keyboard alike, then the brief starts once in the chosen project', async ({ page, context }) => {
  await fixtureOwner(context, 'b1-project-timing');
  const older = await (await context.request.post('/api/projects', { data: { title: 'Mirror pavilion', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const project = await (await context.request.post('/api/projects', { data: { title: 'Existing recent project', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route(/\/api\/projects(\?|$)/, async (route) => { if (route.request().method() !== 'GET') return route.continue(); const response = await route.fetch(); await held; await route.fulfill({ response }); });
  const writes = recordWrites(page);
  try {
    await page.goto('/dashboard');
    await openBrief(page);
    const region = page.getByRole('region', { name: 'Brief', exact: true });
    const brief = region.getByRole('textbox', { name: 'Brief', exact: true });
    const line = region.getByTestId('brief-destination');
    const start = region.getByRole('button', { name: 'Review brief · free', exact: true });
    const sheet = page.getByRole('dialog', { name: 'New scene' });
    const opens = await countOpens(page);

    // Delayed: typing stays open, no project is assumed, Start explains itself.
    await brief.fill('Hall with a long table, six chairs, two doors and one tall window');
    await expect(line).toHaveAttribute('data-state', 'loading');
    await expect(line).toContainText('Loading projects · no project assumed');
    await expect(region.getByRole('combobox', { name: 'Project', exact: true })).toHaveCount(0);
    await expect(start).toBeDisabled();
    await expect(start).toHaveAccessibleDescription(/The review opens once the project list loads/);
    await expect(region.getByTestId('brief-start-reason')).toHaveText('The review opens once the project list loads and a project is chosen. Your text is kept.');
    await brief.press('ControlOrMeta+Enter');
    await start.click({ force: true });
    await expect(sheet).toHaveCount(0);
    expect(await opens()).toBe(0);

    // Resolved: the most recent project is chosen, the text is intact.
    release();
    const select = region.getByRole('combobox', { name: 'Project', exact: true });
    await expect(select).toHaveValue(project.id);
    await expect(line).toContainText('most recent');
    await expect(brief).toHaveValue('Hall with a long table, six chairs, two doors and one tall window');
    await expect(region.getByTestId('brief-start-reason')).toHaveCount(0);

    // An explicit pick is what starts; a rapid double submit opens one flow.
    await select.selectOption(older.id);
    await expect(line).toContainText('chosen');
    await start.dblclick();
    await briefInSheet(page);
    await expect(projectPicker(page)).toHaveValue(older.id);
    expect(await opens()).toBe(1);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await brief.focus();
    await brief.press('ControlOrMeta+Enter');
    await briefInSheet(page);
    await expect(projectPicker(page)).toHaveValue(older.id);
    expect(await opens()).toBe(2);
    // No mutation, quote or model request: the model is unavailable here.
    expect(writes).toEqual([]);
  } finally { release(); }
});

for (const width of [1440, 390]) {
  test(`a failed project list picks no project, and Retry recovers without losing the brief at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await fixtureOwner(context, `project-timing-failure-${width}`);
    const project = await (await context.request.post('/api/projects', { data: { title: 'Orbital Opera, main stage', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
    await page.route(/\/api\/projects(\?|$)/, (route) => route.request().method() === 'GET'
      ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic outage' }) })
      : route.continue(), { times: 1 });
    const writes = recordWrites(page);
    await page.goto('/dashboard');
    await openBrief(page);
    const region = page.getByRole('region', { name: 'Brief', exact: true });
    const brief = region.getByRole('textbox', { name: 'Brief', exact: true });
    const line = region.getByTestId('brief-destination');
    const start = region.getByRole('button', { name: 'Review brief · free', exact: true });
    const sheet = page.getByRole('dialog', { name: 'New scene' });
    await brief.fill('Three-room harbour exhibition, arrival stays dim, with one low bench in each room');
    await expect(line).toHaveAttribute('data-state', 'failed');
    await expect(line.getByRole('alert')).toContainText("Couldn't load projects");
    // No implicit project after an error: neither a list pick nor a new project.
    await expect(region.getByRole('combobox', { name: 'Project', exact: true })).toHaveCount(0);
    await expect(region.getByTestId('input-new-project-name')).toHaveCount(0);
    await expect(start).toBeDisabled();
    await expect(region.getByTestId('brief-start-reason')).toHaveText('The review needs a project. Retry, then choose one. Your text is kept.');
    await brief.press('ControlOrMeta+Enter');
    await expect(sheet).toHaveCount(0);

    const retry = line.getByRole('button', { name: 'Retry' });
    if (width === 390) {
      for (const target of [retry, start]) expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    // P reaches the project line's control, here Retry.
    await brief.blur();
    await page.keyboard.press('p');
    await expect(retry).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(region.getByRole('combobox', { name: 'Project', exact: true })).toHaveValue(project.id);
    await expect(brief).toHaveValue('Three-room harbour exhibition, arrival stays dim, with one low bench in each room');
    await expect(start).toBeEnabled();
    expect(writes).toEqual([]);
  });
}

test('a confirmed empty list names the new project before the action, and cancelling creates nothing', async ({ page, context }) => {
  await fixtureOwner(context, 'project-timing-empty');
  expect(await (await context.request.get('/api/projects')).json()).toEqual([]);
  const writes = recordWrites(page);
  await page.goto('/dashboard');
  await openBrief(page);
  const region = page.getByRole('region', { name: 'Brief', exact: true });
  const brief = region.getByRole('textbox', { name: 'Brief', exact: true });
  const line = region.getByTestId('brief-destination');
  const sheet = page.getByRole('dialog', { name: 'New scene' });
  await expect(line).toHaveAttribute('data-state', 'new');
  await expect(line).toContainText('No projects yet · confirmed');
  await brief.fill('Hall with a long table, six chairs, two doors and one tall window');
  const name = region.getByRole('textbox', { name: 'New project name' });
  await expect(name).toHaveValue('Hall with a long table, six chairs, two doors and ');
  await name.fill('Harbour light exhibition');
  const start = region.getByRole('button', { name: 'Review brief · free', exact: true });
  await expect(start).toBeEnabled();
  await name.fill('');
  await expect(start).toBeDisabled();
  await expect(region.getByTestId('brief-start-reason')).toContainText('Name the new project first.');
  await name.fill('Harbour light exhibition');
  const opens = await countOpens(page);
  await start.dblclick();
  await briefInSheet(page);
  await expect(projectPicker(page)).toHaveValue('new');
  await expect(projectName(page)).toHaveValue('Harbour light exhibition');
  expect(await opens()).toBe(1);
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  // No orphan and no charge on cancel.
  expect(await (await context.request.get('/api/projects')).json()).toEqual([]);
  expect(writes).toEqual([]);
  await expect(brief).toHaveValue('Hall with a long table, six chairs, two doors and one tall window');
});
