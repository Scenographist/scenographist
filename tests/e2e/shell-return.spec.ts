import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { openObjects, sizePanel } from './simple-studio';
import type { Scene } from '../../shared/scene';

// #149: Connect is a switch, not a new start. The open scene, its selection
// and its camera are there again by every way back; scenes and scene objects
// are found by name in Commands. Synthetic account and scenes.
test.use({ storageState: { cookies: [], origins: [] }, screenshot: 'off', trace: 'off' });

const box = (id: string, name: string, x: number, z: number) => ({
  id, parentId: null, name, group: 'set', role: 'platform', kind: 'box', params: {},
  position: { x, y: 0.5, z }, size: { width: 3, depth: 2, height: 1 }, rotation: { x: 0, y: 0, z: 0 },
  status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false,
});
async function harbour(context: BrowserContext, group: string, objects = [box('bench', 'Harbour bench', -4, 2), box('screen', 'Projection screen', 4, -3)]) {
  await fixtureOwner(context, group);
  const project = await (await context.request.post('/api/projects', { data: { title: 'Harbour light', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Harbour light exhibition, north quay', discipline: 'stage' } })).json() as Scene;
  expect((await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: objects.map((object) => ({ type: 'add', object })) } })).status()).toBe(200);
  return { scene, project };
}
const chooser = (page: Page) => page.getByRole('button', { name: /Switch workspace$/ });
const palette = (page: Page) => page.getByRole('dialog', { name: 'Commands' });
async function find(page: Page, text: string) {
  await page.getByRole('button', { name: /^Open commands/ }).click();
  await page.getByPlaceholder('Find a command').fill(text);
}
/** The one selected object by name: its row in the list, or the bar or sheet named after it where that stands in for the list. */
const row = (page: Page, name: string | RegExp) => page.getByRole('option', { name, selected: true });
const selection = (page: Page, name: string) =>
  page.getByRole('toolbar', { name, exact: true }).or(sizePanel(page, name)).or(row(page, new RegExp(`^${name}`))).first();
const settled = (page: Page) =>
  page.locator('[data-radix-popper-content-wrapper]').evaluateAll((els) => Promise.all(els.flatMap((el) => el.getAnimations({ subtree: true }).map((a) => a.finished))));

async function pixelChange(page: Page, a: Buffer, b: Buffer) {
  return page.evaluate(async ([first, second]) => {
    const pixels = async (base64: string) => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type: 'image/png' }));
      const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, image.width, image.height).data;
    };
    const [p, q] = await Promise.all([pixels(first), pixels(second)]);
    let changed = 0;
    for (let i = 0; i < p.length; i += 4)
      if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) > 30) changed++;
    return changed / (p.length / 4);
  }, [a.toString('base64'), b.toString('base64')] as const);
}

