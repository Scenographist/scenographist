import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { localD1, seedOperator } from './admin-fixture';
import { fixtureOwner } from './fixture-auth';
import type { Overview } from '../../client/src/components/admin/api';

test.use({ timezoneId: 'UTC' });

const key = async (page: Page, role: 'button'|'link', name: string) => { const target=page.getByRole(role,{name,exact:true});await target.focus();await target.press('Enter'); };
const q = (s:string) => `'${s.replace(/'/g,"''")}'`;
async function axe(page:Page,label:string,info:TestInfo) {
  await page.evaluate(async()=>{await document.fonts.ready;await new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));});
  const result=await new AxeBuilder({page}).analyze();
  await info.attach(`axe-${label}`,{body:JSON.stringify(result),contentType:'application/json'});
  expect(result.violations.map(v=>({id:v.id,targets:v.nodes.map(n=>n.target)})),label).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),`${label} overflow`).toBe(true);
}
async function command(page:Page,name:string) {
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByPlaceholder('Find a command')).toBeFocused();await page.keyboard.type(name);
  const option=page.getByRole('option',{name:new RegExp(name)});await expect(option).toHaveAttribute('aria-selected','true');await page.keyboard.press('Enter');
}

for(const width of [1440,390]) test(`read-only console uses real #126/#128 data, filters and denial after cached navigation at ${width}px`,async({page,context,browser,baseURL},info)=>{
  test.setTimeout(150_000);await page.setViewportSize({width,height:width===390?844:900});await page.emulateMedia({reducedMotion:'reduce'});
  const {operator}=await seedOperator(context,baseURL!);const suffix=operator.id.slice(-8),correlation=`read-only-${suffix}`;
  const start=Math.floor(Date.now()/60_000)*60_000-10*60_000,end=start+60_000;
  const insert=(id:string,at:number)=>`INSERT INTO admin_audit(id,at,actor_user_id,action,target,reason,outcome,correlation_id) VALUES(${q(`readonly-${suffix}-${id}`)},${q(new Date(at).toISOString())},${q(operator.id)},'admin.grant',${q(`fixture-target-${id}`)},'Synthetic console fixture','success',${q(correlation)})`;
  const rows=Array.from({length:52},(_,i)=>insert(String(i),start+i*1000));
  // Independent boundary controls: lower bound inclusive, upper exclusive.
  rows.push(insert('before',start-1),insert('at-upper',end));
  rows.push(`INSERT INTO request_errors(correlation_id,at,route,status,duration_ms) VALUES(${q(correlation)},${q(new Date().toISOString())},'/api/generation',502,1840)`);
  await localD1(rows.join('; '));
  const responses:{method:string;path:string;status:number}[]=[];
  page.on('response',r=>{const u=new URL(r.url());if(u.pathname.startsWith('/api/admin/'))responses.push({method:r.request().method(),path:u.pathname+u.search,status:r.status()});});
  const ready=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/admin/overview');await page.goto('/admin');
  const actual=await (await ready).json() as Overview;await expect(page.getByTestId('admin-sections')).toBeVisible();
  expect(actual.contractVersion).toBe(3);
  // #149: phones have no rail; Operations is in the breadcrumb's workspace chooser.
  if(width===390)await key(page,'button','Workspace: Operations. Switch workspace');
  // The rail's link on desktop; the chooser's row on phones.
  await expect(page.getByTestId(width===390?'link-workspace-operations':'link-operations')).toBeVisible();
  if(width===390)await page.keyboard.press('Escape');
  for(const [id,s]of Object.entries(actual.sections)){
    const card=page.getByTestId(`admin-section-${id}`);await expect(card.getByTestId('section-status')).toHaveText(s!.status);
    if(s!.status==='unavailable'){await expect(card.getByTestId('section-reason')).toContainText(s!.reason!);await expect(card.locator('dl')).toHaveCount(0);}
  }
  await axe(page,`real-overview-${width}`,info);await info.attach(`real-overview-${width}`,{body:await page.screenshot(),contentType:'image/png'});
  await page.getByLabel('Correlation id',{exact:true}).focus();await page.keyboard.type(correlation);await key(page,'button','Open incident');
  await expect(page.getByRole('heading',{name:`Incident ${correlation}`,exact:true})).toBeFocused();await expect(page.getByTestId('admin-incident')).toContainText('1,840 ms');
  await axe(page,`real-incident-${width}`,info);await key(page,'link','Back to overview');
  await expect(page.getByRole('link',{name:`Incident ${correlation}`,exact:true})).toBeFocused();
  await key(page,'link','Audit history');await expect(page.getByRole('heading',{name:'Audit history',exact:true})).toBeVisible();
  await command(page,'Focus audit filters');await expect(page.getByLabel('Actor user id',{exact:true})).toBeFocused();
  await page.keyboard.type(operator.id);await page.keyboard.press('Tab');await page.keyboard.type('admin.grant');
  const from=new Date(start).toISOString().slice(0,16),to=new Date(end).toISOString().slice(0,16);
  await page.getByLabel('From (local time)').fill(from);await page.getByLabel('To (local time)').fill(to);
  const filtered=page.waitForResponse(r=>{const u=new URL(r.url());return u.pathname==='/api/admin/audit'&&u.searchParams.get('actor')===operator.id&&!u.searchParams.has('cursor');});
  await key(page,'button','Apply filters');const read=await filtered;expect(read.status()).toBe(200);
  const request=new URL(read.url());expect(request.searchParams.get('action')).toBe('admin.grant');
  expect(request.searchParams.get('from')).toBe(new Date(start).toISOString());expect(request.searchParams.get('to')).toBe(new Date(end).toISOString());
  await expect(page.getByTestId('admin-audit-row')).toHaveCount(50);await key(page,'button','Load more');await expect(page.getByTestId('admin-audit-row')).toHaveCount(52);
  await axe(page,`real-filtered-audit-${width}`,info);
  await command(page,'Clear audit filters');await expect(page.getByLabel('Actor user id',{exact:true})).toHaveValue('');await expect(page.getByLabel('Actor user id',{exact:true})).toBeFocused();
  // Switch only the browser cookie to another legitimate local account,
  // without remounting the SPA. The old role hint/cache must grant nothing.
  const ordinary=await browser.newContext();await fixtureOwner(ordinary,`readonly-cache-${width}`);
  await context.clearCookies();await context.addCookies(await ordinary.cookies());await ordinary.close();
  let release!:()=>void, reached!:()=>void;const held=new Promise<void>(resolve=>{release=resolve;});const started=new Promise<void>(resolve=>{reached=resolve;});
  await page.route('**/api/admin/overview',async route=>{reached();await held;await route.continue();},{times:1});
  const before=responses.length;const refusal=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/admin/overview'&&r.status()===403);
  await key(page,'link','Overview');await started;
  await expect(page.getByTestId('admin-loading')).toBeVisible();await expect(page.getByTestId('admin-sections')).toHaveCount(0);
  release();await refusal;await expect(page.getByTestId('admin-denied')).toBeVisible();await expect(page.getByTestId('link-operations')).toHaveCount(0);
  expect(responses.slice(before).map(r=>r.status)).toEqual([403]);await expect(page.getByRole('navigation',{name:'Operations views'})).toHaveCount(0);
  await axe(page,`real-denied-${width}`,info);
  await page.keyboard.press('ControlOrMeta+k');await expect(page.getByRole('option',{name:/Open Operations|Refresh Operations|audit filters/})).toHaveCount(0);await page.keyboard.press('Escape');
  expect(responses.every(r=>r.method==='GET')).toBe(true);
  await info.attach(`read-only-http-${width}`,{body:JSON.stringify(responses),contentType:'application/json'});
});

