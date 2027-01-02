import {expect,test,type APIResponse} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {fixtureOwner} from './fixture-auth';
import {localD1} from './admin-fixture';
import {avObjects} from '../fixtures/experience/av';
import type {Scene} from '../../shared/scene';

async function json(response:APIResponse){expect(response.ok()).toBe(true);return response.json();}

for(const width of [1440,390])test(`Connect directory keeps direction, scope and keyboard revocation truthful at ${width}px`,async({page,context,browser,baseURL},info)=>{
 test.setTimeout(120000);await page.setViewportSize({width,height:width===390?844:900});await page.emulateMedia({reducedMotion:'reduce'});
 await fixtureOwner(context,`connect-directory-${width}`);const api=context.request;
 let release!:()=>void,continued!:()=>void;const waiting=new Promise<void>(resolve=>{release=resolve}),completed=new Promise<void>(resolve=>{continued=resolve});
 await page.route('**/api/tokens',async route=>{if(route.request().method()==='GET')await waiting;await route.continue();continued()});
 await page.goto('/apps');await expect(page.getByText('Loading connections…',{exact:true})).toBeVisible();release();await completed;await page.unroute('**/api/tokens');
 await expect(page.getByTestId('connections')).toContainText('No connections. Create a Live link token in Settings.');
 const project=await json(await api.post('/api/projects',{data:{title:'Connect synthetic venue',category:'stage-design',chatType:'concept'}}));
 let scene:Scene=await json(await api.post(`/api/projects/${project.id}/scenes`,{data:{title:'Connect synthetic stage'}}));
 const {provenance,...object}=avObjects()[0];scene=await json(await api.post(`/api/scenes/${scene.id}/ops`,{data:{baseRevision:scene.revision,ops:[{type:'add',object}]}}));
 const mint=async(label:string,access:'read'|'write')=>json(await api.post('/api/tokens',{data:{label,clientKind:'other',access,projectId:project.id}}));
 const reader=await mint('Venue reader','read'),editor=await mint('Venue editor','write'),expired=await mint('Ended connection','read'),gone=await mint('Previously revoked','read');
 const rpc=(token:string,name:string,args:unknown)=>api.post('/api/mcp',{headers:{Authorization:`Bearer ${token}`,'MCP-Protocol-Version':'2025-06-18'},data:{jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}}});
 await json(await rpc(reader.token,'get_scene',{sceneId:scene.id}));await json(await rpc(editor.token,'get_scene',{sceneId:scene.id}));
 const before=await json(await api.get('/api/tokens'));const readAt=before.find((t:{id:string})=>t.id===reader.id).lastExchangeAt;expect(Number.isFinite(Date.parse(readAt))).toBe(true);
 const baseRevision=scene.revision;scene=await json(await api.post(`/api/scenes/${scene.id}/ops`,{data:{baseRevision,ops:[{type:'move',id:'screen',position:{x:1,y:2,z:0}}]}}));
 const refused=await json(await rpc(editor.token,'submit_ops',{sceneId:scene.id,baseRevision,calls:[{tool:'move',input:{id:'screen',position:{x:2,y:2,z:0}}}]}));expect(refused.result.isError).toBe(true);expect(refused.result.structuredContent.details.currentRevision).toBe(scene.revision);
 // An ended OAuth grant fixture, without a successor refresh token. App-issued
 // tokens are intentionally non-expiring; do not pretend they obtained OAuth.
 const q=(value:string)=>`'${value.replace(/'/g,"''")}'`;
 await localD1(`UPDATE api_tokens SET expires_at='2000-01-01T00:00:00.000Z',oauth_client_id='synthetic-ended-client',oauth_resource=${q(`${new URL(baseURL!).origin}/api/mcp`)} WHERE id=${q(expired.id)}`);
 expect((await api.delete(`/api/tokens/${gone.id}`)).status()).toBe(204);expect((await rpc(gone.token,'get_scene',{sceneId:scene.id})).status()).toBe(401);
 expect((await rpc(expired.token,'get_scene',{sceneId:scene.id})).status()).toBe(401);
 await page.goto('/apps');const directory=page.getByTestId('connect-directory');
 for(const group of ['venue','automation','handoff'])await expect(directory.getByTestId(`group-${group}`)).toBeVisible();
 for(const id of ['image-layout','handoff-packs'])await expect(directory.getByTestId(`mode-${id}`)).toHaveText('Files only · not live sync');
 await expect(directory.getByTestId('connector-image-layout')).toContainText('Into Scenographist');await expect(directory.getByTestId('connector-handoff-packs')).toContainText('Out of Scenographist');
 await expect(directory.getByTestId('connector-mcp')).toContainText('Scenes, objects and the change log');await expect(directory.getByTestId('connector-mcp')).toContainText('Available');
 await expect(directory.getByTestId('state-of-unreal')).toHaveText('Not yet opened in Unreal Engine');await expect(directory.getByTestId('state-of-chatgpt')).toHaveText('Not tested yet');await expect(directory.getByTestId('connector-google-drive')).toContainText('Not available yet');
 const readerRow=directory.getByTestId(`connection-${reader.id}`),editorRow=directory.getByTestId(`connection-${editor.id}`);
 await expect(readerRow).toContainText('Connect synthetic venue');await expect(readerRow).toContainText('Out of Scenographist (read only)');await expect(readerRow.getByTestId(`state-${reader.id}`)).toHaveText('Read-only connection');
 const formatted=await page.evaluate(value=>new Date(value).toLocaleString(),readAt);await expect(readerRow).toContainText(`last exchange ${formatted}`);
 await expect(editorRow).toContainText('Two-way');await expect(editorRow).toContainText('Conflicting revision: re-read the scene in the tool');
 await expect(directory.getByTestId(`state-${expired.id}`)).toHaveText('Expired: connect again from the tool');await expect(directory.getByTestId(`connection-${gone.id}`)).toHaveCount(0);
 const bounds=(await directory.boundingBox())!;expect(bounds.x).toBeGreaterThanOrEqual(0);expect(bounds.x+bounds.width).toBeLessThanOrEqual(width);
 const audit=await new AxeBuilder({page}).include('[data-testid="connect-directory"]').analyze();expect(audit.violations).toEqual([]);
 // A synthetic refusal must leave the connection usable, so retry is real.
 await page.route(`**/api/tokens/${reader.id}`,route=>route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'Synthetic revoke refusal'})}),{times:1});
 await readerRow.getByRole('button',{name:'Revoke',exact:true}).focus();await page.keyboard.press('Enter');await expect(directory.getByRole('alert')).toContainText('Could not revoke');
 expect((await rpc(reader.token,'get_scene',{sceneId:scene.id})).status()).toBe(200);await expect(readerRow).toBeVisible();
 await readerRow.getByRole('button',{name:'Revoke',exact:true}).focus();await page.keyboard.press('Enter');await expect(readerRow).toHaveCount(0);
 // This is the very next request with the revoked token, without refresh/retry.
 expect((await rpc(reader.token,'get_scene',{sceneId:scene.id})).status()).toBe(401);
 expect((await rpc(editor.token,'get_scene',{sceneId:scene.id})).status()).toBe(200);
 const tokens=await json(await api.get('/api/tokens'));expect(Boolean(tokens.find((t:{id:string;revokedAt:string|null})=>t.id===reader.id)?.revokedAt)).toBe(true);
 await info.attach('connect-acceptance',{body:JSON.stringify({width,browser:browser.version(),nextRevokedRequest:401,otherGrantStillWorks:true,axeViolations:audit.violations.length,providerCalls:0,physicalPhone:'NOT RUN',privateArtboardReinspection:'UNAVAILABLE; no visual sign-off claimed',refusedExchangeCorrection:'separate PR267'}),contentType:'application/json'});
});

