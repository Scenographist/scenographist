import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// Settings, the project menus and Files (#154): every control on screen has a
// real effect, and what the app cannot do is said in words. Synthetic data only.
const settled = async (panel: Locator) => {
  await expect(panel).toBeVisible();
  await expect.poll(() => panel.evaluate(el => el.getAnimations({ subtree: true }).every(a => a.playState === 'finished'))).toBe(true);
};
const violations = async (page: Page, within: string) => (await new AxeBuilder({ page }).include(within).withTags(['wcag2a', 'wcag2aa', 'wcag22aa']).analyze()).violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(' ')}`);
/** Visible controls smaller than 44 px, by name. */
const small = (root: Locator) => root.evaluate(el => [...el.querySelectorAll<HTMLElement>('button, a, input, [role="combobox"], [role="menuitem"]')]
  .filter(c => c.offsetParent && c.tabIndex >= 0 && c.getAttribute('role') !== 'switch')
  .map(c => ({ name: c.getAttribute('aria-label') ?? c.textContent?.trim() ?? c.id, box: c.getBoundingClientRect() }))
  .filter(c => c.box.height < 44 || c.box.width < 44).map(c => `${c.name} ${c.box.width}x${c.box.height}`));
const createProject = async (page: Page, title: string) =>
  await (await page.context().request.post('/api/projects', { data: { title, category: 'stage-design', chatType: 'concept' } })).json() as { id: string };

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  const phone = width === 390;
  test(`Settings has no dead control and Files opens from it at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height });
    await fixtureOwner(context, 'honest-controls');
    await page.goto('/settings');
    const settings = page.getByTestId('settings-page');
    for (const section of ['Plan and tokens', 'Connections', 'Preferences', 'Files and data', 'App version'])
      await expect(settings.getByRole('region', { name: section, exact: true })).toBeVisible();
    await expect(settings.getByText(/No projects yet|files? ·/).first()).toBeVisible();
    await expect(settings.getByTestId('app-version-both')).not.toHaveText('Checking…');
    if (phone) expect(await small(settings)).toEqual([]);
    expect(await violations(page, '[data-testid="settings-page"]')).toEqual([]);
    await expect(settings).toContainText('Deleting your account is not available in the app yet');
    await expect(settings.getByRole('button', { name: /delete|export|clear cache/i })).toHaveCount(0);
    await settings.getByRole('link', { name: 'Manage files' }).click();
    await expect(page).toHaveURL(/\/files/);
    await expect(page.getByRole('heading', { name: 'Files', exact: true })).toBeVisible();
    await expect(settings).toHaveCount(0);
  });

  test(`Project menus hold only real actions, and a conversation is deleted after a confirmation at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height });
    await fixtureOwner(context, 'honest-controls');
    const project = await createProject(page, `Harbour stage ${width}`);
    const options = page.getByRole('button', { name: 'Project options' });
    await page.goto(`/projects/${project.id}/conversations`);
    // No conversation yet: no conversation to delete is offered.
    await options.click();
    await expect(page.getByRole('menuitem')).toHaveText(['Manage review links', 'Knowledge', 'Project estimates', 'Who received what', 'Rename project…', 'Delete project…']);
    // The list of deliveries opens, also while nothing has been delivered.
    await page.getByRole('menuitem', { name: 'Who received what' }).click();
    await expect(page.getByRole('heading', { name: 'Who received what', level: 1 })).toBeVisible();
    await page.goto(`/projects/${project.id}/conversations`);
    await expect(options).toBeVisible();

    for (const title of ['First ideas', 'Ring truss']) expect((await context.request.post(`/api/projects/${project.id}/chats`, { data: { title } })).status()).toBe(201);
    const chats = async () => ((await (await context.request.get(`/api/projects/${project.id}/chats`)).json()) as { title: string }[]).map(c => c.title).sort();
    await page.route('**/api/chats/*/messages', r => r.fulfill({ json: [{ id: 'm1', projectId: project.id, chatId: r.request().url().split('/').at(-2), role: 'user', content: 'Fly the ring truss at six metres', createdAt: '2026-12-01T10:00:00.000Z' }] }));
    await page.reload();
    await expect(page.getByText('Fly the ring truss at six metres')).toBeVisible();
    await options.click();
    await expect(page.getByRole('menuitem')).toHaveText(['Manage review links', 'Knowledge', 'Project estimates', 'Who received what', 'Rename project…', 'Delete project…', 'Delete conversation…']);
    await settled(page.getByRole('menu'));
    if (phone) expect(await small(page.getByRole('menu'))).toEqual([]);
    await page.getByTestId('menu-delete').click();
    const dialog = page.getByRole('alertdialog');
    await settled(dialog);
    await expect(dialog).toContainText('cannot be restored');
    await expect(dialog).toContainText(/Last used .*20\d\d.*It begins: “Fly the ring truss at six metres”/);
    if (phone) expect(await small(dialog)).toEqual([]);
    expect(await violations(page, '[role="alertdialog"]')).toEqual([]);
    // Keeping it sends nothing and gives the focus back.
    await expect(dialog.getByRole('button', { name: 'Keep it' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(options).toBeFocused();
    expect(await chats()).toEqual(['First ideas', 'Ring truss']);

    for (const left of [1, 0]) {
      await page.keyboard.press('Enter');
      await page.getByTestId('menu-delete').press('Enter');
      await settled(dialog);
      await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect(options).toBeFocused();
      expect(await chats()).toHaveLength(left);
      // The list is closed, so the page says what is open instead.
      await expect(page.getByText(left ? /^Now open: “(First ideas|Ring truss)”, last used/ : 'This project has no other conversation.', { exact: true })).toBeVisible();
    }
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitem')).toHaveText(['Manage review links', 'Knowledge', 'Project estimates', 'Who received what', 'Rename project…', 'Delete project…']);
    await page.keyboard.press('Escape');

    await page.getByRole('button', { name: 'Add attachment' }).click();
    await expect(page.getByRole('menuitem')).toHaveCount(3);
    await settled(page.getByRole('menu'));
    if (phone) expect(await small(page.getByRole('menu'))).toEqual([]);
    await expect(page.getByRole('menu')).not.toContainText(/Recent|Shared with me|All Projects/);
    await page.getByRole('menuitem', { name: /Draw a reference/ }).click();
    // Sketching is part of New scene now: the board opens there, over this page and for this project.
    await expect(page.getByTestId('brief-sketch').getByRole('button', { name: 'Add to brief', exact: true })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/projects/${project.id}/conversations$`));
    await page.getByTestId('brief-sketch').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'New scene' }).getByRole('combobox', { name: 'Project' })).toHaveValue(project.id);
  });

  test(`Files sorts, says the type in words and shows a long name whole at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height });
    await fixtureOwner(context, 'honest-controls');
    const { id } = await createProject(page, `Files sort ${width}`);
    const long = 'Vitrine run, east wall, with lighting offsets, cable trays, conduit, plinth heights and every fixing centre between grid lines A and F, second issue for the installation team, rev B.dwg';
    const entry = (n: number, name: string, contentType: string, size: number, day: string) => ({ id: String(n).repeat(64), projectId: id, name, contentType, size, createdAt: `2026-12-${day}T10:00:00.000Z`, url: `/api/projects/${id}/files/${n}` });
    await page.route(`**/api/projects/${id}/files`, r => r.fulfill({ json: [
      entry(1, long, 'application/acad', 4096, '01'), entry(2, 'Site.pdf', 'application/pdf', 1024, '03'), entry(3, 'Archive plan.dxf', 'application/dxf', 9000, '02'),
    ] }));
    await page.goto(`/files?project=${id}`);
    await page.getByRole('button', { name: 'List view' }).click();
    const rows = page.getByTestId(/^file-row-/);
    const order = () => rows.evaluateAll(list => list.map(r => (r as HTMLElement).dataset.testid!.slice(-1)).join(''));
    // The list is read once it has loaded.
    await expect.poll(order).toBe('231');
    const sort = page.getByRole('combobox', { name: /^Sort:/ });
    await sort.click();
    await page.getByRole('option', { name: 'Size, largest first' }).click();
    await expect(sort).toHaveText('Sort: Size');
    expect(await order()).toBe('312');
    // The same choice from the keyboard, through the palette.
    await page.keyboard.press('Control+k');
    await page.getByRole('dialog').getByRole('combobox').fill('Sort files: Name');
    await page.keyboard.press('Enter');
    await expect(sort).toHaveText('Sort: Name');
    expect(await order()).toBe('321');

    if (phone) {
      await expect(rows.first().getByTestId(/^file-meta-/)).toHaveText(/^3D & CAD · 8\.8 KB · /);
      expect(await small(page.getByRole('main'))).toEqual([]);
    } else {
      await expect(page.getByRole('columnheader')).toHaveText(['Name', 'Type', 'Size', 'Modified', 'Actions']);
      await expect(rows.nth(1).getByRole('cell').nth(1)).toHaveText('Document');
    }
    // Only the name that is cut off can be opened.
    const name = page.getByRole('button', { name: long, exact: true });
    await expect(page.getByRole('main').locator('button[aria-expanded][title]')).toHaveCount(1);
    await expect(name).toHaveAttribute('title', long);
    const whole = () => name.evaluate(el => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight);
    expect(await whole()).toBe(false);
    await name.click();
    await expect(name).toHaveAttribute('aria-expanded', 'true');
    expect(await whole()).toBe(true);
    await name.click();
    expect(await whole()).toBe(false);
    // Keyboard focus alone shows it, and leaving closes it.
    await rows.nth(1).getByRole('button').last().focus();
    await page.keyboard.press('Tab');
    await expect(name).toBeFocused();
    expect(await whole()).toBe(true);
    await page.keyboard.press('Tab');
    await expect(name).toHaveAttribute('aria-expanded', 'false');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await violations(page, 'main')).toEqual([]);
  });
}

// Between a phone and a laptop the type, size and date stay under the name, so
// an ordinary name is whole and only a long one is cut.
test('Files list keeps ordinary names whole from tablet to laptop width', async ({ page, context }) => {
  await fixtureOwner(context, 'honest-controls');
  const { id } = await createProject(page, 'Files widths');
  const names = ['Archive section.dxf', 'Site plan.pdf', 'Vitrine elevation.pdf'];
  await page.route(`**/api/projects/${id}/files`, r => r.fulfill({ json: names.map((name, n) => (
    { id: String(n).repeat(64), projectId: id, name, contentType: 'application/pdf', size: 4096, createdAt: '2026-12-01T10:00:00.000Z', url: `/api/projects/${id}/files/${n}` })) }));
  await page.setViewportSize({ width: 768, height: 1024 });
  await page.goto(`/files?project=${id}`);
  await page.getByRole('button', { name: 'List view' }).click();
  const rows = page.getByTestId(/^file-row-/);
  await expect(rows).toHaveCount(3);
  for (const [width, height] of [[390, 844], [640, 900], [768, 1024], [820, 1180], [844, 390], [1023, 768], [1024, 768], [1440, 900]] as const) {
    await page.setViewportSize({ width, height });
    const cut = () => rows.locator('[title]:not(time)').evaluateAll(list => list.filter(el => el.tagName === 'BUTTON' || el.scrollWidth > el.clientWidth).map(el => el.textContent));
    await expect.poll(cut, `${width}`).toEqual([]);
    await expect(page.getByTestId(/^file-meta-/).first(), `${width}`).toBeVisible({ visible: width < 1024 });
    // Without a visible header the first row's line would cross the round corners.
    const lines = await rows.evaluateAll(list => list.map(row => [...new Set([...row.children].filter(c => (c as HTMLElement).offsetParent).map(c => getComputedStyle(c).borderTopWidth))].join()));
    expect(lines, `${width}`).toEqual([width < 1024 ? '0px' : '1px', '1px', '1px']);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width}`).toBe(true);
  }
});

