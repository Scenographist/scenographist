import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #355: Settings names the signed-in account as the sidebar does, and shows
// the storage figure Files shows for the same project. Synthetic accounts and
// file listings only; no file is stored.
test.use({ screenshot: 'off', trace: 'off' });

const files = (projectId: string) => [1_048_576, 524_288].map((size, i) => ({
  id: String(i + 1).repeat(64).slice(0, 64), projectId, name: `fixture-${i + 1}.pdf`, contentType: 'application/pdf',
  size, createdAt: '2026-12-10T10:00:00.000Z', url: `/api/projects/${projectId}/files/${i + 1}`,
}));

async function noOverflow(page: Page, label: string) {
  const over = await page.evaluate(() => {
    const settings = document.querySelector('[data-testid="settings-page"]')!;
    return [document.documentElement, ...settings.querySelectorAll<HTMLElement>('[data-testid^="settings-"]')]
      .filter((el) => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > innerWidth + 1)
      .map((el) => (el as HTMLElement).dataset?.testid ?? el.tagName);
  });
  expect(over, `${label} overflow`).toEqual([]);
}

async function project(page: Page) {
  const response = await page.context().request.post('/api/projects', { data: { title: 'Gala stage', category: 'stage-design', chatType: 'concept' } });
  expect(response.status()).toBe(201);
  const created = await response.json() as { id: string };
  await page.route(`**/api/projects/${created.id}/files`, (r) => r.request().method() === 'GET' ? r.fulfill({ json: files(created.id) }) : r.fulfill({ status: 503, json: { error: 'fixture' } }));
  return created.id;
}

/** More › Account names the account; Esc closes More and returns focus to it. */
async function accountInMore(page: Page, text: string) {
  // On phones More also holds New scene, and its name says so.
  const phone = page.viewportSize()!.width < 768;
  const more = page.getByRole('button', { name: `More: ${phone ? 'new scene, ' : ''}renders, files, apps, account`, exact: true });
  await more.click();
  await expect(page.getByTestId('more-account')).toContainText(text);
  // The shell holds the account only here now, so a long name must truncate
  // inside More without widening the panel or the page.
  const over = await page.evaluate(() => {
    const account = document.querySelector<HTMLElement>('[data-testid="more-account"]')!;
    return [document.documentElement, account, ...account.querySelectorAll<HTMLElement>('span')]
      .filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'hidden' || el.getBoundingClientRect().right > innerWidth + 1)
      .map((el) => el.dataset?.testid ?? el.tagName);
  });
  expect(over, `More account overflow (${text})`).toEqual([]);
  const name = page.getByTestId('more-account-name');
  expect(await name.evaluate((el) => el.getBoundingClientRect().right <= el.closest('[data-testid="more-account"]')!.getBoundingClientRect().right + 1)).toBe(true);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('more-account')).toHaveCount(0);
  await expect(more).toBeFocused();
}

