import { expect, test, type BrowserContext } from '@playwright/test';
import { unzipSync } from 'fflate';
import { fixtureOwner } from './fixture-auth';
import { cubeGlb } from './fixture-glb';
import type { Scene, SceneObjectInput } from '../../shared/scene';

async function create(context: BrowserContext, group: string) {
  await fixtureOwner(context, group);
  const project = await (await context.request.post('/api/projects', { data: { title: 'Synthetic handoff', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Synthetic handoff' } })).json() as Scene;
  const objects: SceneObjectInput[] = ['Authored', 'Blockout', 'Visual'].map((id, i) => ({
    id, parentId: null, name: id, group: 'set', role: 'platform', kind: 'box', params: {},
    position: { x: (i - 1) * 3, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 1 },
    rotation: { x: 0, y: 0, z: 0 }, status: i === 1 ? 'blockout' : 'draft', asset: null,
    material: null, notes: null, visible: true, locked: false,
  }));
  const added = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: objects.map(object => ({ type: 'add', object })) } });
  expect(added.status()).toBe(200);
  const asset = await context.request.post('/api/assets', { data: cubeGlb(), headers: { 'Content-Type': 'model/gltf-binary' } });
  expect(asset.status()).toBe(201);
  const assigned = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: (await added.json()).revision, ops: [{ type: 'set asset', id: 'Visual', asset: (await asset.json()).key }] } });
  expect(assigned.status()).toBe(200);
  return await assigned.json() as Scene;
}

