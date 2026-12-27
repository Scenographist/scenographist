import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { homeHeading, openAllScenes } from './home';
import { briefField, expectProject, form, sheet } from './new-scene';
import type { SceneObjectInput } from '../../shared/scene';
import type { DashboardScene } from '../../shared/schema';

// The Studio home at every size it is used at: what a returning person and a
// first visit see, by keyboard and with nothing cut off. Synthetic data only.
const sizes = [[1440, 900], [1024, 768], [390, 844], [320, 568], [844, 390]] as const;
const WORDS = 'A dark gallery where the visitor returns to a wider opening.';
const made = async (context: BrowserContext, title: string, scenes: [string, number, number][], category = 'stage-design') => {
  const project = await (await context.request.post('/api/projects', { data: { title, category, chatType: 'concept' } })).json() as { id: string };
  for (const [scene, width, depth] of scenes)
    expect((await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: scene, discipline: 'stage', bounds: { width, depth, height: 4 } } })).ok()).toBe(true);
  return project;
};
async function sound(page: Page, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('main > div')].every((el) => el.scrollWidth <= el.clientWidth)), `${name} scrolls sideways`).toBe(true);
  const { violations } = await new AxeBuilder({ page }).include('main').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' ')}`), name).toEqual([]);
  if ((page.viewportSize()!.width) < 640) {
    const small = await page.locator('main').locator('button:visible, a:visible, summary:visible, select:visible, input:visible, textarea:visible').evaluateAll((els) => els
      .filter((el) => !el.closest('p') && Math.max(el.getBoundingClientRect().height, parseFloat(getComputedStyle(el, '::after').height) || 0) < 43.9).map((el) => el.textContent));
    expect(small, `${name} targets under 44 px`).toEqual([]);
  }
}
const picture = (page: Page, name: string) => process.env.HOME_PICTURES ? page.screenshot({ path: `${process.env.HOME_PICTURES}/${name}.png` }) : undefined;

test('a returning person resumes, describes a new scene or opens a project, at every size', async ({ page, context }) => {
  test.setTimeout(240_000);
  await fixtureOwner(context, 'studio-home');
  await made(context, 'Depot retrospective', [], 'architecture-concept');
  await made(context, 'Stage left', [['Main stage', 14, 10]]);
  const { id } = await made(context, 'Gallery study', [['Gallery B', 8, 12], ['Gallery A', 12, 8]], 'interior-design');
  // Something to draw in the plan of the scene saved last.
  const [last] = await (await context.request.get('/api/dashboard/scenes')).json() as DashboardScene[];
  const box = (id: string, x: number, z: number, width: number, depth: number): SceneObjectInput => ({
    id, name: id, parentId: null, kind: 'box', group: 'set', role: 'other', params: {}, position: { x, y: 1.5, z }, size: { width, height: 3, depth }, rotation: { x: 0, y: 0, z: 0 },
    status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false,
  });
  expect((await context.request.post(`/api/scenes/${last.id}/ops`, { data: { baseRevision: last.revision, ops: [box('Back wall', 0, -3.8, 12, 0.2), box('Left wing', -4, -1, 0.2, 5), box('Right wing', 4, -1, 0.2, 5), box('Bench', 0, 1, 2.4, 0.6)].map((object) => ({ type: 'add', object })) } })).status()).toBe(200);
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await page.goto('/dashboard');
    await expect(homeHeading(page)).toBeVisible();
    const resume = page.getByTestId('resume');
    await expect(resume.getByText('Pick up where you left off')).toBeVisible();
    await expect(resume.getByTestId('resume-place')).toHaveText(/^Gallery study · revision \d+$/);
    await expect(resume.getByRole('link', { name: /^Resume/ })).toBeFocused();
    const projects = page.getByRole('region', { name: 'Projects · 3' });
    await expect(projects.getByRole('listitem')).toHaveCount(3);
    await expect(projects.getByRole('img', { name: /^Floor of Gallery A: 12\.0 m by 8\.0 m$/ })).toBeVisible();
    // In the approved order.
    const order = [resume, page.getByTestId('start-row'), projects, page.getByTestId('all-scenes'), page.getByTestId('scene-options'), page.getByRole('link', { name: 'Recently deleted' })];
    const tops = await Promise.all(order.map(async (part) => (await part.boundingBox())!.y));
    expect(tops, `${width}`).toEqual([...tops].sort((a, b) => a - b));
    if (width === 1440 || width === 390) await picture(page, `studio-home-${width}`);
    await openAllScenes(page);
    for (const name of ['Filter by discipline', 'Filter by stage', 'Handoff formats']) await expect(page.getByTestId('all-scenes').getByLabel(name)).toBeVisible();
    await sound(page, `${width}x${height}`);
    if (width === 1024) {
      // Tab goes the way the page reads.
      const at = () => page.evaluate(() => document.activeElement!.getAttribute('data-testid') ?? document.activeElement!.textContent);
      await resume.getByRole('button', { name: 'Actions for Gallery A' }).focus();
      await page.keyboard.press('Tab');
      expect(await at()).toBe('input-start');
      await page.keyboard.type(WORDS);
      await page.keyboard.press('Enter');
      await expect(form(page)).toBeVisible();
      await expect(briefField(page)).toHaveValue(WORDS);
      await expectProject(page, 'Gallery study');
      await page.keyboard.press('Escape');
      await expect(sheet(page)).toHaveCount(0);
      await expect(page.getByTestId('input-start')).toBeFocused();
      // Words changed in the form are kept, and its message names the place they are really in.
      await page.keyboard.press('Enter');
      await briefField(page).fill(`${WORDS} Lit from above.`);
      await page.keyboard.press('Escape');
      await expect(page.getByText('Find it in Studio, where you describe a new scene.', { exact: true })).toBeVisible();
      await expect(page.getByTestId('input-start')).toHaveValue(`${WORDS} Lit from above.`);
      await page.getByTestId('input-start').fill(WORDS);
    } else if (width === 390) {
      // Voice opens the form there, with the words already in it.
      await page.getByTestId('start-row').getByRole('button', { name: 'Voice' }).click();
      await expect(sheet(page).getByTestId('button-brief-speak')).toBeFocused();
      await expect(briefField(page)).toHaveValue(WORDS);
      await page.keyboard.press('Escape');
      await expect(page.getByTestId('start-row').getByRole('button', { name: 'Voice' })).toBeFocused();
      await page.getByTestId('start-row').getByRole('button', { name: 'Draw' }).click();
      await expect(page.getByTestId('brief-sketch')).toBeVisible();
    }
  }
  await page.goto('/dashboard');
  await page.getByRole('link', { name: 'Gallery study', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/projects/${id}$`));
  await page.goBack();
  await page.getByRole('link', { name: 'All projects' }).click();
  await expect(page).toHaveURL(/\/projects$/);
});

