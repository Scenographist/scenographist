import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { strFromU8, unzipSync } from 'fflate';
import { openBrief } from './brief-destination';
import { fixtureOwner } from './fixture-auth';

// Starting a scene (#353, #362, #514): the sample takes every step the page
// names, a brief stays with its scene and with this device, Start is in
// view when the brief opens, and a new scene has a free name and opens in Plan.
// Studio opens in Guided, as it does for a newcomer.
test.use({ storageState: { cookies: [], origins: [] } });

const BRIEF = 'INT. SYNTHETIC HALL, NIGHT. A circular stage about 14 m across sits under a floating ring truss, with three stepped platforms upstage for a chorus of twelve and two towers at the edges. Last words of the brief.';
const sizes = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
const sheetOf = (page: Page) => page.getByRole('dialog', { name: 'New scene' });
const briefOf = (page: Page) => page.getByRole('region', { name: 'Brief', exact: true });
const project = async (context: BrowserContext, title: string) =>
  await (await context.request.post('/api/projects', { data: { title, category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
const sceneId = (page: Page) => new URL(page.url()).pathname.split('/').pop()!;
const scene = async (context: BrowserContext, id: string) => await (await context.request.get(`/api/scenes/${id}`)).json();

for (const size of sizes) {
  test(`each of the six lines beside the sample can be done as worded at ${size.width}`, async ({ page, context }) => {
    test.setTimeout(180_000);
    await page.setViewportSize(size);
    await fixtureOwner(context, `start-sample-${size.width}`);
    const paid: string[] = [];
    page.on('request', (r) => {
      const path = new URL(r.url()).pathname;
      if (r.method() === 'POST' && (/^\/api\/(breakdowns|generate|generations|jobs|images)(\/|$)/.test(path) || path.startsWith('/api/stripe/'))) paid.push(path);
    });
    await page.goto('/dashboard');
    const steps = page.getByRole('list', { name: 'First scene steps' }).getByRole('listitem');
    await expect(steps).toHaveText([
      /Open the sample · Try a sample · ↵$/, /One edit: widen Opening B to 2\.20 m · Adjust · Length$/, /Undo it · Undo scene edit · ⌘Z$/,
      /Saved as you go · Studio header$/, /Reopen from Scenes · Resume$/, /Hand off a revision · Studio · Export$/,
    ]);
    // 1 · Try a sample has focus, so Enter opens the sheet on it.
    await expect(page.getByTestId('button-try-sample')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(sheetOf(page).getByRole('radio', { name: /Try a sample/ })).toBeChecked();
    await sheetOf(page).getByRole('button', { name: /^Create project and scene/ }).click();
    await expect(page).toHaveURL(/\/studio\//);
    const id = sceneId(page);
    const widthOfB = async () => (await scene(context, id)).objects.find((o: { name: string }) => o.name === 'Opening B').size.width;
    expect(await widthOfB()).toBe(2);
    // 2 · Opening B, Adjust, Length.
    await page.getByRole('option', { name: /^Opening B/ }).click();
    const panel = page.getByRole('complementary', { name: 'Opening B size and position' });
    if (!await panel.isVisible()) await page.getByRole('button', { name: /^Adjust/ }).click();
    const length = panel.getByRole('textbox', { name: 'Length', exact: true });
    await length.fill('2.20 m'); await length.press('Enter');
    await expect.poll(widthOfB).toBe(2.2);
    await expect(page.getByText(/Edit rolled back/)).toHaveCount(0);
    // 3 · ⌘Z, away from the text field.
    await panel.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('button', { name: /^Undo scene edit/ })).toBeEnabled();
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(widthOfB).toBe(2);
    // 4 · The header says it is saved.
    await expect(page.getByTestId('guided-save-state')).toHaveText(/All changes saved/);
    // 5 · Back on Scenes, Resume opens the same scene.
    await page.goto('/dashboard');
    await page.getByTestId('resume').getByRole('link', { name: /^Resume/ }).click();
    await expect(page).toHaveURL(new RegExp(`/studio/${id}$`));
    // 6 · Export, from Studio, down to a file that names the route's stops.
    // Export stands in the header, or in Scene tools where the layout keeps it there.
    const exporting = page.getByRole('button', { name: /^Export/ }).first(), tools = page.getByRole('button', { name: /^Scene tools/ });
    await expect(exporting.or(tools).first()).toBeVisible();
    if (!await exporting.isVisible()) await tools.click();
    await exporting.click();
    const dialog = page.getByRole('dialog', { name: 'Export', exact: true });
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    const zip = dialog.getByRole('button', { name: 'Download ZIP', exact: true });
    await expect(zip).toBeEnabled({ timeout: 60_000 });
    const download = page.waitForEvent('download');
    await zip.click();
    const files = unzipSync(await readFile((await (await download).path())!));
    const route = strFromU8(files[Object.keys(files).find((path) => path.endsWith('experience/visitor-route.csv'))!]).trim().split('\r\n');
    expect(route).toHaveLength(4);
    for (const [i, room] of ['Arrival', 'Archive', 'Reveal'].entries()) expect(route[i + 1]).toContain(room);
    // The openings are ways through: the route keeps its clear width.
    const below = route[0].split(',').indexOf('"Clearance below target"');
    expect(route.slice(1).map((line) => line.split(',')[below])).toEqual(['"no"', '"no"', '"no"']);
    expect(paid).toEqual([]);
  });

  test(`opening the brief brings Start, its reason and the project line into view at ${size.width}`, async ({ page, context }) => {
    await page.setViewportSize(size);
    await fixtureOwner(context, `start-view-${size.width}`);
    await page.goto('/dashboard');
    const inView = async (state: string) => {
      const brief = briefOf(page);
      await expect(brief.getByTestId('brief-destination')).toHaveAttribute('data-state', state);
      await expect(brief.getByTestId('input-brief')).toBeFocused();
      for (const part of [brief.getByTestId('input-brief'), brief.getByTestId('brief-destination'), brief.getByTestId('button-start-breakdown'), ...(state === 'chosen' ? [] : [brief.getByTestId('brief-start-reason')])])
        await expect(part).toBeInViewport({ ratio: 1 });
      // In view means clear of the row that stays: it does not cover the text.
      const text = (await brief.getByTestId('input-brief').boundingBox())!, actions = (await brief.getByTestId('brief-actions').boundingBox())!;
      expect(text.y + text.height).toBeLessThanOrEqual(actions.y);
    };
    // First run: no project, an empty brief.
    await expect(page.getByTestId('first-run')).toBeVisible();
    await openBrief(page);
    await inView('new');
    // Returning: a scene and its project.
    const { id } = await project(context, 'Synthetic pavilion');
    await context.request.post(`/api/projects/${id}/scenes`, { data: { title: 'Entry court', discipline: 'stage', bounds: { width: 12, depth: 8, height: 4 } } });
    await page.reload();
    await expect(page.getByTestId('resume')).toBeVisible();
    await openBrief(page);
    await inView('chosen');
  });

  test(`an empty scene started from a brief keeps all of it, readable in Studio, at ${size.width}`, async ({ page, context }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(size);
    await fixtureOwner(context, `start-brief-${size.width}`);
    await page.goto('/dashboard');
    await openBrief(page);
    await briefOf(page).getByTestId('input-brief').fill(BRIEF);
    await briefOf(page).getByTestId('button-start-breakdown').click();
    await sheetOf(page).getByRole('button', { name: 'Create empty scene' }).click();
    await expect(page).toHaveURL(/\/studio\//);
    const id = sceneId(page);
    expect(JSON.stringify(await scene(context, id))).not.toContain('Last words');
    const more = page.getByTestId('button-more');
    if (size.width < 768) { await more.click(); await page.getByTestId('menu-scene-brief').click(); }
    else await page.getByTestId('button-scene-brief').click();
    const reading = page.getByRole('dialog', { name: 'Scene brief' });
    await expect(reading.getByTestId('scene-brief-text')).toHaveText(BRIEF);
    await page.keyboard.press('Escape');
    await expect(reading).toHaveCount(0);
    await expect(size.width < 768 ? more : page.getByTestId('button-scene-brief')).toBeFocused();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    // #353: with nothing in it yet, it opens in Plan; 3D is still one press away.
    const view = page.getByRole('group', { name: 'View' });
    await expect(view.getByRole('button', { name: 'Plan' })).toHaveAttribute('aria-pressed', 'true');
    await view.getByRole('button', { name: '3D' }).click();
    await expect(view.getByRole('button', { name: '3D' })).toHaveAttribute('aria-pressed', 'true');
    // Used, so the device no longer holds it.
    await page.goto('/dashboard');
    await openBrief(page);
    await expect(briefOf(page).getByTestId('input-brief')).toHaveValue('');
  });
}

const emptyScene = async (context: BrowserContext, projectId: string, title: string, brief?: string) =>
  await (await context.request.post('/api/scenes/create', { data: { requestId: crypto.randomUUID(), project: { kind: 'existing', id: projectId }, title, discipline: 'stage', bounds: { width: 12, depth: 8, height: 4 }, ...(brief ? { brief } : {}) } })).json() as { id: string };

test('a scene with a brief leaves the top bar its workspace chooser at every width', async ({ page, context }) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 'start-top-bar');
  const { id } = await project(context, 'Synthetic pavilion');
  const plain = await emptyScene(context, id, 'Without'), briefed = await emptyScene(context, id, 'With', BRIEF);
  const chooser = page.getByTestId('button-workspace-chooser');
  const button = page.getByTestId('button-scene-brief');
  const widths: Record<string, number[]> = {};
  for (const made of [plain, briefed]) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/studio/${made.id}`);
    await expect(page.getByRole('button', { name: /^Takes/ }).first()).toBeVisible();
    await expect(page.getByTestId('button-more')).toHaveText(made === briefed ? /scene brief/ : /^(?!.*scene brief)/);
    widths[made.id] = [];
    for (const width of [320, 360, 390, 640, 768, 834, 899, 900, 1024]) {
      await page.setViewportSize({ width, height: 844 });
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      const box = (await chooser.boundingBox())!;
      widths[made.id].push(Math.round(box.width));
      expect(box.width, `${width}`).toBeGreaterThanOrEqual(44);
      await chooser.click({ trial: true });
      await expect(button).toBeVisible({ visible: made === briefed && width >= 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width}`).toBe(true);
    }
  }
  // Below 900 px the brief is in More, so the workspace name keeps all of its room.
  expect(widths[briefed.id].slice(0, 7)).toEqual(widths[plain.id].slice(0, 7));
  await page.setViewportSize({ width: 834, height: 1112 });
  const more = page.getByTestId('button-more');
  await expect(more).toHaveAccessibleName('More: scene brief, apps, draw, voice, jobs, account');
  await more.click();
  await expect(page.getByTestId('menu-scene-brief')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('scene-brief-text')).toHaveText(BRIEF);
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
});

test('opening a scene, with or without a brief, asks nothing about a brief until it is opened', async ({ page, context }) => {
  await fixtureOwner(context, 'start-brief-requests');
  const { id } = await project(context, 'Synthetic pavilion');
  const asked: string[] = [];
  page.on('request', request => { const { pathname } = new URL(request.url()); if (pathname.startsWith('/api/')) asked.push(pathname); });
  const briefReads = () => asked.filter(path => path.endsWith('/brief'));
  for (const text of [undefined, BRIEF]) {
    const made = await emptyScene(context, id, text ? 'With' : 'Without', text);
    asked.length = 0;
    await page.goto(`/studio/${made.id}`);
    await expect(page.getByRole('button', { name: /^Takes/ }).first()).toBeVisible();
    const button = page.getByTestId('button-scene-brief');
    if (text) await expect(button).toBeVisible();
    await page.waitForLoadState('networkidle');
    await expect(button).toHaveCount(text ? 1 : 0);
    expect(asked).toContain(`/api/scenes/${made.id}`);
    expect(briefReads()).toEqual([]);
    if (!text) continue;
    for (let opened = 0; opened < 2; opened++) {
      await button.click();
      await expect(page.getByTestId('scene-brief-text')).toHaveText(BRIEF);
      await page.keyboard.press('Escape');
      await expect(button).toBeFocused();
    }
    expect(briefReads()).toEqual([`/api/scenes/${made.id}/brief`]);
  }
});

test('no control of the brief takes focus behind the row that stays in view', async ({ page, context }) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 'start-focus');
  await project(context, 'Synthetic pavilion');
  await page.goto('/dashboard');
  await openBrief(page);
  await briefOf(page).getByTestId('input-brief').fill(BRIEF);
  for (const [width, height, text] of [[390, 664, 16], [360, 640, 16], [320, 844, 16], [390, 844, 16], [640, 520, 16], [1440, 900, 16], [390, 664, 20]] as const) {
    await page.setViewportSize({ width, height });
    await page.reload();
    await page.addStyleTag({ content: `html { font-size: ${text}px }` });
    await page.getByRole('heading', { name: 'Scenes', exact: true }).scrollIntoViewIfNeeded();
    const start = briefOf(page).getByTestId('button-start-breakdown');
    await expect(start).toBeEnabled();
    await expect(page.getByTestId('first-run')).toBeVisible();
    await briefOf(page).getByRole('button', { name: 'Clear draft' }).focus();
    let stops = 0;
    for (; stops < 20; stops++) {
      const covered = await page.evaluate(() => {
        const at = document.activeElement!, row = document.querySelector('[data-testid="brief-actions"]')!;
        if (row.contains(at)) return null;
        const a = at.getBoundingClientRect(), r = row.getBoundingClientRect();
        return a.bottom > r.top + 1 ? `${at.textContent || at.tagName} ends at ${a.bottom}, the row starts at ${r.top}` : '';
      });
      if (covered === null) break;
      expect(covered, `${width}x${height} at ${text}px`).toBe('');
      await page.keyboard.press('Tab');
    }
    expect(stops).toBeGreaterThan(5);
    // Focus went on into the row, and the row did not take the page with it.
    await expect(start).toBeInViewport({ ratio: 1 });
  }
});

