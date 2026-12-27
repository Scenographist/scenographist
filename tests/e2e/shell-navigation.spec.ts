import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #149: the shell. The rail has Search, the pages, the open scene, sessions,
// Help and Settings; More has Apps, Tasks and Account too, and on phones the
// rail's rows; workspaces switch from the breadcrumb chooser, G-sequences and
// Commands. Synthetic account and scene.
test.use({ screenshot: 'off', trace: 'off' });

async function scene(page: Page) {
  const project = await (await page.context().request.post('/api/projects', { data: { title: 'Harbour light exhibition', category: 'stage-design', chatType: 'concept' } })).json();
  return (await (await page.context().request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Harbour light, three rooms', bounds: { width: 24, depth: 18, height: 6 } } })).json()) as { id: string; title: string };
}
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const chooser = (page: Page) => page.getByRole('button', { name: /Switch workspace$/ });
// On phones More also holds New scene, and its name says so.
const more = (page: Page) =>
  page.getByRole('button', { name: `More: ${page.viewportSize()!.width < 768 ? 'new scene, ' : ''}renders, files, apps, account`, exact: true });
// Popovers fade and zoom in for 150 ms. Scan or measure only once that has
// finished: mid-fade the text is part-transparent, so axe blends it into the
// background and reports contrast the settled panel does not have.
const settled = (page: Page) =>
  page.locator('[data-radix-popper-content-wrapper]').evaluateAll((els) => Promise.all(els.flatMap((el) => el.getAnimations({ subtree: true }).map((a) => a.finished))));
// A sheet takes focus a moment before it listens for Esc, and an Esc sent in
// between is lost. Close it once it holds focus and has finished opening.
async function closeSheet(page: Page, dialog = page.getByRole('dialog')) {
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await dialog.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
}

test('desktop: rail, workspace chooser, More, keyboard sequences and recovery at 1440x900', async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, 'shell-desktop');
  const s = await scene(page);
  await page.goto(`/studio/${s.id}`);
  await expect(page.getByRole('heading', { name: s.title, exact: true })).toBeVisible();

  // Rail: the pages, the open scene under its own name, and no Operations without the role.
  const rail = page.getByRole('navigation', { name: 'Primary' });
  await expect(rail.getByTestId('link-scenes')).toHaveAttribute('href', '/dashboard');
  await expect(rail.getByTestId('link-active-workspace')).toHaveAttribute('aria-current', 'page');
  await expect(rail.getByTestId('link-active-workspace')).toHaveText(`${s.title}Open scene`);
  for (const moved of ['link-apps', 'link-draw', 'link-voice', 'link-render-queue', 'button-user-menu']) await expect(page.getByTestId(moved)).toHaveCount(0);
  for (const [name, href] of [['New scene', '/projects/new'], ['Renders', '/queue'], ['Files', '/files'], ['Help', '/help'], ['Settings', '/settings']])
    await expect(rail.getByRole('link', { name, exact: true })).toHaveAttribute('href', href);

  // Compact breadcrumb: Scenes / workspace chooser; the clock left the top bar.
  const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
  await expect(crumbs.getByRole('link', { name: 'Scenes', exact: true })).toHaveAttribute('href', '/dashboard');
  await expect(chooser(page)).toHaveText('Experience Studio');
  await expect(page.getByRole('banner').getByLabel('Local time')).toHaveCount(0);

  // Chooser by keyboard: current is marked in words, Esc returns focus.
  await chooser(page).focus();
  await page.keyboard.press('Enter');
  const list = page.getByRole('navigation', { name: 'Workspaces' });
  await expect(list.getByRole('link', { name: /Experience Studio/ })).toHaveAttribute('aria-current', 'page');
  await expect(list.getByRole('link', { name: /Experience Studio/ })).toContainText('Current');
  await expect(list.getByRole('link', { name: /Review and installation/ })).toHaveAttribute('href', `/studio/${s.id}?review=1`);
  await expect(list.getByRole('link', { name: /First project/ })).toContainText('G F');
  // Operations without the role: listed with a lock, explained, never a link.
  await expect(page.getByTestId('link-operations')).toHaveCount(0);
  await expect(page.getByTestId('link-workspace-operations')).toHaveCount(0);
  const ops = list.getByTestId('workspace-operations-locked');
  await expect(ops).toContainText('Admin role');
  await ops.click();
  await expect(ops).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText(/Operations needs the Admin role/)).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(`/studio/${s.id}`);
  await settled(page);
  expect((await new AxeBuilder({ page }).include('[data-radix-popper-content-wrapper]').analyze()).violations.map((v) => v.id)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await expect(chooser(page)).toBeFocused();

  // G then R keeps the scene and opens Review and installation.
  await page.keyboard.press('g');
  await page.keyboard.press('r');
  await expect(page).toHaveURL(new RegExp(`/studio/${s.id}\\?review=1$`));
  // Review opens its share sheet over the same scene; closing it leaves the workspace.
  await closeSheet(page);
  await expect(chooser(page)).toHaveText('Review and installation');

  // More: one disclosure; every moved route is reachable from it.
  await more(page).click();
  const menu = page.getByRole('navigation', { name: 'More' });
  // The top bar shows New scene here, so More does not repeat it.
  await expect(page.getByRole('banner').getByRole('link', { name: 'New scene', exact: true })).toBeVisible();
  await expect(menu.getByRole('link', { name: /^New scene/ })).toHaveCount(0);
  for (const [name, href] of [['Renders', '/queue'], ['Files', '/files'], ['All sessions', '/sessions'], ['Apps', '/apps'], ['Tasks', '/tasks']])
    await expect(menu.getByRole('link', { name: new RegExp(`^${name}`) })).toHaveAttribute('href', href);
  const account = page.getByRole('region', { name: 'Account' });
  await expect(account).toContainText('@example.test');
  await expect(account.getByLabel('Local time')).toBeVisible();
  await expect(account.getByRole('link', { name: /Settings/ })).toHaveAttribute('href', '/settings');
  await expect(account.getByRole('button', { name: /Sign out/ })).toBeVisible();
  await settled(page);
  expect((await new AxeBuilder({ page }).include('[data-radix-popper-content-wrapper]').analyze()).violations.map((v) => v.id)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(more(page)).toBeFocused();
  // By keyboard, More starts on its first row, not on Sign out.
  await page.keyboard.press('Enter');
  await expect(menu.getByRole('link', { name: /^Renders/ })).toBeFocused();
  // The row has focus a moment before the panel listens for Esc.
  await settled(page);
  await page.keyboard.press('Escape');
  await expect(more(page)).toBeFocused();
  await more(page).click();
  await menu.getByRole('link', { name: /^Renders/ }).click();
  await expect(page).toHaveURL(/\/queue$/);
  await expect(chooser(page)).toHaveText('Renders');

  // The returning user's last scene stays in the rail on a More page.
  await expect(rail.getByTestId('link-active-workspace')).toHaveAttribute('href', `/studio/${s.id}?review=1`);
  await expect(rail.getByTestId('link-active-workspace')).not.toHaveAttribute('aria-current', 'page');

  // Commands reaches the same places.
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByPlaceholder('Find a command').fill('Open Files');
  await page.keyboard.press('Enter');
  // Files adds the project it opened on to its address.
  await expect(page).toHaveURL(/\/files(\?.*)?$/);
  // Until the palette has gone its input still has focus and takes Ctrl+K.
  await expect(page.getByRole('dialog', { name: 'Commands' })).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByPlaceholder('Find a command').fill('Workspace: Connect');
  await expect(page.getByRole('option', { name: /Workspace: Connect/ })).toContainText('g then c');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/apps$/);
  await expect(page.locator('#connect-heading')).toBeFocused();

  // Interrupted → recovered: the status is words plus a mark, and the page stays.
  const status = page.getByTestId('connection-status');
  await context.setOffline(true);
  await expect(status).toHaveText('Offline · this page stays open; reconnect to save');
  await expect(page.locator('#connect-heading')).toBeVisible();
  await context.setOffline(false);
  await expect(status).toHaveText('Signed in · back online');
  expect(await noOverflow(page)).toBe(true);

  // Expired opens in place: the session ends while away; on reconnect the
  // status says so with a way back, and the page is not replaced.
  const cookies = await context.cookies();
  await context.clearCookies();
  await context.setOffline(true);
  await context.setOffline(false);
  await expect(status).toHaveText('Session expired · this page and your edits stay open; sign in again to save');
  await expect(page.getByRole('link', { name: 'Sign in in a new tab' })).toHaveAttribute('target', '_blank');
  await expect(page.locator('#connect-heading')).toBeVisible();
  await expect(page).toHaveURL(/\/apps$/);
  expect(await noOverflow(page)).toBe(true);
  await context.addCookies(cookies);
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(status).toHaveText('Signed in · back online');
  await expect(page.getByRole('button', { name: 'Check again' })).toHaveCount(0);

  // G then R with no scene open is turned off, and its R never reaches the
  // page's own R (Jobs: retry a job); nothing is requested or opened.
  await page.goto('/queue');
  const mutations: string[] = [];
  page.on('request', (r) => { if (r.method() !== 'GET') mutations.push(`${r.method()} ${new URL(r.url()).pathname}`); });
  await page.locator('body').click({ position: { x: 1, y: 1 } });
  await page.keyboard.press('g');
  await page.keyboard.press('r');
  await expect(page).toHaveURL(/\/queue$/);
  expect(mutations).toEqual([]);

  // S, the Studio row's key, keeps the scene like the row does.
  await page.goto(`/studio/${s.id}?review=1`);
  await closeSheet(page);
  await page.keyboard.press('s');
  await expect(page).toHaveURL(new RegExp(`/studio/${s.id}$`));
});

