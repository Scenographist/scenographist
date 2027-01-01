import { expect, test } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { fixtureOwner } from './fixture-auth';
import type { Scene } from '../../shared/scene';

/**
 * #1284: the official client library against the local Worker, over real HTTP.
 * The library checks the shape of every answer, and checks each tool result
 * against the output schema the server gave. It is a library in a test, not a
 * run of Claude or ChatGPT.
 */
test('the official MCP client initialises, lists tools and calls them', async ({ context, baseURL }) => {
  await fixtureOwner(context, 'mcp-conformance');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Client check', category: 'stage-design', chatType: 'concept' } })).json();
  let scene: Scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Client check stage' } })).json();
  const minted = await api.post('/api/tokens', { data: { label: 'Client library fixture', clientKind: 'other', projectId: project.id } });
  expect(minted.status()).toBe(201);
  const { token } = await minted.json();

  const versions: (string | null)[] = [];
  const transport = new StreamableHTTPClientTransport(new URL('/api/mcp', baseURL), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
    fetch: (url, init) => {
      versions.push(new Headers(init?.headers).get('mcp-protocol-version'));
      return fetch(url, init);
    },
  });
  const client = new Client({ name: 'scenographist-conformance', version: '1.0.0' });
  try {
    await client.connect(transport);
    expect(client.getServerVersion()).toMatchObject({ name: 'scenographist', title: 'Scenographist' });
    expect(transport.protocolVersion).toBe('2025-11-25');

    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(['get_scene', 'set_material', 'submit_ops']));
    for (const tool of tools) {
      expect(tool.name).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
      expect(tool.title, tool.name).toBeTruthy();
      expect(tool.outputSchema, tool.name).toBeTruthy();
    }

    const read = await client.callTool({ name: 'get_scene', arguments: { sceneId: scene.id } });
    expect(read.isError).toBeFalsy();
    expect(read.structuredContent).toMatchObject({ id: scene.id, revision: scene.revision });
    const added = await client.callTool({ name: 'add', arguments: {
      sceneId: scene.id, id: 'riser', kind: 'platform', name: 'Riser', position: { x: 0, y: 0.5, z: 0 }, size: { width: 2, depth: 2, height: 1 },
    } });
    expect(added.structuredContent).toMatchObject({ applied: true, cost: 'free' });
    // A refusal must also fit the schema, or the library throws instead of returning it.
    const stale = await client.callTool({ name: 'submit_ops', arguments: { sceneId: scene.id, baseRevision: 9999, calls: [{ tool: 'remove', input: { id: 'riser' } }] } });
    expect(stale).toMatchObject({ isError: true, structuredContent: { details: { status: 409 } } });
    scene = await (await api.get(`/api/scenes/${scene.id}`)).json();
    expect(scene.objects.map((o) => o.id)).toContain('riser');
    // After the handshake the library names the agreed revision on every request.
    expect(versions[0]).toBeNull();
    expect(new Set(versions.slice(1))).toEqual(new Set(['2025-11-25']));
  } finally {
    await client.close();
  }
});
