import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { expertWorkspace } from './expert-workspace';
import { fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput } from '../../shared/scene';
import { rendererInfo } from './renderer-info';

// #137: Studio keeps editing when the WebGL context is lost, by keyboard alone.
const object = (id: string, x = 0): SceneObjectInput => ({
  id, parentId: null, name: id, group: 'set', role: 'platform', kind: 'box', params: {},
  position: { x, y: 1, z: 0 }, size: { width: 1, height: 2, depth: 1 },
  rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null,
  notes: null, visible: true, locked: false,
});
let group = 0;
async function create(context: BrowserContext, nested = false) {
  await fixtureOwner(context, `studio-a11y-${group++}`);
  const project = await (await context.request.post('/api/projects', { data: { title: 'Pavilion', category: 'stage-design', chatType: 'concept' } })).json();
  let scene = (await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Pavilion, entry hall', bounds: { width: 24, depth: 18, height: 12 } } })).json()) as Scene;
  const screen = object('Screen', 3);
  screen.size.width = 2;
  if (nested) screen.parentId = 'Plinth';
  const added = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [object('Plinth', -3), screen].map((o) => ({ type: 'add', object: o })) } });
  expect(added.status()).toBe(200);
  scene = (await added.json()) as Scene;
  return scene;
}
const serverObject = async (context: BrowserContext, scene: Scene, id: string) =>
  ((await (await context.request.get(`/api/scenes/${scene.id}`)).json()) as Scene).objects.find((o) => o.id === id)!;

async function loseContext(page: Page) {
  return page.getByLabel('Scene viewport').locator('canvas').first().evaluate((canvas: HTMLCanvasElement) => {
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    const extension = gl?.getExtension('WEBGL_lose_context');
    extension?.loseContext();
    return !!extension;
  });
}

test('after a forced WebGL context loss the outliner and inspector still edit the scene by keyboard, and the view restarts', async ({ page, context }) => {
  const scene = await create(context);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByLabel('Scene viewport').getByText(/fps/).first()).toBeVisible();
  // Blockout can show plan and 3D side by side; the restart must not add canvases.
  const canvases = await page.locator('canvas').count();
  expect(await loseContext(page)).toBe(true);
  const notice = page.getByTestId('viewport-context-lost');
  await expect(notice).toBeVisible();
  await expect(notice).toHaveAttribute('role', 'alert');
  await expect(notice).toContainText('The outliner and inspector still edit the scene');

  // Keyboard only: focus the outliner row, select it, and edit a number.
  const row = page.getByRole('button', { name: 'Screen', exact: true });
  await row.focus();
  await page.keyboard.press('Enter');
  const x = page.getByLabel('position x', { exact: true });
  await expect(x).toHaveValue('3');
  await x.focus();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('5');
  await page.keyboard.press('Tab');
  await expect.poll(async () => (await serverObject(context, scene, 'Screen')).position.x).toBe(5);
  await page.getByRole('button', { name: 'Hide Plinth', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await serverObject(context, scene, 'Plinth')).visible).toBe(false);

  // Restart the view by keyboard; the new context renders the edited scene.
  await page.getByTestId('button-restart-viewport').focus();
  await page.keyboard.press('Enter');
  await expect(notice).toHaveCount(0);
  await expect(page.locator('canvas')).toHaveCount(canvases);
  await expect(page.getByLabel('Scene viewport').getByText(/fps/).first()).toBeVisible();
  expect(await page.locator('canvas').evaluateAll((all) => all.map((c) => {
    const gl = (c as HTMLCanvasElement).getContext('webgl2') ?? (c as HTMLCanvasElement).getContext('webgl');
    return !!gl && !gl.isContextLost();
  }))).toEqual(Array(canvases).fill(true));
  await expect(x).toHaveValue('5');
  await expect(page.getByLabel('Scene viewport').first()).toBeFocused();
  expect(errors).toEqual([]);
});

