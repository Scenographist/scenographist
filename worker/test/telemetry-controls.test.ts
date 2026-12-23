import { env, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
import worker from '../index';
import type { AppEnv } from '../env';
import { onError } from '../lib/errors';
import { ROUTE_GROUPS } from '../lib/telemetry-dimensions';
import { telemetry, flushTelemetry, pruneTelemetry, minuteOf, resetTelemetryPruneClock } from '../middleware/telemetry';
import { resetDatabase, registerUser, makeSuperAdmin, request, requestAs, json } from './helpers';

beforeEach(async()=>{await resetDatabase();resetTelemetryPruneClock();});
function fixture() {
  const app=new Hono<AppEnv>();app.use('/api/*',telemetry);
  app.get('/api/jobs/:id',()=>{throw new Error('synthetic-private-body@example.invalid');});
  app.get('/api/server-event',c=>{c.set('incident',{jobId:'job-server-derived'});throw new Error('Synthetic event');});
  app.get('/api/projects/:id',c=>c.json({error:'Synthetic missing'},404));
  app.get('/api/large',c=>c.json({error:'x'.repeat(70000)},500));
  app.get('/api/bad-json',()=>new Response('not JSON',{status:502,headers:{'Content-Type':'application/json'}}));
  app.get('/api/socket',()=>{
    const pair=new WebSocketPair();pair[1].accept();
    pair[1].addEventListener('message',event=>pair[1].send(event.data));
    pair[1].addEventListener('close',()=>pair[1].close());
    return new Response(null,{status:101,webSocket:pair[0]});
  });
  app.onError(onError);return app;
}
async function call(path:string,ray?:string) {
  const ctx=createExecutionContext();
  const response=await fixture().fetch(new Request(`https://example.com${path}`,{headers:{...(ray?{'cf-ray':ray}:{}),...(path==='/api/socket'?{Upgrade:'websocket'}:{})}}),env,ctx);
  await waitOnExecutionContext(ctx);await flushTelemetry();return response;
}
it('allows repeated Ray diagnostics without losing request counts or retaining URL parameters',async()=>{
  const ray='230b030023ae2822-SJC',log=vi.spyOn(console,'error').mockImplementation(()=>{});
  try {
    for(const value of ['job-PRIVATE-first','job-PRIVATE-second']) {
      const response=await call(`/api/jobs/${value}?content=PRIVATE`,ray);
      expect(response.status).toBe(500);expect(response.headers.get('x-correlation-id')).toBe(ray);
      expect(await response.json()).toMatchObject({correlationId:ray});
    }
    expect(await env.DB.prepare("SELECT count FROM request_rollups WHERE route='/api/jobs'").first()).toEqual({count:2});
    const rows=(await env.DB.prepare('SELECT * FROM request_errors').all()).results;
    expect(rows).toHaveLength(1);expect(rows[0]).toMatchObject({correlation_id:ray,route:'/api/jobs',job_id:null,export_id:null});
    expect(JSON.stringify({rows,logs:log.mock.calls})).not.toMatch(/PRIVATE|private-body/);
    // Explicit internal incident context continues to support the parent API.
    const internal=await call('/api/server-event');
    expect(await env.DB.prepare('SELECT job_id FROM request_errors WHERE correlation_id=?').bind(internal.headers.get('x-correlation-id')).first()).toEqual({job_id:'job-server-derived'});
  } finally {log.mockRestore();}
});
it('enforces closed storage dimensions for both insert and update paths',async()=>{
  const id='synthetic-scene-user-private';
  await expect(env.DB.prepare("INSERT INTO request_rollups VALUES(?,?,'2xx',1,1,1)").bind(minuteOf(Date.now()),`/api/scenes/${id}`).run()).rejects.toThrow('invalid_telemetry_group');
  await expect(env.DB.prepare("INSERT INTO auth_events VALUES(?,?,1)").bind(minuteOf(Date.now()),id).run()).rejects.toThrow('invalid_telemetry_kind');
  await call('/api/projects/synthetic');
  const rows=(await env.DB.prepare('SELECT * FROM request_rollups').all()).results;
  expect(rows.every(row=>ROUTE_GROUPS.includes(row.route as typeof ROUTE_GROUPS[number]))).toBe(true);
  await expect(env.DB.prepare('UPDATE request_rollups SET route=?').bind(id).run()).rejects.toThrow('invalid_telemetry_group');
});
it('stops and resumes real traffic with a D1 flag while keeping the same app and bindings',async()=>{
  const user=await registerUser('synthetic-control@example.invalid');
  const admin=await makeSuperAdmin(await registerUser('synthetic-control-admin@example.invalid'),'synthetic-control-admin');
  await env.DB.batch([env.DB.prepare('DELETE FROM request_rollups'),env.DB.prepare('DELETE FROM auth_events'),env.DB.prepare("UPDATE telemetry_control SET enabled=0")]);
  const response=await requestAs(user,'/api/projects');expect(response.status).toBe(200);
  const failure=await request('/api/auth/login',json('POST',{email:user.email,password:'wrong'}));
  expect(failure.status).toBe(401);expect(await failure.json()).toMatchObject({correlationId:failure.headers.get('x-correlation-id')});
  await flushTelemetry();
  expect((await env.DB.prepare('SELECT * FROM request_rollups').all()).results).toEqual([]);
  expect((await env.DB.prepare('SELECT * FROM auth_events').all()).results).toEqual([]);
  const overview=await requestAs(admin,'/api/admin/overview');expect(overview.status).toBe(200);
  const body=await overview.json() as {sections:Record<string,{status:string;reason:string|null;data?:unknown}>};
  for(const section of ['api','auth']) {
    expect(body.sections[section]).toMatchObject({status:'unavailable',reason:'telemetry is switched off'});
    expect(body.sections[section]).not.toHaveProperty('data');
  }
  expect(body.sections.queue.data).toBeDefined();
  await env.DB.prepare('UPDATE telemetry_control SET enabled=1').run();
  await requestAs(user,'/api/projects');await flushTelemetry();
  expect((await env.DB.prepare('SELECT SUM(count) n FROM request_rollups').first())!.n).toBe(1);
});
it('keeps integration-management validation failures out of MCP protocol error counts',async()=>{
  const admin=await makeSuperAdmin(await registerUser('synthetic-mcp-management@example.invalid'),'synthetic-mcp-management');
  expect((await requestAs(admin,'/api/tokens',json('POST',{}))).status).toBe(400);
  await flushTelemetry();
  const response=await requestAs(admin,'/api/admin/overview');
  const body=await response.json() as {sections:{api:{data:{errors4xx:number}};connectors:{data:{mcpErrorsLast24h:number}}}};
  expect(body.sections.api.data.errors4xx).toBe(1);
  expect(body.sections.connectors.data.mcpErrorsLast24h).toBe(0);
});
it('prunes old error samples below the count cap, even when collection is disabled',async()=>{
  const now=Date.now(),day=86400000;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO request_errors(correlation_id,at,route,status,duration_ms) VALUES('expired',?,'/api/jobs',500,1)").bind(new Date(now-15*day).toISOString()),
    env.DB.prepare("INSERT INTO request_errors(correlation_id,at,route,status,duration_ms) VALUES('recent',?,'/api/jobs',500,1)").bind(new Date(now-day).toISOString()),
    env.DB.prepare("INSERT INTO request_rollups VALUES(?,'/api/jobs','5xx',1,1,1)").bind(minuteOf(now-15*day)),
    env.DB.prepare("INSERT INTO auth_events VALUES(?,'signin.failure.password',1)").bind(minuteOf(now-15*day)),
    env.DB.prepare('UPDATE telemetry_control SET enabled=0'),
  ]);
  const ctx=createExecutionContext();
  worker.scheduled({scheduledTime:now,cron:'17 * * * *',noRetry(){}},{...env,TELEMETRY:'off'},ctx);
  await waitOnExecutionContext(ctx);
  expect((await env.DB.prepare('SELECT correlation_id FROM request_errors').all()).results).toEqual([{correlation_id:'recent'}]);
  for(const table of ['request_rollups','auth_events'])expect((await env.DB.prepare(`SELECT * FROM ${table}`).all()).results).toEqual([]);
  await pruneTelemetry(env,now);
});
it('bounds error preparation and leaves WebSocket handshakes functional with an ID',async()=>{
  for(const path of ['/api/large','/api/bad-json']) {
    const response=await call(path);expect((await response.clone().text()).length).toBeLessThan(200);
    expect(await response.json()).toMatchObject({error:'Request failed',correlationId:response.headers.get('x-correlation-id')});
  }
  const upgraded=await call('/api/socket','230b030023ae2822-SJC');
  expect(upgraded.status).toBe(101);expect(upgraded.headers.get('x-correlation-id')).toBe('230b030023ae2822-SJC');
  const socket=upgraded.webSocket!;socket.accept();
  const echoed=new Promise(resolve=>socket.addEventListener('message',event=>resolve(event.data),{once:true}));
  socket.send('synthetic-echo');expect(await echoed).toBe('synthetic-echo');socket.close(1000);
});