test('a scene made without writing a brief has none to show', async ({ page, context }) => {
  await fixtureOwner(context, 'start-no-brief');
  const { id } = await project(context, 'Synthetic pavilion');
  await page.goto('/projects/new');
  const sheet = sheetOf(page);
  await sheet.getByText('More options').click();
  await sheet.getByRole('button', { name: 'Write a brief instead' }).click();
  await sheet.getByRole('combobox', { name: 'Project', exact: true }).selectOption(id);
  await sheet.getByRole('button', { name: 'Write rows manually' }).click();
  await expect(sheet.getByText('Draft breakdown · every cell is editable')).toBeVisible();
  await expect(sheet.getByText('Manual scene elements')).toHaveCount(0);
  await expect(sheet.getByText('No model call for an empty scene', { exact: true })).toBeVisible();
  await sheet.getByRole('button', { name: 'Create empty scene' }).click();
  await expect(page).toHaveURL(/\/studio\//);
  expect(await (await context.request.get(`/api/scenes/${sceneId(page)}/brief`)).json()).toEqual({ brief: null });
  await expect(page.getByTestId('button-scene-brief')).toHaveCount(0);
});

const PLAN = { name: 'plan.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') };

test('an empty scene says it leaves the reference image, which stays in the composer', async ({ page, context }) => {
  await fixtureOwner(context, 'start-reference');
  await project(context, 'Synthetic pavilion');
  await page.goto('/dashboard');
  await openBrief(page);
  await briefOf(page).getByTestId('input-brief').fill(BRIEF);
  await briefOf(page).getByTestId('input-reference').setInputFiles(PLAN);
  await expect(briefOf(page).getByText('plan.png')).toBeVisible();
  await briefOf(page).getByTestId('button-start-breakdown').click();
  await expect(sheetOf(page).getByText('No model call for an empty scene · the brief is kept with it · its reference image is not attached')).toBeVisible();
  await sheetOf(page).getByRole('button', { name: 'Create empty scene' }).click();
  await expect(page).toHaveURL(/\/studio\//);
  await page.goto('/dashboard');
  await expect(briefOf(page).getByText('plan.png')).toBeVisible();
  await expect(briefOf(page).getByTestId('input-brief')).toHaveValue('');
});

test('a brief edited in the sheet and saved after a lost reply and a reload is not offered again', async ({ page, context }) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 'start-edited');
  await project(context, 'Synthetic pavilion');
  await page.goto('/dashboard');
  await openBrief(page);
  await briefOf(page).getByTestId('input-brief').fill(BRIEF);
  await briefOf(page).getByTestId('button-start-breakdown').click();
  const edited = `${BRIEF} And one more stair.`;
  await sheetOf(page).getByLabel('Design brief or script page').fill(edited);
  await page.route('**/api/scenes/create', route => route.abort());
  await sheetOf(page).getByRole('button', { name: 'Create empty scene' }).click();
  await expect(sheetOf(page).getByRole('alert')).toContainText('not acknowledged');
  await page.unroute('**/api/scenes/create');
  await page.reload();
  // Until the scene exists the composer still has it, as it was last written.
  await expect(briefOf(page).getByTestId('input-brief')).toHaveValue(edited);
  await page.getByRole('button', { name: 'Continue scene' }).click();
  await sheetOf(page).getByRole('button', { name: /^Retry/ }).click();
  await expect(page).toHaveURL(/\/studio\//);
  expect(await (await context.request.get(`/api/scenes/${sceneId(page)}/brief`)).json()).toEqual({ brief: edited });
  await page.goto('/dashboard');
  await openBrief(page);
  await expect(briefOf(page).getByTestId('input-brief')).toHaveValue('');
});

