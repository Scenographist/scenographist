import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import type { Scene, SceneObjectInput } from '../../shared/scene';
import { EXPERIENCE_KEY, newExperience } from '../../shared/lens/experience/saved';
import { fixtureOwner } from './fixture-auth';
import { nextAction, toolsButton } from './simple-studio';

// Walking any scene at eye height without leaving Guided (#5). Synthetic data only.
const base = { parentId: null, group: 'set', role: '', params: {}, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false } as const;
async function stage(context: BrowserContext, discipline = 'stage') {
  const project = await (await context.request.post('/api/projects', { data: { title: 'Synthetic walk', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Synthetic set', discipline } })).json() as Scene;
  const objects = [
    { ...base, id: 'wall', name: 'Back wall', kind: 'wall', position: { x: 0, y: 1.5, z: 0 }, size: { width: 10, height: 3, depth: .2 } },
    { ...base, id: 'door', name: 'Door', kind: 'opening', parentId: 'wall', params: { type: 'door' }, position: { x: 0, y: 1.05, z: 0 }, size: { width: 1.2, height: 2.1, depth: .2 } },
  ] as SceneObjectInput[];
  const res = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: objects.map((object) => ({ type: 'add', object })) } });
  expect(res.status(), await res.text()).toBe(200);
  return await res.json() as Scene;
}
// The middle of the scene, where the wall and its door are, clear of the controls.
const shot = async (page: Page) => {
  const area = (await page.getByTestId('guided-scene').boundingBox())!;
  await page.waitForTimeout(400);
  return page.screenshot({ clip: { x: area.x + area.width / 2 - 100, y: area.y + area.height * .4, width: 200, height: area.height * .28 } });
};

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`a stage is walked from Guided and left as it was at ${size.width}`, async ({ browser, baseURL }, info) => {
  test.setTimeout(90_000);
  const phone = size.width < 640;
  const context = await browser.newContext({ baseURL, viewport: size, hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    await fixtureOwner(context, 'guided-walk');
    const scene = await stage(context);
    const writes: string[] = [];
    page.on('request', (r) => { if (r.method() !== 'GET' && r.url().includes('/api/')) writes.push(`${r.method()} ${new URL(r.url()).pathname}`); });
    await page.goto(`/studio/${scene.id}?workspace=guided`);
    await expect(page.getByTestId('guided-scene').locator('canvas')).toHaveCount(1);
    const before = await shot(page);
    const start = await nextAction(page, 'Walk the stage');
    if (phone) await start.tap(); else await start.click();
    const walk = page.getByRole('group', { name: 'Walking the scene' });
    await expect(walk).toBeVisible();
    await expect(page.getByTestId('guided-object-list')).toBeHidden();
    await expect(walk).toContainText('eye height 1.6 m');
    const inside = await shot(page);
    expect(inside.equals(before)).toBe(false);
    // Looking only: a tap on an object picks nothing (checked again after the walk).
    const area = (await page.getByTestId('guided-scene').boundingBox())!, middle = [area.x + area.width / 2 - 60, area.y + area.height * .5] as const;
    if (phone) await page.touchscreen.tap(...middle); else await page.mouse.click(...middle);
    const forward = walk.getByRole('button', { name: 'Walk forward' });
    const box = (await forward.boundingBox())!;
    if (phone) for (const control of await walk.getByRole('button').all()) { const b = (await control.boundingBox())!; expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(44); }
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down(); await page.waitForTimeout(1200); await page.mouse.up();
    const further = await shot(page);
    expect(further.equals(inside)).toBe(false);
    expect((await shot(page)).equals(further), 'letting go stops').toBe(true);
    await info.attach(`walk-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
    expect((await new AxeBuilder({ page }).include('[data-testid="scene-walk"]').analyze()).violations.map((v) => v.id)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
    if (phone) await walk.getByRole('button', { name: 'Stop walking' }).tap(); else await page.keyboard.press('Escape');
    await expect(walk).toHaveCount(0);
    await expect(phone ? page.getByTestId('guided-object-list') : page.getByRole('toolbar', { name: 'Scene controls' })).toBeVisible();
    // The camera is back, and the handoff is the next thing to do.
    const after = await shot(page);
    expect(after.equals(before)).toBe(true);
    if (phone) await expect(toolsButton(page)).toBeFocused();
    else await expect(page.getByRole('button', { name: 'Export handoff' })).toBeFocused();
    await expect(await nextAction(page, 'Export handoff')).toBeVisible();
    await expect(page.getByTestId('guided-selection-bar')).toContainText('Nothing selected');
    expect(writes).toEqual([]);
  } finally { await context.close(); }
});

test('keys walk, turn and stop; letters keep their use in a field and after the walk', async ({ page, context }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, 'guided-walk-keys');
  const scene = await stage(context, 'interior');
  await page.goto(`/studio/${scene.id}?workspace=guided`);
  // Not a stage: the handoff stays the main action, and Visitor walks, from Plan too.
  await expect(page.getByRole('button', { name: 'Export handoff' })).toBeVisible();
  await page.getByRole('button', { name: 'Plan', exact: true }).click();
  await page.getByRole('group', { name: 'View' }).getByRole('button', { name: 'Visitor', exact: true }).click();
  const walk = page.getByRole('group', { name: 'Walking the scene' });
  await expect(walk.getByRole('button', { name: 'Stop walking' })).toBeFocused();
  await expect(page.getByTestId('guided-announcer')).toContainText('Walking');
  const seen = [await shot(page)];
  for (const key of ['w', 'q', 'ArrowDown', 'd']) {
    await page.keyboard.down(key); await page.waitForTimeout(500); await page.keyboard.up(key);
    seen.push(await shot(page));
    expect(seen.at(-1)!.equals(seen.at(-2)!), key).toBe(false);
  }
  await page.keyboard.press('ControlOrMeta+k');
  const find = page.getByPlaceholder('Find a command');
  await find.pressSequentially('was');
  await expect(find).toHaveValue('was');
  await page.keyboard.press('Escape');
  await expect(find).toHaveCount(0);
  await expect(walk).toBeVisible();
  // P would place the selection and Shift+X would open Plan: both controls are away.
  await page.keyboard.press('p'); await page.keyboard.press('Shift+X');
  await expect(walk).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(walk).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Plan', exact: true })).toHaveAttribute('aria-pressed', 'true');
  expect((await (await context.request.get(`/api/scenes/${scene.id}`)).json()).revision).toBe(scene.revision);
});

test('a take thumbnail made during a walk is the take from its own camera', async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, 'guided-walk-thumbnail');
  const pictures: Buffer[] = [];
  for (const walking of [false, true]) {
    const scene = await stage(context);
    expect((await context.request.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Kept' } })).status()).toBe(201);
    await page.goto(`/studio/${scene.id}?workspace=guided`);
    await expect(page.getByTestId('guided-scene').locator('canvas')).toHaveCount(1);
    if (walking) {
      await page.getByRole('button', { name: 'Walk the stage' }).click();
      await expect(page.getByRole('group', { name: 'Walking the scene' })).toBeVisible();
    }
    await page.getByRole('button', { name: /^Takes/ }).first().click();
    const kept = async () => (await (await context.request.get(`/api/scenes/${scene.id}/takes`)).json() as { takes: { name: string; thumbnailUrl: string | null }[] }).takes.find((t) => t.name === 'Kept')!.thumbnailUrl;
    await expect.poll(kept, { timeout: 30_000 }).toBeTruthy();
    pictures.push(await (await context.request.get((await kept())!)).body());
  }
  expect(pictures[0].length).toBeGreaterThan(1000);
  expect(pictures[1].equals(pictures[0])).toBe(true);
});

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`a place to stand is chosen and its view reaches a link already sent at ${size.width}`, async ({ browser, baseURL }, info) => {
  test.setTimeout(120_000);
  const phone = size.width < 640;
  const context = await browser.newContext({ baseURL, viewport: size, hasTouch: phone, isMobile: phone, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    await fixtureOwner(context, 'guided-walk-place');
    const made = await stage(context);
    const plan = { ...newExperience(made, 'exhibition-event'), zones: [{ id: 'foyer', name: 'Foyer', kind: 'experience', outline: [{ x: 1, z: 1 }, { x: 5, z: 1 }, { x: 5, z: 5 }, { x: 1, z: 5 }], objectIds: [], notes: '' }] };
    const planned = await context.request.post(`/api/scenes/${made.id}/ops`, { data: { baseRevision: made.revision, ops: [{ type: 'set scene setting', key: EXPERIENCE_KEY, value: plan }] } });
    expect(planned.status(), await planned.text()).toBe(200);
    const scene = await planned.json() as Scene;
    expect((await context.request.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Sent' } })).status()).toBe(201);
    const link = await (await context.request.post(`/api/scenes/${scene.id}/review-links`, { data: { access: 'view' } })).json() as { path: string };
    // Keeping the take counts as a revision of its own.
    const revision = async () => (await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene).revision, before = await revision();
    const writes: string[] = [];
    page.on('request', (r) => { if (r.method() !== 'GET' && r.url().includes('/api/')) writes.push(`${r.method()} ${new URL(r.url()).pathname}`); });
    await page.goto(`/studio/${scene.id}?workspace=guided`);
    await page.getByRole('button', { name: 'Walk the stage' }).click();
    const walk = page.getByRole('group', { name: 'Walking the scene' });
    if (phone) await walk.getByRole('button', { name: 'Place and view' }).tap();
    const usual = await shot(page);
    await walk.getByRole('combobox', { name: /Stand at/ }).click();
    await page.getByRole('option', { name: 'Foyer' }).click();
    await expect(walk.getByTestId('scene-walk-place')).toContainText('Foyer');
    expect((await shot(page)).equals(usual)).toBe(false);
    await walk.getByRole('button', { name: 'Seated, 1.20 m' }).click();
    await expect(walk.getByTestId('scene-walk-place')).toContainText('eye height 1.2 m');
    if (phone) for (const control of await walk.locator('button').all()) { const b = (await control.boundingBox())!; expect(Math.min(b.width, b.height)).toBeGreaterThanOrEqual(44); }
    await info.attach(`place-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
    await walk.getByRole('button', { name: 'Save this view for reviewers' }).click();
    await expect(walk).toContainText('links you have sent already');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
    expect((await new AxeBuilder({ page }).include('[data-testid="scene-walk"]').analyze()).violations.map((v) => v.id)).toEqual([]);
    await info.attach(`save-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
    await walk.getByRole('button', { name: 'Save view' }).click();
    await expect(walk).toContainText('“Foyer view, seated” is saved');
    // Only the review stops changed, not the scene.
    expect(writes).toEqual([`PUT /api/scenes/${scene.id}/viewpoints`]);
    expect(await revision()).toBe(before);
    const reviewer = await browser.newContext({ baseURL, viewport: size, reducedMotion: 'reduce' });
    try {
      const review = await reviewer.newPage();
      await review.goto(link.path);
      await review.getByRole('navigation', { name: 'Guided viewpoints' }).getByRole('button', { name: 'Foyer view, seated' }).click();
      await review.waitForTimeout(1000);
      await info.attach(`review-${size.width}`, { body: await review.screenshot(), contentType: 'image/png' });
    } finally { await reviewer.close(); }
  } finally { await context.close(); }
});

for (const size of [{ width: 667, height: 375 }, { width: 844, height: 390 }, { width: 320, height: 568 }]) test(`the opened place and view part stays inside the scene at ${size.width} by ${size.height}`, async ({ browser, baseURL }, info) => {
  test.setTimeout(90_000);
  const context = await browser.newContext({ baseURL, viewport: size, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    await fixtureOwner(context, 'guided-walk-sideways');
    const scene = await stage(context);
    await page.goto(`/studio/${scene.id}?workspace=guided`);
    await page.getByRole('button', { name: 'Walk the stage' }).tap();
    const walk = page.getByRole('group', { name: 'Walking the scene' }), more = walk.getByRole('button', { name: 'Place and view' });
    await more.tap();
    await walk.getByRole('button', { name: 'Seated, 1.20 m' }).tap();
    await walk.getByRole('button', { name: 'Save this view for reviewers' }).tap();
    await info.attach(`form-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
    await expect(walk.getByText(/links you have sent already/)).toBeInViewport({ ratio: 1 });
    const inside = async () => {
      const area = (await page.getByTestId('guided-scene').boundingBox())!, panel = (await walk.boundingBox())!;
      expect(panel.y).toBeGreaterThanOrEqual(area.y);
      expect(panel.y + panel.height).toBeLessThanOrEqual(area.y + area.height);
      // On its side a phone is too low to leave some of the scene over the panel.
      if (size.height >= 500) expect(panel.height).toBeLessThanOrEqual(area.height * .81);
      for (const name of ['Place and view', 'Walk forward', 'Stop walking']) await walk.getByRole('button', { name }).tap({ trial: true });
    };
    await inside();
    // What is scrolled away is still in reach, and a refusal is brought into sight.
    await walk.getByRole('combobox', { name: /Stand at/ }).tap({ trial: true });
    await page.route('**/viewpoints', (route) => route.request().method() === 'PUT' ? route.fulfill({ status: 503, json: { error: 'Not now' } }) : route.continue());
    await walk.getByRole('button', { name: 'Save view' }).tap();
    await expect(walk.getByRole('alert')).toBeInViewport({ ratio: 1 });
    await info.attach(`failed-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
    await inside();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);
    await more.tap();
    await expect(walk.getByRole('combobox')).toBeHidden();
    await walk.getByRole('button', { name: 'Stop walking' }).tap();
    await expect(walk).toHaveCount(0);
  } finally { await context.close(); }
});

for (const size of [{ width: 1440, height: 900 }, { width: 320, height: 568 }]) test(`a stop editor left open in another tab cannot remove a view saved from the walk at ${size.width}`, async ({ context }, info) => {
  test.setTimeout(90_000);
  await fixtureOwner(context, `guided-walk-two-tabs-${size.width}`);
  const scene = await stage(context);
  const names = async () => ((await (await context.request.get(`/api/scenes/${scene.id}/viewpoints`)).json()) as { viewpoints: { name: string }[] }).viewpoints.map((v) => v.name);
  const advanced = await context.newPage();
  await advanced.setViewportSize(size);
  await advanced.goto(`/studio/${scene.id}?workspace=advanced`);
  await advanced.getByRole('button', { name: 'Viewpoints', exact: true }).click();
  const editor = advanced.getByTestId('viewpoint-editor');
  // A phone starts on the plan, which has no camera to keep.
  if (size.width < 700) await advanced.getByRole('group', { name: 'Scene view' }).getByRole('button', { name: '3D' }).click();
  await expect(advanced.getByText(/tris · orbit/)).toBeVisible();
  for (let i = 0; i < 3; i++) await editor.getByRole('button', { name: 'Add this view' }).click();
  await editor.getByRole('textbox').first().fill('From the editor');

  const guided = await context.newPage();
  await guided.goto(`/studio/${scene.id}?workspace=guided`);
  await guided.getByRole('button', { name: 'Walk the stage' }).click();
  const walk = guided.getByRole('group', { name: 'Walking the scene' });
  await walk.getByRole('button', { name: 'Save this view for reviewers' }).click();
  await walk.getByRole('textbox', { name: 'Name' }).fill('From the walk');
  await walk.getByRole('button', { name: 'Save view' }).click();
  await expect(walk.getByText('“From the walk” is saved.')).toBeVisible();

  await advanced.bringToFront();
  await editor.getByRole('button', { name: 'Save stops' }).click();
  await expect(editor.getByRole('alert')).toContainText('Saved now: From the walk.');
  // The dock is low, so the refusal has to be brought into sight.
  await expect(editor.getByText(/The saved stops were changed somewhere else/)).toBeInViewport({ ratio: 0.9 });
  await info.attach(`refused-${size.width}`, { body: await advanced.screenshot(), contentType: 'image/png' });
  await expect(editor.getByRole('textbox').first()).toHaveValue('From the editor');
  expect(await names()).toEqual(['From the walk']);
  await editor.getByRole('button', { name: 'Discard mine and load the saved stops' }).click();
  await expect(editor.getByRole('textbox')).toHaveValue('From the walk');
});