test('a first visit asks what to make, and its answer opens the free review, at every size', async ({ page, context }) => {
  test.setTimeout(180_000);
  await fixtureOwner(context, 'studio-home-first');
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await page.goto('/dashboard');
    const question = page.getByRole('textbox', { name: 'What do you want to make?' });
    await expect(question).toBeInViewport({ ratio: 1 });
    for (const start of ['start-sample', 'start-blank', 'start-brief']) await expect(page.getByTestId(start)).toBeVisible();
    await expect(page.getByText('No projects yet. Your first scene makes one, and you can name it then.')).toBeVisible();
    expect(await page.locator('main').innerText()).not.toMatch(/token/i);
    if (width === 1440) await picture(page, 'home-first-1440');
    await sound(page, `first ${width}x${height}`);
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByTestId('input-start').fill(WORDS);
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(sheet(page).getByRole('heading', { name: 'Check your brief', exact: true })).toBeVisible();
  expect(await (await context.request.get('/api/projects')).json()).toEqual([]);
});

test('projects that cannot be read hide nothing else, and are read again alone', async ({ page, context }) => {
  await fixtureOwner(context, 'studio-home-down');
  await made(context, 'Gallery study', [['Gallery A', 12, 8]]);
  let fail = true;
  await page.route('**/api/projects', (route) => fail ? route.fulfill({ status: 503, json: { error: 'Synthetic outage' } }) : route.continue());
  await page.goto('/dashboard');
  await expect(page.getByTestId('resume')).toBeVisible();
  const projects = page.getByTestId('home-projects');
  await expect(projects.getByRole('alert')).toContainText('Your projects could not be read.');
  await expect(page.getByRole('textbox', { name: 'Describe a new scene' })).toBeVisible();
  fail = false;
  await projects.getByRole('button', { name: 'Retry reading projects' }).click();
  await expect(projects.getByRole('link', { name: 'Gallery study', exact: true })).toBeVisible();
  await expect(projects.getByRole('heading', { name: 'Projects · 1' })).toBeFocused();
});

test('what waits is read again by keyboard with the focus kept, at a phone size too', async ({ page, context }) => {
  await fixtureOwner(context, 'studio-home-needs-down');
  await made(context, 'Gallery study', [['Gallery A', 12, 8]]);
  let fail = true;
  await page.route('**/api/dashboard/needs-you', (route) => fail ? route.fulfill({ status: 503, json: { error: 'Synthetic outage' } }) : route.continue());
  for (const size of [{ width: 1440, height: 900 }, { width: 320, height: 568 }]) {
    fail = true;
    await page.setViewportSize(size);
    await page.goto('/dashboard');
    const needs = page.getByRole('region', { name: 'Needs you' });
    await expect(needs.getByRole('alert')).toContainText('Your waiting items could not be read.');
    await sound(page, `needs failed ${size.width}`);
    fail = false;
    await needs.getByRole('button', { name: 'Retry reading waiting items' }).focus();
    await page.keyboard.press('Enter');
    await expect(needs.getByTestId('needs-jobs')).toBeVisible();
    await expect(needs.getByRole('heading', { name: 'Needs you' })).toBeFocused();
    await sound(page, `needs read ${size.width}`);
  }
});
