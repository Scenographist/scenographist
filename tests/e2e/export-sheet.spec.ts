import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { strFromU8, unzipSync } from 'fflate';
import { fixtureOwner } from './fixture-auth';
import { cubeGlb } from './fixture-glb';
import type { Scene, SceneObjectInput } from '../../shared/scene';

// #140 Export sheet: destination first, detail under Check files, exclusions
// named before confirmation, and produced / validated / opened kept apart.
// Synthetic stage scene: one authored object, one blockout, one generated mesh.
async function create(context: BrowserContext, group: string) {
  await fixtureOwner(context, group);
  const project = await (await context.request.post('/api/projects', { data: { title: 'Synthetic export sheet', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Synthetic export sheet' } })).json() as Scene;
  const objects: SceneObjectInput[] = ['Truss T1', 'Pyro cue 4', 'Scrim 01'].map((id, i) => ({
    id: `obj-${i}`, parentId: null, name: id, group: 'set', role: 'platform', kind: 'box', params: {},
    position: { x: (i - 1) * 3, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 1 },
    rotation: { x: 0, y: 0, z: 0 }, status: i === 1 ? 'blockout' : 'draft', asset: null,
    material: null, notes: null, visible: true, locked: false,
  }));
  const added = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: objects.map(object => ({ type: 'add', object })) } });
  expect(added.status()).toBe(200);
  const asset = await context.request.post('/api/assets', { data: cubeGlb(), headers: { 'Content-Type': 'model/gltf-binary' } });
  expect(asset.status()).toBe(201);
  const assigned = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: (await added.json()).revision, ops: [{ type: 'set asset', id: 'obj-2', asset: (await asset.json()).key }] } });
  expect(assigned.status()).toBe(200);
  return await assigned.json() as Scene;
}

async function openSheet(page: Page) {
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export', exact: true });
  await expect(dialog).toBeVisible();
  // The dialog opens with a 200 ms zoom. A bounding box taken during that
  // zoom is scaled below the settled 44 px phone target.
  await dialog.evaluate(async (root) => {
    await Promise.all(root.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => undefined)));
  });
  return dialog;
}

test.describe('Engine collision disclosure', () => {
  test.use({ hasTouch: true });

  test('warns before exporting and downloading the visual-only Godot package', async ({ page, context }, info) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const scene = await create(context, 'godot-collision-disclosure');
    await page.goto(`/studio/${scene.id}`);
    const dialog = await openSheet(page);
    const stage = dialog.getByRole('radio', { name: 'Stage, recommended', exact: true });
    await stage.press('ArrowRight');
    await expect(dialog.getByRole('radio', { name: 'Engine', exact: true })).toBeFocused();

    const notice = dialog.getByTestId('export-collision-plan');
    const options = dialog.getByTestId('export-options-disclosure').locator(':scope > summary');
    const checkFiles = dialog.getByTestId('export-check-files').locator(':scope > summary');
    const collisions = dialog.getByRole('checkbox', { name: 'Collision meshes' });
    await expect(notice).toContainText('Collision meshes planned');
    await expect(collisions).toBeHidden();
    await checkFiles.press('Enter');
    await expect(dialog.getByText(/Keep Nodes › Use Name Suffixes enabled/)).toBeVisible();
    await checkFiles.press('Enter');
    await options.press('Enter');
    await collisions.press('Space');
    await expect(collisions).not.toBeChecked();
    await options.press('Enter');
    await expect(notice).toContainText('No collision meshes');
    await notice.scrollIntoViewIfNeeded();
    const mask = [page.getByText(/@example\.test/i)];
    await page.screenshot({ path: info.outputPath('godot-visual-desktop.png'), mask, maskColor: '#10141a' });

    await page.setViewportSize({ width: 390, height: 844 });
    await options.tap();
    await collisions.tap();
    await expect(notice).toContainText('Collision meshes planned');
    await collisions.tap();
    await expect(notice).toContainText('No collision meshes');
    await options.tap();
    await notice.scrollIntoViewIfNeeded();
    expect(await dialog.evaluate(root => root.scrollWidth <= root.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('godot-visual-phone.png'), mask, maskColor: '#10141a' });

    const created = page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith(`/api/scenes/${scene.id}/exports`));
    await dialog.getByRole('button', { name: 'Export', exact: true }).tap();
    expect((await created).postDataJSON()).toEqual({ kind: 'engine', options: { target: 'godot4', collision: false } });
    await expect(dialog.getByTestId('export-collision-delivery')).toContainText('No collision meshes', { timeout: 35_000 });
    await expect(dialog.getByTestId('delivery-opened')).toContainText('Not opened in a named receiver');
    const download = page.waitForEvent('download', { timeout: 35_000 });
    await dialog.getByRole('button', { name: 'Download ZIP' }).tap();
    const path = info.outputPath('godot-visual.zip');
    await (await download).saveAs(path);
    const files = unzipSync(await readFile(path));
    expect(files['engine/scene.glb']).toBeDefined();
    expect(files['engine/collision.glb']).toBeUndefined();
    const manifest = JSON.parse(strFromU8(files['engine/manifest.json']));
    expect(manifest).toMatchObject({ engine: 'godot4', collision: null, profile: { collision: 'absent' } });
    expect(manifest.note).toContain('no collision resource');
  });
});

