import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { openAllScenes } from './brief-destination';

// Deleting, restoring and renaming scenes and projects (#353, #514). Synthetic data only.
const make = async (context: BrowserContext, project: string, titles: string[]) => {
  const { id } = await (await context.request.post('/api/projects', { data: { title: project, category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const scenes: string[] = [];
  for (const title of titles) scenes.push(((await (await context.request.post(`/api/projects/${id}/scenes`, { data: { title } })).json()) as { id: string }).id);
  return { id, scenes };
};
const menu = async (page: Page, title: string, what: 'Rename…' | 'Delete…', scope = page.locator('main')) => {
  await scope.getByRole('button', { name: `Actions for ${title}`, exact: true }).first().click();
  await page.getByRole('menuitem', { name: what }).click();
};
const LONG = `Harbour-${'x'.repeat(90)}`;

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`a scene is renamed, deleted and restored at ${size.width}`, async ({ page, context }, info) => {
    test.setTimeout(120_000);
    await page.setViewportSize(size);
    await fixtureOwner(context, `deleted-scene-${size.width}`);
    const { scenes: [older, newest] } = await make(context, 'Synthetic festival', ['Synthetic foyer', 'Synthetic stage']);
    await page.goto('/dashboard');
    await expect(page.getByTestId('resume').getByRole('heading', { name: 'Synthetic stage' })).toBeVisible();

    // Rename, by keyboard; focus returns to the menu's button.
    const actions = page.getByTestId('resume').getByRole('button', { name: 'Actions for Synthetic stage' });
    await actions.focus(); await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitem', { name: 'Rename…' })).toBeFocused();
    await page.keyboard.press('Enter');
    const rename = page.getByRole('dialog', { name: 'Rename scene' });
    const name = rename.getByRole('textbox', { name: 'Name' });
    await expect(name).toBeFocused();
    await name.fill('  '); await page.keyboard.press('Enter');
    await expect(rename.getByRole('alert')).toHaveText('A scene needs a name.');
    await name.fill(LONG); await page.keyboard.press('Enter');
    await expect(rename).toHaveCount(0);
    await expect(page.getByTestId('resume').getByRole('heading', { name: LONG })).toBeVisible();
    await expect(page.getByTestId('resume').getByRole('button', { name: `Actions for ${LONG}` })).toBeFocused();

    // Delete says what goes and for how long; Keep it changes nothing.
    await menu(page, LONG, 'Delete…');
    const confirm = page.getByRole('alertdialog');
    await expect(confirm).toContainText('its takes, packages and comments');
    await expect(confirm).toContainText('restore it for 30 days');
    await expect(confirm).toContainText('review links and connected apps stop working');
    expect(await confirm.evaluate((e) => e.scrollWidth <= e.clientWidth && e.getBoundingClientRect().left >= 0 && e.getBoundingClientRect().right <= innerWidth)).toBe(true);
    await info.attach(`confirm-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
    await confirm.getByRole('button', { name: 'Keep it' }).click();
    expect((await context.request.get(`/api/scenes/${newest}`)).status()).toBe(200);

    // A refusal keeps the dialog and the scene.
    await page.route(`**/api/scenes/${newest}`, (route) => route.request().method() === 'DELETE' ? route.fulfill({ status: 503, json: { error: 'Deleting is not available yet. Nothing was changed.' } }) : route.fallback());
    await menu(page, LONG, 'Delete…');
    await confirm.getByRole('button', { name: 'Delete scene' }).click();
    await expect(confirm.getByRole('alert')).toContainText('still here. Deleting is not available yet.');
    await page.unroute(`**/api/scenes/${newest}`);
    await confirm.getByRole('button', { name: 'Delete scene' }).click();
    await expect(confirm).toHaveCount(0);
    await expect(page.getByTestId('resume').getByRole('heading', { name: 'Synthetic foyer' })).toBeVisible();
    await expect(page.locator('main').getByText(LONG)).toHaveCount(0);
    expect((await context.request.get(`/api/scenes/${newest}`)).status()).toBe(404);

    // Its old address explains itself and leads to the list.
    await page.goto(`/studio/${newest}`);
    await page.getByRole('alert').getByRole('link', { name: 'Recently deleted' }).click();
    await expect(page.getByRole('heading', { name: 'Recently deleted', level: 1 })).toBeVisible();
    const list = page.getByRole('list', { name: 'Deleted projects and scenes' });
    await expect(list.getByRole('listitem')).toHaveCount(1);
    await expect(list).toContainText('Scene in Synthetic festival');
    await expect(list).toContainText('Deleted for good on');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
    expect((await list.getByRole('button').first().boundingBox())!.height).toBeGreaterThanOrEqual(size.width < 640 ? 44 : 32);
    expect((await new AxeBuilder({ page }).include('main').analyze()).violations.map((v) => v.id)).toEqual([]);
    await info.attach(`recently-deleted-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
    await list.getByRole('button', { name: `Restore ${LONG}` }).click();
    await expect(page.locator('main').getByRole('status')).toContainText('is restored');
    await expect(page.getByText('Nothing has been deleted in the last 30 days.')).toBeVisible();
    await page.getByRole('link', { name: 'Open scene' }).click();
    await expect(page).toHaveURL(new RegExp(`/studio/${newest}$`));
    await expect(page.getByRole('heading', { name: LONG }).first()).toBeVisible();
    await page.goto('/dashboard'); await openAllScenes(page);
    await expect(page.getByTestId(`scene-card-${newest}`)).toBeVisible();
    await expect(page.getByTestId(`scene-card-${older}`)).toBeVisible();
  });
}

test('a project goes with its scenes and comes back with them; the list counts both', async ({ page, context }) => {
  test.setTimeout(90_000);
  await fixtureOwner(context, 'deleted-project');
  const first = await make(context, 'Synthetic opera', ['Act one', 'Act two']);
  await make(context, 'Synthetic fair', []);
  await page.goto('/projects');
  await expect(page.getByTestId('projects-total')).toHaveText('2 projects · 2 scenes');
  await expect(page.getByTestId(`project-scenes-${first.id}`)).toContainText('2 scenes · last: Act two, 24.0 m × 18.0 m');
  await menu(page, 'Synthetic opera', 'Delete…');
  await expect(page.getByRole('alertdialog')).toContainText('goes to Recently deleted with its 2 scenes, its files and its conversations');
  await page.getByRole('button', { name: 'Delete project' }).click();
  await expect(page.getByTestId('projects-total')).toHaveText('1 project · 0 scenes');
  await page.locator('main').getByRole('link', { name: 'Recently deleted' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'Synthetic opera' })).toContainText('Project with 2 scenes');
  await page.getByRole('button', { name: 'Restore Synthetic opera' }).click();
  await page.getByRole('link', { name: 'Open project' }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${first.id}$`));
  await page.goto('/projects');
  await expect(page.getByTestId('projects-total')).toHaveText('2 projects · 2 scenes');

  // From the project's own menu: it leaves the page of what is gone.
  await page.goto(`/projects/${first.id}`);
  await page.getByRole('button', { name: 'Project options' }).click();
  await page.getByRole('menuitem', { name: 'Delete project…' }).click();
  await page.getByRole('button', { name: 'Delete project' }).click();
  await expect(page).toHaveURL(/\/projects$/);
  await expect(page.getByTestId('projects-total')).toHaveText('1 project · 0 scenes');
});

test('Studio renames and deletes the open scene from Commands, and a second tab learns of it', async ({ page, context }) => {
  test.setTimeout(90_000);
  await fixtureOwner(context, 'deleted-studio');
  const { scenes: [id] } = await make(context, 'Synthetic studio', ['Open scene']);
  await page.goto(`/studio/${id}`);
  const command = async (text: string) => {
    await page.getByRole('button', { name: /^Open commands/ }).click();
    await page.getByPlaceholder('Find a command').fill(text);
    await page.keyboard.press('Enter');
  };
  await expect(page.getByRole('heading', { name: 'Open scene' }).first()).toBeVisible();
  const second = await context.newPage();
  await second.goto(`/studio/${id}`);
  await expect(second.getByRole('heading', { name: 'Open scene' }).first()).toBeVisible();
  await command('Rename this scene');
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Renamed scene');
  await page.getByRole('button', { name: 'Save name' }).click();
  await expect(page.getByRole('heading', { name: 'Renamed scene' }).first()).toBeVisible();
  await expect(second.getByRole('heading', { name: 'Renamed scene' }).first()).toBeVisible();
  await command('Delete this scene');
  await page.getByRole('button', { name: 'Delete scene' }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByRole('status').filter({ hasText: 'can be restored for 30 days' }).or(page.getByText('can be restored for 30 days')).first()).toBeVisible();
  await expect(second.getByRole('heading', { name: 'Scene not found' })).toBeVisible();
});
