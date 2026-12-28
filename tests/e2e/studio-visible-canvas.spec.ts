import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene } from '../../shared/scene';

// #156 (production QA, 23 December 2026): the full Studio must keep a scene
// that can be seen and used. A canvas element that is clipped or covered does
// not count, so these cases measure what is left after both.
const SIZES = [[320, 568], [390, 844], [430, 932], [844, 390], [768, 1024], [834, 1112], [1024, 768], [1280, 720], [1280, 800], [1366, 768], [1440, 900]] as const;
const FLOOR = 200;

/** Each group is one account: a case that reloads or revisits needs its own API budget. */
async function open(page: Page, { blocks = true, discipline = 'stage', group = 'visible-canvas' } = {}) {
  await fixtureOwner(page.context(), group);
  const api = page.context().request;
  const project = await (await api.post('/api/projects', { data: { title: 'Visible canvas', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Four blocks', discipline, bounds: { width: 24, depth: 18, height: 12 } } })).json() as Scene;
  if (blocks) {
    const added = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [0, 1, 2, 3].map(i => ({ type: 'add', object: {
      id: `block-${i}`, parentId: null, name: `Block ${i}`, group: 'set', role: 'platform', kind: 'box', params: {},
      position: { x: -6 + i * 4, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 2 }, rotation: { x: 0, y: 0, z: 0 },
      status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false,
    } })) } });
    expect(added.status()).toBe(200);
  }
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByLabel('Scene viewport').first()).toBeVisible({ timeout: 30_000 });
  return { api, scene };
}

/** Each canvas: its height after every clipping ancestor and the window, and the share of that area a pointer reaches. */
const canvases = (page: Page) => page.evaluate(() => {
  for (let e = document.querySelector('canvas')?.parentElement; e; e = e.parentElement) e.scrollTop = 0;
  return [...document.querySelectorAll('canvas')].map(canvas => {
    const box = canvas.getBoundingClientRect();
    let left = Math.max(0, box.left), top = Math.max(0, box.top), right = Math.min(innerWidth, box.right), bottom = Math.min(innerHeight, box.bottom);
    for (let e = canvas.parentElement; e; e = e.parentElement) {
      const style = getComputedStyle(e), r = e.getBoundingClientRect();
      if (style.overflowX !== 'visible') { left = Math.max(left, r.left); right = Math.min(right, r.right); }
      if (style.overflowY !== 'visible') { top = Math.max(top, r.top); bottom = Math.min(bottom, r.bottom); }
    }
    let points = 0, reached = 0;
    for (let y = top + 4; y < bottom; y += 8) for (let x = left + 4; x < right; x += 8) { points++; if (document.elementFromPoint(x, y) === canvas) reached++; }
    return { width: Math.round(right - left), height: Math.round(bottom - top), reached: points ? reached / points : 0 };
  });
});

/** The control's own centre receives a pointer once it is scrolled to. */
const reachable = async (page: Page, name: string | RegExp, role: 'button' | 'combobox' = 'button') => {
  const control = page.getByRole(role, { name }).first();
  await control.scrollIntoViewIfNeeded();
  return control.evaluate(e => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); });
};

test('the full Studio keeps a usable scene at every size, dock open or collapsed', async ({ page }, info) => {
  await open(page);
  const seen: Record<string, unknown> = {};
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    for (const dock of ['collapsed', 'open']) {
      if (dock === 'open') await page.keyboard.press('`');
      await expect(page.getByRole('button', { name: dock === 'open' ? /^Collapse dock/ : /^Expand dock/ })).toBeAttached();
      const at = `${width}×${height}, dock ${dock}`;
      await expect(async () => {
        const views = await canvases(page);
        seen[at] = views;
        // Below 1200 px one view at a time has the width; above, both show.
        expect(views, at).toHaveLength(width < 1200 ? 1 : 2);
        for (const view of views) {
          expect(view.height, `${at}: visible height`).toBeGreaterThanOrEqual(FLOOR);
          // Closed rows below the scene share one line.
          if (width === 1440 && dock === 'collapsed') expect(view.height, `${at}: height the closed rows leave`).toBeGreaterThanOrEqual(400);
          expect(view.width, `${at}: visible width`).toBeGreaterThanOrEqual(FLOOR);
          expect(view.reached, `${at}: share a pointer reaches`).toBeGreaterThan(0.8);
        }
      }).toPass({ timeout: 10_000 });
      // The command field, the cost and the Dress action each keep their own place.
      expect(await reachable(page, 'Command', 'combobox'), `${at}: command field`).toBe(true);
      expect(await reachable(page, 'Dress this blockout'), `${at}: Dress action`).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${at}: no sideways page scroll`).toBe(true);
    }
    await page.keyboard.press('`');
  }
  await info.attach('visible-canvas.json', { body: JSON.stringify(seen, null, 1), contentType: 'application/json' });
});

