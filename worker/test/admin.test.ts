/** Synthetic identities only. No live OAuth, operator identity or provisioning. */
import { env } from 'cloudflare:test';
import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { createApp } from '../index';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { request, requestAs, registerUser, resetDatabase, json, type TestUser } from './helpers';
import { hashToken, SESSION_COOKIE } from '../auth/session';

const seedEmail='verified.identity@example.invalid';
const seedSubject='synthetic-google-primary';
let profile: Record<string,unknown>;
const original={id:env.GOOGLE_CLIENT_ID,secret:env.GOOGLE_CLIENT_SECRET,bootstrap:env.ADMIN_BOOTSTRAP_EMAIL_SHA256,xId:env.X_CLIENT_ID,xSecret:env.X_CLIENT_SECRET};

beforeEach(async()=>{
  // DDL reset is test-only; the application has no audit/grant deletion path.
  await env.DB.prepare('DROP TABLE admin_grants').run();
  await env.DB.prepare('DROP TABLE admin_audit').run();
  const migration=env.TEST_MIGRATIONS!.find(m=>m.name==='0013_admin_grants.sql')!;
  await env.DB.batch(migration.queries.filter(q=>!q.startsWith('ALTER TABLE sessions')).map(q=>env.DB.prepare(q)));
  await resetDatabase();
  env.GOOGLE_CLIENT_ID='synthetic-client';env.GOOGLE_CLIENT_SECRET='synthetic-secret';
  delete env.ADMIN_BOOTSTRAP_EMAIL_SHA256;
  env.X_CLIENT_ID='synthetic-x';env.X_CLIENT_SECRET='synthetic-x-secret';
  vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>{
    const url=String(input);
    if(url==='https://oauth2.googleapis.com/token')return Response.json({access_token:'synthetic-access-token'});
    if(url==='https://openidconnect.googleapis.com/v1/userinfo')return Response.json(profile);
    if(url==='https://api.twitter.com/2/oauth2/token')return Response.json({access_token:'synthetic-x-access'});
    if(url.startsWith('https://api.twitter.com/2/users/me'))return Response.json({data:{id:'synthetic-twitter-bound',name:'Synthetic'}});
    throw new Error('Unexpected external request in synthetic identity test');
  }));
});
afterEach(()=>{
  vi.unstubAllGlobals();vi.restoreAllMocks();
  env.GOOGLE_CLIENT_ID=original.id;env.GOOGLE_CLIENT_SECRET=original.secret;
  env.ADMIN_BOOTSTRAP_EMAIL_SHA256=original.bootstrap;env.X_CLIENT_ID=original.xId;env.X_CLIENT_SECRET=original.xSecret;
});

async function google(email:string,subject:string,verified:unknown=true) {
  profile={sub:subject,email,email_verified:verified,given_name:'Synthetic'};
  const start=await request('/api/auth/google');expect(start.status).toBe(302);
  const state=new URL(start.headers.get('location')!).searchParams.get('state')!;
  const stateCookie=start.headers.get('set-cookie')!.split(';')[0];
  const response=await request(`/api/auth/google/callback?code=synthetic-code&state=${encodeURIComponent(state)}`,{headers:{Cookie:stateCookie}});
  if(response.status!==302||response.headers.get('location')!=='/projects')return {response,user:null};
  const match=response.headers.get('set-cookie')!.match(/scenographist_session=([^;,\s]+)/)!;
  const row=await env.DB.prepare('SELECT id FROM users WHERE google_id=?').bind(subject).first<{id:string}>();
  return {response,user:{id:row!.id,email,cookie:`${SESSION_COOKIE}=${match[1]}`} satisfies TestUser};
}
async function signed(email=seedEmail,subject=seedSubject) {
  const result=await google(email,subject);expect(result.user).not.toBeNull();return result.user!;
}
async function first() {
  env.ADMIN_BOOTSTRAP_EMAIL_SHA256=await hashToken(seedEmail);
  return signed();
}
async function count(table='admin_audit') {return (await env.DB.prepare(`SELECT count(*) n FROM ${table}`).first<{n:number}>())!.n;}
async function audited(run:()=>Promise<Response>,status:number) {
  const before=await count();const res=await run();expect(res.status).toBe(status);
  expect(await count()).toBe(before+1);
  const correlation=res.headers.get('X-Correlation-Id');expect(correlation).toBeTruthy();
  const rows=await env.DB.prepare('SELECT * FROM admin_audit WHERE correlation_id=?').bind(correlation).all();
  expect(rows.results).toHaveLength(1);
  expect(rows.results[0].outcome).toBe(status<400?'succeeded':'refused');
  expect(await res.clone().text()).not.toContain(seedEmail);
  return res;
}
async function grant(actor:TestUser,target:TestUser) {
  const response=await audited(()=>requestAs(actor,'/api/admin/grants',json('POST',{userId:target.id,reason:'Synthetic delegated operations'})),201);
  expect(await env.DB.prepare('SELECT actor_user_id,action,target,reason FROM admin_audit WHERE correlation_id=?')
    .bind(response.headers.get('X-Correlation-Id')).first()).toEqual({actor_user_id:actor.id,action:'admin.grant',target:target.id,reason:'Synthetic delegated operations'});
  return await response.json() as {id:string;userId:string};
}
async function seedGrant(actor:TestUser) {return (await env.DB.prepare('SELECT id FROM admin_grants WHERE user_id=? AND revoked_at IS NULL').bind(actor.id).first<{id:string}>())!.id;}

