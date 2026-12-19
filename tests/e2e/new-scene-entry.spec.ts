import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #6 / #292: the header New scene and /projects/new open the sheet once per
// intentional entry. History, Back/Forward and later navigation never reopen
// a dismissed sheet or open one late.

const countOpens = (page: Page) => page.addInitScript(() => {
  (window as unknown as { opens: number }).opens = 0;
  window.addEventListener('scenographist:new-scene', () => { (window as unknown as { opens: number }).opens++; });
});
const opens = (page: Page) => page.evaluate(() => (window as unknown as { opens: number }).opens);
const sheet = (page: Page) => page.getByRole('dialog', { name: 'New scene' });
const settle = (page: Page) => page.waitForTimeout(600);

test('each header entry opens one sheet with focus inside; Back and Forward never reopen it', async ({ page, context }) => {
  test.setTimeout(90_000);
  await fixtureOwner(context, 'new-scene-entry');
  await countOpens(page);
  await page.goto('/queue');
  await expect(page.getByTestId('button-new-scene-header')).toBeVisible();

  for (let entry = 1; entry <= 3; entry++) {
    await page.getByTestId('button-new-scene-header').click();
    await expect(sheet(page)).toHaveCount(1);
    await expect(page).toHaveURL(/\/dashboard$/);
    expect(await sheet(page).evaluate((d) => d.contains(document.activeElement))).toBe(true);
    await settle(page);
    expect(await opens(page)).toBe(entry);
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);
    expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
  }

  // Back leaves the Dashboard; it does not land on /projects/new and reopen the sheet.
  await page.goBack();
  await settle(page);
  expect(new URL(page.url()).pathname).not.toBe('/projects/new');
  await expect(sheet(page)).toHaveCount(0);
  await page.goForward();
  await settle(page);
  await expect(sheet(page)).toHaveCount(0);
  expect(await opens(page)).toBe(3);
  // Fast Back/Forward.
  for (let i = 0; i < 4; i++) { await page.goBack(); await page.goForward(); }
  await settle(page);
  await expect(sheet(page)).toHaveCount(0);
  expect(await opens(page)).toBe(3);
});

test('a direct /projects/new opens one sheet, leaves no /projects/new history entry, and a route switch closes nothing late', async ({ page, context }) => {
  test.setTimeout(60_000);
  await fixtureOwner(context, 'new-scene-entry');
  await countOpens(page);
  await page.goto('/queue');
  await page.goto('/projects/new');
  await expect(sheet(page)).toHaveCount(1);
  await expect(page).toHaveURL(/\/dashboard$/);
  await settle(page);
  expect(await opens(page)).toBe(1);
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await page.goBack();
  await settle(page);
  await expect(page).toHaveURL(/\/queue$/);
  await expect(sheet(page)).toHaveCount(0);
  await page.goForward();
  await settle(page);
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(sheet(page)).toHaveCount(0);

  // Header entry followed at once by an in-app route switch: no sheet opens over the new route.
  await page.evaluate(() => {
    (document.querySelector('[data-testid="button-new-scene-header"]') as HTMLElement).click();
    history.pushState(null, '', '/queue');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await settle(page);
  expect(new URL(page.url()).pathname).toBe('/queue');
  await expect(sheet(page)).toHaveCount(0);
});

test('from Studio, the header New scene and the N shortcut each open one creation sheet in the scene\'s project, return focus, and send no breakdown request', async ({ page, context }) => {
  test.setTimeout(90_000);
  await fixtureOwner(context, 'new-scene-entry');
  const project = await (await context.request.post('/api/projects', { data: { title: 'Studio entry', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Entry scene' } })).json() as { id: string };
  const calls: string[] = [];
  page.on('request', (r) => { if (r.method() !== 'GET' && new URL(r.url()).pathname.startsWith('/api/breakdowns')) calls.push(r.url()); });
  await countOpens(page);
  // #353: the shared creation sheet, with the scene's project as its selected destination.
  const creation = sheet(page).getByTestId('creation-panel');
  await page.goto(`/studio/${scene.id}`);
  // In Studio the header slot holds Studio's own New scene, bound to N.
  const header = page.getByRole('main').getByRole('button', { name: /^\+ New scene/ });
  await expect(header).toBeVisible();

  const entries: [string, () => Promise<void>][] = [
    ['header', () => header.click()],
    ['N', async () => {
      // Keyboard users reach N from a focused Studio control (not a text field).
      const control = page.getByRole('main').getByRole('button', { name: 'Export' });
      await control.focus();
      await page.keyboard.press('n');
    }],
  ];
  for (const [i, [, enter]] of entries.entries()) {
    await page.evaluate(() => document.querySelectorAll('[data-entry-opener]').forEach((e) => e.removeAttribute('data-entry-opener')));
    await enter();
    await expect(sheet(page)).toHaveCount(1);
    await expect(creation).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/studio/${scene.id}$`));
    await expect(creation.getByTestId('creation-destination')).toHaveText('Studio entry');
    expect(await sheet(page).evaluate((d) => d.contains(document.activeElement))).toBe(true);
    await settle(page);
    expect(await opens(page)).toBe(i + 1);
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);
    // Focus returns to the Studio control the entry came from.
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.closest('main') !== null)).toBe(true);
  }
  await settle(page);
  await expect(sheet(page)).toHaveCount(0);
  expect(await opens(page)).toBe(2);
  expect(calls).toEqual([]);
});
