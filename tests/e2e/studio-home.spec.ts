import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { authSlot, fixtureOwner } from './fixture-auth';
import { homeHeading, openAllScenes } from './home';
import { briefField, expectProject, form, sheet } from './new-scene';
import type { SceneObjectInput } from '../../shared/scene';
import { readCursor, takePage, titleHas } from '../../shared/paging';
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
  await expect(page).toHaveURL(/\/dashboard\?show=projects$/);
  await expect(page.getByRole('heading', { name: 'Projects · 3' })).toBeFocused();
});

/** The heading is at the top of the part that scrolls, or as near as the page's length lets it be. */
const atTop = (page: Page, name: string) => expect.poll(() => page.getByRole('heading', { name }).evaluate((heading) => {
  const scroller = heading.closest('.overflow-auto')!;
  const from = heading.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  return from >= 0 && (from < 40 || scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1);
}), name).toBe(true);

test('the old addresses open the right part of the home, keep their query and leave no page behind for Back', async ({ page, context }) => {
  await fixtureOwner(context, 'studio-home-moved');
  for (let i = 1; i <= 8; i++) await made(context, `Hall ${i}`, i === 1 ? [['Main stage', 14, 10]] : []);
  await page.goto('/files');
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  // The project list, slower than the page: its heading still ends at the top, with the focus.
  await page.route(/\/api\/dashboard\/scenes(\?|$)/, async (route) => { await new Promise((r) => setTimeout(r, 800)); await route.continue(); });
  await page.goto('/projects?from=mail');
  await expect(page).toHaveURL(/\/dashboard\?from=mail&show=projects$/);
  const projects = page.getByRole('region', { name: 'Projects · 8' });
  await expect(projects.getByRole('listitem')).toHaveCount(8);
  await expect(page.getByTestId('resume')).toBeAttached();
  await expect(projects.getByRole('heading', { name: 'Projects · 8' })).toBeFocused();
  await atTop(page, 'Projects · 8');
  await page.reload();
  await expect(page.getByTestId('resume')).toBeAttached();
  await expect(projects.getByRole('heading', { name: 'Projects · 8' })).toBeFocused();
  await atTop(page, 'Projects · 8');
  await page.goBack();
  await expect(page).toHaveURL(/\/files(\?|$)/);

  await page.goto('/studio?from=mail');
  await expect(page).toHaveURL(/\/dashboard\?from=mail$/);
  await expect(homeHeading(page)).toBeVisible();
  await expect(projects.getByRole('listitem')).toHaveCount(6);
  await page.goBack();
  await expect(page).toHaveURL(/\/files(\?|$)/);
  // The addresses below them stay as they were.
  const { id } = (await (await context.request.get('/api/projects')).json() as { id: string }[])[0];
  await page.goto(`/projects/${id}`);
  await expect(page).toHaveURL(new RegExp(`/projects/${id}$`));
  await page.goto('/projects/new');
  await expect(sheet(page)).toBeVisible();
  await expect(page).toHaveURL(/\/dashboard$/);
});

