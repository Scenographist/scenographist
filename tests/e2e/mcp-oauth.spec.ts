import {expect,test,type APIResponse} from '@playwright/test';
import {createHash,randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:http';
import type {AddressInfo} from 'node:net';
import {fixtureOwner} from './fixture-auth';
import {localD1} from './admin-fixture';
import {avObjects} from '../fixtures/experience/av';
import type {Scene} from '../../shared/scene';

async function json(response:APIResponse){expect(response.ok()).toBe(true);return response.json();}
/** Read only the disposable harness D1, never an account/remote database. */
async function auditRows(){
 const {configPath,statePath}=JSON.parse(await readFile(new URL('../../.wrangler/e2e-runtime.json',import.meta.url),'utf8'));
 const {stdout}=await promisify(execFile)(process.execPath,['node_modules/wrangler/bin/wrangler.js','d1','execute','scenographist','--local','--config',configPath,'--persist-to',statePath,'--json','--command','SELECT * FROM oauth_audit'],{env:{...process.env,CI:'1',WRANGLER_SEND_METRICS:'false'}});
 return JSON.parse(stdout).flatMap((r:{results:Record<string,string|null>[]})=>r.results) as Record<string,string|null>[];
}

test('real OAuth consent confines grants, refuses stale writes, rotates, expires and revokes',async({page,context,baseURL},info)=>{
 test.setTimeout(120000);
 const callbackServer=createServer((_request,response)=>{response.writeHead(200,{'Content-Type':'text/html','Cache-Control':'no-store'});response.end('<!doctype html><html lang="en"><title>Fixture callback</title><body><h1>Returned to the synthetic client</h1></body></html>')});
 await new Promise<void>(resolve=>callbackServer.listen(0,'127.0.0.1',resolve));
 try{
 await page.setViewportSize({width:390,height:844});
 await fixtureOwner(context,'mcp-oauth-browser');
 page.setDefaultTimeout(15000);
 // Respect the real 10/minute shared auth budget, including consent GET/POST.
 // Do not replace bindings, spoof an address or weaken the production limiter.
 let lastAuth=Date.now();const authSlot=async()=>{const wait=Math.max(0,7000-(Date.now()-lastAuth));if(wait)await new Promise(resolve=>setTimeout(resolve,wait));lastAuth=Date.now()};
 const api=context.request,origin=new URL(baseURL!).origin,resource=`${origin}/api/mcp`;
 const secrets:string[]=[];
 const challenge=await api.post('/api/mcp',{data:{jsonrpc:'2.0',id:1,method:'initialize'}});
 expect(challenge.status()).toBe(401);
 expect(challenge.headers()['www-authenticate']).toContain(`resource_metadata="${origin}/.well-known/oauth-protected-resource/api/mcp"`);
 const protectedResource=await json(await api.get('/.well-known/oauth-protected-resource/api/mcp'));
 expect(protectedResource.resource).toBe(resource);expect(protectedResource.authorization_servers).toEqual([origin]);
 const metadata=await json(await api.get('/.well-known/oauth-authorization-server'));
 expect(metadata.issuer).toBe(origin);expect(metadata.authorization_endpoint).toBe(`${origin}/api/oauth/authorize`);
 const makeProject=async(title:string)=>json(await api.post('/api/projects',{data:{title,category:'stage-design',chatType:'concept'}}));
 const project=await makeProject('OAuth selected venue'),other=await makeProject('OAuth excluded venue');
 const makeScene=async(projectId:string)=>json(await api.post(`/api/projects/${projectId}/scenes`,{data:{title:'OAuth synthetic scene'}})) as Promise<Scene>;
 let scene=await makeScene(project.id);const excluded=await makeScene(other.id);
 const {provenance,...object}=avObjects()[0];
 scene=await json(await api.post(`/api/scenes/${scene.id}/ops`,{data:{baseRevision:scene.revision,ops:[{type:'add',object}]}}));
 const redirect=`http://127.0.0.1:${(callbackServer.address() as AddressInfo).port}/callback`;
 await authSlot();const client=await json(await api.post('/api/oauth/register',{data:{client_name:'Synthetic browser MCP client',redirect_uris:[redirect],token_endpoint_auth_method:'none'}}));
 // An actual ephemeral loopback HTTP client receives the browser redirect.
 async function grant(access:'read'|'write'){
  const verifier=randomBytes(48).toString('base64url');secrets.push(verifier);
  const params=new URLSearchParams({response_type:'code',client_id:client.client_id,redirect_uri:redirect,state:'synthetic-state',resource,scope:'scenes:read scenes:write',code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
  await authSlot();await page.goto(`/api/oauth/authorize?${params}`);
  await expect(page.getByRole('heading',{name:'Allow Synthetic browser MCP client to use your scenes?'})).toBeVisible();
  await page.getByRole('combobox',{name:/^Project/}).selectOption(project.id);
  await page.getByLabel(access==='read'?'Read scenes only':'Read and edit scenes',{exact:true}).check();
  await authSlot();await page.getByRole('button',{name:'Allow',exact:true}).focus();await page.keyboard.press('Enter');
  await expect(page.getByRole('heading',{name:'Returned to the synthetic client'})).toBeVisible();
  const callback=new URL(page.url());expect(callback.origin+callback.pathname).toBe(redirect);expect(callback.searchParams.get('state')).toBe('synthetic-state');expect(callback.searchParams.get('iss')).toBe(origin);
  const code=callback.searchParams.get('code')!;expect(Boolean(code)).toBe(true);secrets.push(code);
  await authSlot();const token=await json(await api.post('/api/oauth/token',{form:{grant_type:'authorization_code',client_id:client.client_id,redirect_uri:redirect,code,code_verifier:verifier,resource}}));
  expect(token.scope).toBe(access==='read'?'scenes:read':'scenes:read scenes:write');expect(token.expires_in).toBe(3600);secrets.push(token.access_token,token.refresh_token);
  return token as {access_token:string;refresh_token:string;scope:string};
 }
 let id=0;
 const rpc=(token:string,method:string,params:unknown={})=>api.post('/api/mcp',{headers:{Authorization:`Bearer ${token}`,'MCP-Protocol-Version':'2025-06-18'},data:{jsonrpc:'2.0',id:++id,method,params}});
 const call=(token:string,name:string,args:unknown)=>rpc(token,'tools/call',{name,arguments:args});
 const read=await grant('read');
 const tools=await json(await rpc(read.access_token,'tools/list'));expect(tools.result.tools.map((t:{name:string})=>t.name).sort()).toEqual(['changes_since','get_object','get_scene','list_scenes']);
 const scenes=await json(await call(read.access_token,'list_scenes',{}));expect(scenes.result.structuredContent.scenes.map((s:{id:string})=>s.id)).toEqual([scene.id]);
 expect((await json(await call(read.access_token,'get_scene',{sceneId:scene.id}))).result.structuredContent).toEqual(scene);
 const foreign=await json(await call(read.access_token,'get_scene',{sceneId:excluded.id}));expect(foreign.result.isError).toBe(true);expect(foreign.result.structuredContent.details.status).toBe(404);
 const noWrite=await call(read.access_token,'move',{sceneId:scene.id,id:'screen',position:{x:1,y:2,z:0}});expect(noWrite.status()).toBe(403);expect(noWrite.headers()['www-authenticate']).toContain('insufficient_scope');
 expect((await api.get('/api/admin/overview')).status()).toBe(403); // ordinary app session
 expect((await api.get('/api/admin/overview',{headers:{Cookie:'',Authorization:`Bearer ${read.access_token}`}})).status()).toBe(401); // bearer alone
 const write=await grant('write'),baseRevision=scene.revision;
 scene=await json(await api.post(`/api/scenes/${scene.id}/ops`,{data:{baseRevision,ops:[{type:'move',id:'screen',position:{x:1,y:2,z:0}}]}}));
 const stale=await json(await call(write.access_token,'submit_ops',{sceneId:scene.id,baseRevision,calls:[{tool:'move',input:{id:'screen',position:{x:2,y:2,z:0}}}]}));
 expect(stale.result.isError).toBe(true);expect(stale.result.structuredContent.details).toMatchObject({baseRevision,currentRevision:scene.revision});expect(await json(await api.get(`/api/scenes/${scene.id}`))).toEqual(scene);
 const accepted=await json(await call(write.access_token,'submit_ops',{sceneId:scene.id,baseRevision:scene.revision,calls:[{tool:'move',input:{id:'screen',position:{x:2,y:2,z:0}}}]}));expect(accepted.result.structuredContent.applied).toBe(true);
 await authSlot();const rotated=await json(await api.post('/api/oauth/token',{form:{grant_type:'refresh_token',client_id:client.client_id,resource,refresh_token:write.refresh_token}}));secrets.push(rotated.access_token,rotated.refresh_token);
 expect((await rpc(write.access_token,'ping')).status()).toBe(401);expect((await rpc(rotated.access_token,'ping')).status()).toBe(200);
 const grants=await json(await api.get('/api/tokens'));const readGrant=grants.find((t:{access:string;oauth:boolean})=>t.oauth&&t.access==='read');expect(Boolean(readGrant)).toBe(true);
 // Time advances only in a synthetic grant row, never in app/session clocks.
 await localD1(`UPDATE api_tokens SET expires_at='2000-01-01T00:00:00.000Z' WHERE id='${readGrant.id.replace(/'/g,"''")}'`);
 const expired=await rpc(read.access_token,'ping');expect(expired.status()).toBe(401);expect(expired.headers()['www-authenticate']).toContain('invalid_token');
 await authSlot();expect((await api.post('/api/oauth/revoke',{form:{client_id:client.client_id,token:rotated.access_token}})).status()).toBe(200);
 expect((await call(rotated.access_token,'get_scene',{sceneId:scene.id})).status()).toBe(401);
 await authSlot();const afterRevoke=await api.post('/api/oauth/token',{form:{grant_type:'refresh_token',client_id:client.client_id,resource,refresh_token:rotated.refresh_token}});expect(afterRevoke.status()).toBe(400);
 const rows=(await auditRows()).filter(row=>row.client_id===client.client_id);
 for(const [event,outcome,reason]of [['authorize','granted','read'],['authorize','granted','write'],['access','refused','expired'],['revoke','granted',null]] as const)expect(rows.some(r=>r.event===event&&r.outcome===outcome&&(reason===null||r.reason===reason))).toBe(true);
 const stored=JSON.stringify(rows);for(const secret of secrets)expect(stored.includes(secret)).toBe(false);
 await info.attach('oauth-acceptance',{body:JSON.stringify({transport:'real local HTTP + browser consent',scope:'one selected project',staleWrite:'refused without mutation',expiry:'401',revokedNextCall:'401',auditRows:rows.length,credentialValuesAttached:false,claudeCodeModelRead:'NOT RUN',providerCalls:0}),contentType:'application/json'});
 }finally{await new Promise<void>(resolve=>callbackServer.close(()=>resolve()))}
});