for (const [width, height] of [[390, 844], [320, 844]] as const) {
  test(`phone: Back, chooser, Commands and More are 44 px targets with no rail at ${width}x${height}`, async ({ page, context }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width, height });
    await fixtureOwner(context, `shell-phone-${width}`);
    const s = await scene(page);
    await page.goto(`/studio/${s.id}`);
    await expect(page.getByRole('heading', { name: s.title, exact: true })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Primary' })).toHaveCount(0);
    const back = page.getByRole('link', { name: 'Back to Scenes' });
    for (const target of [back, chooser(page), page.getByRole('button', { name: /^Open commands/ }), more(page)]) {
      const box = (await target.boundingBox())!;
      expect(Math.min(box.height, box.width), await target.getAttribute('aria-label') ?? '').toBeGreaterThanOrEqual(44);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    }
    expect(await noOverflow(page)).toBe(true);

    // More: rows are 44 px, the panel fits, Esc returns focus to More.
    await more(page).click();
    const menu = page.getByRole('navigation', { name: 'More' });
    await settled(page);
    for (const row of await menu.getByRole('link').all()) expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    const panel = (await page.getByTestId('more-menu').boundingBox())!;
    expect(panel.x).toBeGreaterThanOrEqual(0);
    expect(panel.x + panel.width).toBeLessThanOrEqual(width);
    await page.keyboard.press('Escape');
    await expect(more(page)).toBeFocused();

    // Chooser: switch workspace without losing the scene.
    await chooser(page).click();
    const list = page.getByRole('navigation', { name: 'Workspaces' });
    await expect(list.getByTestId('workspace-operations-locked')).toBeVisible();
    await list.getByRole('link', { name: /Review and installation/ }).click();
    await expect(page).toHaveURL(new RegExp(`/studio/${s.id}\\?review=1$`));
    await closeSheet(page);

    // Back returns to Scenes; there the chooser names its job and Back is gone.
    await back.click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(chooser(page)).toHaveText('Workspace');
    await expect(back).toHaveCount(0);
    expect(await noOverflow(page)).toBe(true);
  });
}