test('downloads one native ZIP matching every manifest file through the local queue and R2', async ({ page, context, browser }) => {
  const scene = await create(context, 'handoff-zip');
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export', exact: true });
  await dialog.getByTestId('pack-engine').click();
  // Secondary controls sit under Options; an exclusion is named and confirmed before Export (#140).
  await dialog.getByText('Options', { exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Blockout objects', exact: true }).selectOption('omit');
  await expect(dialog.getByTestId('export-exclusion')).toContainText('Excluded by the package options: Blockout.');
  await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Keep excluded', exact: true }).click();
  await dialog.getByText('Check files', { exact: true }).click();
  await expect(dialog.getByTestId('export-file-tree')).toBeVisible();
  const created = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(`/api/scenes/${scene.id}/exports`));
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  const packageId = (await (await created).json()).id;
  await expect(dialog.getByRole('button', { name: 'Download ZIP', exact: true })).toBeEnabled({ timeout: 30_000 });
  const requests: string[] = [];
  // Chromium's download manager does not expose its GET through Page/CDP
  // network events. Count the HEAD and completed native download separately;
  // the client unit test asserts exactly one anchor click and no discarded GET.
  page.on('request', r => { if (r.url().endsWith(`/api/exports/${packageId}/archive`)) requests.push(r.method()); });
  let downloads = 0; page.on('download', () => { downloads++; });
  const downloadEvent = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download ZIP', exact: true }).focus();
  await page.keyboard.press('Enter');
  const download = await downloadEvent;
  const stream = await download.createReadStream();
  const parts: Buffer[] = []; for await (const part of stream) parts.push(part);
  expect(await download.failure()).toBeNull();
  expect(requests).toEqual(['HEAD']);
  expect(downloads).toBe(1);
  await expect(dialog.getByTestId('export-zip-started')).toContainText(`Started the ZIP download of package ${packageId}`);
  expect(download.url()).toBe(`${new URL(page.url()).origin}/api/exports/${packageId}/archive`);
  const zipped = unzipSync(Buffer.concat(parts));
  const status = await (await context.request.get(`/api/exports/${packageId}`)).json();
  expect(status.status).toBe('succeeded');
  expect(Object.keys(zipped).sort()).toEqual(status.files.map((f: { path: string }) => f.path).sort());
  for (const file of status.files) {
    const response = await context.request.get(file.url);
    expect(response.status()).toBe(200);
    expect(Buffer.from(zipped[file.path])).toEqual(await response.body());
  }
  const manifest = JSON.parse(new TextDecoder().decode(zipped['engine/manifest.json']));
  expect(manifest.objects.map((o: { id: string }) => o.id).sort()).toEqual(['Authored', 'Visual']);
  expect(manifest.objects.find((o: { id: string }) => o.id === 'Visual').fidelity).toBe('visual_only');
  const stranger = await browser.newContext({ baseURL: new URL(page.url()).origin });
  await fixtureOwner(stranger, 'handoff-stranger');
  expect((await stranger.request.get(`/api/exports/${packageId}/archive`)).status()).toBe(404);
  expect((await stranger.request.post(`/api/exports/${packageId}/cancel`, { data: {} })).status()).toBe(404);
  await stranger.close();
  expect((await context.request.post(`/api/exports/${packageId}/cancel`, { data: {} })).status()).toBe(409);
});

test('replans all pack options and mirrors the selected values in curl', async ({ page, context }) => {
  const scene = await create(context, 'handoff-options');
  const plans: unknown[] = [];
  page.on('request', r => { if (r.url().endsWith('/exports/plan')) plans.push(r.postDataJSON()); });
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  let dialog = page.getByRole('dialog', { name: 'Export', exact: true });
  await dialog.getByTestId('pack-engine').click();
  await dialog.getByText('Options', { exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Blockout objects', exact: true }).selectOption('omit');
  await dialog.getByRole('combobox', { name: 'Visual-only objects', exact: true }).selectOption('omit');
  await dialog.getByRole('combobox', { name: 'Texture limit', exact: true }).selectOption('2048');
  await dialog.getByRole('combobox', { name: 'LODs', exact: true }).selectOption('lod0');
  await dialog.getByRole('checkbox', { name: 'Collision meshes', exact: true }).uncheck();
  const engine = { kind: 'engine', options: { target: 'godot4', blockout: 'omit', visualOnly: 'omit', textureSize: 2048, lods: 'lod0', collision: false } };
  await expect.poll(() => plans.at(-1)).toEqual(engine);
  await dialog.getByText('Copy as curl', { exact: true }).click();
  expect(await dialog.getByLabel('Export curl command').inputValue()).toContain(`-d '${JSON.stringify(engine)}'`);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  dialog = page.getByRole('dialog', { name: 'Export', exact: true });
  await dialog.getByTestId('pack-stage').click();
  await dialog.getByText('Options', { exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Blockout objects', exact: true }).selectOption('omit');
  await dialog.getByRole('combobox', { name: 'Visual-only objects', exact: true }).selectOption('omit');
  await dialog.getByRole('combobox', { name: 'Plan scale', exact: true }).selectOption('25');
  await dialog.getByRole('combobox', { name: 'Paper', exact: true }).selectOption('A3');
  const stage = { kind: 'stage', options: { blockout: 'omit', visualOnly: 'omit', planScale: 25, paper: 'A3' } };
  await expect.poll(() => plans.at(-1)).toEqual(stage);
  await dialog.getByText('Copy as curl', { exact: true }).click();
  expect(await dialog.getByLabel('Export curl command').inputValue()).toContain(`-d '${JSON.stringify(stage)}'`);
});

test('a ZIP of package A downloaded after the live scene moved on and B was written is still A, after a failed check and a retry (#140)', async ({ page, context }) => {
  const scene = await create(context, 'handoff-reopen');
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export', exact: true });
  await dialog.getByTestId('pack-engine').click();
  await dialog.getByText('Check files', { exact: true }).click();
  await expect(dialog.getByTestId('export-file-tree')).toBeVisible();
  const created = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(`/api/scenes/${scene.id}/exports`));
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  const a = (await (await created).json()).id as string;
  await expect(dialog.getByRole('button', { name: 'Download ZIP', exact: true })).toBeEnabled({ timeout: 30_000 });
  await expect(dialog.getByTestId('readiness-source')).toHaveText(`Synthetic handoff, scene revision ${scene.revision}`);

  // Meanwhile (another tab, an agent) the live scene changes and package B is written from it.
  const edited = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'resize', id: 'Authored', size: { width: 3, height: 1, depth: 1 } }] } });
  expect(edited.status()).toBe(200);
  const revisionB = (await edited.json()).revision as number;
  const b = (await (await context.request.post(`/api/scenes/${scene.id}/exports`, { data: { kind: 'engine', options: { target: 'ue5' } } })).json()).id as string;
  await expect.poll(async () => (await (await context.request.get(`/api/exports/${b}`)).json()).status, { timeout: 30_000 }).toBe('succeeded');

  // Back in A's dialog, Download ZIP from the keyboard while the readiness check fails once.
  let downloads = 0; page.on('download', () => { downloads++; });
  let failedChecks = 0;
  await page.route(`**/api/exports/${a}/readiness`, async (route) => {
    if (failedChecks++ === 0) await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic brief outage' }) });
    else await route.continue();
  });
  await dialog.getByRole('button', { name: 'Download ZIP', exact: true }).focus();
  await page.keyboard.press('Enter');
  const refused = dialog.getByTestId('export-zip-error');
  await expect(refused).toContainText(`Could not confirm that every file of package ${a} is still stored (503:`);
  await expect(refused).toContainText('Nothing was downloaded; Retry ZIP checks again.');
  await expect(dialog.getByTestId('export-zip-started')).toHaveCount(0);
  // A stays identified, from the last report.
  await expect(dialog.getByTestId('readiness-source')).toHaveText(`Synthetic handoff, scene revision ${scene.revision}`);
  await expect(dialog.getByTestId('readiness-stale')).toContainText('Showing the last report');
  expect(downloads).toBe(0);
  // Retry ZIP, with a click: the same package, now checked.
  const downloadEvent = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Retry ZIP', exact: true }).click();
  const download = await downloadEvent;
  await expect(dialog.getByTestId('export-zip-started')).toContainText(`Started the ZIP download of package ${a} (Synthetic handoff, scene revision ${scene.revision})`);
  await expect(refused).toHaveCount(0);
  expect(failedChecks).toBe(2);
  const parts: Buffer[] = []; for await (const part of await download.createReadStream()) parts.push(part);
  expect(await download.failure()).toBeNull();
  expect(download.url()).toBe(`${new URL(page.url()).origin}/api/exports/${a}/archive`);
  expect(downloads).toBe(1);
  const zipped = unzipSync(Buffer.concat(parts));
  const statusA = await (await context.request.get(`/api/exports/${a}`)).json();
  expect(Object.keys(zipped).sort()).toEqual(statusA.files.map((f: { path: string }) => f.path).sort());
  for (const file of statusA.files) expect(Buffer.from(zipped[file.path])).toEqual(await (await context.request.get(file.url)).body());
  const manifest = JSON.parse(new TextDecoder().decode(zipped['engine/manifest.json']));
  const manifestB = JSON.parse((await (await context.request.get(`/api/exports/${b}/files/engine/manifest.json`)).body()).toString('utf8'));
  // A's revision, target and the plinth's known 2 m width; B has the edit.
  expect(manifest.scene.revision).toBe(scene.revision);
  expect(manifestB.scene.revision).toBe(revisionB);
  expect(manifest.engine).toBe('godot4');
  expect(manifestB.engine).toBe('ue5');
  expect(manifest.objects.find((o: { id: string }) => o.id === 'Authored').size_m).toEqual({ width: 2, height: 1, depth: 1 });
  expect(manifestB.objects.find((o: { id: string }) => o.id === 'Authored').size_m).toEqual({ width: 3, height: 1, depth: 1 });
  expect(manifest.objects.find((o: { id: string }) => o.id === 'Visual').fidelity).toBe('visual_only');
  // The panel still describes A, and what it counts is what the ZIP holds.
  await expect(dialog.getByTestId('readiness-source')).toHaveText(`Synthetic handoff, scene revision ${scene.revision}`);
  const readiness = await (await context.request.get(`/api/exports/${a}/readiness`)).json();
  expect(readiness.files.map((f: { path: string }) => f.path).sort()).toEqual(Object.keys(zipped).sort());
  expect(readiness.objects.proxies.map((p: { id: string }) => p.id)).toEqual(['Visual']);
  await expect(dialog.getByTestId('readiness-counts')).toHaveText(`${readiness.counts.files} files · ${readiness.counts.exact} exact · ${readiness.counts.visualOnly} visual only`);
});

