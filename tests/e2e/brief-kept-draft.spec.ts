import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { openBrief } from './brief-destination';
import { fixtureOwner } from './fixture-auth';
import { blankButton, briefField, expectProject, form, openForm, projectPicker, sheet, sizeField, startBlank, trySample } from './new-scene';

// One draft on this device, for Scenes and New scene alike (G8). Synthetic data only.
test.use({ storageState: { cookies: [], origins: [] } });
const PLAN = { name: 'plan.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') };
const KEPT = /^Draft kept .+ · this device$/;
const project = async (context: BrowserContext, title: string) =>
  await (await context.request.post('/api/projects', { data: { title, category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
const composer = (page: Page) => page.getByTestId('input-brief');
const line = (page: Page) => page.getByTestId('form-kept');
const kept = (page: Page) => page.evaluate(() => {
  const key = Object.keys(localStorage).find((one) => one.startsWith('scenographist:brief:kept:'));
  return key ? JSON.parse(localStorage.getItem(key)!) : null;
});
const close = async (page: Page) => {
  await sheet(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(sheet(page)).toHaveCount(0);
};
/** The sheet slides in; a place read before it stands still is not the place it has. */
const still = (page: Page) => expect.poll(() => sheet(page).evaluate((el) => el.getAnimations().every((one) => one.playState === 'finished'))).toBe(true);

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) test(`what is typed in New scene is on Scenes, and the other way round, at ${size.width}`, async ({ page, context }, info) => {
  test.setTimeout(90_000);
  await page.setViewportSize(size);
  await fixtureOwner(context, `kept-draft-${size.width}`);
  await project(context, 'Synthetic pavilion');
  await project(context, 'Synthetic harbour');
  await openForm(page);
  await still(page);
  await expect(line(page)).toHaveText('');
  await briefField(page).fill('A bare hall with two doors.');
  await sheet(page).getByRole('combobox', { name: 'Kind of scene' }).selectOption('film');
  await projectPicker(page).selectOption({ label: 'Synthetic pavilion' });
  await sizeField(page, 'width').fill('12');
  await sheet(page).locator('input[type="file"]').setInputFiles(PLAN);
  await expect(sheet(page).getByRole('img', { name: 'Reference 1' })).toBeVisible();
  await expect(line(page).getByText(KEPT)).toBeVisible();
  // The reload comes in the middle of typing: the size field was never left.
  await sizeField(page, 'depth').pressSequentially('8');
  await page.reload();
  await expect(composer(page)).toHaveValue('A bare hall with two doors.');
  await openBrief(page);
  await expect(page.getByRole('region', { name: 'Brief', exact: true }).getByText('Reference 1')).toBeVisible();
  await composer(page).fill('A bare hall with two doors and a stair.');

  await page.getByRole('heading', { name: 'Scenes', exact: true }).click();
  await page.keyboard.press('n');
  await expect(form(page)).toBeVisible();
  await still(page);
  await expect(briefField(page)).toHaveValue('A bare hall with two doors and a stair.');
  await expectProject(page, 'Synthetic pavilion');
  await expect(sheet(page).getByRole('combobox', { name: 'Kind of scene' })).toHaveValue('film');
  await expect(sizeField(page, 'width')).toHaveValue(/^12/);
  await expect(sizeField(page, 'depth')).toHaveValue(/^8/);
  await expect(sizeField(page, 'height')).toHaveValue('');
  await briefField(page).pressSequentially(' Rain outside.');
  // Scenes follows under the sheet and does not write back.
  await expect(composer(page)).toHaveValue('A bare hall with two doors and a stair. Rain outside.');

  const clear = sheet(page).getByRole('button', { name: 'Clear draft' }), undo = sheet(page).getByRole('button', { name: 'Undo clear' });
  await clear.scrollIntoViewIfNeeded();
  await info.attach(`kept-draft-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
  if (process.env.KEPT_DRAFT_PICTURES) await page.screenshot({ path: `${process.env.KEPT_DRAFT_PICTURES}/kept-draft-${size.width}.png` });
  if (size.width < 640) expect((await clear.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await sheet(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).include('[role="dialog"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => v.id)).toEqual([]);
  // By keyboard: clear, and take it back.
  await clear.focus();
  await page.keyboard.press('Enter');
  await expect(briefField(page)).toBeFocused();
  await expect(briefField(page)).toHaveValue('');
  await expect(sizeField(page, 'width')).toHaveValue('');
  expect(await kept(page)).toBeNull();
  await undo.focus();
  await page.keyboard.press('Enter');
  await expect(briefField(page)).toHaveValue('A bare hall with two doors and a stair. Rain outside.');
  await expect(sheet(page).getByRole('img', { name: 'Reference 1' })).toBeVisible();
  await close(page);
  expect(await kept(page)).toMatchObject({ brief: 'A bare hall with two doors and a stair. Rain outside.', discipline: 'film', size: { width: 12, depth: 8 }, references: [{ name: 'Reference 1' }] });

  // The words go with the blank scene. The picture that no scene received stays, and nothing is asked about it.
  await page.goto('/projects/new');
  await still(page);
  await expect(blankButton(page)).toBeEnabled();
  await startBlank(page);
  await expect(page).toHaveURL(/\/studio\//);
  expect(await kept(page)).toMatchObject({ brief: '', references: [{ name: 'Reference 1' }] });
});

for (const size of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) test(`a new project named in New scene is the draft's on Scenes too, and is made once, at ${size.width}`, async ({ page, context }) => {
  await page.setViewportSize(size);
  await fixtureOwner(context, `kept-draft-new-project-${size.width}`);
  await project(context, 'Synthetic pavilion');
  await openForm(page);
  await briefField(page).fill('A bare hall.');
  await projectPicker(page).selectOption({ label: 'New project…' });
  await sheet(page).getByLabel('Name of the new project').fill('Synthetic gala');
  await close(page);
  await openBrief(page);
  const brief = page.getByRole('region', { name: 'Brief', exact: true });
  await expect(brief.getByLabel('New project name')).toHaveValue('Synthetic gala');
  expect((await brief.getByLabel('Project', { exact: true }).boundingBox())!.height).toBeGreaterThanOrEqual(size.width < 640 ? 44 : 36);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).include('#scenes-brief').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => v.id)).toEqual([]);
  await brief.getByTestId('button-start-breakdown').click();
  await sheet(page).getByRole('button', { name: /^List the parts yourself/ }).click();
  await expect(sheet(page).getByRole('textbox', { name: 'Element 1' })).toBeVisible();
  await close(page);
  await page.goto('/projects/new');
  await expectProject(page, 'Synthetic gala');
  await expect(briefField(page)).toHaveValue('A bare hall.');
  const made = await (await context.request.get('/api/projects')).json() as { title: string }[];
  expect(made.filter(({ title }) => title === 'Synthetic gala')).toHaveLength(1);
});

test('Voice and Draw go on with the draft; a recipe, a GIF and the free sample leave it as it is', async ({ page, context }) => {
  test.setTimeout(90_000);
  await fixtureOwner(context, 'kept-draft-openings');
  await project(context, 'Synthetic pavilion');
  await openForm(page);
  await briefField(page).fill('A bare hall.');
  await page.goto('/voice');
  await expect(briefField(page)).toHaveValue('A bare hall.');
  await close(page);
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByPlaceholder('Find a command')).toBeFocused();
  await page.keyboard.type('Draw: sketch');
  await page.keyboard.press('Enter');
  await page.getByTestId('button-cancel-sketch').click();
  await expect(briefField(page)).toHaveValue('A bare hall.');
  await sheet(page).locator('input[type="file"]').setInputFiles({ ...PLAN, name: 'loop.gif', mimeType: 'image/gif' });
  await expect(sheet(page).getByRole('alert')).toContainText('“loop.gif” cannot be a reference image. Use PNG, JPEG or WebP images');
  await close(page);

  const before = await kept(page);
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('scenographist:new-scene', { detail: { brief: 'A message from a project.' } })));
  await expect(briefField(page)).toHaveValue('A message from a project.');
  await expect(line(page)).toHaveText('Another draft is kept on this device · this one is not');
  await briefField(page).fill('A message from a project, edited.');
  await sheet(page).getByRole('button', { name: 'Close', exact: true }).click();
  const ask = page.getByRole('alertdialog', { name: 'This would be lost' });
  await expect(ask).toContainText('Another draft is kept on this device');
  await ask.getByRole('button', { name: 'Close anyway' }).click();
  await expect(sheet(page)).toHaveCount(0);
  expect(await kept(page)).toEqual(before);

  await page.goto('/projects/new');
  await trySample(page);
  await expect(page).toHaveURL(/\/studio\//);
  expect(await kept(page)).toEqual(before);
});