for (const [width, height] of [[390, 844], [320, 844]] as const) {
  test(`phone: New scene is a More row on every page, by keyboard and touch, at ${width}x${height}`, async ({ browser }) => {
    test.setTimeout(120_000);
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await fixtureOwner(context, `shell-new-scene-${width}`);
    const s = await scene(page);
    const [project] = (await (await context.request.get('/api/projects')).json()) as { id: string }[];
    const sheet = page.getByRole('dialog', { name: 'New scene' });
    const menu = page.getByRole('navigation', { name: 'More' });
    const row = menu.getByRole('link', { name: /^New scene/ });

    // The project page's own actions take New scene's place in the top bar.
    await page.goto(`/projects/${project.id}`);
    await expect(more(page)).toBeVisible();
    await expect(page.getByRole('main').getByText('Harbour light exhibition').first()).toBeVisible();
    await expect(page.getByTestId('button-new-scene-header')).toBeHidden();

    // Touch: after Search and Studio, as in the rail; 44 px, inside the screen.
    await more(page).tap();
    await expect(row).toHaveText('New sceneBlank, sample or brief');
    await expect(menu.getByRole('link').nth(1)).toHaveAttribute('data-testid', 'menu-new-scene');
    await settled(page);
    const box = (await row.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect((await new AxeBuilder({ page }).include('[data-radix-popper-content-wrapper]').analyze()).violations.map((v) => v.id)).toEqual([]);
    await row.tap();
    await expect(sheet.getByTestId('creation-panel')).toBeVisible();
    await expect(menu).toHaveCount(0);
    await expect(page).toHaveURL(/\/dashboard$/);
    await closeSheet(page, sheet);
    await expect(more(page)).toBeFocused();

    // Keyboard: More opens on its first row, Search; two rows on, Enter opens the sheet; Esc returns to More.
    await page.goto(`/projects/${project.id}`);
    await more(page).focus();
    await page.keyboard.press('Enter');
    await expect(menu.getByTestId('menu-commands')).toBeFocused();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Tab');
    await expect(row).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(sheet.getByTestId('creation-panel')).toBeVisible();
    await expect(menu).toHaveCount(0);
    await closeSheet(page, sheet);
    await expect(more(page)).toBeFocused();

    // Every other page offers the same row. Settings is a modal dialog over
    // the shell, so its top bar, More included, is behind it until it closes.
    for (const path of ['/dashboard', '/projects', `/studio/${s.id}`, '/apps', '/queue', '/files', '/tasks']) {
      await page.goto(path);
      await more(page).tap();
      await expect(row, path).toBeVisible();
      await expect(row).toHaveAttribute('href', '/projects/new');
      expect(await noOverflow(page), path).toBe(true);
    }
    await context.close();
  });
}

// Short phones: the panel stops at the screen edge and scrolls, so its last
// row, Sign out, can still be reached.
for (const [width, height] of [[375, 553], [320, 568], [667, 375]] as const) {
  test(`phone: More fits the screen and scrolls to Sign out at ${width}x${height}`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width, height }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await fixtureOwner(context, `shell-short-${width}`);
    await page.goto('/queue');
    await more(page).tap();
    await settled(page);
    const panel = (await page.getByTestId('more-menu').boundingBox())!;
    expect(panel.y).toBeGreaterThanOrEqual(0);
    expect(panel.y + panel.height).toBeLessThanOrEqual(height);
    expect(await noOverflow(page)).toBe(true);
    const signOut = page.getByRole('region', { name: 'Account' }).getByRole('button', { name: 'Sign out' });
    await signOut.scrollIntoViewIfNeeded();
    await expect(signOut).toBeInViewport({ ratio: 1 });
    const loggedOut = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/logout');
    await signOut.tap();
    expect((await loggedOut).ok()).toBe(true);
    await expect(page).toHaveURL((url) => url.pathname === '/');
    await context.close();
  });
}