it('bootstraps only a matching strictly verified Google identity, once for all history',async()=>{
  env.ADMIN_BOOTSTRAP_EMAIL_SHA256=await hashToken(seedEmail);
  const password=await registerUser(seedEmail);
  expect(await count('admin_grants')).toBe(0);
  await google('different.identity@example.invalid','synthetic-other');
  await google(seedEmail,'synthetic-unverified',false);
  expect(await count('admin_grants')).toBe(0);expect(await count()).toBe(0);
  const malformed=await google(seedEmail,'synthetic-malformed','true');
  expect(malformed.user).toBeNull();expect(await count()).toBe(0);
  const admin=await signed();expect(admin.id).toBe(password.id);
  expect(await count('admin_grants')).toBe(1);expect(await count()).toBe(1);
  expect(await env.DB.prepare('SELECT action,outcome,actor_user_id,target FROM admin_audit').first()).toEqual({action:'admin.bootstrap',outcome:'succeeded',actor_user_id:admin.id,target:admin.id});
  await signed();
  expect(await count('admin_grants')).toBe(1);expect(await count()).toBe(2);
  expect(await env.DB.prepare("SELECT count(*) n FROM admin_audit WHERE action='admin.bootstrap' AND outcome='succeeded'").first()).toEqual({n:1});
  await audited(()=>requestAs(admin,'/api/admin/session'),200);
  await audited(()=>requestAs(password,'/api/admin/session'),403);
  await audited(()=>requestAs(password,'/api/%61dmin/grants'),403);
  const login=await request('/api/auth/login',json('POST',{email:seedEmail,password:'test-password-123'}));
  expect(login.status).toBe(200);expect(await login.clone().text()).not.toContain(seedEmail);
  const cookie=login.headers.getSetCookie().find(value=>value.startsWith(`${SESSION_COOKIE}=`))!.split(';')[0];
  await audited(()=>request('/api/admin/session',{headers:{Cookie:cookie}}),403);
  const unverified=await google(seedEmail,seedSubject,false);expect(unverified.user).not.toBeNull();
  await audited(()=>requestAs(unverified.user!,'/api/admin/session'),403);
});