test('a brief whose place another tab took says so, until it is edited again', async ({ page, context }) => {
  await fixtureOwner(context, 'start-tabs');
  await project(context, 'Synthetic pavilion');
  await page.goto('/dashboard');
  await openBrief(page);
  const kept = briefOf(page).getByTestId('brief-kept');
  await briefOf(page).getByTestId('input-brief').fill(BRIEF);
  await expect(kept).toHaveText(/^Draft kept/);
  const other = await context.newPage();
  await other.goto('/dashboard');
  await expect(briefOf(other).getByTestId('input-brief')).toHaveValue(BRIEF);
  await expect(kept).toHaveText(/^Draft kept/);
  await briefOf(other).getByTestId('input-brief').fill('Another hall.');
  await expect(kept).toHaveText('Draft not kept · changed in another tab');
  // Hiding the brief here is no edit: it does not take the draft back.
  await page.getByTestId('button-from-brief').click();
  await expect(briefOf(other).getByTestId('brief-kept')).toHaveText(/^Draft kept/);
  await openBrief(page);
  await briefOf(page).getByTestId('input-brief').fill(`${BRIEF} Edited here.`);
  await expect(kept).toHaveText(/^Draft kept/);
  await expect(briefOf(other).getByTestId('brief-kept')).toHaveText('Draft not kept · changed in another tab');
  // Clearing the text there is not a clear of the one kept here.
  await briefOf(other).getByRole('button', { name: 'Clear draft' }).click();
  await expect(briefOf(other).getByTestId('input-brief')).toHaveValue('');
  await page.reload();
  await expect(briefOf(page).getByTestId('input-brief')).toHaveValue(`${BRIEF} Edited here.`);
});