// One control, one tab stop, named at every width: only the icon shows below
// 1024.
for (const width of [390, 768, 1024, 1440]) {
  test(`the top bar's New scene is one named link and one tab stop at ${width}`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: 844 });
    await fixtureOwner(context, `shell-header-new-scene-${width}`);
    await page.goto('/queue');
    const banner = page.getByRole('banner');
    const link = banner.getByRole('link', { name: 'New scene', exact: true });
    await expect(link).toBeVisible();
    await expect(banner.getByRole('button', { name: /^New scene/ })).toHaveCount(0);
    if (width < 768) expect(Math.min((await link.boundingBox())!.width, (await link.boundingBox())!.height)).toBeGreaterThanOrEqual(44);
    await link.focus();
    await page.keyboard.press('Tab');
    await expect(banner.getByRole('button', { name: /^Open commands/ })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(link).toBeFocused();
    await page.keyboard.press('Enter');
    const sheet = page.getByRole('dialog', { name: 'New scene' });
    await expect(sheet).toBeVisible();
    await closeSheet(page, sheet);
    await expect(link).toBeFocused();
  });
}

test('the rail: keyboard order, current page, width, a long name and closing it', async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, 'shell-rail');
  const rail = page.getByRole('navigation', { name: 'Primary' }), width = async () => Math.round((await rail.boundingBox())!.width);
  // With no scene there is no scene row, and Renders has no number when nothing runs.
  await page.goto('/files');
  await expect(rail.getByTestId('rail-files')).toHaveAttribute('aria-current', 'page');
  await expect(rail.locator('[aria-current]')).toHaveCount(1);
  await expect(rail.getByTestId('link-active-workspace')).toHaveCount(0);
  await expect(rail.getByTestId('rail-jobs')).toHaveText('Renders');
  await expect.poll(width).toBe(248);

  await scene(page);
  const project = (await (await context.request.get('/api/projects')).json() as { id: string }[])[0];
  const long = `Harbour ${'light '.repeat(18)}`.trim();
  const { id } = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: long } })).json() as { id: string };
  await page.route('**/api/generate/jobs', (route) => route.fulfill({ json: [{ status: 'running' }, { status: 'running' }, { status: 'queued' }] }));
  await page.goto(`/studio/${id}`);
  const open = rail.getByTestId('link-active-workspace');
  await expect(open).toHaveAttribute('aria-current', 'page');
  // On a scene the rail stays as narrow as it was.
  await expect.poll(width).toBe(160);
  await expect(rail.getByTestId('rail-jobs')).toContainText('2 running');
  expect((await new AxeBuilder({ page }).include('[role="navigation"][aria-label="Primary"]').analyze()).violations.map((v) => v.id)).toEqual([]);

  await page.goto('/tasks');
  await expect(open).toContainText(long);
  await expect(open).toContainText('Last open scene');
  await expect.poll(width).toBe(248);
  expect(await rail.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  const order = ['link-logo', 'rail-search', 'link-scenes', 'rail-new-scene', 'rail-jobs', 'link-active-workspace', 'rail-files'];
  await rail.getByTestId('link-logo').focus();
  for (const id of order) {
    await expect(rail.getByTestId(id)).toBeFocused();
    expect((await rail.getByTestId(id).boundingBox())!.height, id).toBeGreaterThanOrEqual(44);
    await page.keyboard.press('Tab');
  }
  await expect(rail.getByRole('link', { name: '+ New session' })).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(rail.getByTestId('rail-help')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(rail.getByTestId('rail-settings')).toBeFocused();
  expect((await new AxeBuilder({ page }).include('[role="navigation"][aria-label="Primary"]').analyze()).violations.map((v) => v.id)).toEqual([]);

  // Search opens Commands and has the focus back afterwards.
  await rail.getByTestId('rail-search').press('Enter');
  await expect(page.getByPlaceholder('Find a command')).toBeFocused();
  await closeSheet(page);
  await expect(rail.getByTestId('rail-search')).toBeFocused();

  // Closed, it takes no focus and stays closed on another page; the same button brings it back.
  const toggle = page.getByTestId('button-sidebar-toggle-desktop');
  await toggle.click();
  await expect(rail).toHaveCount(0);
  await more(page).click();
  await page.getByTestId('link-files').click();
  await expect(page).toHaveURL(/\/files/);
  await expect(rail).toHaveCount(0);
  await toggle.click();
  await expect(rail.getByTestId('rail-files')).toBeInViewport({ ratio: 1 });
});
