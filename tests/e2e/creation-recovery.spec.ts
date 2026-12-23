import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #543 F6, F16, F19: what a person sees after a creation whose reply was lost
// or refused. The server's own record decides whether a scene was saved; the
// page never guesses, never creates by itself and never makes a second scene.

const CREATE = '**/api/scenes/create';
const LOOKUP = '**/api/scene-creations/*';
const sheet = (page: Page) => page.getByRole('dialog', { name: 'New scene' });
const panel = (page: Page) => sheet(page).getByTestId('creation-panel');
const interrupted = (page: Page) => sheet(page).getByTestId('creation-interrupted');
const notice = (page: Page) => page.getByTestId('creation-notice');
const stored = (page: Page) => page.evaluate(() => Object.keys(sessionStorage).filter((key) => key.startsWith('free-scene-creation:')).length);

type SavedScene = { id: string; projectId: string; title: string };
async function saved(context: BrowserContext) {
  const projects = await (await context.request.get('/api/projects')).json() as { id: string; title: string }[];
  const scenes: SavedScene[] = [];
  for (const project of projects) scenes.push(...await (await context.request.get(`/api/projects/${project.id}/scenes`)).json() as SavedScene[]);
  return { projects, scenes };
}
/** The server commits, then the reply is dropped. */
const loseReply = (page: Page) => page.route(CREATE, async (route) => {
  const response = await route.fetch();
  expect(response.status()).toBe(201);
  await route.abort('failed');
});
/** Create from the open sheet under a name of its own, and see it go unconfirmed. */
async function createUnconfirmed(page: Page, name: string) {
  await panel(page).getByLabel('Scene name', { exact: true }).fill(name);
  await panel(page).getByRole('button', { name: /^Create (project and )?scene/ }).click();
  await expect(interrupted(page).getByRole('status')).toContainText('Not confirmed · connection lost');
}

test('a lost reply after the server saved: Scenes says it was saved after a reload, and the next sheet is a fresh form', async ({ page, context }) => {
  test.setTimeout(90_000);
  await fixtureOwner(context, 's543-saved');
  await page.goto('/dashboard');
  await loseReply(page);
  await page.getByRole('button', { name: /^Start blank/ }).click();
  await createUnconfirmed(page, 'Synthetic lost reply');
  const before = await saved(context);
  expect(before.scenes.map((s) => s.title)).toEqual(['Synthetic lost reply']);
  await page.unroute(CREATE);
  const writes: string[] = [];
  page.on('request', (r) => { if (r.method() !== 'GET' && new URL(r.url()).pathname.startsWith('/api/')) writes.push(r.url()); });
  await page.reload();
  await expect(notice(page)).toContainText('“Synthetic lost reply” was saved');
  await expect(notice(page)).not.toContainText('Not confirmed');
  expect(await stored(page)).toBe(0);
  await page.getByTestId('button-new-scene-header').click();
  await expect(panel(page)).toBeVisible();
  await expect(interrupted(page)).toHaveCount(0);
  await expect(sheet(page)).toContainText('“Synthetic lost reply” was saved');
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  expect(writes).toEqual([]); // Establishing it wrote nothing.
  await notice(page).getByRole('link', { name: 'Open scene' }).click();
  await expect(page).toHaveURL(new RegExp(`/studio/${before.scenes[0].id}`));
  expect(await saved(context)).toEqual(before);
  await page.goto('/dashboard');
  await expect(page.getByTestId('resume')).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
});

test('away from Scenes the sheet itself finds the saved scene; another account in the tab sees none of it', async ({ page, context }) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 's543-sheet');
  await page.goto('/queue');
  await loseReply(page);
  await page.getByTestId('button-new-scene-header').click();
  await createUnconfirmed(page, 'Synthetic from queue');
  await page.unroute(CREATE);
  const key = await page.evaluate(() => Object.entries(sessionStorage).find(([k]) => k.startsWith('free-scene-creation:'))![1]);
  const { requestId } = JSON.parse(key) as { requestId: string };
  const lookup = await context.request.get(`/api/scene-creations/${requestId}`);
  expect(await lookup.json()).toMatchObject({ state: 'saved', scene: { title: 'Synthetic from queue' } });

  // The same tab, now signed in to another account.
  const mine = await context.cookies();
  await context.clearCookies();
  await fixtureOwner(context, 's543-other');
  expect((await context.request.get(`/api/scene-creations/${requestId}`)).status()).toBe(404);
  await page.goto('/dashboard');
  await expect(page.getByTestId('first-run')).toBeVisible();
  await expect(notice(page)).toHaveCount(0);
  await page.getByTestId('button-new-scene-header').click();
  await expect(panel(page)).toBeVisible();
  await expect(sheet(page)).not.toContainText('Synthetic from queue');

  await context.clearCookies();
  await context.addCookies(mine);
  await page.goto('/queue');
  await page.getByTestId('button-new-scene-header').click();
  await expect(sheet(page).getByTestId('creation-recovered')).toContainText('“Synthetic from queue” was saved');
  await expect(panel(page)).toBeVisible();
  await sheet(page).getByRole('link', { name: 'Open scene' }).click();
  await expect(page).toHaveURL(/\/studio\//);
  await expect(sheet(page)).toHaveCount(0);
  expect((await saved(context)).scenes).toHaveLength(1);
});