test('the proposed name waits for the names in use, and a list that fails is said', async ({ page, context }) => {
  await fixtureOwner(context, 'start-name-slow');
  const { id } = await project(context, 'Synthetic pavilion');
  await emptyScene(context, id, 'Scene 1');
  let answer = () => {};
  const held = new Promise<void>(resolve => { answer = resolve; });
  await page.route('**/api/dashboard/scenes', async route => { await held; await route.continue(); });
  await page.goto('/projects/new');
  const sheet = sheetOf(page), name = sheet.getByLabel('Scene name'), create = sheet.getByRole('button', { name: /^Create scene/ });
  await expect(sheet.getByTestId('creation-destination')).toHaveText('Synthetic pavilion');
  await expect(name).toHaveValue('');
  await expect(sheet.getByText('Reading the names in use')).toBeVisible();
  await expect(create).toBeDisabled();
  // A typed name does not wait for the list.
  await name.fill('Entry court');
  await expect(create).toBeEnabled();
  await page.goto('/projects/new');
  await expect(name).toHaveValue('');
  // It arrives while the field is in use: what is typed next takes its place.
  await name.focus();
  answer();
  await expect(name).toHaveValue('Scene 2');
  await expect(create).toBeEnabled();
  await page.keyboard.type('Entry court');
  await expect(name).toHaveValue('Entry court');
  await page.unroute('**/api/dashboard/scenes');
  await page.route('**/api/dashboard/scenes', route => route.fulfill({ status: 503, json: { error: 'down' } }));
  await page.goto('/projects/new');
  await expect(sheet.getByText('this one may already be taken')).toBeVisible();
  await expect(create).toBeEnabled();
});

