import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #359: the task menu's "Move to …" by pointer, keyboard and touch, from a newly
// created synthetic task. Local Worker and D1; no live data.
test.use({ screenshot: 'off', trace: 'off', viewport: { width: 1440, height: 900 } });

async function newTask(page: Page, title: string): Promise<string> {
  const created = page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/tasks');
  await page.getByTestId('button-create-task').click();
  await page.getByTestId('input-task-title').fill(title);
  await page.getByTestId('button-submit-task').click();
  const response = await created;
  expect(response.status()).toBe(201);
  return (await response.json() as { id: string }).id;
}

const column = (page: Page, name: string) =>
  page.locator('div.flex-1.flex.flex-col.min-w-full').filter({ has: page.locator('span.font-medium.text-sm', { hasText: new RegExp(`^${name}$`) }) }).first();
async function counts(page: Page) {
  const out: Record<string, number> = {};
  for (const name of ['Backlog', 'Done']) out[name] = Number(await column(page, name).locator('.rounded-full.text-xs').first().textContent());
  return out;
}

// #458: the error text is in the DOM twice for a second, once in the visible
// toast and once in Radix's visually hidden live region. Only the toast
// description carries the marker, and exactly one may match: no `.first()`.
async function expectOneVisualError(page: Page, text: string, timeout?: number) {
  const errors = page.getByTestId('toast-description').filter({ hasText: text });
  await expect(errors).toHaveCount(1, { timeout });
  await expect(errors).toBeVisible({ timeout });
  await expect(errors).toHaveText(text, { timeout });
}
// Records the assistive announcement whenever it appears; it lasts one second.
const watchAnnouncements = (page: Page, text: string) => page.evaluate((expected) => {
  const seen = () => [...document.querySelectorAll('[role="status"][aria-live="assertive"], [role="status"][aria-live="polite"]')]
    .some(region => !region.querySelector('[data-testid="toast-description"]') && region.textContent?.includes(expected));
  const state = window as unknown as { announcedError?: boolean };
  state.announcedError = seen();
  new MutationObserver(() => { if (seen()) state.announcedError = true; }).observe(document.body, { childList: true, subtree: true, characterData: true });
}, text);
const announced = (page: Page) => page.evaluate(() => (window as unknown as { announcedError?: boolean }).announcedError === true);
async function rejectFirstMove(page: Page, id: string) {
  const state = { rejected: 0 };
  await page.route(`**/api/tasks/${id}`, route => {
    if (route.request().method() !== 'PATCH' || state.rejected > 0) return route.fallback();
    state.rejected += 1;
    return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"synthetic failure"}' });
  });
  return state;
}

test('pointer click on Move to Done moves a new task once and it survives reload', async ({ page, context }) => {
  await fixtureOwner(context, 'tasks-move-menu');
  await page.goto('/tasks');
  const id = await newTask(page, `Synthetic move ${Date.now()}`);
  await expect(page.getByTestId(`card-task-${id}`)).toBeVisible();
  const before = await counts(page);
  const patches: unknown[] = [];
  page.on('request', r => { if (r.method() === 'PATCH' && new URL(r.url()).pathname === `/api/tasks/${id}`) patches.push(r.postDataJSON()); });

  await page.getByTestId(`button-task-menu-${id}`).click();
  const item = page.getByRole('menuitem', { name: 'Move to Done' });
  await item.click();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]).toEqual({ status: 'done' });
  await expect.poll(() => counts(page)).toEqual({ Backlog: before.Backlog - 1, Done: before.Done + 1 });
  await page.reload();
  await expect(column(page, 'Done').getByTestId(`card-task-${id}`)).toBeVisible();
});

test('keyboard Enter moves once, focus lands on the moved card, and a reverse move survives reload', async ({ page, context }) => {
  await fixtureOwner(context, 'tasks-move-menu-keys');
  await page.goto('/tasks');
  const id = await newTask(page, `Synthetic keys ${Date.now()}`);
  const patches: unknown[] = [];
  page.on('request', r => { if (r.method() === 'PATCH' && new URL(r.url()).pathname === `/api/tasks/${id}`) patches.push(r.postDataJSON()); });
  const trigger = page.getByTestId(`button-task-menu-${id}`);
  await expect(trigger).toHaveAccessibleName(/^Actions for Synthetic keys/);
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu')).toBeVisible();
  // Opening the menu by keyboard must not pick the card up.
  await expect(page.getByText(/Picked up draggable item/)).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Move to Backlog' })).toHaveAttribute('aria-disabled', 'true');
  await page.getByRole('menuitem', { name: 'Move to Done' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]).toEqual({ status: 'done' });
  await expect(column(page, 'Done').getByTestId(`card-task-${id}`)).toBeVisible();
  await expect(page.getByTestId(`button-task-menu-${id}`)).toBeFocused();

  await page.getByTestId(`button-task-menu-${id}`).click();
  await page.getByRole('menuitem', { name: 'Move to Backlog' }).click();
  await expect.poll(() => patches.length).toBe(2);
  expect(patches[1]).toEqual({ status: 'backlog' });
  await page.reload();
  await expect(column(page, 'Backlog').getByTestId(`card-task-${id}`)).toBeVisible();
  await expect(column(page, 'Done').getByTestId(`card-task-${id}`)).toHaveCount(0);
});