it('rejects ordinary, anonymous, bearer and review credentials across the whole admin namespace',async()=>{
  const admin=await first();const ordinary=await registerUser('ordinary.identity@example.invalid');
  const minted=await requestAs(admin,'/api/tokens',json('POST',{label:'Synthetic token',clientKind:'other'}));
  expect(minted.status).toBe(201);const token=await minted.json() as {token:string};
  expect((await request('/api/mcp',{...json('POST',{jsonrpc:'2.0',id:1,method:'tools/list'}),headers:{Authorization:`Bearer ${token.token}`,'Content-Type':'application/json'}})).status).toBe(200);
  const project=await (await requestAs(ordinary,'/api/projects',json('POST',{title:'Synthetic review',category:'stage-design',chatType:'concept'}))).json() as {id:string};
  const scene=await (await requestAs(ordinary,`/api/projects/${project.id}/scenes`,json('POST',{title:'Synthetic take'}))).json() as {id:string};
  const created=await requestAs(ordinary,`/api/scenes/${scene.id}/review-links`,json('POST',{access:'view'}));
  expect(created.status).toBe(201);const review=await created.json() as {token:string};
  expect((await request(`/api/review/${review.token}`)).status).toBe(200);
  for(const path of ['/api/admin','/api/admin/session','/api/admin/grants','/api/admin/grants/synthetic/revoke','/api/admin/unknown','/api/%61dmin/grants','/ap%69/admin/session','/api/admin/%67rants']) {
    for(const [method,body] of [['GET',undefined],['POST',{reason:'Synthetic'}],['PUT',{}],['DELETE',undefined]] as const) {
      const init=body===undefined?{method}:json(method,body);
      await audited(()=>request(path,init),401);
      await audited(()=>requestAs(ordinary,path,init),403);
      await audited(()=>request(path,{...init,headers:{...init.headers,Authorization:`Bearer ${token.token}`}}),401);
      await audited(()=>request(`${path}?reviewToken=${review.token}`,{...init,headers:{...init.headers,'X-Review-Grant':review.token}}),401);
    }
  }
  await audited(()=>requestAs(admin,'/api/admin/session',{headers:{Authorization:`Bearer ${token.token}`}}),403);
  await audited(()=>requestAs(admin,'/api/%61dmin/grants'),200);
});

it('revokes an already-open Google session without promoting the same-user password session',async()=>{
  const owner=await first();const targetPassword=await registerUser('delegate.identity@example.invalid');
  const target=await signed(targetPassword.email,'synthetic-google-delegate');
  expect(target.id).toBe(targetPassword.id);
  const delegated=await grant(owner,target);
  await audited(()=>requestAs(target,'/api/admin/session'),200);
  await audited(()=>requestAs(targetPassword,'/api/admin/session'),403);
  await audited(()=>requestAs(owner,`/api/admin/grants/${delegated.id}/revoke`,json('POST',{reason:'Synthetic access ended'})),200);
  await audited(()=>requestAs(target,'/api/admin/session'),403);
  await audited(()=>requestAs(targetPassword,'/api/admin/session'),403);
  const replacement=await grant(owner,target);expect(replacement.id).not.toBe(delegated.id);
  await audited(()=>requestAs(target,'/api/admin/session'),200);
});

it('binds the exact session subject and rejects legacy, malformed, unverified and Twitter sessions',async()=>{
  const admin=await first();const sessionId=await hashToken(admin.cookie.split('=')[1]);
  for(const auth of [null,JSON.stringify({method:'password'}),JSON.stringify({method:'twitter',subject:'synthetic-twitter'}),
    JSON.stringify({method:'google',subject:'synthetic-other-subject',emailVerified:true}),
    JSON.stringify({method:'google',subject:seedSubject,emailVerified:false}),JSON.stringify({method:'google',subject:seedSubject})]) {
    await env.DB.prepare('UPDATE sessions SET auth_context=? WHERE id=?').bind(auth,sessionId).run();
    await audited(()=>requestAs(admin,'/api/admin/session'),403);
    expect((await requestAs(admin,'/api/auth/user')).status).toBe(200);
  }
  await signed(); // A fresh callback, not users.auth_provider, establishes authority.
});

it('requires reasons, rejects unlinked targets/unknown fields and protects unknown routes',async()=>{
  const admin=await first();const ordinary=await registerUser('unlinked.identity@example.invalid');
  for(const body of [{userId:ordinary.id},{userId:ordinary.id,reason:''},{userId:ordinary.id,reason:'Synthetic',googleSubject:seedSubject}])
    await audited(()=>requestAs(admin,'/api/admin/grants',json('POST',body)),400);
  await audited(()=>requestAs(admin,'/api/admin/grants',json('POST',{userId:ordinary.id,reason:'Synthetic'})),409);
  await audited(()=>requestAs(admin,'/api/admin/unknown'),404);
  await audited(()=>requestAs(admin,'/api/admin/grants', {...json('POST',{userId:ordinary.id,reason:'Synthetic'}),headers:{Origin:'https://untrusted.invalid','Content-Type':'application/json'}}),403);
});