test('a typed brief survives a reload, is cleared by the person, and never reaches another account', async ({ page, context }) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 'start-draft-a');
  await project(context, 'Newer pavilion');
  const older = await project(context, 'Synthetic pavilion');
  await project(context, 'Newest pavilion');
  await page.goto('/dashboard');
  await openBrief(page);
  const box = briefOf(page).getByTestId('input-brief');
  await box.fill(BRIEF);
  await briefOf(page).getByRole('combobox', { name: 'Project', exact: true }).selectOption(older.id);
  await briefOf(page).getByTestId('input-reference').setInputFiles(PLAN);
  await expect(briefOf(page).getByText('plan.png')).toBeVisible();
  await expect(briefOf(page).getByTestId('brief-kept')).toHaveText(/^Draft kept .+ · this device$/);
  await page.reload();
  // It was showing, so it shows again, with the same text, reference and project.
  await expect(box).toHaveValue(BRIEF);
  await expect(briefOf(page).getByText('plan.png')).toBeVisible();
  await expect(briefOf(page).getByRole('combobox', { name: 'Project', exact: true })).toHaveValue(older.id);

  // The same browser signs in as someone else.
  const first = await context.cookies();
  await context.clearCookies();
  await fixtureOwner(context, 'start-draft-b');
  await page.reload();
  await expect(page.getByTestId('first-run')).toBeVisible();
  await openBrief(page);
  await expect(box).toHaveValue('');
  expect(await page.locator('body').innerText()).not.toContain('SYNTHETIC HALL');
  await context.clearCookies();
  await context.addCookies(first);
  await page.reload();
  await expect(box).toHaveValue(BRIEF);

  // Clear is the person's, can be taken back at once, and holds across a reload.
  await briefOf(page).getByRole('button', { name: 'Clear draft' }).click();
  await expect(box).toHaveValue('');
  await briefOf(page).getByRole('button', { name: 'Undo clear' }).click();
  await expect(box).toHaveValue(BRIEF);
  await briefOf(page).getByRole('button', { name: 'Clear draft' }).click();
  await page.reload();
  await openBrief(page);
  await expect(box).toHaveValue('');
});