test('a request that never reached the server: the first-run view says so after a reload and Continue leads to one scene', async ({ page, context }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await fixtureOwner(context, 's543-unsent');
  await page.goto('/dashboard');
  await page.route(CREATE, (route) => route.abort('internetdisconnected'));
  await page.getByRole('button', { name: /^Try a sample/ }).click();
  await createUnconfirmed(page, 'Synthetic unsent');
  expect(await saved(context)).toEqual({ projects: [], scenes: [] });
  await page.unroute(CREATE);
  await page.reload();
  await expect(page.getByTestId('first-run')).toBeVisible();
  await expect(notice(page)).toContainText('“Synthetic unsent” is not confirmed');
  await expect(notice(page)).toContainText('No saved scene was found for it');
  await expect(page.getByTestId('scenes-status')).not.toContainText('nothing unsaved');
  const proceed = notice(page).getByRole('button', { name: 'Continue scene' });
  expect((await proceed.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await proceed.click();
  await expect(interrupted(page)).toContainText('Synthetic unsent');
  await expect(interrupted(page).getByRole('status')).toContainText('no saved scene was found');
  expect(await saved(context)).toEqual({ projects: [], scenes: [] }); // Still nothing without an action.
  await interrupted(page).getByRole('button', { name: 'Retry once' }).click();
  await expect(page).toHaveURL(/\/studio\//);
  const after = await saved(context);
  expect(after.projects).toHaveLength(1);
  expect(after.scenes.map((s) => s.title)).toEqual(['Synthetic unsent']);

  // The Resume card draws the sample's three rooms inside the footprint.
  await page.goto('/dashboard');
  await expect(notice(page)).toHaveCount(0);
  await expect(page.getByTestId('resume-preview').locator('polygon')).toHaveCount(3);
});

test('while the answer cannot be read the scene stays not confirmed; Start a different scene loses and duplicates nothing', async ({ page, context }) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 's543-different');
  await page.goto('/dashboard');
  await loseReply(page);
  await page.route(LOOKUP, (route) => route.abort('internetdisconnected'));
  await page.getByRole('button', { name: /^Start blank/ }).click();
  await createUnconfirmed(page, 'Synthetic first');
  await page.reload();
  await expect(notice(page)).toContainText('“Synthetic first” is not confirmed');
  await expect(notice(page)).toContainText('could not be checked');
  expect(await stored(page)).toBe(1);
  await notice(page).getByRole('button', { name: 'Continue scene' }).click();
  await expect(interrupted(page).getByRole('status')).toContainText('Not confirmed');

  // The server can be asked again: leaving the request behind names the scene it saved.
  await page.unroute(LOOKUP);
  await page.unroute(CREATE);
  await interrupted(page).getByRole('button', { name: 'Start a different scene' }).click();
  await expect(sheet(page).getByTestId('creation-recovered')).toContainText('“Synthetic first” was saved');
  await expect(panel(page).getByTestId('creation-destination')).toHaveText('My first project');
  await panel(page).getByLabel('Scene name', { exact: true }).fill('Synthetic second');
  await panel(page).getByRole('button', { name: /^Create scene/ }).click();
  await expect(page).toHaveURL(/\/studio\//);
  const after = await saved(context);
  expect(after.projects).toHaveLength(1);
  expect(after.scenes.map((s) => s.title).sort()).toEqual(['Synthetic first', 'Synthetic second']);
});

test('a certain refusal says why and keeps the form; signed out and too many requests keep the request to retry', async ({ page, context }) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 's543-refused');
  await page.goto('/projects');
  let answer: { status: number; error: string } | null = { status: 403, error: 'Forbidden' };
  const ids: string[] = [];
  await page.route(CREATE, async (route) => {
    ids.push((route.request().postDataJSON() as { requestId: string }).requestId);
    if (answer) await route.fulfill({ status: answer.status, json: { error: answer.error } });
    else await route.continue();
  });
  await page.getByRole('button', { name: 'New scene · free' }).click();
  await panel(page).getByRole('radio', { name: /Try a sample/ }).check();
  await panel(page).getByLabel('Scene name', { exact: true }).fill('Synthetic refused');
  await panel(page).getByLabel('Project name', { exact: true }).fill('Synthetic refused project');
  const create = panel(page).getByRole('button', { name: /^Create project and scene/ });
  await create.click();
  await expect(panel(page).getByRole('alert')).toContainText('Nothing was created');
  await expect(sheet(page)).not.toContainText(/Not confirmed|not acknowledged|reply was lost|Retry once|\{"/);
  await expect(panel(page).getByLabel('Scene name', { exact: true })).toHaveValue('Synthetic refused');
  await expect(panel(page).getByLabel('Project name', { exact: true })).toHaveValue('Synthetic refused project');
  await expect(panel(page).getByRole('radio', { name: /Try a sample/ })).toBeChecked();
  expect(await stored(page)).toBe(0);

  answer = { status: 429, error: 'Too many requests. Please try again later.' };
  await create.click();
  await expect(interrupted(page).getByRole('status')).toContainText('Not created · refused');
  await expect(interrupted(page).getByRole('alert')).toContainText('Wait a minute');
  await expect(interrupted(page)).not.toContainText(/not acknowledged|reply was lost/);
  answer = { status: 401, error: 'Unauthorized' };
  await interrupted(page).getByRole('button', { name: 'Retry once' }).click();
  await expect(interrupted(page).getByRole('alert')).toContainText('Sign in again');
  await expect(interrupted(page).getByRole('link', { name: 'Sign in in a new tab' })).toBeVisible();
  await expect(interrupted(page)).not.toContainText(/not acknowledged|reply was lost/);
  expect(await stored(page)).toBe(1);
  expect(await saved(context)).toEqual({ projects: [], scenes: [] });

  answer = null;
  await interrupted(page).getByRole('button', { name: 'Retry once' }).click();
  await expect(page).toHaveURL(/\/studio\//);
  expect(ids[0]).not.toBe(ids[1]); // The refused request was dropped …
  expect(new Set(ids.slice(1)).size).toBe(1); // … the one that could pass later was kept.
  expect((await saved(context)).scenes.map((s) => s.title)).toEqual(['Synthetic refused']);
});

const focused = (page: Page) => page.evaluate(() => {
  const at = document.activeElement;
  return !at || at === document.body ? 'nothing' : at.textContent!.trim().slice(0, 60);
});

test('the late reply of an earlier scene leaves the newer unconfirmed one alone, and Retry makes no second copy', async ({ page, context }) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 's543-order');
  await page.goto('/dashboard');
  let deliver!: () => void;
  const held = new Promise<void>((resolve) => { deliver = resolve; });
  await page.route(CREATE, async (route) => {
    const { title } = route.request().postDataJSON() as { title: string };
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    if (title === 'Synthetic beta') return route.abort('failed');
    await held;
    await route.fulfill({ response });
  });
  await page.getByRole('button', { name: /^Start blank/ }).click();
  await panel(page).getByLabel('Scene name', { exact: true }).fill('Synthetic alpha');
  await panel(page).getByRole('button', { name: /^Create (project and )?scene/ }).click();
  await expect.poll(async () => (await saved(context)).scenes.length).toBe(1);
  await page.keyboard.press('Escape');
  await expect(notice(page)).toContainText('“Synthetic alpha” was saved');
  await page.getByTestId('button-new-scene-header').click();
  await createUnconfirmed(page, 'Synthetic beta');

  const answered = page.waitForResponse((r) => r.url().endsWith('/api/scenes/create'));
  deliver();
  await (await answered).finished();
  await page.waitForTimeout(500); // The page has handled the reply; nothing on it may have moved.
  await expect(interrupted(page)).toContainText('Synthetic beta');
  expect(await stored(page)).toBe(1);
  await page.unroute(CREATE);
  await interrupted(page).getByRole('button', { name: 'Retry once' }).click();
  await expect(page).toHaveURL(/\/studio\//);
  expect((await saved(context)).scenes.map((s) => s.title).sort()).toEqual(['Synthetic alpha', 'Synthetic beta']);
});

test('a refused request found by the brief entry puts its own choices back', async ({ page, context }) => {
  test.setTimeout(90_000);
  await fixtureOwner(context, 's543-brief');
  await page.goto('/dashboard');
  await page.route(CREATE, (route) => route.abort('internetdisconnected'));
  await page.getByRole('button', { name: /^Try a sample/ }).click();
  await panel(page).getByLabel('Project name', { exact: true }).fill('Synthetic kept project');
  await createUnconfirmed(page, 'Synthetic kept');
  await page.unroute(CREATE);
  await page.route(CREATE, (route) => route.fulfill({ status: 403, json: { error: 'Forbidden' } }));
  await page.reload();
  await expect(notice(page)).toContainText('No saved scene was found');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('scenographist:new-scene', { detail: { brief: 'Synthetic brief words' } })));
  await interrupted(page).getByRole('button', { name: 'Retry once' }).click();
  await expect(sheet(page).getByRole('alert')).toContainText('Your choices are kept');
  await expect(panel(page).getByLabel('Scene name', { exact: true })).toHaveValue('Synthetic kept');
  await expect(panel(page).getByLabel('Project name', { exact: true })).toHaveValue('Synthetic kept project');
  await expect(panel(page).getByRole('radio', { name: /Try a sample/ })).toBeChecked();
  await panel(page).getByText('More options').click();
  await panel(page).getByRole('button', { name: 'Write a brief instead' }).click();
  await expect(sheet(page).getByLabel('Design brief or script page')).toHaveValue('Synthetic brief words');
});