for (const width of [1440, 390, 320]) test(`Settings account and storage agree with More and Files at ${width}px`, async ({ page, context }) => {
  await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
  await fixtureOwner(context, 'settings-account');
  const id = await project(page);
  const mutations: string[] = [];
  page.on('request', (r) => { if (r.url().includes('/api/') && r.method() !== 'GET') mutations.push(`${r.method()} ${new URL(r.url()).pathname}`); });

  // A registered fixture account has an email and no name: both places show the email.
  await page.goto(`/files?project=${id}`);
  const filesSummary = '2 files · 1.5 MB';
  await expect(page.getByTestId('files-summary')).toHaveText(filesSummary);
  const me = await (await context.request.get('/api/auth/user')).json() as { email: string };
  // #149: the account moved from the sidebar into More › Account, at every width.
  await accountInMore(page, me.email);
  await page.goto('/settings');
  await expect(page.getByTestId('settings-account-name')).toHaveText(me.email);

  // Keyboard reaches Files and data: from the section list on phones, by Tab alone elsewhere.
  if (width < 640) {
    const jump = page.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Files and data', exact: true });
    for (let i = 0; i < 30 && !(await jump.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab');
    await expect(jump).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'Files and data', exact: true })).toBeFocused();
    await expect(page.getByRole('heading', { name: 'Files and data', exact: true })).toBeInViewport({ ratio: 1 });
  }
  const refresh = page.getByRole('button', { name: 'Refresh storage' });
  await expect(refresh).toBeEnabled();
  for (let i = 0; i < 40 && !(await refresh.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab');
  await expect(refresh).toBeFocused();
  const reading = page.getByTestId('settings-storage-reading');
  await expect(reading).toHaveText(`Gala stage: ${filesSummary}`);
  await expect(page.getByTestId('settings-storage').getByRole('progressbar')).toHaveCount(0);
  await expect(page.getByTestId('settings-storage')).toHaveAccessibleName('Storage usage');
  await expect(page.locator('body')).not.toContainText('296.55 MB');
  await noOverflow(page, `storage ${width}`);
  const result = await new AxeBuilder({ page }).include('[data-testid="settings-page"]').analyze();
  expect(result.violations.map((v) => v.id), `axe ${width}`).toEqual([]);

  // A populated and a very long synthetic profile, from the same answer the sidebar reads.
  const long = { firstName: 'Bartholomew-Alexandrina', lastName: 'Fitzgerald-Montgomery-Vanderbilt-Featherstonehaugh' };
  await page.route('**/api/auth/user', async (r) => r.fulfill({ json: { ...(await (await r.fetch()).json()), ...long, email: `${'very-long-synthetic-address'.repeat(3)}@example.test` } }));
  await page.reload();
  await expect(page.getByTestId('settings-account-name')).toHaveText(`${long.firstName} ${long.lastName}`);
  await noOverflow(page, `long profile ${width}`);
  await page.goto(`/files?project=${id}`);
  await accountInMore(page, `${long.firstName} ${long.lastName}`);
  expect(mutations).toEqual([]);
});

test('storage text stays whole at 200% text', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, 'settings-zoom');
  await project(page);
  await page.goto('/settings');
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await expect(page.getByTestId('settings-storage-reading')).toHaveText('Gala stage: 2 files · 1.5 MB');
  await page.getByTestId('settings-storage').scrollIntoViewIfNeeded();
  await noOverflow(page, 'storage 200%');
  const box = await page.getByTestId('settings-storage').boundingBox();
  const section = await page.getByTestId('settings-section-data').boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(section!.x + section!.width + 1);
});

test('signing out and into another account shows only the new one everywhere', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const settingsShows = async () => {
    const { email } = await (await context.request.get('/api/auth/user')).json() as { email: string };
    await page.goto('/settings');
    await expect(page.getByTestId('settings-account-name')).toHaveText(email);
    return email;
  };
  await fixtureOwner(context, 'switch-first');
  const first = await settingsShows();
  await page.goto('/projects');
  await page.getByRole('button', { name: 'More: renders, files, apps, account', exact: true }).click();
  await page.getByTestId('menu-signout').click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/settings');
  await expect(page.getByTestId('settings-account-name')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(first);
  await fixtureOwner(context, 'switch-second');
  const second = await settingsShows();
  expect(second).not.toBe(first);
  await page.reload();
  await expect(page.getByTestId('settings-account-name')).toHaveText(second);
  await page.goto('/projects');
  await accountInMore(page, second);
  await expect(page.locator('body')).not.toContainText(first);
});

for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]] as const) test(`App version compares the real page build with the server at ${width}px`, async ({ page, context }, info) => {
  await page.setViewportSize({ width, height });
  await fixtureOwner(context, 'settings-version');
  // The shell and /release.json are this build's own; only the revisions are given.
  const own = await (await context.request.get('/release.json')).json();
  const revision = 'a'.repeat(40);
  let server = revision;
  await page.route('**/release.json', (r) => r.fulfill({ json: { ...own, release: { ...own.release, revision } } }));
  await page.route('**/api/release', async (r) => {
    // Long enough for the browser to move focus off a button that was disabled meanwhile.
    if (server !== revision) await new Promise((done) => setTimeout(done, 300));
    await r.fulfill({ json: { release: { ...own.release, component: 'api', revision: server } } });
  });
  await page.goto('/settings');
  const both = page.getByTestId('app-version-both');
  await expect(both).toHaveText('Same release');
  await expect(page.getByTestId('app-version-app')).toContainText('aaaaaaa · built ');
  await noOverflow(page, `version ${width}`);
  // The page scrolls inside the shell, so grow the window to see all of it.
  await page.screenshot({ path: info.outputPath(`settings-${width}.png`) });
  const full = await page.getByTestId('settings-page').evaluate((el) => el.scrollHeight);
  await page.setViewportSize({ width, height: full + 200 });
  await page.screenshot({ path: info.outputPath(`settings-${width}-all.png`) });
  server = 'b'.repeat(40);
  await page.getByRole('button', { name: 'Check again' }).press('Enter');
  await expect(both).toHaveText('Different releases');
  // The keyboard keeps its place, so the check can be pressed again.
  await expect(page.getByRole('button', { name: 'Check again' })).toBeFocused();
});