test('Connect and back by S, chooser, rail and Back keeps the scene, selection and camera at 1440x900', async ({ page, context }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const { scene } = await harbour(context, 'return-desktop');
  await page.goto(`/studio/${scene.id}`);
  const canvas = page.locator('[data-testid="guided-scene"] canvas');
  await expect(canvas).toHaveCount(1);

  // The breadcrumb names the scene between Scenes and the workspace.
  const crumbs = page.getByRole('navigation', { name: 'Breadcrumb' });
  await expect(crumbs.getByTestId('breadcrumb-scene')).toHaveText(scene.title);
  await expect(chooser(page)).toHaveText('Experience Studio');

  // Select by name in Commands, then move the camera.
  await find(page, 'projection');
  await palette(page).getByRole('option', { name: /^Projection screen/ }).click();
  await expect(palette(page)).toHaveCount(0);
  await expect(selection(page, 'Projection screen')).toBeVisible();
  const area = (await canvas.boundingBox())!;
  const clip = { x: area.x + area.width / 2 - 200, y: area.y + area.height / 2 - 150, width: 400, height: 300 };
  await page.waitForTimeout(800);
  const before = await page.screenshot({ clip });
  await canvas.evaluate(async (element: HTMLCanvasElement) => {
    const at = element.getBoundingClientRect();
    for (let step = 0; step < 2; step++) {
      if (step) await new Promise((resolve) => setTimeout(resolve, 100));
      element.dispatchEvent(new WheelEvent('wheel', { deltaY: -300, clientX: at.left + at.width / 2, clientY: at.top + at.height / 2, bubbles: true, cancelable: true }));
    }
  });
  await page.waitForTimeout(800);
  const left = await page.screenshot({ clip });
  expect(await pixelChange(page, before, left), 'the zoom changed the view').toBeGreaterThan(0.05);

  const toConnect = {
    keys: async () => { await page.locator('body').press('g'); await page.locator('body').press('c'); },
    chooser: async () => { await chooser(page).click(); await page.getByTestId('link-workspace-connect').click(); },
  };
  const back: [string, () => Promise<unknown>][] = [
    ['S', () => page.locator('body').press('s')],
    ['chooser', async () => { await chooser(page).click(); await page.getByTestId('link-workspace-studio').click(); }],
    ['rail', () => page.getByTestId('link-active-workspace').click()],
    ['Back', () => page.goBack()],
  ];
  for (const [i, [name, go]] of back.entries()) {
    await (i % 2 ? toConnect.chooser : toConnect.keys)();
    await expect(page).toHaveURL(/\/apps$/);
    await expect(page.locator('#connect-heading')).toBeFocused();
    await expect(chooser(page)).toHaveText('Connect');
    if (!i) {
      await chooser(page).click();
      await expect(page.getByTestId('link-workspace-connect')).toHaveAttribute('aria-current', 'page');
      await expect(page.getByTestId('link-workspace-connect')).toContainText('Current');
      await expect(page.getByTestId('link-workspace-review')).toHaveAttribute('href', `/studio/${scene.id}?review=1`);
      // The menu handles Esc from the frame after it takes the focus: one sent in the same frame is ignored.
      const menu = page.getByRole('dialog', { name: 'Workspace', exact: true });
      await expect.poll(() => menu.evaluate((el) => el.contains(document.activeElement))).toBe(true);
      await page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      await page.keyboard.press('Escape');
      await expect(page.getByRole('navigation', { name: 'Workspaces' })).toHaveCount(0);
    }
    await go();
    await expect(page, name).toHaveURL(new RegExp(`/studio/${scene.id}$`));
    await expect(selection(page, 'Projection screen'), name).toBeVisible();
    await expect.poll(async () => pixelChange(page, left, await page.screenshot({ clip })), { message: `${name} keeps the camera` }).toBeLessThan(0.01);
  }

  // G then R from Connect reviews the same scene.
  await toConnect.keys();
  await expect(page).toHaveURL(/\/apps$/);
  await page.locator('body').press('g');
  await page.locator('body').press('r');
  await expect(page).toHaveURL(new RegExp(`/studio/${scene.id}\\?review=1$`));
});

test('an object deleted while the person was on Connect is not selected on the way back', async ({ page, context }) => {
  test.setTimeout(90_000);
  const { scene } = await harbour(context, 'return-deleted');
  await page.goto(`/studio/${scene.id}`);
  await find(page, 'projection');
  await palette(page).getByRole('option', { name: /^Projection screen/ }).click();
  await expect(selection(page, 'Projection screen')).toBeVisible();
  await page.locator('body').press('g');
  await page.locator('body').press('c');
  await expect(page).toHaveURL(/\/apps$/);
  const now = await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene;
  expect((await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: now.revision, ops: [{ type: 'remove', id: 'screen' }] } })).status()).toBe(200);
  await page.locator('body').press('s');
  // The list is what Guided shows with nothing selected.
  const objects = await openObjects(page);
  await expect(objects.getByRole('option')).toHaveCount(1);
  await expect(page.getByRole('complementary', { name: / size and position$/ })).toHaveCount(0);
  await expect(objects.getByRole('option', { selected: true })).toHaveCount(0);
});