test('two tabs: New scene says when the other tab has the draft, and an empty form does not take its place', async ({ page, context }) => {
  await fixtureOwner(context, 'kept-draft-tabs');
  await project(context, 'Synthetic pavilion');
  await openForm(page);
  const other = await context.newPage();
  await openForm(other);
  await briefField(other).fill('Begun in the other tab.');
  // This form was opened empty and never held that draft.
  await briefField(page).fill('Begun here.');
  await expect(line(page)).toHaveText('Another draft is kept on this device · this one is not');
  expect((await kept(page)).brief).toBe('Begun in the other tab.');
  await page.reload();
  await expect(composer(page)).toHaveValue('Begun in the other tab.');
  // Now both hold it. The tab that lost the place keeps its words on screen and says so.
  await openBrief(page);
  await composer(page).fill('Changed on Scenes.');
  await expect(line(other)).toHaveText('Draft not kept · changed in another tab' + 'Clear draft');
  await expect(briefField(other)).toHaveValue('Begun in the other tab.');
  await other.close();
});

test('a browser that stores nothing says so, and closing asks before the words go', async ({ page, context }) => {
  await fixtureOwner(context, 'kept-draft-blocked');
  await project(context, 'Synthetic pavilion');
  await page.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith('scenographist:brief:kept:')) throw new DOMException('full', 'QuotaExceededError');
      set.call(this, key, value);
    };
  });
  await openForm(page);
  await briefField(page).fill('A bare hall.');
  await expect(sheet(page).getByRole('status').filter({ hasText: 'Draft not kept · this browser blocks storage or has no room for it' })).toBeVisible();
  await sheet(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('alertdialog', { name: 'This would be lost' })).toContainText('This browser keeps no drafts');
  await page.getByRole('button', { name: 'Stay here' }).click();
  await expect(briefField(page)).toHaveValue('A bare hall.');
});
