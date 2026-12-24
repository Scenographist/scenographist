import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { openBrief } from './brief-destination';
import { fixtureOwner } from './fixture-auth';

// Starting a scene (#353, #362, #514): the sample takes the edit the page
// suggests, a brief stays with its scene and with this device, Start is in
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
  test(`the sample takes the first edit the page suggests at ${size.width}`, async ({ page, context }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(size);
    await fixtureOwner(context, `start-sample-${size.width}`);
    await page.goto('/dashboard');
    await expect(page.getByTestId('beside-this-step')).toContainText("One edit, for example a room's Length · Adjust");
    await page.getByTestId('button-try-sample').click();
    await sheetOf(page).getByRole('button', { name: /^Create project and scene/ }).click();
    await expect(page).toHaveURL(/\/studio\//);
    const id = sceneId(page);
    let revision = 0;
    for (const [room, length] of [['Projection', 6.4], ['Entrance', 4.4], ['Quiet exit', 4.4]] as const) {
      await page.getByRole('option', { name: new RegExp(room) }).click();
      const panel = page.getByRole('complementary', { name: `${room} size and position` });
      if (!await panel.isVisible()) await page.getByRole('button', { name: /^Adjust/ }).click();
      const field = panel.getByRole('textbox', { name: 'Length', exact: true });
      await field.fill(String(length)); await field.press('Enter');
      await expect.poll(async () => (await scene(context, id)).revision).toBe(++revision);
      expect((await scene(context, id)).objects.find((o: { name: string }) => o.name === room).size.width).toBe(length);
      await expect(page.getByText(/Edit rolled back/)).toHaveCount(0);
      await panel.getByRole('button', { name: 'Close' }).click();
    }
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
    await page.getByTestId('button-scene-brief').click();
    const reading = page.getByRole('dialog', { name: 'Scene brief' });
    await expect(reading.getByTestId('scene-brief-text')).toHaveText(BRIEF);
    await page.keyboard.press('Escape');
    await expect(reading).toHaveCount(0);
    await expect(page.getByTestId('button-scene-brief')).toBeFocused();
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
  await briefOf(page).getByTestId('input-reference').setInputFiles({ name: 'plan.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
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