it('protects the last administrator atomically and records one refusal',async()=>{
  const admin=await first(),id=await seedGrant(admin);
  await audited(()=>requestAs(admin,`/api/admin/grants/${id}/revoke`,json('POST',{reason:'Synthetic self revoke'})),409);
  expect(await env.DB.prepare('SELECT revoked_at FROM admin_grants WHERE id=?').bind(id).first()).toEqual({revoked_at:null});
  await audited(()=>requestAs(admin,'/api/admin/session'),200);
});

it('serializes competing self-revocations and preserves exactly one active grant',async()=>{
  const a=await first(),b=await signed('second.identity@example.invalid','synthetic-google-second');
  const bGrant=await grant(a,b),aId=await seedGrant(a);const before=await count();
  const results=await Promise.all([
    requestAs(a,`/api/admin/grants/${aId}/revoke`,json('POST',{reason:'Synthetic concurrent revoke'})),
    requestAs(b,`/api/admin/grants/${bGrant.id}/revoke`,json('POST',{reason:'Synthetic concurrent revoke'})),
  ]);
  expect(results.map(r=>r.status).sort()).toEqual([200,409]);expect(await count()).toBe(before+2);
  expect(await env.DB.prepare('SELECT count(*) n FROM admin_grants WHERE revoked_at IS NULL').first()).toEqual({n:1});
});

it('keeps a revoked historical bootstrap closed and redacts privileged identity responses',async()=>{
  const a=await first(),b=await signed('second.identity@example.invalid','synthetic-google-second');
  await grant(a,b);const aId=await seedGrant(a);
  await audited(()=>requestAs(b,`/api/admin/grants/${aId}/revoke`,json('POST',{reason:'Synthetic role transition'})),200);
  const before=await count();await signed();expect(await count()).toBe(before+1);
  expect(await count('admin_grants')).toBe(2);
  for(const path of ['/api/auth/user','/api/admin/grants']) {
    const result=await requestAs(b,path);expect(await result.text()).not.toContain(seedEmail);
  }
  const login=await request('/api/auth/login',json('POST',{email:seedEmail,password:'correct-horse-battery'}));
  // No password was registered in this case; never echoes identity even on refusal.
  expect(await login.text()).not.toContain(seedEmail);
});

it('makes audit rows append-only in SQL and exposes no audit mutation route',async()=>{
  const admin=await first();const original=await env.DB.prepare('SELECT * FROM admin_audit').first();
  await expect(env.DB.prepare("UPDATE admin_audit SET reason='changed'").run()).rejects.toThrow('admin_audit_append_only');
  await expect(env.DB.prepare('DELETE FROM admin_audit').run()).rejects.toThrow('admin_audit_append_only');
  await expect(env.DB.prepare('DELETE FROM admin_grants').run()).rejects.toThrow('admin_grant_history_required');
  await expect(env.DB.prepare("UPDATE admin_grants SET reason='changed'").run()).rejects.toThrow('admin_grant_immutable');
  expect(await count()).toBe(1);
  await audited(()=>requestAs(admin,'/api/admin/audit',json('DELETE',{})),404);
  expect(await env.DB.prepare('SELECT * FROM admin_audit WHERE id=?').bind(original!.id).first()).toEqual(original);
});

it('rolls back a grant when its mandatory audit cannot be committed',async()=>{
  const admin=await first(),target=await signed('delegate.identity@example.invalid','synthetic-google-delegate');
  const before=await count();
  await env.DB.prepare("CREATE TRIGGER synthetic_audit_outage BEFORE INSERT ON admin_audit BEGIN SELECT RAISE(ABORT,'synthetic_audit_outage'); END").run();
  const response=await requestAs(admin,'/api/admin/grants',json('POST',{userId:target.id,reason:'Synthetic'}));
  expect(response.status).toBe(503);expect(await count()).toBe(before);
  expect(await env.DB.prepare('SELECT count(*) n FROM admin_grants WHERE user_id=?').bind(target.id).first()).toEqual({n:0});
});