test('an open row below the scene takes the full width and keeps its height', async ({ page }) => {
  await open(page, { group: 'visible-canvas-rows' });
  const area = page.getByTestId('studio-panels');
  const room = () => area.evaluate(e => ({ height: Math.round(e.getBoundingClientRect().height), inner: e.clientWidth - 16 }));
  for (const [width, height] of [[1440, 900], [1280, 720], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    for (const id of ['equipment-palette', 'studio-sound']) {
      const row = area.getByTestId(id), at = `${id} at ${width}×${height}`;
      const wide = () => row.evaluate(e => e.getBoundingClientRect().width);
      // The page changes its layout after the resize.
      await expect(async () => {
        const { height: tall, inner } = await room();
        if (width < 768) expect(tall, `${at}, closed`).toBeGreaterThanOrEqual(96);
        expect(await wide(), `${at}, closed`).toBeLessThan(inner - 20);
      }).toPass({ timeout: 5_000 });
      await row.locator('summary').click();
      await expect(async () => {
        const { height: tall, inner } = await room();
        expect(await wide(), `${at}, open`).toBeGreaterThanOrEqual(inner - 1);
        expect(tall, `${at}: height of the area`).toBeGreaterThanOrEqual(96);
      }).toPass({ timeout: 5_000 });
      await row.locator('summary').click();
    }
  }
  // So does From image, which is not a <details>.
  await page.setViewportSize({ width: 1280, height: 720 });
  await area.getByRole('button', { name: 'From image', exact: true }).click();
  await expect(async () => {
    const { height: tall, inner } = await room();
    expect(await area.getByRole('region', { name: 'From image' }).evaluate(e => e.getBoundingClientRect().width), 'From image, open').toBeGreaterThanOrEqual(inner - 1);
    expect(tall, 'From image: height of the area').toBeGreaterThanOrEqual(96);
  }).toPass({ timeout: 5_000 });
  await area.getByRole('button', { name: 'From image', exact: true }).click();
  // Closed rows are all in sight, also where they need two lines.
  for (const mode of ['Blockout', 'Dress', 'Shoot']) {
    await page.getByRole('button', { name: new RegExp(`^${mode}`) }).first().click();
    for (const [width, height] of [[768, 1024], [1024, 768], [1280, 720], [1440, 900]] as const) {
      await page.setViewportSize({ width, height });
      await expect.poll(() => area.evaluate(e => e.scrollHeight - e.clientHeight), { message: `${mode} at ${width}×${height}: closed rows out of sight` }).toBeLessThanOrEqual(1);
    }
  }
  // Light has no closed state.
  await page.getByRole('button', { name: /^Light/ }).first().click();
  for (const [width, height] of [[390, 844], [1280, 720]] as const) {
    await page.setViewportSize({ width, height });
    await expect.poll(async () => (await room()).height, { message: `Light at ${width}×${height}` }).toBeGreaterThanOrEqual(96);
  }
});

test('the dock starts collapsed, remembers the person, and not what the app opened', async ({ page }) => {
  const { scene } = await open(page, { group: 'visible-canvas-dock' });
  const contents = page.getByRole('region', { name: /dock contents$/ });
  const expand = page.getByRole('button', { name: /^Expand dock/ }), collapse = page.getByRole('button', { name: /^Collapse dock/ });
  await expect(expand).toBeVisible();
  await expect(contents).toHaveCount(0);

  // The app opens it for a Rehearsal request; a reload is back at the default.
  await page.getByRole('button', { name: 'Guided', exact: true }).click();
  await page.getByRole('button', { name: 'Scene tools', exact: true }).click();
  await page.getByRole('region', { name: 'Scene tools' }).getByRole('button', { name: 'Rehearse', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Rehearsal dock contents' })).toBeFocused();
  await page.reload();
  await expect(expand).toBeVisible({ timeout: 30_000 });
  await expect(contents).toHaveCount(0);

  // The person opens it from a tab: kept across a reload.
  await page.getByRole('button', { name: 'Console', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Console dock contents' })).toBeVisible();
  await page.reload();
  await expect(collapse).toBeVisible({ timeout: 30_000 });
  await expect(contents).toBeVisible();

  // And collapsed with the key: kept too, on another visit to the scene.
  await page.keyboard.press('`');
  await expect(contents).toHaveCount(0);
  await page.goto('/dashboard');
  await page.goto(`/studio/${scene.id}`);
  await expect(expand).toBeVisible({ timeout: 30_000 });
  await expect(contents).toHaveCount(0);

  // The Expand/Collapse button is the same choice.
  await expand.click();
  await expect(contents).toBeVisible();
  await page.reload();
  await expect(collapse).toBeVisible({ timeout: 30_000 });
  await collapse.click();
  await expect(contents).toHaveCount(0);
  await page.reload();
  await expect(expand).toBeVisible({ timeout: 30_000 });
  await expect(contents).toHaveCount(0);
});

test('the dock key does nothing where no dock is drawn', async ({ page }) => {
  const { scene } = await open(page, { group: 'visible-canvas-dock-key' });
  const stored = () => page.evaluate(() => localStorage.getItem('scenographist-studio-dock'));
  const expand = page.getByRole('button', { name: /^Expand dock/ });
  await page.getByRole('button', { name: 'Guided', exact: true }).click();
  await expect(page.getByTestId('guided-object-list')).toBeVisible();
  await page.keyboard.press('`');
  expect(await stored(), 'Guided').toBeNull();
  await page.getByRole('button', { name: 'Advanced', exact: true }).click();
  await expect(expand).toBeVisible();
  await page.getByRole('button', { name: 'Field mode', exact: true }).click();
  await expect(expand).toHaveCount(0);
  await page.keyboard.press('`');
  expect(await stored(), 'Field').toBeNull();
  await page.goto('/studio');
  await expect(page.getByRole('heading', { name: 'Four blocks' })).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('`');
  expect(await stored(), 'scene list').toBeNull();
  await page.goto(`/studio/${scene.id}`);
  await expect(expand).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press('`');
  expect(await stored(), 'Advanced').toBe('open');
});

for (const pointer of ['mouse', 'touch']) test.describe(pointer, () => {
if (pointer === 'touch') test.use({ hasTouch: true, isMobile: true });
for (const discipline of ['stage', 'architecture'])
test(`an empty ${discipline} scene keeps its plan and readouts clear of the first-step card`, async ({ page }) => {
  await open(page, { blocks: false, discipline, group: `visible-canvas-empty-${pointer}` });
  const card = page.getByTestId('blockout-empty'), plan = page.getByLabel('Scene viewport').first();
  const readouts = [plan.getByText(/fps · plan/), plan.getByText(/1 m grid/), plan.getByRole('group', { name: 'Scale bar' }),
    ...(discipline === 'architecture' ? [plan.getByRole('img', { name: /^North arrow/ })] : [])];
  for (const [width, height] of [[1440, 900], [1366, 768], [1280, 800], [1280, 720], [1240, 800], [1200, 800], [1200, 720], [1100, 800], [1024, 768], [390, 844], [320, 568]] as const) {
    await page.setViewportSize({ width, height });
    for (const dock of ['collapsed', 'open']) {
      if (dock === 'open') await page.keyboard.press('`');
      const at = `${width}×${height}, dock ${dock}`;
      await expect(async () => {
        // A phone's first screen shows only the top of the plan, so the share is a desktop measure.
        // Two 220 px panes, or touch-size buttons, leave the grid less than a full pane does.
        const roomy = pointer === 'mouse' && ['1440×900', '1280×800', '1024×768'].includes(`${width}×${height}`);
        if (width >= 1024) expect((await canvases(page))[0].reached, `${at}: share of the plan in the clear`).toBeGreaterThan(roomy ? 0.5 : 0.35);
        // The card is a title row over its tools, and each part is its own box: the title ends beside the north arrow.
        const boxes = await card.locator('> *').evaluateAll(parts => parts.map(e => { const { x, y, width, height } = e.getBoundingClientRect(); return { x, y, width, height }; }));
        expect(boxes, at).not.toHaveLength(0);
        for (const readout of readouts) for (const box of boxes) {
          const r = (await readout.boundingBox())!;
          expect(r.x >= box.x + box.width || r.x + r.width <= box.x || r.y >= box.y + box.height || r.y + r.height <= box.y, `${at}: ${readout}`).toBe(true);
        }
      }).toPass({ timeout: 10_000 });
      for (const name of [/^platform/i, /^wall/i, /^volume/i, 'New scene…']) {
        const action = card.getByRole('button', { name });
        await expect(action).toBeEnabled();
        const size = (await action.boundingBox())!;
        if (pointer === 'touch') expect(Math.min(size.width, size.height), `${at}: ${name}`).toBeGreaterThanOrEqual(44);
      }
    }
    await page.keyboard.press('`');
  }
});
});

test('without WebGL an empty plan shows its alert in the clear and keeps the tools', async ({ page }) => {
  await page.addInitScript(() => {
    const real = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, type: string, ...rest: unknown[]) {
      return type.startsWith('webgl') ? null : (real as (...args: unknown[]) => unknown).call(this, type, ...rest);
    } as typeof real;
  });
  await open(page, { blocks: false });
  const alert = page.getByLabel('Scene viewport').first().getByRole('alert');
  for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]] as const) {
    await page.setViewportSize({ width, height });
    await expect(alert).toContainText('WebGL is unavailable');
    await expect(page.getByTestId('blockout-empty')).toHaveCount(0);
    await alert.scrollIntoViewIfNeeded();
    expect(await alert.evaluate(e => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }), `${width}×${height}`).toBe(true);
    await expect(page.getByRole('toolbar', { name: 'Blockout tools' }).getByRole('button', { name: /^platform/i })).toBeEnabled();
  }
});

