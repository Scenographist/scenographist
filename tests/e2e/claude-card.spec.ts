import { expect, test } from '@playwright/test';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { authSlot, fixtureOwner } from './fixture-auth';

/**
 * #1283: from the Claude card to a working connection. The client is
 * synthetic, runs on this machine and is not Claude; this is no evidence for
 * the card's state.
 */
test('the address on the Claude card leads a synthetic client through sign-in to a scene and its link row', async ({ page, context, baseURL }) => {
  test.setTimeout(120_000);
  const callback = createServer((_request, response) => {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end('<!doctype html><html lang="en"><title>Fixture callback</title><h1>Returned to the synthetic client</h1></html>');
  });
  await new Promise<void>((resolve) => callback.listen(0, '127.0.0.1', resolve));
  try {
    await fixtureOwner(context, 'claude-card');
    const api = context.request;
    const project = await (await api.post('/api/projects', { data: { title: 'Card venue', category: 'stage-design', chatType: 'concept' } })).json();
    const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Card stage' } })).json();

    await page.goto('/apps');
    const card = page.getByTestId('connector-claude');
    await expect(card.getByTestId('state-of-claude')).toHaveText('Partly tested');
    await expect(card).toContainText('cannot spend your credits');
    const address = await card.getByLabel('Address to paste into Claude').inputValue();
    expect(address).toBe(`${new URL(baseURL!).origin}/api/mcp`);

    // From here the client knows the address only and discovers the rest.
    const refused = await api.post(address, { data: { jsonrpc: '2.0', id: 1, method: 'initialize' } });
    expect(refused.status()).toBe(401);
    const resourceUrl = /resource_metadata="([^"]+)"/.exec(refused.headers()['www-authenticate'])![1];
    const resource = await (await api.get(resourceUrl)).json();
    const server = await (await api.get(`${resource.authorization_servers[0]}/.well-known/oauth-authorization-server`)).json();
    const redirect = `http://127.0.0.1:${(callback.address() as AddressInfo).port}/callback`;
    await authSlot();
    const client = await (await api.post(server.registration_endpoint, { data: { client_name: 'Synthetic assistant', redirect_uris: [redirect], token_endpoint_auth_method: 'none' } })).json();
    const verifier = randomBytes(48).toString('base64url');
    await authSlot();
    await page.goto(`${server.authorization_endpoint}?${new URLSearchParams({
      response_type: 'code', client_id: client.client_id, redirect_uri: redirect, state: 's', resource: resource.resource,
      scope: resource.scopes_supported.join(' '), code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256',
    })}`);
    await page.getByLabel('Read and edit scenes', { exact: true }).check();
    await page.getByRole('checkbox', { name: /^Start new projects and scenes/ }).uncheck();
    await expect(page.getByRole('checkbox', { name: /^Make export packages/ })).toBeChecked();
    await authSlot();
    await page.getByRole('button', { name: 'Allow', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Returned to the synthetic client' })).toBeVisible();
    const code = new URL(page.url()).searchParams.get('code')!;
    await authSlot();
    const token = await (await api.post(server.token_endpoint, { form: { grant_type: 'authorization_code', client_id: client.client_id, redirect_uri: redirect, code, code_verifier: verifier, resource: resource.resource } })).json();
    expect(token.scope).toContain('export');
    expect(token.scope).not.toContain('projects:write');

    const read = await (await api.post(address, { headers: { Authorization: `Bearer ${token.access_token}` }, data: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_scene', arguments: { sceneId: scene.id } } } })).json();
    expect(read.result.structuredContent.id).toBe(scene.id);

    await page.goto(`/studio/${scene.id}`);
    await page.getByRole('button', { name: 'Export', exact: true }).click();
    await page.getByRole('tab', { name: 'Live link', exact: true }).click();
    const row = page.getByTestId(/^live-link-(?!tab)/);
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Synthetic assistant');
    await expect(row).toContainText('signed in');
    await expect(row).toContainText('Scene read recently');
  } finally {
    await new Promise<void>((resolve) => callback.close(() => resolve()));
  }
});