test('a scene that was not found is not remembered: Connect goes back to the one that was open', async ({ page, context }) => {
  const { scene } = await harbour(context, 'return-missing');
  await page.goto(`/studio/${scene.id}`);
  await expect(page.locator('canvas')).toHaveCount(1);
  await page.goto('/studio/scene-nope');
  await expect(page.getByRole('heading', { name: 'You cannot open this scene' })).toBeVisible();
  await page.getByRole('button', { name: /^Open commands/ }).focus();
  await page.keyboard.press('g');
  await page.keyboard.press('c');
  await expect(page).toHaveURL(/\/apps$/);
  await expect(page.getByTestId('link-active-workspace')).toHaveAttribute('href', `/studio/${scene.id}`);
  await page.locator('body').press('s');
  await expect(page).toHaveURL(new RegExp(`/studio/${scene.id}$`));
  await expect(page.locator('canvas')).toHaveCount(1);
});

test('a remembered scene that was deleted is forgotten once Studio finds that out', async ({ page, context }) => {
  const { scene } = await harbour(context, 'return-gone');
  await page.goto(`/studio/${scene.id}`);
  await expect(page.locator('canvas')).toHaveCount(1);
  // Studio learns it from its own read; the answer is the one a deleted scene gets.
  await page.route(`**/api/scenes/${scene.id}`, (route) => route.fulfill({ status: 404, json: { error: 'Scene not found' } }));
  await page.goto('/tasks');
  await expect(page.getByTestId('link-active-workspace')).toHaveAttribute('href', `/studio/${scene.id}`);
  await page.getByTestId('link-active-workspace').click();
  await expect(page.getByRole('heading', { name: 'You cannot open this scene' })).toBeVisible();
  await page.locator('body').press('g');
  await page.locator('body').press('c');
  await expect(page).toHaveURL(/\/apps$/);
  await expect(page.getByTestId('link-active-workspace')).toHaveCount(0);
  await chooser(page).click();
  await expect(page.getByTestId('link-workspace-studio')).toHaveAttribute('href', '/dashboard');
});

test('the rail does not offer a scene that was deleted, here or on another device', async ({ page, context }) => {
  const { scene, project } = await harbour(context, 'return-deleted-scene');
  const row = page.getByTestId('link-active-workspace');
  await page.goto(`/studio/${scene.id}`);
  await expect(page.locator('canvas')).toHaveCount(1);
  await page.getByTestId('link-scenes').click();
  await expect(row).toContainText('Last open scene');
  await page.getByRole('button', { name: `Actions for ${scene.title}` }).first().click();
  await page.getByRole('menuitem', { name: 'Delete…' }).click();
  await page.getByRole('button', { name: 'Delete scene' }).click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await expect(row).toHaveCount(0);

  // A whole project deleted elsewhere takes its scenes with it.
  const other = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'South quay', discipline: 'stage' } })).json() as Scene;
  await page.goto(`/studio/${other.id}`);
  await expect(page.locator('canvas')).toHaveCount(1);
  expect((await context.request.delete(`/api/projects/${project.id}`)).ok()).toBe(true);
  const read = page.waitForResponse('**/api/dashboard/scene-titles');
  await page.goto('/files');
  await read;
  await expect(page.getByTestId('rail-files')).toBeVisible();
  await expect(row).toHaveCount(0);
});