test('From image is one row that the keyboard opens', async ({ page }) => {
  await open(page);
  const row = page.getByRole('heading', { level: 2, name: 'From image' }).getByRole('button', { name: 'From image' });
  const notice = page.getByText('Drop one reference image, or choose a file');
  await expect(row).toHaveAttribute('aria-expanded', 'false');
  await expect(notice).toBeHidden();
  await page.getByRole('button', { name: 'Build sheet', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(row).toBeFocused();
  expect(await row.evaluate(e => getComputedStyle(e).outlineStyle)).not.toBe('none');
  await page.keyboard.press('Enter');
  await expect(row).toHaveAttribute('aria-expanded', 'true');
  await expect(notice).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Reference image')).toBeFocused();
  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(' ')}`)).toEqual([]);
  // The chosen picture is stored first, then shown from there.
  await page.getByLabel('Reference image').setInputFiles({ name: 'room.png', mimeType: 'image/png', buffer: await page.screenshot() });
  const picture = page.getByRole('img', { name: 'Reference', exact: true });
  await expect(picture).toHaveAttribute('src', /^\/api\/assets\//);
  await expect.poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
});

test('Dress keeps the scene and its readouts clear of the command field', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: /^Dress 2/ }).click();
  for (const [width, height] of [[390, 844], [844, 390], [1024, 768], [1440, 900]] as const) {
    await page.setViewportSize({ width, height });
    await expect(async () => {
      const [view] = await canvases(page);
      expect(view.height, `${width}×${height}`).toBeGreaterThanOrEqual(FLOOR);
      const [canvas, field] = [await page.locator('canvas').first().boundingBox(), await page.getByTestId('command-rail').boundingBox()];
      expect(canvas!.y + canvas!.height, `${width}×${height}`).toBeLessThanOrEqual(field!.y + 1);
    }).toPass({ timeout: 10_000 });
  }
});

test('a phone switches Plan and 3D, keeps selection and camera, and draws and edits for free', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const paid: string[] = [];
  page.on('request', r => { if (r.method() === 'POST' && /\/(generate|dress|breakdown|image-layout)/.test(r.url())) paid.push(r.url()); });
  const { api, scene } = await open(page);
  const read = async () => await (await api.get(`/api/scenes/${scene.id}`)).json() as Scene;
  const view = page.getByRole('group', { name: 'Scene view' });
  await expect(view.getByRole('button', { name: 'Plan' })).toHaveAttribute('aria-pressed', 'true');

  await page.getByRole('button', { name: 'Outliner', exact: true }).click();
  await page.getByRole('button', { name: 'Block 1', exact: true }).click();
  await page.getByRole('button', { name: 'Viewport', exact: true }).click();
  await view.getByRole('button', { name: '3D' }).click();
  await expect(page.locator('canvas')).toHaveCount(1);
  const readout = page.getByText(/tris · orbit/);
  await expect(readout).toBeVisible();

  // Orbit, look at the plan by keyboard, come back: the same camera.
  const angle = async () => /orbit (-?\d+)/.exec((await readout.textContent()) ?? '')?.[1];
  const box = (await page.locator('canvas').boundingBox())!;
  const before = await angle();
  await page.mouse.move(box.x + box.width - 30, box.y + 20);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 130, box.y + 24, { steps: 6 });
  await page.mouse.up();
  await expect.poll(angle, { timeout: 5000 }).not.toBe(before);
  await page.waitForTimeout(900); // two readouts later the drag has settled
  const turned = Number(await angle());
  await page.keyboard.press('Shift+X');
  await expect(view.getByRole('button', { name: 'Plan' })).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Shift+X');
  await expect.poll(async () => Math.abs(Number(await angle()) - turned), { timeout: 5000 }).toBeLessThanOrEqual(2);

  // A drawing tool returns to the plan, and its keyboard route adds one object.
  await page.keyboard.press('Shift+P');
  await expect(view.getByRole('button', { name: 'Plan' })).toHaveAttribute('aria-pressed', 'true');
  await expect(view.getByRole('button', { name: '3D' })).toBeDisabled();
  // Shift+X waits too, as the 3D button does: it must not drop the tool.
  await page.keyboard.press('Shift+X');
  await expect(view.getByRole('button', { name: 'Plan' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Place platform' }).click();
  await expect.poll(async () => (await read()).objects.length).toBe(5);
  await page.keyboard.press('Escape');
  await expect(view.getByRole('button', { name: '3D' })).toBeEnabled();
  expect(paid).toEqual([]);

  const axe = await new AxeBuilder({ page }).analyze();
  expect(axe.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(' ')}`)).toEqual([]);
});

