import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput } from '../../shared/scene';

test('MCP token activity, live Studio moves and revocation stay truthful across layouts', async ({ page, context }, testInfo) => {
  await fixtureOwner(context, 'mcp-activity');
  const project = await (await context.request.post('/api/projects', { data: { title: 'MCP handoff', category: 'stage-design', chatType: 'concept' } })).json();
  let scene: Scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'MCP handoff stage' } })).json();
  const object: SceneObjectInput = {
    id: 'platform', parentId: null, name: 'Test platform', group: 'set', role: 'platform', kind: 'box', params: {},
    position: { x: 0, y: 1, z: 0 }, size: { width: 2, height: 2, depth: 2 }, rotation: { x: 0, y: 0, z: 0 },
    status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false,
  };
  const added = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'add', object }] } });
  expect(added.ok()).toBe(true); scene = await added.json();
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button', { name: 'Test platform', exact: true }).click();
  await expect(page.getByLabel('position x', { exact: true })).toHaveValue('0');
  async function liveTab() {
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await page.getByRole('tab', { name: 'Live link', exact: true }).click();
    return page.getByTestId(/^live-link-(?!tab)/);
  }
  let row = await liveTab();
  await expect(page.getByText(/Nothing is connected to this scene yet/)).toBeVisible();
  await expect(row).toHaveCount(0);
  await page.keyboard.press('Escape');
  const minted = await context.request.post('/api/tokens', { data: { label: 'HTTP fixture only', clientKind: 'blender', sceneId: scene.id } });
  expect(minted.status()).toBe(201);
  const credential = await minted.json();
  // Unsupported HTTP revisions must not execute a valid scene edit. This is
  // an actual local HTTP request, not a native receiving-application test.
  const unsupported = await context.request.post('/api/mcp', {
    headers: { Authorization: `Bearer ${credential.token}`, 'MCP-Protocol-Version': '2026-07-28' },
    data: { jsonrpc: '2.0', id: 'unsupported', method: 'tools/call', params: {
      name: 'move', arguments: { sceneId: scene.id, id: 'platform', position: { x: 3, y: 1, z: 0 } },
    } },
  });
  expect(unsupported.status()).toBe(400);
  expect(await (await context.request.get(`/api/scenes/${scene.id}`)).json()).toEqual(scene);
  let rpcId = 0;
  async function rpc(method: string, params: unknown) {
    return context.request.post('/api/mcp', { headers: { Authorization: `Bearer ${credential.token}`, 'MCP-Protocol-Version': '2025-06-18' }, data: { jsonrpc: '2.0', id: ++rpcId, method, params } });
  }
  // This is an actual HTTP client fixture, not proof of a Blender installation.
  row = await liveTab();
  await expect(row.getByText('Waiting for scene read', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  const initialized = await (await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'recorded HTTP fixture', version: '1' } })).json();
  expect(initialized.result.protocolVersion).toBe('2025-06-18');
  const read = await (await rpc('tools/call', { name: 'get_scene', arguments: { sceneId: scene.id } })).json();
  expect(read.result.structuredContent).toEqual(scene);
  const moved = await (await rpc('tools/call', { name: 'move', arguments: { sceneId: scene.id, id: 'platform', position: { x: 3, y: 1, z: 0 } } })).json();
  expect(moved.result.structuredContent).toMatchObject({ applied: true, cost: 'free' });
  await expect(page.getByLabel('position x', { exact: true })).toHaveValue('3'); // live socket, no reload
  const history = await (await context.request.get(`/api/scenes/${scene.id}/ops?since=${scene.revision}`)).json();
  expect(history[0]).toMatchObject({ revision: scene.revision + 1, source: 'mcp' });
  expect((await context.request.post(`/api/commands/${moved.result.structuredContent.commandId}/undo`, { data: {} })).ok()).toBe(true);
  await expect(page.getByLabel('position x', { exact: true })).toHaveValue('0');
  await rpc('tools/call', { name: 'get_scene', arguments: { sceneId: scene.id } });
  for (const viewport of [{ width: 1440, height: 1000 }, { width: 834, height: 1112 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    row = await liveTab();
    await expect(row.getByText('Scene read recently', { exact: true })).toBeVisible();
    await expect(page.getByText(/what each connection last read/)).toBeVisible();
    await expect(row.getByRole('button', { name: 'Push changes (0)', exact: true })).toBeDisabled();
    const bounds = await row.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(viewport.width);
    await testInfo.attach(`mcp-activity-${viewport.width}`, { body: await page.screenshot(), contentType: 'image/png' });
    await page.keyboard.press('Escape');
  }
  row = await liveTab();
  await expect(row.getByText('Scene read recently', { exact: true })).toBeVisible();
  expect((await context.request.delete(`/api/tokens/${credential.id}`)).status()).toBe(204);
  expect((await rpc('ping', {})).status()).toBe(401);
  // Keep the dialog mounted: external revocation must refresh without reopening.
  await expect(page.getByText(/Nothing is connected to this scene yet/)).toBeVisible();
  await expect(row).toHaveCount(0);
});