test('a pending ZIP check follows the package on screen: one download per activation, none after Back or close (#140)', async ({ page, context }) => {
  const scene = await create(context, 'handoff-pending');
  await page.goto(`/studio/${scene.id}`);
  const open = async () => {
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Export', exact: true });
    await dialog.getByTestId('pack-engine').click();
    await dialog.getByText('Check files', { exact: true }).click();
    await expect(dialog.getByTestId('export-file-tree')).toBeVisible();
    const created = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(`/api/scenes/${scene.id}/exports`));
    await dialog.getByRole('button', { name: 'Export', exact: true }).click();
    const id = (await (await created).json()).id as string;
    await expect(dialog.getByRole('button', { name: 'Download ZIP', exact: true })).toBeEnabled({ timeout: 30_000 });
    await expect(dialog.getByTestId('readiness')).toBeVisible();
    return { dialog, id };
  };
  const downloads: string[] = [];
  page.on('download', d => { downloads.push(d.url()); });
  const origin = new URL(page.url()).origin;
  /** Holds the next readiness read of `id` until the returned release is called. */
  const hold = async (id: string) => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    let seen!: () => void;
    const reached = new Promise<void>(r => { seen = r; });
    await page.route(`**/api/exports/${id}/readiness`, async route => { seen(); await gate; await route.continue().catch(() => {}); }, { times: 1 });
    return { reached, release };
  };
  const bytes = async (download: import('@playwright/test').Download) => {
    const parts: Buffer[] = []; for await (const part of await download.createReadStream()) parts.push(part);
    return unzipSync(Buffer.concat(parts));
  };
  const matchesStored = async (id: string, zipped: Record<string, Uint8Array>) => {
    const status = await (await context.request.get(`/api/exports/${id}`)).json();
    expect(Object.keys(zipped).sort()).toEqual(status.files.map((f: { path: string }) => f.path).sort());
    for (const f of status.files) expect(Buffer.from(zipped[f.path])).toEqual(await (await context.request.get(f.url)).body());
    return JSON.parse(new TextDecoder().decode(zipped['engine/manifest.json']));
  };

  // 1. Package A: Enter twice while its check is held gives one check and one download, of A.
  let { dialog, id: a } = await open();
  let held = await hold(a);
  await dialog.getByRole('button', { name: 'Download ZIP', exact: true }).focus();
  await page.keyboard.press('Enter');
  await held.reached;
  await page.keyboard.press('Enter');
  await expect(dialog.getByTestId('export-zip')).toHaveText('Preparing ZIP…');
  const first = page.waitForEvent('download');
  held.release();
  const zipA = await matchesStored(a, await bytes(await first));
  await expect(dialog.getByTestId('export-zip-started')).toContainText(`package ${a} (Synthetic handoff, scene revision ${scene.revision})`);
  await page.waitForTimeout(500);
  expect(downloads).toEqual([`${origin}/api/exports/${a}/archive`]);
  expect(zipA.scene.revision).toBe(scene.revision);

  // 2. A's check held, then Back and Export: package B. A's download never starts; B's ZIP is B.
  const edited = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'resize', id: 'Authored', size: { width: 3, height: 1, depth: 1 } }] } });
  expect(edited.status()).toBe(200);
  const revisionB = (await edited.json()).revision as number;
  held = await hold(a);
  await dialog.getByRole('button', { name: 'Download ZIP', exact: true }).click();
  await held.reached;
  await dialog.getByRole('button', { name: 'Back', exact: true }).click();
  const createdB = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(`/api/scenes/${scene.id}/exports`));
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  const b = (await (await createdB).json()).id as string;
  expect(b).not.toBe(a);
  await expect(dialog.getByRole('button', { name: 'Download ZIP', exact: true })).toBeEnabled({ timeout: 30_000 });
  held.release();
  await page.waitForTimeout(500);
  expect(downloads).toHaveLength(1);
  await expect(dialog.getByTestId('export-zip-error')).toHaveCount(0);
  await expect(dialog.getByTestId('export-zip-started')).toHaveCount(0);
  await expect(dialog.getByTestId('readiness-source')).toHaveText(`Synthetic handoff, scene revision ${revisionB}`);
  const second = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download ZIP', exact: true }).click();
  const zipB = await matchesStored(b, await bytes(await second));
  expect(downloads[1]).toBe(`${origin}/api/exports/${b}/archive`);
  expect(zipB.scene.revision).toBe(revisionB);
  expect(zipB.objects.find((o: { id: string }) => o.id === 'Authored').size_m.width).toBe(3);
  expect(zipA.objects.find((o: { id: string }) => o.id === 'Authored').size_m.width).toBe(2);

  // 3. B's check held, then the dialog closes: nothing starts; reopening starts a fresh handoff.
  held = await hold(b);
  await dialog.getByRole('button', { name: 'Download ZIP', exact: true }).click();
  await held.reached;
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  held.release();
  await page.waitForTimeout(500);
  expect(downloads).toHaveLength(2);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  dialog = page.getByRole('dialog', { name: 'Export', exact: true });
  await expect(dialog.getByTestId('pack-engine')).toBeVisible();
  await expect(dialog.getByTestId('export-zip-started')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // 4. Negative control: readiness at the click reports one of C's files expired. Nothing downloads.
  ({ dialog, id: a } = await open());
  const report = await (await context.request.get(`/api/exports/${a}/readiness`)).json();
  const gone = report.files[0].path as string;
  await page.route(`**/api/exports/${a}/readiness`, route => route.fulfill({ json: {
    ...report, ready: false, blockers: ['1 written file is no longer stored (link expired).'],
    counts: { ...report.counts, ready: report.counts.ready - 1, expired: 1 },
    files: report.files.map((f: { path: string }) => f.path === gone ? { ...f, state: 'expired' } : f),
  } }));
  await dialog.getByRole('button', { name: 'Download ZIP', exact: true }).click();
  await expect(dialog.getByTestId('export-zip-error')).toContainText(`no longer stored (link expired) in package ${a}: ${gone}`);
  await expect(dialog.getByTestId('export-zip')).toBeDisabled();
  await page.waitForTimeout(500);
  expect(downloads).toHaveLength(2);
});
