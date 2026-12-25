import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { NATIVE_COMPOSITION_KEY, type NativeComposition } from '../../shared/native/composition';
import type { FrozenNativeManifest } from '../../shared/native/frozen-take';

test('frozen cell preview preserves selection through failed detail and a graphics restart', async ({ page, context }, info) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, 'frozen-cell-preview');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Frozen cell fixture', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Gallery cell walk', bounds: { width: 48, depth: 22, height: 6 } } })).json();
  const common = { id: 'frame', name: 'Gallery frame', version: 1, units: 'm', revision: 0, kind: 'frame', width: 3, height: 2.5, depth: 0.15, openingWidth: 2, openingHeight: 2 } as const;
  const detail = { id: 'panel', name: 'Gallery panel', version: 1, units: 'm', revision: 0, kind: 'panel', width: 2, height: 2, depth: 0.1 } as const;
  const composition: NativeComposition = { id: 'gallery', revision: 0, version: 1, units: 'm', definitions: [common, detail], instances: [
    { id: 'entry-frame', definitionId: 'frame', position: [3, 0, 5], parentId: null, rotation: [0, 0, 0], locked: false, materialOverrides: {} },
    { id: 'gallery-frame', definitionId: 'frame', position: [20, 0, 5], parentId: null, rotation: [0, 0, 0], locked: false, materialOverrides: {} },
    { id: 'z-gallery-panel', definitionId: 'panel', position: [22, 0, 7], parentId: null, rotation: [0, 0, 0], locked: false, materialOverrides: {} },
  ] };
  const setup = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [
    { type: 'set scene setting', key: NATIVE_COMPOSITION_KEY, value: composition },
  ] } });
  expect(setup.status(), await setup.text()).toBe(200);
  const take = await (await api.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Gallery walkthrough' } })).json();
  const endpoint = `/api/takes/${take.id}/native-world/v1`;
  const seal = await api.post(endpoint);
  expect(seal.status(), await seal.text()).toBe(200);
  const { manifest } = await seal.json() as { manifest: FrozenNativeManifest };
  const frame = manifest.definitions.find(definition => definition.id === 'frame')!.mesh;
  const panel = manifest.definitions.find(definition => definition.id === 'panel')!.mesh;
  const meshRequests: string[] = [];
  const writes: string[] = [];
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname;
    if (pathname.startsWith(`${endpoint}/files/`)) meshRequests.push(pathname.split('/').at(-1)!);
    if (request.method() === 'POST' && (pathname.endsWith('/ops') || pathname === endpoint)) writes.push(pathname);
  });
  await page.route(`**${endpoint}/files/${panel.sha256}`, route => route.fulfill({ status: 503 }), { times: 1 });

  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button', { name: /^Takes/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Takes' });
  await sheet.locator(`[data-take-row="${take.id}"]`).click();
  const started = Date.now();
  await sheet.getByText('Preview frozen cells', { exact: true }).press('Enter');
  const view = sheet.getByRole('region', { name: 'Frozen cell preview' });
  const object = view.getByRole('combobox', { name: 'Frozen object' });
  const status = view.getByTestId('frozen-cell-status');
  await expect(object).toBeEnabled();
  const timeToSelectableMs = Date.now() - started;
  await expect(status).toContainText('1 visible');
  expect(meshRequests).toEqual([frame.sha256]);

  await object.press('End');
  await expect(object).toHaveValue('z-gallery-panel');
  await expect(status).toContainText('Cell 1,0 has unavailable detail');
  await expect(view.getByText('Bounds only · measurements pending verified mesh')).toBeVisible();
  const retry = view.getByRole('button', { name: 'Retry cell detail' });
  await page.setViewportSize({ width: 390, height: 844 });
  await view.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('frozen-cell-phone.png'), mask: [page.getByText(/@example\.test/i)], maskColor: '#10141a' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await retry.press('Enter');
  await expect(status).toHaveText(`Frozen cell 1,0 · 2 visible · ${frame.byteLength + panel.byteLength} mesh bytes received`);
  await expect(object).toHaveValue('z-gallery-panel');
  await expect(object).toBeFocused();
  await expect(view.getByText(/Bounds only/)).toHaveCount(0);
  expect(meshRequests).toEqual([frame.sha256, panel.sha256, panel.sha256]);
  await view.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath('frozen-cell-desktop.png'), mask: [page.getByText(/@example\.test/i)], maskColor: '#10141a' });

  const canvas = view.getByTestId('frozen-cell-viewport').locator('canvas');
  await canvas.evaluate(el => el.dispatchEvent(new Event('webglcontextlost', { cancelable: true })));
  await expect(view.getByTestId('viewport-context-lost')).toBeVisible();
  await expect(object).toHaveValue('z-gallery-panel');
  await view.getByTestId('button-restart-viewport').press('Enter');
  await expect(status).toContainText('Frozen cell 1,0 · 2 visible');
  await expect(object).toHaveValue('z-gallery-panel');
  await expect(view.getByText(`Take ${take.number} · revision ${take.sceneRevision}`)).toBeVisible();
  expect(writes).toEqual([]);
  await info.attach('frozen-cell-recovery', { contentType: 'application/json', body: JSON.stringify({
    timeToSelectableMs, deliveredMeshBytesBeforeGraphicsRestart: frame.byteLength + panel.byteLength,
    meshRequestsBeforeGraphicsRestart: 3, graphicsLoss: 'injected DOM event', physicalDevice: false,
  }) });
});