test('a rejected move keeps the card where it was and the menu usable', async ({ page, context }) => {
  await fixtureOwner(context, 'tasks-move-menu-reject');
  await page.goto('/tasks');
  const id = await newTask(page, `Synthetic reject ${Date.now()}`);
  const move = await rejectFirstMove(page, id);
  await watchAnnouncements(page, 'Failed to update task.');
  await page.getByTestId(`button-task-menu-${id}`).click();
  await page.getByRole('menuitem', { name: 'Move to Done' }).click();
  await expectOneVisualError(page, 'Failed to update task.');
  // The live region still announces the error to assistive technology.
  await expect.poll(() => announced(page)).toBe(true);
  expect(move.rejected).toBe(1);
  await expect(column(page, 'Backlog').getByTestId(`card-task-${id}`)).toBeVisible();
  await expect(page.getByTestId(`button-task-menu-${id}`)).toBeFocused();

  await page.getByTestId(`button-task-menu-${id}`).click();
  const retried = page.waitForResponse(r => r.request().method() === 'PATCH' && new URL(r.url()).pathname === `/api/tasks/${id}`);
  await page.getByRole('menuitem', { name: 'Move to Done' }).click();
  expect((await retried).status()).toBe(200);
  await expect(column(page, 'Done').getByTestId(`card-task-${id}`)).toBeVisible();
});

test('negative control: two simultaneous visual errors fail the one-error assertion', async ({ page, context }) => {
  await fixtureOwner(context, 'tasks-move-menu-reject');
  await page.goto('/tasks');
  const id = await newTask(page, `Synthetic two errors ${Date.now()}`);
  await rejectFirstMove(page, id);
  await page.getByTestId(`button-task-menu-${id}`).click();
  await page.getByRole('menuitem', { name: 'Move to Done' }).click();
  await expectOneVisualError(page, 'Failed to update task.');
  // The toaster shows one toast at a time, so the second visual error is a
  // synthetic copy of the first, placed beside it in the toast viewport.
  await page.getByTestId('toast-description').evaluate((description) => {
    const toast = description.closest('li')!;
    toast.parentElement!.append(toast.cloneNode(true));
  });
  const errors = page.getByTestId('toast-description').filter({ hasText: 'Failed to update task.' });
  await expect(errors).toHaveCount(2);
  for (const error of await errors.all()) await expect(error).toBeVisible();
  let failure = '';
  await expectOneVisualError(page, 'Failed to update task.', 1_000).catch((error: Error) => { failure = error.message; });
  expect(failure).toContain('toHaveCount');
  // A non-matching error beside the real one does not count against it.
  await errors.last().evaluate((copy) => { copy.textContent = 'Another synthetic error.'; });
  await expectOneVisualError(page, 'Failed to update task.');
});

test('the card body still drags by pointer and by keyboard', async ({ page, context }) => {
  await fixtureOwner(context, 'tasks-move-menu-drag');
  await page.goto('/tasks');
  const target = await newTask(page, `Synthetic target ${Date.now()}`);
  await page.getByTestId(`button-task-menu-${target}`).click();
  await page.getByRole('menuitem', { name: 'Move to Done' }).click();
  await expect(column(page, 'Done').getByTestId(`card-task-${target}`)).toBeVisible();
  const mover = await newTask(page, `Synthetic mover ${Date.now()}`);
  const card = page.getByTestId(`card-task-${mover}`);
  await expect(card).toBeVisible();

  // Keyboard: Space on the card picks it up, Space again drops it in place.
  await card.focus();
  await expect(card).toBeFocused();
  await page.keyboard.press('Space');
  await expect(card).toHaveAttribute('aria-pressed', 'true');
  // dnd-kit attaches the keyboard sensor's listeners on the next tick.
  await page.waitForTimeout(250);
  await page.keyboard.press('Space');
  await expect(card).not.toHaveAttribute('aria-pressed', 'true');

  // Pointer: drag the body onto the task in Done. Focus scrolls the board
  // only while the card is wholly out of view; bring all of it into view, as
  // a person would before pressing on it.
  await card.evaluate((el) => el.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  const patch = page.waitForRequest(r => r.method() === 'PATCH' && new URL(r.url()).pathname === `/api/tasks/${mover}`);
  const from = (await card.locator('span.font-medium.text-sm').boundingBox())!;
  const to = (await page.getByTestId(`card-task-${target}`).boundingBox())!;
  await page.mouse.move(from.x + 5, from.y + 5);
  await page.mouse.down();
  for (let i = 1; i <= 12; i += 1) await page.mouse.move(from.x + 5 + ((to.x + to.width / 2 - from.x - 5) * i) / 12, from.y + 5 + ((to.y + to.height / 2 - from.y - 5) * i) / 12);
  await page.mouse.up();
  expect((await patch).postDataJSON()).toEqual({ status: 'done' });
  await expect(column(page, 'Done').getByTestId(`card-task-${mover}`)).toBeVisible();
});