test('keyboard focus stays on the notice and beside a refusal', async ({ page, context }) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 's543-focus');
  await page.goto('/projects');
  let refuse = true;
  await page.route(CREATE, async (route) => {
    if (refuse) return route.fulfill({ status: 413, json: { error: 'Too large' } });
    expect((await route.fetch()).status()).toBe(201);
    await route.abort('failed');
  });
  await page.getByRole('button', { name: 'New scene · free' }).click();
  await expect(panel(page)).toBeVisible();
  const create = panel(page).getByRole('button', { name: /^Create project and scene/ });
  await create.focus();
  await page.keyboard.press('Enter');
  await expect(panel(page).getByRole('alert')).toBeVisible();
  await expect(create).toBeFocused();

  refuse = false;
  await page.route(LOOKUP, (route) => route.abort('internetdisconnected'));
  await page.keyboard.press('Enter');
  await expect(interrupted(page).getByRole('status')).toContainText('connection lost');
  await expect(interrupted(page).getByRole('button', { name: 'Retry once' })).toBeFocused();
  await page.keyboard.press('Escape');
  const proceed = notice(page).getByRole('button', { name: 'Continue scene' });
  await expect(notice(page)).toContainText('could not be checked');
  await proceed.focus();
  await page.keyboard.press('Enter');
  await expect(interrupted(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(proceed).toBeFocused();

  await page.unroute(LOOKUP);
  await page.reload();
  await expect(notice(page)).toContainText('was saved');
  await notice(page).getByRole('button', { name: 'Dismiss' }).focus();
  await page.keyboard.press('Enter');
  await expect(notice(page)).toHaveCount(0);
  expect(await focused(page)).not.toBe('nothing');
});

test('another account signed in elsewhere, or an ended session, is not taken for an answer', async ({ page, context }) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 's543-switched');
  await page.goto('/dashboard');
  await loseReply(page);
  await page.getByRole('button', { name: /^Start blank/ }).click();
  await createUnconfirmed(page, 'Synthetic elsewhere');
  const mine = await context.cookies();
  // The page keeps showing the first account while its cookie becomes the second's.
  await context.clearCookies();
  await fixtureOwner(context, 's543-switched-to');
  await page.keyboard.press('Escape');
  await expect(notice(page)).toContainText('could not be checked');
  await expect(notice(page)).not.toContainText('No saved scene was found');

  await context.clearCookies();
  await notice(page).getByRole('button', { name: 'Continue scene' }).click();
  await expect(interrupted(page).getByRole('status')).toContainText('could not be checked');
  await interrupted(page).getByRole('button', { name: 'Start a different scene' }).click();
  await expect(sheet(page).getByTestId('creation-recovered')).toContainText('Whether “Synthetic elsewhere” was saved could not be checked');
  await context.addCookies(mine);
  expect((await saved(context)).scenes.map((s) => s.title)).toEqual(['Synthetic elsewhere']);
});