test('a scene list that arrives while the person types takes neither the focus nor their words', async ({ page, context }) => {
  await fixtureOwner(context, 'studio-home-late-scenes');
  await made(context, 'Gallery study', [['Gallery A', 12, 8]]);
  let answer!: () => void;
  const held = new Promise<void>((resolve) => { answer = resolve; });
  await page.route(/\/api\/dashboard\/scenes(\?|$)/, async (route) => { await held; await route.continue(); });
  await page.goto('/dashboard?show=scenes');
  await expect(page.getByRole('status', { name: 'Loading scenes' })).toBeVisible();
  const box = page.getByRole('textbox', { name: 'Describe a new scene' });
  await box.click();
  await page.keyboard.type('A narrow bar ');
  answer();
  await expect(page.getByTestId('all-scenes')).toBeVisible();
  await page.keyboard.type('with brass lamps');
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('A narrow bar with brass lamps');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('signing in at the old project address, or on all projects, comes back to all projects', async ({ page, context }) => {
  await fixtureOwner(context, 'studio-home-sign-in');
  const { email } = await (await context.request.get('/api/auth/user')).json() as { email: string };
  for (const path of ['/projects', '/dashboard?show=projects']) {
    await context.clearCookies();
    await page.goto(path);
    await page.getByTestId('button-login-email').click();
    await page.getByTestId('input-email').fill(email);
    await page.getByTestId('input-password').fill('test-password-123');
    await authSlot();
    await page.getByTestId('button-submit-email').click();
    await expect(page, path).toHaveURL(/\/dashboard\?show=projects$/);
    await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeFocused();
  }
});

test('all projects have search, filters and both layouts at every size, by keyboard, and hand over to all scenes', async ({ page, context }) => {
  test.setTimeout(240_000);
  await fixtureOwner(context, 'studio-home-gallery');
  for (const [title, category] of [['Depot retrospective', 'architecture-concept'], ['River pavilion', 'architecture-concept'], ['Winter arcade', 'set-design'], ['Harbour film', 'film-scenography'], ['Night market', 'set-design'], ['Foyer rework', 'interior-design']] as const) await made(context, title, [], category);
  await made(context, 'Stage left', [['Main stage', 14, 10]]);
  await made(context, `Gallery study ${'with a long name '.repeat(5)}`.trim(), [['Gallery B', 8, 12], ['Gallery A', 12, 8]], 'interior-design');
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await page.goto('/dashboard?show=projects');
    const projects = page.getByRole('region', { name: 'Projects · 8' }), items = projects.getByRole('listitem');
    await expect(items).toHaveCount(8);
    await expect(projects.getByRole('heading', { name: 'Projects · 8' })).toBeFocused();
    await atTop(page, 'Projects · 8');
    if (width === 1440 || width === 390) await picture(page, `gallery-${width}`);
    await sound(page, `gallery ${width}x${height}`);
    // From the heading the keyboard goes on to the ways out of the list, then its search.
    for (const name of ['All scenes', 'Show fewer projects']) { await page.keyboard.press('Tab'); await expect(projects.getByRole('link', { name })).toBeFocused(); }
    await page.keyboard.press('Tab');
    await expect(projects.getByRole('searchbox', { name: 'Search projects' })).toBeFocused();
    const before = (await projects.getByRole('searchbox').boundingBox())!.y;
    await page.keyboard.type('harbour');
    await expect(items).toHaveCount(1);
    expect(Math.abs((await projects.getByRole('searchbox').boundingBox())!.y - before), `the field moved at ${width}`).toBeLessThan(2);
    await sound(page, `found ${width}x${height}`);
    await page.keyboard.press('Tab');
    await expect(projects.getByLabel('Filter by category')).toBeFocused();
    await projects.getByRole('button', { name: /^Clear/ }).click();
    await expect(items).toHaveCount(8);
    await projects.getByRole('button', { name: 'List view' }).press('Enter');
    await sound(page, `rows ${width}x${height}`);
    if (width === 1440) await picture(page, 'gallery-rows-1440');
    await projects.getByRole('link', { name: 'All scenes' }).click();
    const scenes = page.getByTestId('all-scenes');
    await expect(scenes).toHaveJSProperty('open', true);
    await expect(scenes.locator('summary')).toBeFocused();
    await expect(scenes.locator('summary')).toBeInViewport({ ratio: 1 });
    await expect(items).toHaveCount(6);
    await page.goBack();
    await expect(items).toHaveCount(8);
    await expect(scenes).toHaveJSProperty('open', false);
    await projects.getByRole('link', { name: 'Show fewer projects' }).press('Enter');
    await expect(items).toHaveCount(6);
    await expect(projects.getByRole('heading', { name: 'Projects · 8' })).toBeFocused();
    await expect(projects.getByRole('heading', { name: 'Projects · 8' })).toBeInViewport();
  }
});

/** Both long lists with 400 rows made from one real row each, in the server's own pages. */
async function hundreds(page: Page, context: BrowserContext, group: string) {
  await fixtureOwner(context, group);
  if (!(await (await context.request.get('/api/projects')).json() as unknown[]).length) await made(context, 'Gallery study', [['Gallery A', 12, 8]]);
  const [project] = await (await context.request.get('/api/projects')).json() as { id: string; updatedAt: string }[];
  const [scene] = await (await context.request.get('/api/dashboard/scenes')).json() as DashboardScene[];
  const asked: string[] = [], state = { fail: false, deleted: false };
  for (const [path, one, word] of [['/api/projects', project, 'Hall'], ['/api/dashboard/scenes', { ...scene, projectId: `${project.id}-0` }, 'Room']] as const) {
    const rows = Array.from({ length: 400 }, (_, i) => ({ ...one, id: `${one.id}-${i}`, title: `${word} ${i}`, at: new Date(Date.parse(one.updatedAt) - i * 60_000).toISOString() })).map((row) => ({ ...row, updatedAt: row.at }));
    await page.route((url) => url.pathname === path, (route) => {
      const { searchParams: query, search } = new URL(route.request().url());
      asked.push(path + search);
      if (state.fail) return route.fulfill({ status: 503, json: { error: 'Synthetic outage' } });
      const cursor = query.get('cursor');
      // Something was deleted elsewhere, so the count changes, and the rows cannot be read again.
      if (state.deleted && !cursor) return route.fulfill({ status: 503, json: { error: 'Synthetic outage' } });
      return route.fulfill({ json: { ...takePage(rows.slice(0, state.deleted ? -1 : undefined).filter((row) => titleHas(row.title, query.get('q') ?? undefined)), Number(query.get('limit')), cursor ? readCursor(cursor) : null), formats: [] } });
    });
  }
  return { asked, state };
}

test('hundreds of projects and scenes open and are searched with few requests', async ({ page, context }) => {
  test.setTimeout(120_000);
  const { asked } = await hundreds(page, context, 'studio-home-many');
  const calls: string[] = [];
  page.on('request', (request) => { const url = new URL(request.url()); if (url.pathname.startsWith('/api/')) calls.push(url.pathname + url.search); });
  await page.goto('/dashboard?show=projects');
  const projects = page.getByRole('region', { name: 'Projects · 400' });
  await expect(projects.getByRole('listitem')).toHaveCount(24);
  await expect(page.getByTestId('all-scenes').locator('summary')).toHaveText('All scenes (400)');
  await atTop(page, 'Projects · 400');
  // One page of each list; the rail and Commands add no list of their own.
  expect(asked.sort()).toEqual(['/api/dashboard/scenes?limit=24', '/api/projects?limit=24']);
  // The notices of the service are one of them, on every page. Counted once the last one has left.
  await page.waitForLoadState('networkidle');
  expect(calls.length, calls.join(' ')).toBeLessThanOrEqual(10);
  await projects.getByRole('searchbox').focus();
  const started = Date.now();
  await page.keyboard.type('hall 399');
  await expect(projects.getByRole('listitem')).toHaveCount(1);
  expect(Date.now() - started).toBeLessThan(8000);
  await expect(projects.getByTestId('projects-total')).toHaveText(/^1 of 400 projects · /);
  expect(asked.at(-1)).toBe('/api/projects?limit=24&q=hall+399');
});

test('Show more works by keyboard at every size, keeps the focus and what is shown, and is tried again after a failure', async ({ page, context }) => {
  test.setTimeout(240_000);
  const { state } = await hundreds(page, context, 'studio-home-more');
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height });
    await page.goto('/dashboard?show=projects');
    const projects = page.getByRole('region', { name: 'Projects · 400' }), items = projects.getByRole('listitem');
    const more = projects.getByRole('button', { name: 'Show more projects' }), said = projects.getByTestId('projects-shown');
    await expect(items).toHaveCount(24);
    await expect(said).toHaveText('24 of 400 projects shown');
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(items).toHaveCount(48);
    await expect(more).toBeFocused();
    await expect(said).toHaveText('48 of 400 projects shown');
    // The page stays where it was, so what was added is what is seen.
    await expect(items.nth(24)).toBeInViewport();
    await sound(page, `more ${width}x${height}`);
    state.fail = true;
    await page.keyboard.press('Enter');
    await expect(projects.getByRole('alert')).toContainText('More projects could not be read. Synthetic outage');
    await expect(items).toHaveCount(48);
    const retry = projects.getByRole('button', { name: 'Retry reading more projects' });
    await expect(retry).toBeFocused();
    await sound(page, `more failed ${width}x${height}`);
    state.fail = false;
    await page.keyboard.press('Enter');
    await expect(items).toHaveCount(72);
    await expect(projects.getByRole('alert')).toHaveCount(0);
    if (width === 1440) {
      await page.setViewportSize({ width, height: 2100 });
      await page.goto('/dashboard?show=projects');
      await expect(said).toBeVisible();
      await picture(page, 'paged-home-1440');
    }
  }
});

