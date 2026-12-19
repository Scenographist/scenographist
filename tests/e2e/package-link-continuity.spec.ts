import { expect, test, type BrowserContext } from '@playwright/test';
import { unzipSync } from 'fflate';
import { fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput } from '../../shared/scene';

/**
 * #140 / #307: a copied per-file link opened in a fresh tab, and the raw
 * archive, carry the same package's bytes and names; a ZIP started after a
 * failed check and a retry is still that package, with its stored revision
 * and destination. Synthetic local D1/R2 only.
 */
async function create(context: BrowserContext) {
  await fixtureOwner(context, 'link-continuity');
  const project = await (await context.request.post('/api/projects', { data: { title: 'Link continuity', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Link continuity' } })).json() as Scene;
  const object: SceneObjectInput = {
    id: 'Plinth', parentId: null, name: 'Plinth', group: 'set', role: 'platform', kind: 'box', params: {},
    position: { x: -2, y: 0.3, z: 0 }, size: { width: 1.2, height: 0.6, depth: 0.9 }, rotation: { x: 0, y: 0, z: 0 },
    status: 'draft', asset: null, material: null, notes: null, visible: true, locked: false,
  };
  const added = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'add', object }] } });
  expect(added.status()).toBe(200);
  return await added.json() as Scene;
}

test('a copied file link opens in a fresh tab as the same bytes and name as the archive entry, and a retried ZIP is the same package (#140)', async ({ page, context }) => {
  const scene = await create(context);
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export', exact: true });
  await dialog.getByTestId('pack-engine').click();
  await dialog.getByText('Check files', { exact: true }).click();
  await expect(dialog.getByTestId('export-file-tree')).toBeVisible();
  const created = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(`/api/scenes/${scene.id}/exports`));
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  const id = (await (await created).json()).id as string;
  await expect(dialog.getByRole('button', { name: 'Download ZIP', exact: true })).toBeEnabled({ timeout: 30_000 });
  const origin = new URL(page.url()).origin;

  // Copy the manifest's link from the dialog and open it in a fresh tab.
  const href = await dialog.getByRole('link', { name: 'engine/manifest.json', exact: true }).getAttribute('href');
  expect(href).toBe(`/api/exports/${id}/files/engine/manifest.json`);
  const tab = await context.newPage();
  const fileDownload = tab.waitForEvent('download');
  await tab.goto(`${origin}${href}`).catch(() => {}); // an attachment navigation becomes a download
  const file = await fileDownload;
  expect(file.suggestedFilename()).toBe('manifest.json');
  const fileBytes = Buffer.concat(await (async () => { const p: Buffer[] = []; for await (const c of await file.createReadStream()) p.push(c); return p; })());

  // A path the package never had: the tab shows a 404 that names the package.
  const missing = await tab.goto(`${origin}/api/exports/${id}/files/engine/nope.json`);
  expect(missing!.status()).toBe(404);
  expect(await tab.locator('body').innerText()).toContain(`File not found: package ${id} has no file engine/nope.json.`);
  await tab.close();

  // The raw archive: its Content-Length is the bytes returned, its name carries the pack and package.
  const raw = await context.request.get(`/api/exports/${id}/archive`);
  expect(raw.status()).toBe(200);
  const rawBytes = await raw.body();
  expect(Number(raw.headers()['content-length'])).toBe(rawBytes.length);
  expect(raw.headers()['content-disposition']).toBe(`attachment; filename="scenographist-engine-${id}.zip"`);
  const entries = unzipSync(rawBytes);
  expect(Buffer.from(entries['engine/manifest.json'])).toEqual(fileBytes);

  // A ZIP started after one failed readiness check and a retry is still this package.
  await page.route(`**/api/exports/${id}/readiness`, route => route.fulfill({ status: 503, json: { error: 'Service unavailable' } }), { times: 1 });
  await dialog.getByRole('button', { name: 'Download ZIP', exact: true }).click();
  await expect(dialog.getByTestId('export-zip-error')).toContainText(`package ${id}`);
  const zipDownload = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Retry ZIP', exact: true }).click();
  const zip = await zipDownload;
  expect(zip.suggestedFilename()).toBe(`scenographist-engine-${id}.zip`);
  const retried = unzipSync(Buffer.concat(await (async () => { const p: Buffer[] = []; for await (const c of await zip.createReadStream()) p.push(c); return p; })()));
  expect(Object.keys(retried).sort()).toEqual(Object.keys(entries).sort());
  const manifest = JSON.parse(new TextDecoder().decode(retried['engine/manifest.json']));
  const readiness = await (await context.request.get(`/api/exports/${id}/readiness`)).json();
  expect(manifest.scene).toMatchObject({ id: scene.id, revision: scene.revision });
  expect(readiness.source.revision).toBe(manifest.scene.revision);
  expect(manifest.engine).toBe('godot4');
  expect(readiness.destination).toMatchObject({ pack: 'engine', target: 'godot4' });
  await expect(dialog.getByTestId('export-zip-started')).toContainText(`package ${id} (Link continuity, scene revision ${scene.revision})`);
});
