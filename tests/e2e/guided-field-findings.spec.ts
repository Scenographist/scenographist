import { readFile } from 'node:fs/promises';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { closeSizes, objectRow, openObjects, pickObject, sizePanel, toAdvanced } from './simple-studio';
import type { Scene, SceneObjectInput, SceneOp } from '../../shared/scene';

// #543 findings F12, F13, F17, F18 and F19 in Guided and Field. A browser with
// no stored workspace choice opens in Guided. Synthetic scenes only.
test.use({ storageState: { cookies: [], origins: [] } });

const bench = (id: string, name: string, x: number): SceneObjectInput => ({
  id, parentId: null, name, group: 'set', role: 'platform', kind: 'box', params: {},
  position: { x, y: 0.25, z: 0 }, size: { width: 3, depth: 0.6, height: 0.5 }, rotation: { x: 0, y: 0, z: 0 },
  status: 'draft', asset: null, material: null, notes: null, visible: true, locked: false,
});
const read = async (context: BrowserContext, scene: Scene) => await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene;
const post = (context: BrowserContext, scene: Scene, ops: SceneOp[]) =>
  context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops } });
async function create(context: BrowserContext, group: string, objects = [bench('bench-1', 'Bench 1', -4), bench('bench-2', 'Bench 2', 1)]) {
  await fixtureOwner(context, group);
  const project = await (await context.request.post('/api/projects', { data: { title: 'Quay', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Quay, main stage', discipline: 'stage' } })).json() as Scene;
  const added = await post(context, scene, objects.map(object => ({ type: 'add', object })));
  expect(added.status()).toBe(200);
  return await added.json() as Scene;
}
const row = objectRow, panel = sizePanel;
const announcer = (page: Page) => page.getByTestId('guided-announcer');
const saved = (page: Page) => expect(page.getByTestId('guided-save-state')).toContainText(/Saved|saved/);
const warns = (page: Page) => page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
/** The key of a stored model that the page then cannot read. */
async function missing(page: Page, context: BrowserContext) {
  const upload = await context.request.post('/api/assets', { data: await readFile(new URL('../fixtures/gltf/meshopt.glb', import.meta.url)), headers: { 'Content-Type': 'model/gltf-binary' } });
  expect(upload.status()).toBe(201);
  await page.route('**/api/assets/**', (route) => route.request().method() === 'GET' ? route.fulfill({ status: 404, json: { error: 'Not found' } }) : route.continue());
  return (await upload.json()).key as string;
}
/** Visible buttons painted in solid mint: the primary actions on screen. */
const mint = (page: Page) => page.evaluate(() => {
  const probe = document.body.appendChild(document.createElement('i'));
  probe.style.backgroundColor = 'hsl(var(--primary))';
  const colour = getComputedStyle(probe).backgroundColor;
  probe.remove();
  return [...document.querySelectorAll<HTMLElement>('button, a')].filter(e => {
    const r = e.getBoundingClientRect();
    if (!r.width || !r.height || getComputedStyle(e).backgroundColor !== colour) return false;
    const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return !!hit && e.contains(hit);
  }).map(e => e.textContent!.trim());
});

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  const at = `${size.width} × ${size.height}`, phone = size.width < 1024;
  test.describe(at, () => {
    test.use({ viewport: size });

    test('F13: Guided renames from the panel and from a command, with undo, and I reaches every field', async ({ page, context }) => {
      const scene = await create(context, `findings-rename-${size.width}`);
      await page.goto(`/studio/${scene.id}`);
      await saved(page);
      await pickObject(page, 'Bench 2');
      const before = (await panel(page, 'Bench 2').boundingBox())!.height;
      const rename = panel(page, 'Bench 2').getByRole('button', { name: 'Rename Bench 2' });
      const target = (await rename.boundingBox())!;
      expect(Math.min(target.width, target.height)).toBeGreaterThanOrEqual(phone ? 44 : 24);
      await rename.click();
      const name = page.getByLabel('Name', { exact: true });
      await expect(name).toBeFocused();
      expect((await panel(page, 'Bench 2').boundingBox())!.height, 'renaming takes no more of the scene').toBeLessThanOrEqual(before + 8);
      // The scene's own rule: no empty name; Esc keeps the old one.
      await name.fill('');
      await name.press('Enter');
      await expect(page.getByRole('alert').filter({ hasText: 'Not renamed' })).toBeVisible();
      await name.press('Escape');
      await expect(rename).toBeFocused();
      await rename.press('Enter');
      await name.fill('Quay bench');
      await name.press('Enter');
      await expect.poll(async () => (await read(context, scene)).objects.find(o => o.id === 'bench-2')!.name).toBe('Quay bench');
      await expect(announcer(page)).toHaveText('Renamed to Quay bench.');
      await expect(panel(page, 'Quay bench')).toBeVisible();
      await page.getByRole('button', { name: 'Undo scene edit' }).click();
      await expect.poll(async () => (await read(context, scene)).objects.find(o => o.id === 'bench-2')!.name).toBe('Bench 2');

      // The command opens the closed panel on the name, once the palette has gone.
      await closeSizes(page, 'Bench 2');
      await page.keyboard.press('ControlOrMeta+k');
      await page.getByPlaceholder('Find a command').fill('rename the selected');
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(name).toBeFocused();
      await page.waitForTimeout(300);
      await expect(name).toBeFocused();
      await page.keyboard.type('Pier bench');
      await page.keyboard.press('Enter');
      await expect.poll(async () => (await read(context, scene)).objects.find(o => o.id === 'bench-2')!.name).toBe('Pier bench');

      // Somebody else renames it while the field is open and untouched: leaving
      // the field keeps their name.
      await saved(page);
      await panel(page, 'Pier bench').getByRole('button', { name: 'Rename Pier bench' }).click();
      expect((await post(context, await read(context, scene), [{ type: 'rename', id: 'bench-2', name: 'Peer name' }])).status()).toBe(200);
      await expect(name).toHaveValue('Peer name');
      expect(await warns(page)).toBe(false);
      const peer = (await read(context, scene)).revision;
      await page.getByRole('heading', { level: 1 }).click();
      await expect(name).toHaveCount(0);
      await page.waitForTimeout(500);
      expect(await read(context, scene)).toMatchObject({ revision: peer });

      // I ("Studio panel: Inspector") opens every field in Precision on a wide screen, with the focus on its row, and
      // Advanced on a phone. In Advanced it takes focus to the Inspector; Tab reaches Name from there and the
      // single-key shortcuts still work.
      await saved(page);
      await page.locator('body').press('i');
      if (!phone) {
        await expect(page.getByRole('button', { name: /^All fields/ })).toBeFocused();
        await expect(name).toHaveValue('Peer name');
        await expect(page.getByRole('region', { name: 'Guided Studio' })).toBeVisible();
        await toAdvanced(page);
        await page.locator('body').press('i');
      }
      await expect(page.getByRole('region', { name: 'Guided Studio' })).toHaveCount(0);
      const inspector = page.getByRole('complementary').filter({ has: name });
      await expect(inspector).toBeFocused();
      await expect(name).toHaveValue('Peer name');
      if (phone) await page.keyboard.press('v');
      else await inspector.blur();
      await page.keyboard.press('i');
      await expect(inspector).toBeFocused();
      for (let tab = 0; tab < 3 && !(await name.evaluate(e => e === document.activeElement)); tab++) await page.keyboard.press('Tab');
      await expect(name).toBeFocused();
    });

    test('F12, F18: Field marks its tool, has one mint action at most, and keeps the selection for a reload of this scene only', async ({ page, context }, info) => {
      const scene = await create(context, `findings-field-${size.width}`);
      await page.goto(`/studio/${scene.id}?field=1`);
      const nav = page.getByRole('navigation', { name: 'Field actions' }), strip = page.getByTestId('field-selection');
      const select = nav.getByRole('button', { name: /^Select/ }), measure = nav.getByRole('button', { name: /^Measure/ });
      await expect(select).toHaveClass(/text-primary/);
      await expect(measure).not.toHaveClass(/text-primary/);
      expect(await mint(page)).toEqual([]);
      await select.click();
      await page.getByRole('dialog').getByRole('button', { name: 'Bench 2', exact: true }).click();
      await expect(strip).toContainText('Bench 2 · selected');
      await info.attach(`field-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
      for (const [tool, action] of [['Measure', 'Pick in viewport'], ['Note', 'Save draft']]) {
        await nav.getByRole('button', { name: new RegExp(`^${tool}`) }).click();
        await expect.poll(() => mint(page)).toEqual([action]);
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0);
      }
      await expect(measure).toHaveClass(/text-primary/);
      await expect(select).not.toHaveClass(/text-primary/);

      await page.reload();
      await expect(strip).toContainText('Bench 2 · selected');
      // Another scene in the same tab starts with nothing selected, even with the same object id.
      const other = await (await context.request.post(`/api/projects/${scene.projectId}/scenes`, { data: { title: 'Quay, second stage', discipline: 'stage' } })).json() as Scene;
      expect((await post(context, other, [{ type: 'add', object: bench('bench-2', 'Bench 2', 0) }])).status()).toBe(200);
      await page.goto(`/studio/${other.id}?field=1`);
      await expect(page.getByRole('heading', { name: 'Quay, second stage · Field' })).toBeVisible();
      await expect(strip).toContainText('No object selected');
      // An object that is gone is not selected again.
      await page.goto(`/studio/${scene.id}?field=1`);
      await select.click();
      await page.getByRole('dialog').getByRole('button', { name: 'Bench 2', exact: true }).click();
      await expect(strip).toContainText('Bench 2 · selected');
      await page.goto('about:blank');
      expect((await post(context, await read(context, scene), [{ type: 'remove', id: 'bench-2' }])).status()).toBe(200);
      await page.goto(`/studio/${scene.id}?field=1`);
      await expect(strip).toContainText('No object selected');
    });

    test('F17, F18: applied is said only once saved, never for a refused, conflicting or unapplied value', async ({ page, context }) => {
      const scene = await create(context, `findings-applied-${size.width}`);
      await page.goto(`/studio/${scene.id}`);
      await saved(page);
      await pickObject(page, 'Bench 2');
      const depth = panel(page, 'Bench 2').getByLabel('Depth', { exact: true });
      const said: string[] = [];
      await page.exposeFunction('heard', (text: string) => void said.push(text));
      await page.evaluate(() => {
        const node = () => document.querySelector('[data-testid="guided-announcer"]')?.textContent ?? '';
        let last = node();
        new MutationObserver(() => { const now = node(); if (now !== last) { last = now; (window as never as { heard: (text: string) => void }).heard(now); } })
          .observe(document.body, { childList: true, subtree: true, characterData: true });
      });
      const ops = `**/api/scenes/${scene.id}/ops`;

      // A typed value that is not applied: a reload asks first, Esc discards it.
      expect(await warns(page)).toBe(false);
      await depth.fill('0.9');
      expect(await warns(page)).toBe(true);
      await depth.press('Escape');
      await expect.poll(() => warns(page)).toBe(false);
      expect((await read(context, scene)).revision).toBe(scene.revision);
      // On a phone Esc in a size field also closes the sheet, as before.
      await pickObject(page, 'Bench 2');
      await expect(depth).toHaveValue('0.6');

      // Refused by the server: the alert speaks, the announcer never says applied.
      await page.route(ops, (route) => route.fulfill({ status: 422, json: { error: 'Object lies outside the footprint' } }));
      await depth.fill('0.9');
      await depth.press('Enter');
      await expect(page.getByRole('alert').filter({ hasText: 'Edit rolled back' })).toHaveCount(1);
      await expect(depth).toHaveValue('0.6');
      await expect(page.getByTestId('guided-applied')).toHaveCount(0);
      await expect(announcer(page)).toHaveText('');
      await page.unroute(ops);
      expect(said.filter(text => text.includes('applied'))).toEqual([]);

      // The reply is lost while somebody else edits first: a conflict.
      await page.route(ops, async (route) => {
        if (route.request().method() !== 'POST') return route.continue();
        await post(context, await read(context, scene), [{ type: 'set notes', id: 'bench-1', notes: 'Peer note' }]);
        await route.abort('failed');
      }, { times: 1 });
      await page.getByRole('button', { name: 'Dismiss' }).click();
      await depth.fill('0.8');
      await depth.press('Enter');
      await expect(page.getByTestId('edit-conflict')).toHaveCount(1);
      await expect(page.getByTestId('guided-applied')).toHaveCount(0);
      await expect(announcer(page)).toHaveText('');
      expect(said.filter(text => text.includes('applied'))).toEqual([]);
      await page.getByTestId('edit-conflict').getByRole('button', { name: 'Save my change' }).click();
      await expect(announcer(page)).toHaveText('Depth 0.80 m applied.');
      await expect(page.getByTestId('guided-applied')).toContainText('Depth 0.80 m applied');
      expect((await read(context, scene)).objects.find(o => o.id === 'bench-2')!.size.depth).toBe(0.8);
      said.length = 0;

      // Held until the retry goes through: applied is said then, once.
      let release = () => {};
      const held = new Promise<void>(resolve => { release = resolve; });
      await page.route(ops, async (route) => { await held; await route.continue(); }, { times: 1 });
      await depth.fill('0.7');
      await depth.press('Enter');
      await expect(depth).toHaveValue('0.7');
      await page.waitForTimeout(300);
      await expect(announcer(page)).toHaveText('');
      release();
      await expect(announcer(page)).toHaveText('Depth 0.70 m applied.');
      await expect(page.getByTestId('guided-applied')).toContainText('Depth 0.70 m applied · was 0.80 m');
      expect(said.filter(text => text.includes('applied'))).toEqual(['Depth 0.70 m applied.']);
    });

    test('F19: a missing model has one notice that selects the object, its row says so, and the size panel is opaque', async ({ page, context }, info) => {
      const scene = await create(context, `findings-missing-${size.width}`);
      const upload = await context.request.post('/api/assets', { data: await readFile(new URL('../fixtures/gltf/meshopt.glb', import.meta.url)), headers: { 'Content-Type': 'model/gltf-binary' } });
      expect(upload.status()).toBe(201);
      const asset = (await upload.json()).key as string;
      expect((await post(context, scene, [{ type: 'set asset', id: 'bench-2', asset }])).status()).toBe(200);
      await page.route('**/api/assets/**', (route) => route.fulfill({ status: 404, json: { error: 'Not found' } }));
      await page.goto(`/studio/${scene.id}`);
      const notice = page.getByTestId('model-failures');
      await expect(notice).toHaveCount(1);
      await expect(notice.locator('p')).toHaveText('Bench 2: model file is missing. Box retained.');
      await openObjects(page);
      await expect(row(page, 'Bench 2')).toContainText('model not loaded');
      await expect(row(page, 'Bench 1')).not.toContainText('model not loaded');
      await expect(row(page, 'Bench 2')).toHaveAccessibleDescription(/model not loaded/);
      // The marker leaves the whole name in sight.
      for (const name of ['Bench 1', 'Bench 2'])
        expect(await row(page, name).getByText(name, { exact: true }).evaluate(e => e.scrollWidth - e.clientWidth), `${name} is cut`).toBeLessThanOrEqual(0);
      const choose = notice.getByRole('button', { name: 'Select Bench 2' });
      if (phone) expect((await choose.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await choose.click();
      await expect(panel(page, 'Bench 2')).toBeVisible();
      await expect(page.getByTestId('guided-selection-bar')).toContainText('Selected Bench 2');
      if (phone) {
        await expect(page.getByTestId('guided-selection-bar').getByText('Bench 2', { exact: true })).toHaveCount(1);
        expect(await panel(page, 'Bench 2').evaluate(e => getComputedStyle(e).backgroundColor)).toMatch(/^rgb\(/);
        // The scene above the sheet is still drawn: not a blank band.
        const band = await page.screenshot({ clip: { x: 0, y: 262, width: size.width, height: 40 } });
        expect(await page.evaluate(async (data) => {
          const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
          const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
          context.drawImage(image, 0, 0);
          const p = context.getImageData(0, 0, image.width, image.height).data;
          return new Set(Array.from({ length: p.length / 4 }, (_, i) => `${p[i * 4]},${p[i * 4 + 1]},${p[i * 4 + 2]}`)).size;
        }, band.toString('base64')), 'colours in the scene above the sheet').toBeGreaterThan(5);
      }
      // The rebuilt view keeps one line, and the control keeps focus.
      await page.waitForTimeout(500);
      await expect(notice.locator('p')).toHaveCount(1);
      await expect(choose).toBeFocused();
      await info.attach(`missing-guided-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
      const { default: AxeBuilder } = await import('@axe-core/playwright');
      const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
      expect(axe.violations.map(v => ({ id: v.id, nodes: v.nodes.map(n => n.target) }))).toEqual([]);

      // Advanced Blockout has two views of the scene and still one notice.
      await toAdvanced(page);
      await expect(page.getByRole('region', { name: 'Guided Studio' })).toHaveCount(0);
      await page.waitForTimeout(500);
      await expect(notice).toHaveCount(1);
      await expect(notice.locator('p')).toHaveCount(1);
      await info.attach(`missing-advanced-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
      if (phone) await page.getByRole('button', { name: 'Outliner', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Bench 2', exact: true })).toHaveAccessibleDescription('model not loaded');
      await expect(page.getByRole('tree').getByText('model not loaded', { exact: true })).toBeVisible();

      // Field shows it once too, clear of its view switch.
      await page.goto(`/studio/${scene.id}?field=1`);
      await expect(notice).toHaveCount(1);
      await notice.getByRole('button', { name: 'Select Bench 2' }).click();
      await expect(page.getByTestId('field-selection')).toContainText('Bench 2 · selected');
      await page.getByRole('navigation', { name: 'Field actions' }).getByRole('button', { name: /^Select/ }).click();
      await expect(page.getByRole('dialog').getByRole('button', { name: 'Bench 2', exact: true })).toHaveAccessibleDescription('model not loaded');
    });

    test('F19: with two missing models the notice leaves the scene in sight', async ({ page, context }, info) => {
      const scene = await create(context, `findings-two-missing-${size.width}`);
      const key = await missing(page, context);
      expect((await post(context, scene, ['bench-1', 'bench-2'].map(id => ({ type: 'set asset', id, asset: key })))).status()).toBe(200);
      await page.goto(`/studio/${scene.id}`);
      const notice = page.getByTestId('model-failures');
      await expect(notice.locator('p')).toHaveCount(2);
      await openObjects(page);
      for (const name of ['Bench 1', 'Bench 2']) {
        await expect(notice.getByRole('button', { name: `Select ${name}` })).toBeInViewport({ ratio: 1 });
        expect(await row(page, name).getByText(name, { exact: true }).evaluate(e => e.scrollWidth - e.clientWidth), `${name} is cut`).toBeLessThanOrEqual(0);
      }
      await notice.getByRole('button', { name: 'Select Bench 2' }).click();
      const sheet = (await panel(page, 'Bench 2').boundingBox())!, box = (await notice.boundingBox())!;
      await info.attach(`two-missing-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
      if (phone) {
        expect(box.height).toBeLessThanOrEqual(128);
        expect(sheet.y - (box.y + box.height), 'scene between the notice and the sheet').toBeGreaterThanOrEqual(24);
        for (const button of await notice.getByRole('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
    });

    test('F19: comparing takes shows the missing models of each take, whatever the scene behind is missing', async ({ page, context }, info) => {
      let scene = await create(context, `findings-compare-${size.width}`);
      const key = await missing(page, context);
      const step = async (ops: SceneOp[], take?: string) => {
        const done = await post(context, await read(context, scene), ops);
        expect(done.status()).toBe(200);
        scene = await done.json() as Scene;
        if (take) expect((await context.request.post(`/api/scenes/${scene.id}/takes`, { data: { name: take } })).status()).toBe(201);
      };
      await step([{ type: 'set asset', id: 'bench-1', asset: key }], 'A');
      await step([{ type: 'remove', id: 'bench-1' }, { type: 'set asset', id: 'bench-2', asset: key }], 'B');
      await page.goto(`/studio/${scene.id}`);
      await expect(page.getByTestId('model-failures')).toHaveText(/^Bench 2: model file is missing/);
      await page.locator('body').press('t');
      await page.getByRole('button', { name: 'Contact sheet' }).click();
      const tiles = page.locator('[aria-label="Contact sheet"] button');
      await tiles.filter({ hasText: '· A' }).click();
      await tiles.filter({ hasText: '· B' }).click();
      await page.getByRole('button', { name: 'Compare selected' }).click();
      const compare = page.getByRole('region', { name: 'Compare takes' }), notices = compare.getByRole('alert');
      await expect(notices).toHaveText(['Bench 1: model file is missing. Box retained.', 'Bench 2: model file is missing. Box retained.']);
      await info.attach(`compare-${size.width}`, { body: await compare.screenshot(), contentType: 'image/png' });
      // Each on its own side of the wipe.
      const [left, right] = [(await notices.nth(0).boundingBox())!, (await notices.nth(1).boundingBox())!];
      expect(left.x + left.width).toBeLessThanOrEqual(right.x);
    });
  });
}
