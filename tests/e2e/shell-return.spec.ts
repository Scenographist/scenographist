import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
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
/** The Guided panel is named after the one selected object. */
const panel = (page: Page, name: string) => page.getByRole('complementary', { name: `${name} size and position` });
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
  await expect(panel(page, 'Projection screen')).toBeVisible();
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
      await page.keyboard.press('Escape');
      await expect(page.getByRole('navigation', { name: 'Workspaces' })).toHaveCount(0);
    }
    await go();
    await expect(page, name).toHaveURL(new RegExp(`/studio/${scene.id}$`));
    await expect(panel(page, 'Projection screen'), name).toBeVisible();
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
  await expect(panel(page, 'Projection screen')).toBeVisible();
  await page.locator('body').press('g');
  await page.locator('body').press('c');
  await expect(page).toHaveURL(/\/apps$/);
  const now = await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene;
  expect((await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: now.revision, ops: [{ type: 'remove', id: 'screen' }] } })).status()).toBe(200);
  await page.locator('body').press('s');
  // The list is what Guided shows with nothing selected.
  await expect(page.getByRole('listbox', { name: 'Scene objects' }).getByRole('option')).toHaveCount(1);
  await expect(page.getByRole('complementary', { name: / size and position$/ })).toHaveCount(0);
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
  await expect(page.locator('[data-dimension="width"]')).toBeVisible();

  await chooser(page).click();
  await page.getByTestId('link-workspace-connect').click();
  await expect(page).toHaveURL(/\/apps$/);
  await expect(chooser(page)).toHaveText('Connect');
  expect(await whole()).toBe(true);
  await chooser(page).click();
  await settled(page);
  await page.getByTestId('link-workspace-studio').click();
  await expect(page).toHaveURL(new RegExp(`/studio/${scene.id}$`));
  await expect(page.locator('[data-dimension="width"]')).toBeVisible();

  await page.goto('/voice');
  await find(page, 'Go to Projects');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/projects$/);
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
  page.on('request', (r) => { if (new URL(r.url()).pathname === '/api/dashboard/scenes') lists.push(r.url()); });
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
  await expect(panel(page, 'Flat 47')).toBeVisible();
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
  await page.goto('/voice');
  await expect(chooser(page)).toHaveText('Voice');
  expect(asked).not.toContain('/api/billing/credits');
  expect(asked).not.toContain('/api/generate/jobs');
  await page.getByTestId('button-more').click();
  await expect(page.getByTestId('more-credits')).toHaveText('No credit balance in this workspace');
  await expect(page.getByTestId('more-note-jobs')).toHaveText('Render queue');
  await expect(page.getByTestId('more-note-apps')).toHaveText('No connections');
});