test('phone: the workspace name is whole, Connect keeps the scene, Projects has Back, at 390x844', async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const { scene } = await harbour(context, 'return-phone');
  await page.goto(`/studio/${scene.id}`);
  await expect(page.locator('canvas')).toHaveCount(1);
  const whole = () => chooser(page).locator('span').first().evaluate((el) => el.scrollWidth <= el.clientWidth);
  await expect(chooser(page)).toHaveText('Studio');
  await expect(chooser(page)).toHaveAccessibleName('Workspace: Experience Studio. Switch workspace');
  expect(await whole()).toBe(true);
  await find(page, 'harbour bench');
  await palette(page).getByRole('option', { name: /^Harbour bench/ }).click();
  await expect(palette(page)).toHaveCount(0);
  await expect(page.getByText(/^Selection · W 3\.0 m/)).toBeVisible();

  await chooser(page).click();
  await page.getByTestId('link-workspace-connect').click();
  await expect(page).toHaveURL(/\/apps$/);
  await expect(chooser(page)).toHaveText('Connect');
  expect(await whole()).toBe(true);
  await chooser(page).click();
  await settled(page);
  await page.getByTestId('link-workspace-studio').click();
  await expect(page).toHaveURL(new RegExp(`/studio/${scene.id}$`));
  await expect(page.getByText(/^Selection · W 3\.0 m/)).toBeVisible();

  await page.goto('/tasks');
  await find(page, 'Go to Projects');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/dashboard\?show=projects$/);
  await expect(page.getByRole('heading', { name: 'Projects · 1' })).toBeFocused();
  await page.getByRole('link', { name: 'Harbour light', exact: true }).click();
  await expect(chooser(page)).toHaveText('Projects');
  const back = page.getByRole('link', { name: 'Back to Scenes' });
  expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await back.click();
  await expect(page).toHaveURL(/\/dashboard$/);
});

test('a scene with many objects adds eight rows at most to Commands, and scenes are found by name there and on Scenes', async ({ page, context }) => {
  test.setTimeout(120_000);
  const flats = Array.from({ length: 60 }, (_, i) => box(`flat-${i + 1}`, `Flat ${i + 1}`, 0, 0)).map((o, i) => ({ ...o, size: { width: 1, depth: 0.5, height: 1 }, position: { x: (i % 10) * 1.5 - 7, y: 0.5, z: Math.floor(i / 10) * 1.5 - 4 } }));
  const { scene, project } = await harbour(context, 'return-names', flats);
  const other = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Mirror pavilion' } })).json() as Scene;
  const lists: string[] = [];
  page.on('request', (r) => { if (new URL(r.url()).pathname.startsWith('/api/dashboard/scene')) lists.push(r.url()); });
  await page.goto(`/studio/${scene.id}`);
  await expect(page.locator('canvas')).toHaveCount(1);
  await page.getByRole('button', { name: /^Open commands/ }).click();
  await expect(palette(page).getByRole('option', { name: /^Flat / })).toHaveCount(0);
  expect(lists).toEqual([]);
  await page.getByPlaceholder('Find a command').fill('flat');
  await expect(palette(page).getByRole('option', { name: /^Flat / })).toHaveCount(8);
  await expect(palette(page)).toContainText('8 of 60, type more of the name');
  await page.getByPlaceholder('Find a command').fill('flat 47');
  await page.keyboard.press('Enter');
  await expect(selection(page, 'Flat 47')).toBeVisible();
  await expect(palette(page)).toHaveCount(0);

  await find(page, 'mirror pav');
  await palette(page).getByRole('option', { name: /^Mirror pavilion/ }).click();
  await expect(page).toHaveURL(new RegExp(`/studio/${other.id}$`));
  await expect(page.getByTestId('breadcrumb-scene')).toHaveText('Mirror pavilion');

  await page.goto('/dashboard');
  await expect(page.getByTestId('resume')).toBeVisible();
  await page.locator('body').press('/');
  const field = page.getByRole('searchbox', { name: 'Search scenes by name' });
  // Typed at once: B and N are page shortcuts, so no letter may miss the field.
  await page.keyboard.type('MIRROR');
  await expect(field).toBeFocused();
  await expect(field).toHaveValue('MIRROR');
  await expect(page.getByTestId('scene-count')).toHaveText('1 of 2 scenes');
  await expect(page.getByTestId(`scene-card-${other.id}`)).toBeVisible();
  // From Commands the field also ends up with the focus.
  await page.reload();
  await expect(page.getByTestId('resume')).toBeVisible();
  await find(page, 'Scenes: search by name');
  await page.keyboard.press('Enter');
  await expect(palette(page)).toHaveCount(0);
  await expect(field).toBeFocused();
  await page.keyboard.type('x');
  await expect(field).toHaveValue('x');
});