test('a stop is added from a 3D camera, and the plan says why it cannot', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  await page.getByRole('button', { name: 'Viewpoints', exact: true }).click();
  const editor = page.getByTestId('viewpoint-editor');
  await editor.getByRole('button', { name: 'Add this view' }).click();
  await expect(editor.getByText('Open a 3D view first.')).toBeVisible();
  await expect(editor.getByTestId('viewpoint-row')).toHaveCount(0);
  await page.getByRole('group', { name: 'Scene view' }).getByRole('button', { name: '3D' }).click();
  await expect(page.getByText(/tris · orbit/)).toBeVisible();
  // Nobody has turned this view yet; it still has a camera.
  await editor.getByRole('button', { name: 'Add this view' }).click();
  await expect(editor.getByTestId('viewpoint-row')).toHaveCount(1);
  await expect(editor.getByText('Open a 3D view first.')).toHaveCount(0);
});

test('Guided keeps a usable scene and a reachable object list at every size', async ({ page }) => {
  await open(page);
  await page.getByRole('button', { name: 'Guided', exact: true }).click();
  await expect(page.getByTestId('guided-object-list')).toBeVisible();
  for (const [width, height] of SIZES) {
    await page.setViewportSize({ width, height });
    const at = `${width}×${height}`;
    await expect(async () => {
      const views = await canvases(page);
      expect(views, at).toHaveLength(1);
      expect(views[0].height, `${at}: visible height`).toBeGreaterThanOrEqual(FLOOR);
      expect(views[0].width, `${at}: visible width`).toBeGreaterThanOrEqual(FLOOR);
    }).toPass({ timeout: 10_000 });
    const row = page.getByRole('option', { name: 'Block 3' });
    await row.scrollIntoViewIfNeeded();
    expect(await row.evaluate(e => { const r = e.getBoundingClientRect(); return e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }), `${at}: last object`).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${at}: no sideways page scroll`).toBe(true);
  }
});

test('a scene opened after another one keeps its own camera', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const { api, scene } = await open(page);
  const other = await (await api.post(`/api/projects/${scene.projectId}/scenes`, { data: { title: 'Second scene', bounds: { width: 24, depth: 18, height: 12 } } })).json() as Scene;
  const readout = page.getByText(/tris · orbit/).last();
  const angle = async () => /orbit (-?\d+)/.exec((await readout.textContent()) ?? '')?.[1];
  await expect.poll(angle).toBeTruthy();
  await page.waitForTimeout(900);
  const first = await angle();
  const go = async (s: Scene) => { await page.evaluate(id => history.pushState(null, '', `/studio/${id}`), s.id); await expect(page.getByRole('heading', { name: s.title }).or(page.getByText(s.title, { exact: true })).first()).toBeVisible(); await page.waitForTimeout(900); };
  await go(other); await go(scene); await go(other);
  const box = (await page.locator('canvas').last().boundingBox())!;
  const before = await angle();
  await page.mouse.move(box.x + box.width - 40, box.y + 60);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 200, box.y + 64, { steps: 6 });
  await page.mouse.up();
  await expect.poll(angle, { timeout: 5000 }).not.toBe(before);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(scene.id));
  await page.waitForTimeout(900);
  expect(await angle()).toBe(first);
});