test('a brief for a project deleted elsewhere asks for another, keeps the text and creates nothing', async ({ page, context }) => {
  await fixtureOwner(context, 'start-removed');
  const kept = await project(context, 'Synthetic pavilion');
  for (const action of ['Write rows manually', 'Create empty scene']) {
    const gone = await project(context, 'Removed elsewhere');
    await page.goto('/dashboard');
    await openBrief(page);
    const line = briefOf(page).getByRole('combobox', { name: 'Project', exact: true });
    await line.selectOption(gone.id);
    await briefOf(page).getByTestId('input-brief').fill(BRIEF);
    expect((await context.request.delete(`/api/projects/${gone.id}`)).ok()).toBe(true);
    await briefOf(page).getByTestId('button-start-breakdown').click();
    const sheet = sheetOf(page), choice = sheet.getByRole('combobox', { name: 'Project', exact: true });
    await sheet.getByRole('button', { name: action }).click();
    await expect(sheet.getByRole('alert')).toContainText('Choose another destination');
    await expect(choice).toHaveValue('');
    await expect(choice.locator('option:checked')).toHaveText('Choose again');
    await expect(choice.locator(`option[value="${gone.id}"]`)).toHaveCount(0);
    await expect(sheet.getByLabel('Design brief or script page')).toHaveValue(BRIEF);
    expect((await (await context.request.get('/api/projects')).json()).map((p: { id: string }) => p.id)).toEqual([kept.id]);
    await page.keyboard.press('Escape');
    // The page behind it asks again as well.
    await expect(briefOf(page).getByTestId('brief-destination')).toHaveAttribute('data-state', 'reselect');
  }
  await briefOf(page).getByRole('combobox', { name: 'Project', exact: true }).selectOption(kept.id);
  await briefOf(page).getByTestId('button-start-breakdown').click();
  await sheetOf(page).getByRole('button', { name: 'Create empty scene' }).click();
  await expect(page).toHaveURL(/\/studio\//);
  expect((await scene(context, sceneId(page))).projectId).toBe(kept.id);
});

test('the proposed scene name is free in the chosen project, and a typed name is kept', async ({ page, context }) => {
  await fixtureOwner(context, 'start-name');
  const one = await project(context, 'One scene'), none = await project(context, 'No scene');
  await context.request.post(`/api/projects/${one.id}/scenes`, { data: { title: 'Entry court', discipline: 'stage', bounds: { width: 12, depth: 8, height: 4 } } });
  await page.goto('/projects/new');
  const sheet = sheetOf(page), name = sheet.getByLabel('Scene name');
  await sheet.getByRole('button', { name: 'Change' }).click();
  const destination = sheet.getByRole('combobox', { name: 'Project', exact: true });
  await destination.selectOption(one.id);
  await expect(name).toHaveValue('Scene 2');
  await destination.selectOption(none.id);
  await expect(name).toHaveValue('Scene 1');
  await destination.selectOption(one.id);
  await sheet.getByRole('button', { name: /^Create scene/ }).click();
  await expect(page).toHaveURL(/\/studio\//);
  expect((await scene(context, sceneId(page))).title).toBe('Scene 2');
  // The next one, from Studio, counts on.
  await expect(page.getByRole('region', { name: 'Guided Studio' })).toBeVisible();
  await page.keyboard.press('n');
  await expect(name).toHaveValue('Scene 3');
  await name.fill('Scene 2');
  await sheet.getByRole('radio', { name: /Try a sample/ }).check();
  await expect(name).toHaveValue('Scene 2');
});

test('only a scene that opens empty opens in Plan, and adding to it keeps the view', async ({ page, context }) => {
  await fixtureOwner(context, 'start-plan');
  const { id } = await project(context, 'Synthetic pavilion');
  const blank = await (await context.request.post(`/api/projects/${id}/scenes`, { data: { title: 'Blank', discipline: 'stage', bounds: { width: 12, depth: 8, height: 4 } } })).json() as { id: string };
  await page.goto(`/studio/${blank.id}`);
  const view = page.getByRole('group', { name: 'View' });
  await expect(view.getByRole('button', { name: 'Plan' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByTestId('button-scene-brief')).toHaveCount(0);
  await page.keyboard.press('Shift+N');
  await expect.poll(async () => (await scene(context, blank.id)).objects.length).toBe(1);
  await expect(view.getByRole('button', { name: 'Plan' })).toHaveAttribute('aria-pressed', 'true');
  await page.reload();
  await expect(view.getByRole('button', { name: '3D' })).toHaveAttribute('aria-pressed', 'true');
  // A link that names a workspace still decides it.
  const second = await (await context.request.post(`/api/projects/${id}/scenes`, { data: { title: 'Second', discipline: 'stage', bounds: { width: 12, depth: 8, height: 4 } } })).json() as { id: string };
  await page.goto(`/studio/${second.id}?workspace=advanced`);
  await expect(page.getByRole('toolbar', { name: 'Blockout tools' })).toBeVisible();
});

test('Plan, Rehearse, Takes and Review read the sample like any other scene', async ({ page, context, browser, baseURL }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, 'start-sample-tools');
  await page.goto('/dashboard');
  await page.getByTestId('button-try-sample').click();
  await sheetOf(page).getByRole('button', { name: /^Create project and scene/ }).click();
  await expect(page).toHaveURL(/\/studio\//);
  const id = sceneId(page);
  await page.goto(`/studio/${id}?workspace=advanced`);

  // Plan: the saved zones and the one route, in walking order.
  await page.getByText('Experience / Exhibition planning', { exact: true }).click();
  await expect(page.getByRole('list', { name: 'Saved zones' }).getByRole('listitem')).toHaveText([/^Arrival/, /^Archive/, /^Reveal/]);
  await expect(page.getByRole('list', { name: 'Visitor route ordered zones' }).getByRole('listitem')).toHaveText([/1\. Arrival/, /2\. Archive/, /3\. Reveal/]);

  // Rehearse: three stops, and a score that plays with no edit first.
  await page.getByRole('button', { name: 'Rehearsal', exact: true }).click();
  const dock = page.getByTestId('rehearsal-dock');
  await expect(dock.getByRole('combobox', { name: 'Stop' }).getByRole('option')).toHaveText([/stop 1 · Arrival$/, /stop 2 · Archive$/, /stop 3 · Reveal$/]);
  await dock.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(dock.getByTestId('rehearsal-captions')).toContainText('Arrival stays dim');
  await dock.getByRole('button', { name: 'Pause', exact: true }).click();
  expect((await scene(context, id)).revision).toBe(0);

  // Takes: Take 1 is the sample as it was opened.
  await page.getByRole('button', { name: /^Takes/ }).first().click();
  const takes = page.getByRole('list', { name: 'Take tree' }).getByRole('listitem');
  await expect(takes).toHaveCount(1);
  await expect(takes.first()).toContainText('Take 1');
  await expect(takes.first().getByText('Working scene changed')).toHaveCount(0);

  // Review: the shared take has its three stops.
  const shared = await context.request.post(`/api/scenes/${id}/review-links`, { data: { access: 'view' } });
  expect(shared.status()).toBe(201);
  const reviewer = await browser.newContext({ baseURL });
  try {
    const review = await reviewer.newPage();
    await review.goto((await shared.json() as { path: string }).path);
    await expect(review.locator('[data-review-stop]')).toHaveText([/^1\. Arrival/, /^2\. Archive/, /^3\. Reveal/]);
  } finally { await reviewer.close(); }
});
