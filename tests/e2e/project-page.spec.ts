import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// The project page (N2): a project opens on its scenes, not on a message box. Synthetic data only.
const make = async (context: BrowserContext, project: string, titles: string[]) => {
  const { id } = await (await context.request.post('/api/projects', { data: { title: project, category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const scenes: string[] = [];
  for (const title of titles) scenes.push(((await (await context.request.post(`/api/projects/${id}/scenes`, { data: { title } })).json()) as { id: string }).id);
  return { id, scenes };
};
const violations = async (page: Page) => (await new AxeBuilder({ page }).analyze()).violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(' ')}`);
/** Links and buttons of the page under 44 px high. */
const small = (page: Page) => page.locator('main').getByRole('button').or(page.locator('main').getByRole('link')).evaluateAll(list => list
  .filter(el => (el as HTMLElement).offsetParent).map(el => ({ name: el.textContent, height: el.getBoundingClientRect().height }))
  .filter(({ height }) => height < 43.5).map(({ name, height }) => `${name} ${height}`));

for (const [width, height] of [[1440, 900], [1024, 768], [834, 1112], [390, 844], [320, 568]] as const) {
  test(`a project opens on its scenes and leads to each of its tools at ${width}x${height}`, async ({ page, context }, info) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height });
    await fixtureOwner(context, `project-page-${width}`);
    const { id, scenes } = await make(context, 'Gallery study', ['Gallery A', `Second room ${'with a long name '.repeat(6)}`.trim()]);
    await make(context, 'Stage left', ['Main stage']);
    for (const n of [1, 2, 3, 4, 5]) expect((await context.request.post(`/api/projects/${id}/files`, { headers: { 'Content-Type': 'application/pdf', 'X-Filename': `Plan-${n}.pdf` }, data: Buffer.from(`%PDF-1.4\n${n}\n%%EOF`) })).status()).toBe(201);
    expect((await context.request.post(`/api/projects/${id}/chats`, { data: { title: 'Ring truss' } })).status()).toBe(201);

    await page.goto('/projects');
    await page.getByTestId(`home-project-${id}`).click();
    await expect(page.getByRole('heading', { name: 'Gallery study', level: 1 })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Scenes · 2' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Files · 5' })).toBeVisible();
    await expect(page.getByRole('link', { name: /^2 more/ })).toBeVisible();
    await expect(page.getByTestId(`project-scene-${scenes[0]}`)).toContainText('Take 1');
    await expect(page.getByTestId(`project-scene-${scenes[0]}`)).toContainText(/Revision \d+, based on Take 1/);
    await expect(page.getByTestId(`project-scene-${scenes[0]}`)).toContainText('None marked by you');
    await expect(page.locator('main')).not.toContainText('Main stage');
    await info.attach(`project-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.locator('main h1').evaluate(el => { const box = el.closest('.overflow-auto')!; return box.scrollWidth <= box.clientWidth; })).toBe(true);
    if (width < 768) expect(await small(page)).toEqual([]);
    expect(await violations(page)).toEqual([]);

    // Into a scene by keyboard, and Back to the project.
    const open = page.getByRole('link', { name: 'Open Gallery A' });
    await open.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/studio/${scenes[0]}`));
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Scenes · 2' })).toBeVisible();

    // A session about one card's scene, by the same page as everywhere else.
    await page.getByRole('link', { name: 'New session in Gallery A' }).click();
    await expect(page.getByRole('radio', { name: /^Gallery A/ })).toBeChecked();
    await page.getByRole('button', { name: 'Start session' }).click();
    await expect(page).toHaveURL(new RegExp(`/studio/${scenes[0]}\\?session=`));
    await page.goto(`/projects/${id}`);
    await expect(page.getByRole('heading', { name: 'Sessions · 1' })).toBeVisible();

    // Share is there at every width, and the workspace chooser keeps its place beside the menu.
    const chooser = (await page.getByTestId('button-workspace-chooser').boundingBox())!, options = (await page.getByRole('button', { name: 'Project options' }).boundingBox())!;
    expect(chooser.x + chooser.width).toBeLessThanOrEqual(options.x);
    await page.getByRole('button', { name: 'Share', exact: true }).click();
    await expect(page.getByTestId('share-sheet')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('share-sheet')).toHaveCount(0);

    // A new scene starts in this project.
    await page.getByRole('button', { name: '+ New scene here' }).click();
    const sheet = page.getByRole('dialog', { name: 'New scene' });
    await expect(sheet.getByTestId('creation-panel')).toContainText('Gallery study');
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);

    // The conversation is one step away, and leads back.
    await page.getByRole('link', { name: /^Ring truss/ }).click();
    await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
    await info.attach(`conversations-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
    await page.getByRole('link', { name: 'Back to project' }).click();
    await page.getByRole('navigation', { name: 'Also in this project' }).getByRole('link', { name: 'Tasks' }).click();
    await expect(page.getByText('Only tasks of Gallery study')).toBeVisible();
    await info.attach(`tasks-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });

  test(`a project without scenes says so and where the others are at ${width}x${height}`, async ({ page, context }, info) => {
    await page.setViewportSize({ width, height });
    await fixtureOwner(context, `project-empty-${width}`);
    const { id } = await make(context, 'Depot retrospective', []);
    const { scenes: [other] } = await make(context, 'Stage left', ['Main stage']);
    await page.goto(`/projects/${id}`);
    const empty = page.getByTestId('project-empty');
    await expect(empty).toContainText('Your one scene is in another project.');
    await expect(empty.getByRole('link', { name: 'Resume Main stage' })).toHaveAttribute('href', `/studio/${other}`);
    await info.attach(`project-empty-${width}`, { body: await page.screenshot(), contentType: 'image/png' });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (width < 768) expect(await small(page)).toEqual([]);
    expect(await violations(page)).toEqual([]);
  });
}

test('Instructions keeps what was written elsewhere, and a reload does not open it again', async ({ page, context }) => {
  await fixtureOwner(context, 'project-instructions');
  const { id } = await make(context, 'Orig', []);
  await page.goto(`/projects/${id}`);
  await expect(page.getByRole('heading', { name: 'Orig', level: 1 })).toBeVisible();
  await page.getByRole('link', { name: 'Projects', exact: true }).last().click();
  expect((await context.request.patch(`/api/projects/${id}`, { data: { title: 'Newer title' } })).status()).toBe(200);
  await page.getByTestId(`home-project-${id}`).click();
  await expect(page.getByRole('heading', { name: 'Newer title', level: 1 })).toBeVisible();

  // Written while the project page is open, so only the dialog's own read can see it.
  expect((await context.request.patch(`/api/projects/${id}`, { data: { title: 'Newest title', instructions: 'Written elsewhere' } })).status()).toBe(200);
  await page.getByRole('link', { name: 'Instructions' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit Project' });
  await expect(dialog.getByLabel('Project Title')).toBeFocused();
  await expect(dialog.getByLabel('Project Title')).toHaveValue('Newest title');
  await expect(dialog.getByLabel('Instructions')).toHaveValue('Written elsewhere');
  await dialog.getByLabel('Instructions').fill('Written elsewhere. My line');
  expect((await context.request.patch(`/api/projects/${id}`, { data: { title: 'Last title' } })).status()).toBe(200);
  await dialog.getByRole('button', { name: 'Save Changes' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Project options' })).toBeFocused();
  expect(await (await context.request.get(`/api/projects/${id}`)).json()).toMatchObject({ title: 'Last title', instructions: 'Written elsewhere. My line' });

  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Message' })).toBeVisible();
  await expect(dialog).toHaveCount(0);
  await page.goto(`/projects/${id}/conversations?instructions=1`);
  await expect(dialog.getByLabel('Project Title')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Project options' })).toBeFocused();
});