test('New scene offers the project last worked in, and More says what runs and that there is no balance', async ({ page, context }) => {
  test.setTimeout(90_000);
  const { scene, project } = await harbour(context, 'return-worked');
  const newer = await (await context.request.post('/api/projects', { data: { title: 'Newer project', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const order = async () => ((await (await context.request.get('/api/projects')).json()) as { id: string }[]).map((p) => p.id);
  expect(await order()).toEqual([newer.id, project.id]);
  const now = await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene;
  expect((await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: now.revision, ops: [{ type: 'remove', id: 'bench' }] } })).status()).toBe(200);
  expect(await order()).toEqual([project.id, newer.id]);

  const asked: string[] = [];
  page.on('request', (r) => asked.push(new URL(r.url()).pathname));
  await page.goto('/tasks');
  await expect(chooser(page)).toHaveText('Tasks');
  expect(asked).not.toContain('/api/billing/credits');
  // The rail reads this one for its running count, and says nothing when none run.
  await expect(page.getByTestId('rail-jobs')).toHaveText('Renders');
  await page.getByTestId('button-more').click();
  await expect(page.getByTestId('more-credits')).toHaveText('No credit balance in this workspace');
  await expect(page.getByTestId('more-note-jobs')).toHaveText('Render queue');
  await expect(page.getByTestId('more-note-apps')).toHaveText('No connections');
});

test('Enter in Commands runs the name that was typed or pasted, and this scene\'s objects come before other scenes', async ({ page, context }) => {
  test.setTimeout(120_000);
  const { scene, project } = await harbour(context, 'return-enter', [box('riser', 'Riser', -5, 0), box('screen', 'Screen', 0, 0), box('bench', 'Harbour bench', 5, 0)]);
  const winter = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Winter gallery' } })).json() as Scene;
  await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Screening room' } });
  await page.goto(`/studio/${scene.id}`);
  await expect(page.locator('canvas')).toHaveCount(1);
  const row = (name: string) => palette(page).getByRole('option', { name: new RegExp(`^${name}`) });

  // Pasted: "Riser" also matches Workspace: Review and installation loosely.
  await find(page, 'Riser');
  await expect(row('Riser')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(selection(page, 'Riser')).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/studio/${scene.id}$`));

  // Typed, with the other scenes listed too: the object of this scene is first.
  for (const [text, other, name] of [['Screen', 'Screening room', 'Screen'], ['harbour', 'Harbour light exhibition', 'Harbour bench']]) {
    await find(page, '');
    await page.keyboard.type(text, { delay: 100 });
    await expect(row(other)).toBeVisible();
    await expect(palette(page).getByRole('option', { disabled: false }).first()).toHaveAccessibleName(new RegExp(`^${name}`));
    await expect(row(name).first()).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(selection(page, name)).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/studio/${scene.id}$`));
  }

  // The scene list arrives after the last key.
  let release = () => {};
  const gate = new Promise<void>((done) => { release = done; });
  await page.route('**/api/dashboard/scene-titles', async (route) => { await gate; await route.continue(); });
  await page.reload();
  await expect(page.locator('canvas')).toHaveCount(1);
  await page.locator('body').press('g');
  await page.locator('body').press('c');
  await expect(page).toHaveURL(/\/apps$/);
  await find(page, '');
  await page.keyboard.type('winter', { delay: 60 });
  await expect(palette(page).getByRole('option', { selected: true })).toHaveAccessibleName(/^Workspace: Review/);
  release();
  await expect(row('Winter gallery')).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/studio/${winter.id}$`));
});

test('a scene name that contains a command\'s word does not take Enter from the command, typed or pasted', async ({ page, context }) => {
  test.setTimeout(120_000);
  const { scene, project } = await harbour(context, 'return-commands', [box('share', 'Timeshare counter', -5, 0), box('bench', 'Harbour bench', 5, 0)]);
  const backstage = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Backstage export' } })).json() as Scene;
  await page.goto(`/studio/${scene.id}`);
  await expect(page.locator('canvas')).toHaveCount(1);
  const rows = palette(page).getByRole('option', { disabled: false });
  for (const how of ['typed', 'pasted'])
    for (const [text, command, name, dialog] of [
      ['export', 'Export handoff package', 'Backstage export', 'Export'],
      ['share', 'Share for review', 'Timeshare counter', 'Share for review'],
    ]) {
      await find(page, '');
      if (how === 'typed') await page.keyboard.type(text, { delay: 60 });
      else await page.getByPlaceholder('Find a command').fill(text);
      await expect(palette(page).getByRole('option', { name: new RegExp(`^${name}`) })).toBeVisible();
      await expect(rows.first()).toHaveAccessibleName(new RegExp(`^${command}`));
      await expect(rows.first()).toHaveAttribute('aria-selected', 'true');
      await page.keyboard.press('Enter');
      const opened = page.getByRole('dialog', { name: dialog, exact: true });
      await expect(opened, `${text} ${how}`).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`/studio/${scene.id}$`));
      // It takes the focus some frames before it handles Esc, while Commands is still closing.
      // Radix sets this style in the same step in which the dialog becomes the top layer, and then it does.
      await expect.poll(() => opened.evaluate((el) => el.style.pointerEvents), `${text} ${how} is the top layer`).toBe('auto');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
  // The scene is still one more word, or its whole name, away.
  await find(page, 'backstage export');
  await expect(rows.first()).toHaveAccessibleName(/^Backstage export/);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(new RegExp(`/studio/${backstage.id}$`));
});

for (const size of [{ width: 390, height: 844 }, { width: 1440, height: 900 }])
  test(`the row that Enter would run is in view while text is typed and cleared at ${size.width}x${size.height}`, async ({ page, context }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(size);
    const { scene } = await harbour(context, `return-view-${size.width}`, [box('share', 'Timeshare counter', -5, 0)]);
    await page.goto(`/studio/${scene.id}`);
    await expect(page.locator('canvas')).toHaveCount(1);
    await find(page, '');
    const chosen = palette(page).locator('[cmdk-item][aria-selected="true"]'), list = palette(page).locator('[cmdk-list]');
    for (const text of ['s', 'share', 'studio']) {
      await page.keyboard.type(text, { delay: 60 });
      await expect.poll(() => list.evaluate(e => e.scrollTop), text).toBe(0);
      await expect(chosen).toBeInViewport({ ratio: 1 });
      for (const _ of text) await page.keyboard.press('Backspace');
      await expect.poll(() => list.evaluate(e => e.scrollTop), `${text} cleared`).toBe(0);
    }
    // Moving down still scrolls to the row the person is on.
    await page.keyboard.type('s', { delay: 60 });
    for (let i = 0; i < 25; i++) await page.keyboard.press('ArrowDown');
    await expect(chosen).toBeInViewport({ ratio: 1 });
    expect(await list.evaluate(e => e.scrollTop)).toBeGreaterThan(0);
  });

for (const size of [{ width: 390, height: 844 }, { width: 1440, height: 900 }])
  test(`the scene search field stays put while a name is typed at ${size.width}x${size.height}`, async ({ page, context }) => {
    test.setTimeout(90_000);
    await page.setViewportSize(size);
    const { project } = await harbour(context, `return-still-${size.width}`);
    for (let i = 1; i < 12; i++) await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: `Mirror pavilion ${i}` } });
    await page.goto('/dashboard');
    await expect(page.getByTestId('resume')).toBeVisible();
    await page.locator('body').press('/');
    const field = page.getByRole('searchbox', { name: 'Search scenes by name' });
    await expect(field).toBeFocused();
    const top = async () => Math.round((await field.boundingBox())!.y);
    const start = await top();
    for (const letter of 'mir') {
      await page.keyboard.type(letter);
      expect(await top(), `after ${letter}`).toBe(start);
    }
    await field.fill('zz-none');
    await expect(page.getByTestId('all-scenes')).toContainText('No scenes match');
    expect(await top(), 'no match').toBe(start);
    await page.getByTestId('all-scenes').getByRole('button', { name: 'Clear filters' }).click();
    await expect(field).toBeFocused();
  });
