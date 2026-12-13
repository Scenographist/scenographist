import { expect, test, type Page, type Route } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #356: the Scrum view's states. Scenographist cannot create a sprint (only
// GET /api/sprints exists), so sprints are mocked at the network edge.
// Tasks are real rows in the local Worker's D1. Synthetic data only.
test.use({ screenshot: 'off', trace: 'off', viewport: { width: 1440, height: 900 } });

const sprint = (over: Record<string, unknown> = {}) => ({
  id: 'sprint-synthetic-1', userId: 'synthetic', name: 'Synthetic load-in sprint', goal: 'Rig the synthetic truss',
  startDate: '2026-12-01', endDate: '2026-12-31', status: 'active', createdAt: '2026-12-01T00:00:00Z', ...over,
});
const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
const scrumTab = (page: Page) => page.locator('[data-testid^="tab-scrum"]:visible');
const kanbanTab = (page: Page) => page.locator('[data-testid^="tab-kanban"]:visible');

async function newTask(page: Page, title: string): Promise<string> {
  const created = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/tasks');
  await page.getByTestId('button-create-task').click();
  await page.getByTestId('input-task-title').fill(title);
  await page.getByTestId('button-submit-task').click();
  const response = await created;
  expect(response.status()).toBe(201);
  return (await response.json() as { id: string }).id;
}

test('empty: no creation promise, Kanban by keyboard, and 320px fits', async ({ page, context }) => {
  await fixtureOwner(context, 'tasks-scrum-empty');
  await page.route('**/api/sprints', route => json(route, []));
  await page.goto('/tasks');
  await scrumTab(page).click();
  await expect(page.getByRole('heading', { name: 'No active sprint' })).toBeVisible();
  await expect(page.getByText(/Create a new sprint/i)).toHaveCount(0);
  await expect(page.getByText("Sprints can't be started in Scenographist yet.", { exact: false })).toBeVisible();

  const action = page.getByRole('button', { name: 'Show Kanban board' });
  await action.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('sprint-board-empty')).toHaveCount(0);
  await expect(kanbanTab(page)).toHaveAttribute('data-state', 'active');
  await expect(kanbanTab(page)).toBeFocused();

  await page.setViewportSize({ width: 320, height: 640 });
  await scrumTab(page).click();
  await expect(page.getByRole('button', { name: 'Show Kanban board' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  const box = (await page.getByRole('button', { name: 'Show Kanban board' }).boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(320);
});

test('loading is not empty, then empty becomes active and survives reload', async ({ page, context }) => {
  await fixtureOwner(context, 'tasks-scrum-loading');
  let answer: unknown[] = [];
  let delay = 3000;
  await page.route('**/api/sprints', async route => {
    if (delay) await new Promise(r => setTimeout(r, delay));
    return json(route, answer);
  });
  await page.goto('/tasks');
  await scrumTab(page).click();
  await expect(page.getByRole('status').filter({ hasText: 'Loading sprints' })).toBeAttached();
  await expect(page.getByText('No active sprint')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'No active sprint' })).toBeVisible({ timeout: 10_000 });

  // A sprint becomes active elsewhere (there is no in-app way to start one).
  answer = [sprint()];
  delay = 0;
  await page.reload();
  await scrumTab(page).click();
  await expect(page.getByRole('heading', { name: 'Synthetic load-in sprint' })).toBeVisible();
  await expect(page.getByText('No active sprint')).toHaveCount(0);
  await page.reload();
  await scrumTab(page).click();
  await expect(page.getByRole('heading', { name: 'Synthetic load-in sprint' })).toBeVisible();
});

test('a failed lookup says so, retries once per activation, and keeps the Kanban way out', async ({ page, context }) => {
  await fixtureOwner(context, 'tasks-scrum-error');
  let calls = 0;
  let fail = true;
  await page.route('**/api/sprints', async route => {
    calls += 1;
    if (fail) return json(route, { error: 'synthetic failure' }, 500);
    await new Promise(r => setTimeout(r, 1500));
    return json(route, []);
  });
  await page.goto('/tasks');
  await scrumTab(page).click();
  await expect(page.getByRole('alert').filter({ hasText: "Sprints couldn't be loaded" })).toBeVisible();
  await expect(page.getByText('No active sprint')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Show Kanban board' })).toBeVisible();

  fail = false;
  const before = calls;
  const retry = page.getByTestId('button-sprint-retry');
  await retry.focus();
  await page.keyboard.press('Enter');
  await expect(retry).toHaveAttribute('aria-disabled', 'true');
  await expect(retry).toBeFocused();
  await page.keyboard.press('Enter');
  await retry.dispatchEvent('click');
  await expect(page.getByRole('heading', { name: 'No active sprint' })).toBeVisible();
  expect(calls - before).toBe(1);
});

test('Kanban to Scrum after a move: only this sprint\'s tasks, long name at phone landscape', async ({ page, context }) => {
  await fixtureOwner(context, 'tasks-scrum-transition');
  const long = 'Synthetic get-in and focus session for the second-act revolve with extended rigging notes';
  let inSprint = '';
  await page.route('**/api/sprints', route => json(route, [sprint({ name: long })]));
  await page.route('**/api/tasks', async route => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const rows = (await response.json()) as Array<Record<string, unknown>>;
    return json(route, rows.map(t => (t.id === inSprint ? { ...t, sprintId: 'sprint-synthetic-1' } : t)));
  });
  await page.goto('/tasks');
  inSprint = await newTask(page, `Synthetic sprint task ${Date.now()}`);
  const outside = await newTask(page, `Synthetic outside task ${Date.now()}`);
  // Keyboard path, which works with or without the #359 menu fix.
  const moved = page.waitForResponse(r => r.request().method() === 'PATCH' && new URL(r.url()).pathname === `/api/tasks/${inSprint}`);
  await page.getByTestId(`button-task-menu-${inSprint}`).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem', { name: 'Move to Done' }).focus();
  await page.keyboard.press('Enter');
  expect((await moved).status()).toBe(200);

  await page.setViewportSize({ width: 667, height: 375 });
  await page.reload();
  await scrumTab(page).click();
  await expect(page.getByText(long)).toBeVisible();
  await expect(page.getByTestId(`card-sprint-task-${inSprint}`)).toBeVisible();
  await expect(page.getByTestId(`card-sprint-task-${outside}`)).toHaveCount(0);
  await expect(page.getByTestId(`card-backlog-task-${outside}`)).toBeVisible();
  await expect(page.getByTestId(`card-backlog-task-${inSprint}`)).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(667);
  const name = (await page.getByText(long).boundingBox())!;
  expect(name.x + name.width).toBeLessThanOrEqual(667);
});