test('canvas selection reveals a collapsed object in the outliner; keyboard selection mirrors back to both views', async ({ page, context }) => {
  const scene = await create(context, true);
  await page.goto(`/studio/${scene.id}`);
  const plan = page.getByLabel('Scene viewport', { exact: true }).first();
  await expect(plan.getByText(/fps/).first()).toBeVisible();
  await page.getByRole('button', { name: 'Collapse Plinth', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Screen', exact: true })).toHaveCount(0);
  // Real north-up Plan picking: vertical half-span = 24*.65 metres.
  const canvas = plan.locator('canvas');
  const box = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: box.width / 2 + 3 * box.height / (24 * 1.3), y: box.height / 2 } });
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Screen');
  for (const label of await page.getByLabel('Selection width', { exact: true }).all()) await expect(label).toHaveText('2.0 m');
  const screen = page.getByRole('button', { name: 'Screen', exact: true });
  await expect(screen).toBeVisible();
  await expect(screen.locator('xpath=../..')).toHaveAttribute('aria-selected', 'true');
  const plinth = page.getByRole('button', { name: 'Plinth', exact: true });
  await plinth.focus();
  await page.keyboard.press('Enter');
  await expect(plinth).toBeFocused(); // Picking never steals keyboard focus.
  await expect(plinth.locator('xpath=../..')).toHaveAttribute('aria-selected', 'true');
  await expect(screen.locator('xpath=../..')).toHaveAttribute('aria-selected', 'false');
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Plinth');
  await expect(page.getByLabel('Selection width', { exact: true })).toHaveCount(2);
  for (const label of await page.getByLabel('Selection width', { exact: true }).all()) {
    await expect(label).toBeVisible();
    await expect(label).toHaveText('1.0 m');
  }

  const takesButton = page.getByRole('button', { name: /^Takes/ });
  await takesButton.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Takes', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Takes', exact: true })).toHaveCount(0);
  await expect(takesButton).toBeFocused();
  for (const label of ['Share', 'Export']) {
    const opener = page.getByRole('button', { name: label, exact: true });
    await opener.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect.poll(() => dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
    for (const key of ['Tab', 'Shift+Tab']) for (let step = 0; step < 8; step++) {
      await page.keyboard.press(key);
      expect(await dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
    }
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(opener).toBeFocused();
  }
  const light = page.getByRole('button', { name: /^Light 3$/ });
  await light.focus();
  await page.keyboard.press('Enter');
  await expect(light).toBeFocused();
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Plinth');
  await page.getByRole('button', { name: /^Blockout 1$/ }).focus();
  await page.keyboard.press('Enter');
  const volume = page.getByRole('toolbar', { name: 'Blockout tools' }).getByRole('button', { name: /^volume/i });
  await volume.focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Place volume', exact: true }).focus();
  await page.keyboard.press('2');
  await expect(page.getByRole('button', { name: /^Dress 2$/ })).toBeFocused();
});

test('390 px touch keeps a lost view editable through the outliner and inspector', async ({ browser, browserName }, info) => {
  const context = await expertWorkspace(await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, reducedMotion: 'reduce' }));
  try {
    const page = await context.newPage();
    const scene = await create(context, true);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(`/studio/${scene.id}`);
    const plan = page.getByLabel('Scene viewport', { exact: true }).first();
    await expect(plan.getByText(/fps/).first()).toBeVisible();
    const renderer = await rendererInfo(page);
    const canvas = plan.locator('canvas');
    await canvas.scrollIntoViewIfNeeded();
    const box = (await canvas.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(160);
    await canvas.tap({ position: { x: box.width / 2 + 3 * box.height / (24 * 1.3), y: box.height / 2 } });
    expect(await loseContext(page)).toBe(true);
    const notice = page.getByTestId('viewport-context-lost');
    await expect(notice).toContainText('The outliner and inspector still edit the scene');
    const message = notice.locator('p').last();
    await message.scrollIntoViewIfNeeded();
    await expect(message).toBeInViewport({ ratio: 1 });
    const restart = page.getByTestId('button-restart-viewport');
    await restart.scrollIntoViewIfNeeded();
    expect(await restart.evaluate(el => { const r = el.getBoundingClientRect(); const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !!hit && (hit === el || el.contains(hit)); })).toBe(true);
    expect((await restart.boundingBox())!.height).toBeGreaterThanOrEqual(24);
    await restart.tap();
    await expect(notice).toHaveCount(0);
    await expect(plan.getByText(/fps/).first()).toBeVisible();
    // Keep the second loss active while switching panels and persisting edits.
    expect(await loseContext(page)).toBe(true);
    await expect(notice).toBeVisible();
    const { default: AxeBuilder } = await import('@axe-core/playwright');
    const audit = async (panel: string) => {
      const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
      await info.attach(`axe-${panel}`, { body: JSON.stringify(result), contentType: 'application/json' });
      expect(result.violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) }))).toEqual([]);
      expect(result.incomplete.filter(v => ['aria-prohibited-attr', 'aria-required-children', 'aria-valid-attr-value'].includes(v.id)).map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) }))).toEqual([]);
    };
    await audit('lost-viewport');
    await page.getByRole('button', { name: 'Outliner', exact: true }).tap();
    await expect(page.getByRole('button', { name: 'Screen', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: 'Hide Plinth', exact: true }).tap();
    await expect.poll(async () => (await serverObject(context, scene, 'Plinth')).visible).toBe(false);
    await audit('outliner');
    await page.getByRole('button', { name: 'Inspector', exact: true }).tap();
    const x = page.getByLabel('position x', { exact: true });
    await expect(x).toHaveValue('3');
    await x.fill('5');
    await x.press('Tab');
    await expect.poll(async () => (await serverObject(context, scene, 'Screen')).position.x).toBe(5);
    await audit('inspector');
    await info.attach('environment', { body: JSON.stringify({ browserName, version: browser.version(), viewport: '390x844', renderer, touch: 'Chromium emulation; physical touch, software keyboard and assistive technology NOT RUN (#147)' }), contentType: 'application/json' });
    expect(errors).toEqual([]);
  } finally { await context.close(); }
});

