import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput } from '../../shared/scene';

// #137: Studio keeps editing when the WebGL context is lost, by keyboard alone.
const object = (id: string, x = 0): SceneObjectInput => ({
  id, parentId: null, name: id, group: 'set', role: 'platform', kind: 'box', params: {},
  position: { x, y: 1, z: 0 }, size: { width: 1, height: 2, depth: 1 },
  rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null,
  notes: null, visible: true, locked: false,
});
let group = 0;
async function create(context: BrowserContext) {
  await fixtureOwner(context, `studio-a11y-${group++}`);
  const project = await (await context.request.post('/api/projects', { data: { title: 'Pavilion', category: 'stage-design', chatType: 'concept' } })).json();
  let scene = (await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Pavilion, entry hall', bounds: { width: 24, depth: 18, height: 12 } } })).json()) as Scene;
  const added = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [object('Plinth', -3), object('Screen', 3)].map((o) => ({ type: 'add', object: o })) } });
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
  expect(errors).toEqual([]);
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
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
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