for(const width of [1440,390]) test(`fixture loading, stale, partial, recovered, empty and retry states are honest at ${width}px`,async({page,context,baseURL},info)=>{
  test.setTimeout(150_000);await page.setViewportSize({width,height:width===390?844:900});await page.emulateMedia({reducedMotion:'reduce'});await seedOperator(context,baseURL!);
  const actual=await (await context.request.get('/api/admin/overview')).json() as Overview;
  const current=new Date().toISOString(),old=new Date(Date.now()-2*3600_000).toISOString();
  let payload:Overview={...actual,generatedAt:current,sections:{...actual.sections,
    api:{status:'degraded',asOf:current,sourceAsOf:old,reason:'no telemetry in the last 60 minutes',data:{windowMinutes:60,requests:null,errors5xx:null,errors4xx:null,p50Ms:null,maxMs:null,byRoute:null,recentErrors:[]}},
    queue:{status:'unavailable',asOf:current,sourceAsOf:null,reason:'Synthetic queue source unavailable',data:{workloads:[{workload:'generation',queued:987654,running:0,oldestQueuedSeconds:0,failedLast24h:0,succeededLast24h:0}]}},
    usage:{...actual.sections.usage!,asOf:old},
  }};
  let release!:()=>void;const hold=new Promise<void>(resolve=>{release=resolve;});let failed=false;
  await page.route('**/api/admin/overview',async route=>{await hold;await route.fulfill(failed?{status:503,json:{error:'Synthetic source unavailable'}}:{json:payload});});
  await page.goto('/admin');await expect(page.getByTestId('admin-loading')).toBeVisible();await axe(page,`fixture-loading-${width}`,info);release();
  const queue=page.getByTestId('admin-section-queue'),api=page.getByTestId('admin-section-api');
  await expect(queue.getByTestId('section-reason')).toHaveText('Reason: Synthetic queue source unavailable');await expect(queue.locator('dl')).toHaveCount(0);await expect(queue).not.toContainText('987,654');
  await expect(api).toContainText('not measured');await expect(api.getByTestId('section-source')).toContainText('newest data 2 h ago');await expect(page.getByTestId('admin-section-usage').getByTestId('section-stale')).toBeVisible();
  await axe(page,`fixture-partial-stale-${width}`,info);await info.attach(`fixture-partial-stale-${width}`,{body:await page.screenshot(),contentType:'image/png'});
  payload={...actual,generatedAt:new Date().toISOString(),sections:{...actual.sections,
    api:{status:'ok',asOf:new Date().toISOString(),sourceAsOf:new Date().toISOString(),reason:null,data:{windowMinutes:60,requests:0,errors5xx:0,errors4xx:0,p50Ms:null,maxMs:null,byRoute:[],recentErrors:[]}},
    queue:{status:'ok',asOf:new Date().toISOString(),sourceAsOf:null,reason:null,data:{workloads:[]}}}};
  await command(page,'Refresh Operations overview');await expect(queue.getByTestId('section-recovered')).toHaveText('recovered');await expect(page.getByTestId('admin-refresh-status')).toContainText('recovered: API, Queue');await axe(page,`fixture-recovered-${width}`,info);
  failed=true;await key(page,'button','Refresh');await expect(page.getByTestId('admin-failed')).toBeVisible();await expect(page.getByText('Showing the figures from the last successful load.')).toBeVisible();await axe(page,`fixture-refresh-failed-${width}`,info);
  failed=false;await key(page,'button','Retry');await expect(page.getByTestId('admin-failed')).toHaveCount(0);
  await page.route('**/api/admin/audit*',route=>route.fulfill({json:{entries:[],nextCursor:null}}));await key(page,'link','Audit history');await expect(page.getByTestId('admin-audit-empty')).toHaveText('No audit entries have been recorded yet.');await axe(page,`fixture-empty-${width}`,info);
  await page.getByLabel('From (local time)').fill('2026-12-09T12:00');await page.getByLabel('To (local time)').fill('2026-12-08T12:00');await key(page,'button','Apply filters');
  await expect(page.getByRole('alert')).toContainText('From must be earlier than To');await expect(page.getByLabel('From (local time)')).toBeFocused();await axe(page,`fixture-range-error-${width}`,info);
  let incident:'missing'|'failed'|'ready'='missing';
  await page.route('**/api/admin/incidents/readonly-fixture',route=>route.fulfill(incident==='missing'?{status:404,json:{error:'Not found'}}:incident==='failed'?{status:503,json:{error:'Synthetic source unavailable'}}:{json:{correlationId:'readonly-fixture',route:'/api/generation',status:502,at:current,durationMs:1840,job:null,export:null}}));
  await page.goto('/admin/incidents/readonly-fixture');await expect(page.getByTestId('admin-incident-missing')).toBeVisible();await axe(page,`fixture-incident-missing-${width}`,info);
  incident='failed';await page.reload();await expect(page.getByTestId('admin-failed')).toBeVisible();await axe(page,`fixture-incident-failed-${width}`,info);
  incident='ready';await key(page,'button','Retry');await expect(page.getByTestId('admin-incident')).toContainText('1,840 ms');await axe(page,`fixture-incident-retry-${width}`,info);
});