for (const viewport of [{ name: 'desktop', width: 1440, height: 900 }, { name: 'phone', width: 390, height: 844 }]) {
  test(`destination first, one blocking reason, exclusion named before Export, and three delivery states at ${viewport.name} (#140)`, async ({ page, context }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const scene = await create(context, `export-sheet-${viewport.name}`);
    const bodies: unknown[] = [];
    page.on('request', r => { if (r.method() === 'POST' && r.url().endsWith(`/api/scenes/${scene.id}/exports`)) bodies.push(r.postDataJSON()); });
    await page.goto(`/studio/${scene.id}`);
    const dialog = await openSheet(page);

    // Default view: Stage recommended and selected from the stage scene; four one-word destinations.
    const stage = dialog.getByRole('radio', { name: 'Stage, recommended', exact: true });
    await expect(stage).toHaveAttribute('aria-checked', 'true');
    for (const name of ['Engine', 'Previs', 'BIM']) await expect(dialog.getByRole('radio', { name, exact: true })).toHaveAttribute('aria-checked', 'false');
    await expect(dialog.getByTestId('export-context')).toHaveText('From context: stage scene');
    await expect(dialog.getByTestId('export-recipient')).toContainText('Not named');
    await expect(dialog.getByTestId('export-take')).toHaveText(`Live scene · revision ${scene.revision} · frozen when you export`);
    await expect(dialog.getByTestId('export-count')).toContainText(/\d+ files · \d+ exact · \d+ visual only · 3 objects/);
    await expect(dialog.getByTestId('export-blocking')).toContainText('None');
    // Extents, box volume and exchange units are read before Export (s08 measurements).
    await expect(dialog.getByTestId('export-box')).toBeVisible();
    await expect(dialog.getByTestId('export-box')).toContainText(/ × .* × .* · box volume .* · exchange files keep their declared units/);
    // Units, per-file readiness and pack descriptions left the default view.
    await expect(dialog.getByTestId('export-units')).toBeHidden();
    await expect(dialog.getByTestId('export-file-tree')).toBeHidden();
    await expect(dialog.getByText(/Layout as DXF and cut lists/)).toBeHidden();
    await expect(dialog.getByRole('combobox', { name: 'Blockout objects', exact: true })).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (viewport.name === 'phone') {
      for (const name of ['Stage, recommended', 'Engine', 'Previs', 'BIM'])
        expect((await dialog.getByRole('radio', { name, exact: true }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
      expect((await dialog.getByRole('button', { name: 'Export', exact: true }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await testInfo.attach(`export-sheet-default-${viewport.name}`, { body: await page.screenshot(), contentType: 'image/png' });

    // Keyboard: arrows move the destination and re-plan; focus follows.
    await stage.focus();
    await page.keyboard.press('ArrowRight');
    await expect(dialog.getByRole('radio', { name: 'Engine', exact: true })).toBeFocused();
    await expect(dialog.getByRole('radio', { name: 'Engine', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(dialog.getByTestId('export-context')).toHaveText('From context: stage scene · Stage is recommended');
    await page.keyboard.press('ArrowLeft');
    await expect(stage).toBeFocused();
    await expect(stage).toHaveAttribute('aria-checked', 'true');

    // Check files reveals units, readiness and the visual-only substitution.
    await dialog.getByText('Check files', { exact: true }).click();
    await expect(dialog.getByTestId('export-units')).toBeVisible();
    await expect(dialog.getByTestId('export-file-tree')).toBeVisible();
    await expect(dialog.getByTestId('export-file-tree')).toContainText('stage/layout.dxfmetres, Z up');
    // #842: every target says what this package does with it.
    const targets = dialog.getByRole('list', { name: 'Targets', exact: true });
    await expect(targets).toContainText('IncludedLayout (DXF, 3D faces) · stage/layout.dxf');
    await expect(targets).toContainText('Not neededMVR with GDTF fixtures — This scene has no lighting fixtures.');
    await expect(dialog.getByTestId('export-contents')).toContainText('Complete Stage pack');
    await expect(dialog.getByTestId('export-file-tree').getByText('visual only', { exact: true }).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await testInfo.attach(`export-sheet-check-files-${viewport.name}`, { body: await page.screenshot(), contentType: 'image/png' });

    if (viewport.name === 'phone') {
      // Options › Copy as curl: the Copy button is a 44 px target on a phone.
      await dialog.getByText('Options', { exact: true }).click();
      await dialog.getByText('Copy as curl', { exact: true }).click();
      expect((await dialog.getByRole('button', { name: 'Copy', exact: true }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await dialog.getByText('Copy as curl', { exact: true }).click();
      await dialog.getByText('Options', { exact: true }).click();
    }

    // An exclusion names the objects and the consequence and holds Export until confirmed.
    await dialog.getByText('Options', { exact: true }).click();
    await dialog.getByRole('combobox', { name: 'Blockout objects', exact: true }).selectOption('omit');
    const exclusion = dialog.getByTestId('export-exclusion');
    await expect(exclusion).toContainText('Excluded by the package options: Pyro cue 4.');
    await expect(exclusion).toContainText('Consequence: every file of the Stage pack ships without this object');
    await expect(dialog.getByTestId('export-blocking')).toContainText('1 excluded object needs confirming');
    const exportButton = dialog.getByRole('button', { name: 'Export', exact: true });
    await expect(dialog.getByTestId('export-contents')).toContainText('Not a complete Stage pack');
    await expect(exportButton).toBeDisabled();
    await expect(dialog.getByTestId('export-held')).toHaveText('Export is held at 1 blocking.');
    await testInfo.attach(`export-sheet-exclusion-${viewport.name}`, { body: await page.screenshot(), contentType: 'image/png' });
    await dialog.getByRole('button', { name: 'Keep excluded', exact: true }).click();
    await expect(dialog.getByTestId('export-exclusion-confirmed')).toHaveText('✓ Kept excluded.');
    await expect(exportButton).toBeEnabled();

    // Produced, independently validated and opened are three separate states.
    await exportButton.click();
    await expect(dialog.getByTestId('delivery-produced')).toHaveAttribute('data-state', 'produced', { timeout: 30_000 });
    await expect(dialog.getByTestId('delivery-produced')).toContainText('✓ Produced');
    await expect(dialog.getByTestId('delivery-validated')).toContainText('○ Not independently validated');
    await expect(dialog.getByTestId('delivery-opened')).toContainText('○ Not opened in a named receiver');
    await expect(dialog.getByTestId('delivery-box')).toContainText('a measurable box, not verified fabrication geometry');
    expect(bodies).toEqual([{ kind: 'stage', options: { blockout: 'omit' } }]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await testInfo.attach(`export-sheet-delivery-${viewport.name}`, { body: await page.screenshot(), contentType: 'image/png' });

    // The re-export path: Back keeps the destination and exclusion choice and offers the valid package.
    await dialog.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(stage).toHaveAttribute('aria-checked', 'true');
    await expect(dialog.getByTestId('export-exclusion-confirmed')).toBeVisible();
    await expect(dialog.getByRole('button', { name: /^Show package / })).toBeVisible();
    // Esc closes and returns focus to the Export control.
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('button', { name: 'Export', exact: true })).toBeFocused();
  });
}

test('an interrupted package is not offered as a complete download, keeps the last valid package and focuses Retry (#140)', async ({ page, context }) => {
  const scene = await create(context, 'export-sheet-interrupted');
  await page.goto(`/studio/${scene.id}`);
  const dialog = await openSheet(page);
  const exportButton = dialog.getByRole('button', { name: 'Export', exact: true });
  await expect(exportButton).toBeEnabled();
  const createdA = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(`/api/scenes/${scene.id}/exports`));
  await exportButton.click();
  const a = (await (await createdA).json()).id as string;
  await expect(dialog.getByRole('button', { name: 'Download ZIP', exact: true })).toBeEnabled({ timeout: 30_000 });
  await dialog.getByRole('button', { name: 'Back', exact: true }).click();

  // Package B's status reads as interrupted: one file written, one failed.
  let interrupt = true;
  await page.route('**/api/exports/*', async (route) => {
    const url = route.request().url();
    if (!interrupt || url.endsWith(`/api/exports/${a}`) || route.request().method() !== 'GET') return route.continue();
    const real = await (await route.fetch()).json();
    const files = real.files.map((f: { status: string; url: string | null }, i: number) => i === 0 ? { ...f, status: 'succeeded' } : { ...f, status: 'failed', error: 'Upload stopped', url: null });
    await route.fulfill({ json: { ...real, status: 'failed', error: 'Upload stopped at 1 of ' + files.length, files } });
  });
  const createdB = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(`/api/scenes/${scene.id}/exports`));
  await exportButton.click();
  const b = (await (await createdB).json()).id as string;
  expect(b).not.toBe(a);
  await expect(dialog.getByTestId('delivery-produced')).toHaveAttribute('data-state', 'failed');
  await expect(dialog.getByTestId('delivery-produced')).toContainText('partial, not offered as a complete download');
  await expect(dialog.getByRole('button', { name: 'Download ZIP', exact: true })).toHaveCount(0);
  await expect(dialog.getByTestId('export-last-valid')).toContainText(`Package ${a} (Stage pack) stays the last valid package`);
  await expect(dialog.getByRole('button', { name: 'Retry export', exact: true })).toBeFocused();
  // On a phone the way back to the last valid package is a 44 px target.
  await page.setViewportSize({ width: 390, height: 844 });
  expect((await dialog.getByTestId('export-last-valid').getByRole('button', { name: `Show package ${a}`, exact: true }).boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.setViewportSize({ width: 1440, height: 900 });
  await dialog.getByTestId('export-last-valid').getByRole('button', { name: `Show package ${a}`, exact: true }).click();
  await expect(dialog.getByTestId('export-status')).toContainText(`Package ${a}`);
  await expect(dialog.getByRole('button', { name: 'Download ZIP', exact: true })).toBeEnabled();
  interrupt = false;
});

test('on a phone, a failed plan offers Retry planning as a 44 px target (#140)', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const scene = await create(context, 'export-sheet-plan-failed');
  let fail = true;
  await page.route('**/exports/plan', route => fail ? route.fulfill({ status: 400, json: { error: 'Synthetic planning failure' } }) : route.continue());
  await page.goto(`/studio/${scene.id}`);
  const dialog = await openSheet(page);
  await expect(dialog.getByTestId('export-blocking')).toContainText('Could not plan this package');
  await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
  const retry = dialog.getByRole('button', { name: 'Retry planning', exact: true });
  // Polled: the dialog's open animation scales it just under full size for a moment.
  await expect.poll(async () => (await retry.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  fail = false;
  await retry.click();
  await expect(dialog.getByTestId('export-blocking')).toContainText('None');
});

for (const width of [1440, 390]) {
  test(`included and omitted targets read the same after an option change, Back and a reload at ${width} (#842)`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    const scene = await create(context, `export-targets-${width}`);
    // A hidden light: the rig is left out for a reason that is saved with the scene.
    const light = {
      id: 'lx-1', parentId: null, name: 'Profile 1', group: 'lights', role: 'fixture', kind: 'fixture',
      params: { type: 'profile', mode: '1ch', channel: 1, universe: 1, address: 1, colour: '#ffffff', purpose: '', positionId: null, offset: 0, focus: { x: 0, y: 0, z: 0 }, beamAngle: 26 },
      position: { x: 0, y: 3, z: 0 }, size: { width: 0.3, height: 0.4, depth: 0.3 }, rotation: { x: 0, y: 0, z: 0 },
      status: 'draft', asset: null, material: null, notes: null, visible: false, locked: false,
    };
    const added = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'add', object: light }] } });
    expect(added.status(), await added.text()).toBe(200);

    const open = async () => {
      const dialog = await openSheet(page);
      await dialog.getByText('Check files', { exact: true }).click();
      return { dialog, targets: dialog.getByRole('list', { name: 'Targets', exact: true }), contents: dialog.getByTestId('export-contents') };
    };
    await page.goto(`/studio/${scene.id}`);
    const { dialog, targets, contents } = await open();
    await expect(targets).toContainText('IncludedLayout (DXF, 3D faces) · stage/layout.dxf');
    await expect(targets).toContainText('OmittedMVR with GDTF fixtures — 1 lighting fixture is not written: 1 hidden in the scene.');
    await expect(contents).toContainText('Not a complete Stage pack');
    const first = await targets.innerText();

    // Leaving the blockout out changes the status of nothing else, and undoing it restores the list.
    await dialog.getByText('Options', { exact: true }).click();
    const blockout = dialog.getByRole('combobox', { name: 'Blockout objects', exact: true }), kept = await blockout.inputValue();
    await blockout.selectOption('omit');
    await expect(dialog.getByTestId('export-exclusion')).toBeVisible();
    await expect(targets).toContainText('OmittedMVR with GDTF fixtures');
    await blockout.selectOption(kept);
    await expect(dialog.getByTestId('export-exclusion')).toBeHidden();
    await expect.poll(() => targets.innerText()).toBe(first);

    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    await expect(dialog.getByTestId('delivery-produced')).toHaveAttribute('data-state', 'produced', { timeout: 30_000 });
    await dialog.getByRole('button', { name: 'Back', exact: true }).click();
    if (!(await targets.isVisible())) await dialog.getByText('Check files', { exact: true }).click();
    await expect.poll(() => targets.innerText()).toBe(first);

    await page.reload();
    const again = await open();
    await expect.poll(() => again.targets.innerText()).toBe(first);
    await expect(again.contents).toContainText('Not a complete Stage pack');
  });
}