test('a context the browser restores by itself clears the notice', async ({ page, context }) => {
  const scene = await create(context);
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByLabel('Scene viewport').getByText(/fps/).first()).toBeVisible();
  await page.getByLabel('Scene viewport').locator('canvas').first().evaluate((canvas: HTMLCanvasElement) => {
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
    const extension = gl!.getExtension('WEBGL_lose_context')!;
    (window as any).restoreViewport = () => extension.restoreContext();
    extension.loseContext();
  });
  await expect(page.getByTestId('viewport-context-lost')).toBeVisible();
  await page.evaluate(() => (window as any).restoreViewport());
  await expect(page.getByTestId('viewport-context-lost')).toHaveCount(0);
  await expect(page.getByLabel('Scene viewport').getByText(/fps/).first()).toBeVisible();
});

test('Studio has no target-size violations at 390 px in any mode', async ({ browser }) => {
  const context = await expertWorkspace(await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }));
  try {
    const page = await context.newPage();
    const scene = await create(context);
    const { default: AxeBuilder } = await import('@axe-core/playwright');
    for (const mode of ['Blockout', 'Dress', 'Light', 'Shoot']) {
      await page.goto(`/studio/${scene.id}`);
      await page.getByRole('button', { name: new RegExp(`^${mode}`) }).first().tap();
      const result = await new AxeBuilder({ page }).withRules(['target-size']).analyze();
      expect(result.violations.flatMap((v) => v.nodes.map((n) => `${mode}: ${n.target.join(' ')}`))).toEqual([]);
    }
  } finally {
    await context.close();
  }
});

test('a focused outliner row keeps keyboard focus when another session moves or removes it; a canvas click is not undone', async ({ page, context }) => {
  let scene = await create(context);
  const ops = async (list: unknown[]) => {
    const current = (await (await context.request.get(`/api/scenes/${scene.id}`)).json()) as Scene;
    const response = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: current.revision, ops: list } });
    expect(response.status()).toBe(200);
    scene = (await response.json()) as Scene;
  };
  await ops([{ type: 'add', object: object('Bench', 7) }]);
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByLabel('Scene viewport', { exact: true }).first().getByText(/fps/).first()).toBeVisible();
  const row = (name: string) => page.getByRole('button', { name, exact: true });
  await row('Screen').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Screen');
  // Moving under a new parent remounts the row; focus follows the same object.
  await ops([{ type: 'reparent', id: 'Screen', parentId: 'Plinth' }]);
  await expect(row('Screen').locator('xpath=../..')).toHaveAttribute('aria-level', '2');
  await expect(row('Screen')).toBeFocused();
  await expect(row('Screen')).toHaveAttribute('aria-pressed', 'true');
  // Removing the focused, selected object moves focus to the next row, not the page.
  await ops([{ type: 'remove', id: 'Screen' }]);
  await expect(row('Screen')).toHaveCount(0);
  await expect(page.getByLabel('Name', { exact: true })).toHaveCount(0);
  await expect(row('Bench')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Bench');
  // Leaving the outliner on purpose is respected through later scene updates.
  const canvas = page.getByLabel('Scene viewport', { exact: true }).first().locator('canvas');
  const box = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: 8, y: box.height - 8 } });
  await ops([{ type: 'rename', id: 'Plinth', name: 'Plinth A' }]);
  await expect(row('Plinth A')).toBeVisible();
  expect(await page.evaluate(() => !!document.activeElement?.closest('[aria-label="Scene outliner"]'))).toBe(false);
});