for (const [width, height] of [[1440, 900], [390, 844]] as const)
  test(`Deleting a conversation that begins with a long link keeps its buttons on screen, and says what is really left, at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height });
    await fixtureOwner(context, 'honest-controls-link');
    const project = await createProject(page, `Harbour link ${width}`);
    const ids: string[] = [];
    for (const title of ['One', 'Two']) ids.push((await (await context.request.post(`/api/projects/${project.id}/chats`, { data: { title } })).json()).id);
    await page.route('**/api/chats/*/messages', r => r.fulfill({ json: [{ id: 'm1', projectId: project.id, chatId: r.request().url().split('/').at(-2), role: 'user', content: `https://bucket.example.test/truss.png?X-Signature=${'a1B2'.repeat(40)}`, createdAt: '2026-12-01T10:00:00.000Z' }] }));
    await page.goto(`/projects/${project.id}/conversations`);
    await expect(page.getByText(/^https:\/\/bucket\.example\.test/).first()).toBeVisible();
    await page.getByRole('button', { name: 'Project options' }).click();
    await page.getByTestId('menu-delete').click();
    const dialog = page.getByRole('alertdialog');
    await settled(dialog);
    await expect(dialog).toContainText('It begins: “https://bucket');
    const frame = (await dialog.boundingBox())!;
    for (const name of ['Keep it', 'Delete']) {
      const box = (await dialog.getByRole('button', { name, exact: true }).boundingBox())!;
      expect(box.x, name).toBeGreaterThanOrEqual(frame.x);
      expect(box.x + box.width, name).toBeLessThanOrEqual(frame.x + frame.width);
    }
    expect(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    // Both go: one from another tab while this dialog is open, the other here.
    const title = (await dialog.getByRole('heading').textContent())!;
    expect((await context.request.delete(`/api/chats/${ids[/One/.test(title) ? 1 : 0]}`)).ok()).toBe(true);
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.getByText('This project has no other conversation.', { exact: true })).toBeVisible();
  });