test('scenes that cannot be read again after Show more stay on the page, at every size', async ({ page, context }) => {
  test.setTimeout(180_000);
  const { state } = await hundreds(page, context, 'studio-home-stale');
  for (const [width, height] of sizes) {
    state.deleted = false;
    await page.setViewportSize({ width, height });
    await page.goto('/dashboard?show=scenes');
    const all = page.getByTestId('all-scenes'), cards = all.locator('[data-testid^="scene-card-"]'), more = all.getByRole('button', { name: 'Show more scenes' });
    await expect(cards).toHaveCount(24);
    state.deleted = true;
    await more.press('Enter');
    await expect(page.getByTestId('scenes-failed').getByRole('alert')).toContainText('Your scenes could not be read. Synthetic outage What is shown may be out of date.');
    await expect(cards).toHaveCount(48);
    await expect(more).toBeFocused();
    await expect(page.getByTestId('resume')).toBeVisible();
    await sound(page, `stale ${width}x${height}`);
    state.deleted = false;
    await page.getByRole('button', { name: 'Retry reading scenes' }).press('Enter');
    await expect(page.getByTestId('scenes-failed')).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1 })).toBeFocused();
    await expect(cards).toHaveCount(48);
  }
});

test('long lists on the server: every project and scene is reached, a project is marked completed and taken back', async ({ page, context }) => {
  test.setTimeout(180_000);
  await fixtureOwner(context, 'studio-home-pages');
  await made(context, 'Stage left', Array.from({ length: 26 }, (_, i) => [`Room ${i + 1}`, 8, 6] as [string, number, number]));
  for (let i = 1; i <= 25; i++) await made(context, `Hall ${i}`, []);
  const scenes = await (await context.request.get('/api/dashboard/scenes')).json() as DashboardScene[];
  await page.goto('/dashboard?show=scenes');
  const all = page.getByTestId('all-scenes'), cards = all.locator('[data-testid^="scene-card-"]');
  await expect(cards).toHaveCount(24);
  // The oldest scene is edited elsewhere before its page is read: it is shown once, and none is missing.
  expect((await context.request.patch(`/api/scenes/${scenes[25].id}`, { data: { title: 'Room one' } })).ok()).toBe(true);
  await all.getByRole('button', { name: 'Show more scenes' }).press('Enter');
  await expect(page.getByTestId('resume').getByRole('heading', { name: 'Room one' })).toBeVisible();
  const last = all.getByRole('button', { name: 'Show more scenes' });
  if (await last.count()) await last.press('Enter');
  await expect(cards).toHaveCount(26);
  expect(new Set(await cards.evaluateAll((list) => list.map((card) => (card as HTMLElement).dataset.testid))).size).toBe(26);
  await expect(page.getByTestId('scenes-shown')).toBeFocused();
  // Beside the list, Commands finds a scene by name among all of them.
  await page.getByRole('button', { name: /^Open commands/ }).click();
  await page.getByPlaceholder('Find a command').fill('room 26');
  await expect(page.getByRole('dialog', { name: 'Commands' }).getByRole('option', { name: /^Room 26/ })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.goto('/dashboard?show=projects');
  const projects = page.getByTestId('home-projects'), items = projects.getByRole('listitem');
  await expect(items).toHaveCount(24);
  // Hall 1 is on no page yet; the server finds it.
  await projects.getByRole('searchbox').fill('hall 1');
  await expect(items).toHaveCount(11);
  await projects.getByRole('button', { name: 'Actions for Hall 1', exact: true }).press('Enter');
  await page.getByRole('menuitem', { name: 'Mark completed' }).press('Enter');
  await expect(items.first()).toContainText('Completed');
  await expect(projects.getByRole('button', { name: 'Actions for Hall 1', exact: true })).toBeFocused();
  await projects.getByLabel('Filter by status').selectOption('completed');
  await expect(items).toHaveCount(1);
  await sound(page, 'completed');
  await projects.getByRole('link', { name: 'Hall 1', exact: true }).click();
  await expect(page.locator('main').getByText('· Completed')).toBeVisible();
  await page.getByRole('button', { name: 'Project options' }).click();
  await page.getByRole('menuitem', { name: 'Mark draft' }).click();
  await expect(page.locator('main').getByText('· Completed')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Project options' })).toBeFocused();
  await sound(page, 'project');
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
  await page.route(/\/api\/projects(\?|$)/, (route) => fail ? route.fulfill({ status: 503, json: { error: 'Synthetic outage' } }) : route.continue());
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