it('records Twitter callback authentication without inheriting the account Google grant',async()=>{
  const admin=await first();
  await env.DB.prepare('UPDATE users SET twitter_id=? WHERE id=?').bind('synthetic-twitter-bound',admin.id).run();
  const start=await request('/api/auth/twitter');expect(start.status).toBe(302);
  const state=new URL(start.headers.get('location')!).searchParams.get('state')!;
  const callback=await request(`/api/auth/twitter/callback?code=synthetic-x-code&state=${encodeURIComponent(state)}`,{headers:{Cookie:start.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ')}});
  expect(callback.status).toBe(302);expect(callback.headers.get('location')).toBe('/projects');
  const value=callback.headers.get('set-cookie')!.match(/scenographist_session=([^;,\s]+)/)![1];
  const twitter={...admin,cookie:`${SESSION_COOKIE}=${value}`};
  expect(await env.DB.prepare('SELECT auth_context FROM sessions WHERE id=?').bind(await hashToken(value)).first()).toEqual({auth_context:JSON.stringify({method:'twitter',subject:'synthetic-twitter-bound'})});
  await audited(()=>requestAs(twitter,'/api/admin/session'),403);
  await audited(()=>requestAs(admin,'/api/admin/session'),200);
});

it('does not bootstrap without a configured digest and serializes matching callback attempts',async()=>{
  await signed();expect(await count('admin_grants')).toBe(0);expect(await count()).toBe(0);
  env.ADMIN_BOOTSTRAP_EMAIL_SHA256=await hashToken(seedEmail);
  await Promise.all([signed(),signed()]);
  expect(await count('admin_grants')).toBe(1);expect(await count()).toBe(2);
  expect(await env.DB.prepare("SELECT count(*) n FROM admin_audit WHERE outcome='succeeded'").first()).toEqual({n:1});
});

it('creates only one active grant under duplicate concurrent submissions',async()=>{
  const admin=await first(),target=await signed('delegate.identity@example.invalid','synthetic-google-delegate');
  const before=await count();
  const responses=await Promise.all([1,2].map(()=>requestAs(admin,'/api/admin/grants',json('POST',{userId:target.id,reason:'Synthetic duplicate'}))));
  expect(responses.map(r=>r.status).sort()).toEqual([201,409]);expect(await count()).toBe(before+2);
  expect(await env.DB.prepare('SELECT count(*) n FROM admin_grants WHERE user_id=? AND revoked_at IS NULL').bind(target.id).first()).toEqual({n:1});
});

it('refuses stale authority during concurrent cross-revocation',async()=>{
  const a=await first(),b=await signed('second.identity@example.invalid','synthetic-google-second');
  const bGrant=await grant(a,b),aId=await seedGrant(a),before=await count();
  const results=await Promise.all([
    requestAs(a,`/api/admin/grants/${bGrant.id}/revoke`,json('POST',{reason:'Synthetic cross revoke'})),
    requestAs(b,`/api/admin/grants/${aId}/revoke`,json('POST',{reason:'Synthetic cross revoke'})),
  ]);
  expect(results.filter(r=>r.status===200)).toHaveLength(1);
  expect(results.some(r=>r.status===403||r.status===409)).toBe(true);
  expect(await count()).toBe(before+2);
  expect(await env.DB.prepare('SELECT count(*) n FROM admin_grants WHERE revoked_at IS NULL').first()).toEqual({n:1});
});

it('keeps callback credentials, address and bootstrap digest out of responses, logs and audit rows',async()=>{
  const logs=[vi.spyOn(console,'log'),vi.spyOn(console,'warn'),vi.spyOn(console,'error')];
  const admin=await first();
  const digest=env.ADMIN_BOOTSTRAP_EMAIL_SHA256!;
  await env.DB.prepare('UPDATE users SET first_name=NULL,last_name=NULL WHERE id=?').bind(admin.id).run();
  const project=await (await requestAs(admin,'/api/projects',json('POST',{title:'Synthetic private author',category:'stage-design',chatType:'concept'}))).json() as {id:string};
  const scene=await (await requestAs(admin,`/api/projects/${project.id}/scenes`,json('POST',{title:'Synthetic take'}))).json() as {id:string};
  const takes=await requestAs(admin,`/api/scenes/${scene.id}/takes`);
  expect(takes.status).toBe(200);
  const takeList=await takes.json() as {takes:{id:string;author:string}[]};
  expect(takeList.takes[0].author).toBe('Operator');
  const take=await requestAs(admin,`/api/takes/${takeList.takes[0].id}`);
  expect(take.status).toBe(200);expect(await take.text()).not.toContain(seedEmail);
  const response=await audited(()=>requestAs(admin,'/api/admin/session'),200);
  const account=await requestAs(admin,'/api/auth/user');
  const output=JSON.stringify({response:await response.text(),account:await account.text(),takeList,
    audit:(await env.DB.prepare('SELECT * FROM admin_audit').all()).results,logs:logs.map(spy=>spy.mock.calls)});
  for(const sensitive of [seedEmail,digest,'synthetic-access-token','synthetic-secret'])expect(output).not.toContain(sensitive);
});

it('reuses only an outer server response correlation for the audit boundary',async()=>{
  const admin=await first(),id=crypto.randomUUID();
  const outer=new Hono<AppEnv>();
  outer.use('*',async(c,next)=>{c.header('X-Correlation-Id',id);await next();});
  outer.route('/',createApp());
  const response=await audited(async()=>outer.fetch(new Request('https://example.com/api/admin/session',{headers:{Cookie:admin.cookie,'X-Correlation-Id':'untrusted-request-value'}}),env),200);
  expect(response.headers.get('X-Correlation-Id')).toBe(id);
  expect(await env.DB.prepare('SELECT count(*) n FROM admin_audit WHERE correlation_id=?').bind(id).first()).toEqual({n:1});
});

it('keeps every action/refusal when an outer Ray correlation repeats',async()=>{
  const admin=await first(),b=await signed('synthetic-b@example.invalid','synthetic-b'),c=await signed('synthetic-c@example.invalid','synthetic-c');
  const ray='230b030023ae2822-SJC',outer=new Hono<AppEnv>();
  outer.use('*',async(c,next)=>{c.header('X-Correlation-Id',ray);await next();});outer.route('/',createApp());
  async function call(path:string,status:number,body?:unknown,authenticated=true) {
    const response=await outer.fetch(new Request(`https://example.com${path}`,{
      method:body===undefined?'GET':'POST',headers:{...(authenticated?{Cookie:admin.cookie}:{}),'Content-Type':'application/json'},
      ...(body===undefined?{}:{body:JSON.stringify(body)}),
    }),env);
    expect(response.status).toBe(status);expect(response.headers.get('X-Correlation-Id')).toBe(ray);
    return response;
  }
  const before=await count();
  await call('/api/admin/session',200);await call('/api/admin/session',200);
  const firstGrant=await (await call('/api/admin/grants',201,{userId:b.id,reason:'Synthetic delegation'})).json() as {id:string};
  await call('/api/admin/grants',201,{userId:c.id,reason:'Synthetic delegation'});
  await call(`/api/admin/grants/${firstGrant.id}/revoke`,200,{reason:'Synthetic revoke'});
  await call(`/api/admin/grants/${firstGrant.id}/revoke`,409,{reason:'Synthetic duplicate'});
  await call('/api/admin/session',401,undefined,false);
  expect(await count()).toBe(before+7);
  const rows=(await env.DB.prepare('SELECT id,outcome FROM admin_audit WHERE correlation_id=?').bind(ray).all()).results;
  expect(rows).toHaveLength(7);expect(new Set(rows.map(row=>row.id)).size).toBe(7);
  expect(rows.filter(row=>row.outcome==='succeeded')).toHaveLength(5);
});

it('audits each matching bootstrap callback separately under a shared outer correlation',async()=>{
  const ray='230b030023ae2822-SJC',outer=new Hono<AppEnv>();
  outer.use('*',async(c,next)=>{c.header('X-Correlation-Id',ray);await next();});outer.route('/',createApp());
  env.ADMIN_BOOTSTRAP_EMAIL_SHA256=await hashToken(seedEmail);
  profile={sub:seedSubject,email:seedEmail,email_verified:true};
  for(let i=0;i<2;i++) {
    const start=await request('/api/auth/google');
    const state=new URL(start.headers.get('Location')!).searchParams.get('state')!;
    const cookie=start.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
    const response=await outer.fetch(new Request(`https://example.com/api/auth/google/callback?code=synthetic&state=${encodeURIComponent(state)}`,{headers:{Cookie:cookie}}),env);
    expect(response.headers.get('Location')).toBe('/projects');
  }
  expect(await count('admin_grants')).toBe(1);
  const rows=(await env.DB.prepare('SELECT id,outcome,correlation_id FROM admin_audit ORDER BY outcome').all()).results;
  expect(rows).toHaveLength(2);expect(rows.map(row=>row.outcome)).toEqual(['refused','succeeded']);
  expect(rows.every(row=>row.correlation_id===ray)).toBe(true);expect(rows[0].id).not.toBe(rows[1].id);
});