for (const width of [1440, 390]) {
  test(`project Connectors keeps scope and the attachment draft at ${width}px`, async ({ page, context }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await fixtureOwner(context, `project-connectors-${width}`);
    const api = context.request;
    const createProject = async (title: string) => json(await api.post('/api/projects', {
      data: { title, category: 'stage-design', chatType: 'concept' },
    }));
    const project = await createProject('Selected venue');
    const other = await createProject('Other venue');
    const createScene = async (projectId: string) => json(await api.post(`/api/projects/${projectId}/scenes`, {
      data: { title: 'Synthetic stage' },
    }));
    const scene = await createScene(project.id);
    const otherScene = await createScene(other.id);
    const mint = async (label: string, scope: { projectId?: string; sceneId?: string }) => json(await api.post('/api/tokens', {
      data: { label, clientKind: 'other', access: 'read', ...scope },
    }));
    const reader = await mint('Project reader', { projectId: project.id });
    const sceneReader = await mint('Scene reader', { sceneId: scene.id });
    const otherReader = await mint('Other venue reader', { projectId: other.id });
    const otherSceneReader = await mint('Other scene reader', { sceneId: otherScene.id });
    const accountReader = await mint('All scenes reader', {});
    const read = (token: string, sceneId: string) => api.post('/api/mcp', {
      headers: { Authorization: `Bearer ${token}` },
      data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_scene', arguments: { sceneId } } },
    });

    await page.route(`**/api/projects/${project.id}/scenes`, route => route.fulfill({ status: 503 }), { times: 1 });
    await page.goto(`/projects/${project.id}/conversations`);
    const draft = page.getByTestId('textarea-message');
    await draft.fill('Keep the venue brief draft');
    const attach = page.getByRole('button', { name: 'Add attachment' });
    await attach.focus();
    await page.keyboard.press('Enter');
    const menuItem = page.getByRole('menuitem', { name: 'Connectors' });
    await menuItem.focus();
    await page.keyboard.press('Enter');
    const sheet = page.getByRole('dialog', { name: 'Connectors' });
    await expect(sheet.getByRole('heading', { name: 'Connectors', exact: true })).toBeFocused();
    await expect(sheet).toContainText('Connections scoped to Selected venue');
    const readerRow = sheet.getByTestId(`connection-${reader.id}`);
    await expect(readerRow).toContainText('Selected venue');
    await expect(sheet.getByRole('alert')).toHaveText('Could not load scene-only connections.');
    await expect(sheet.getByTestId(`connection-${sceneReader.id}`)).toHaveCount(0);
    await sheet.getByRole('button', { name: 'Retry scene connections' }).press('Enter');
    await expect(sheet.getByTestId(`connection-${sceneReader.id}`)).toContainText('One scene');
    for (const token of [otherReader, otherSceneReader, accountReader]) {
      await expect(sheet.getByTestId(`connection-${token.id}`)).toHaveCount(0);
    }
    await expect(sheet.getByRole('link', { name: 'Manage all connections in Apps' })).toHaveAttribute('href', '/apps');
    await expect(sheet.getByTestId('mode-handoff-packs')).toHaveText('Files only · not live sync');
    expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations).toEqual([]);

    expect((await read(reader.token, scene.id)).status()).toBe(200);
    await readerRow.getByRole('button', { name: 'Revoke' }).press('Enter');
    await expect(readerRow).toHaveCount(0);
    expect((await read(reader.token, scene.id)).status()).toBe(401);
    expect((await read(otherReader.token, otherScene.id)).status()).toBe(200);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(attach).toBeFocused();
    await expect(draft).toHaveValue('Keep the venue brief draft');
  });
}
