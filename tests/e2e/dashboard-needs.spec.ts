import {expect,test,type BrowserContext,type APIResponse} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {fixtureOwner} from './fixture-auth';
import {openAllScenes,openSceneOptions} from './home';
import {localD1} from './admin-fixture';
import {avObjects} from '../fixtures/experience/av';
import type {Scene} from '../../shared/scene';
import type {DashboardScene,NeedsYou} from '../../shared/schema';

async function body(response:APIResponse){expect(response.ok(),`${response.status()} ${response.url()}`).toBe(true);return response.json();}
async function prepare(context:BrowserContext,label:string){
 const api=context.request,user=await body(await api.get('/api/auth/user'));
 const project=await body(await api.post('/api/projects',{data:{title:`${label} dashboard fixture`,category:'stage-design',chatType:'concept'}}));
 const scenes:Scene[]=[];
 for(const state of ['Failed asset','Pending review','Approved review'])scenes.push(await body(await api.post(`/api/projects/${project.id}/scenes`,{data:{title:`${label} ${state}`}})));
 return {api,user,project,label,failed:scenes[0],pending:scenes[1],approved:scenes[2]};
}
type Owner=Awaited<ReturnType<typeof prepare>>;
async function publish(owner:Owner,reviewer:BrowserContext){
 const {api,pending,approved,label}=owner;
 const {provenance,...object}=avObjects()[0];
 await body(await api.post(`/api/scenes/${pending.id}/ops`,{data:{baseRevision:pending.revision,ops:[{type:'add',object}]}}));
 const take=await body(await api.post(`/api/scenes/${pending.id}/takes`,{data:{name:`${label} review take`}}));
 const pendingLink=await body(await api.post(`/api/scenes/${pending.id}/review-links`,{data:{access:'comment',takeId:take.id}}));
 const approvedLink=await body(await api.post(`/api/scenes/${approved.id}/review-links`,{data:{access:'comment'}}));
 const decision=await body(await reviewer.request.post(`/api/review/${approvedLink.token}/decision`,{data:{decision:'approved',reviewerName:`${label} reviewer`,note:`${label} approval note`}}));
 return {pendingLink,approvedLink,decision,jobId:`dashboard-job-${crypto.randomUUID()}`};
}
async function failedJobs(pairs:[Owner,Awaited<ReturnType<typeof publish>>][]){
 // Finished fixture rows only, in the harness's disposable LOCAL D1. No job
 // creation, enqueue, retry, cancellation or provider call is performed.
 const q=(value:string)=>`'${value.replace(/'/g,"''")}'`;
 await localD1(pairs.map(([owner,seed])=>`INSERT INTO generation_jobs (id,user_id,project_id,scene_id,kind,mode,status,prompt,error) VALUES (${q(seed.jobId)},${q(owner.user.id)},${q(owner.project.id)},${q(owner.failed.id)},'object','3D','failed',${q(`${owner.label} synthetic failed asset`)},${q(`${owner.label} synthetic failure`)})`).join('; '));
}
function parity(data:NeedsYou,count:number){
 expect(data.items).toHaveLength(count);
 for(const [key,kind]of [['failedJobs','failed_job'],['reviews','review'],['comments','comment'],['decisions','decision']] as const){
  expect(data[key]).not.toBeNull();expect(data[key]!.count).toBe(data.items!.filter(item=>item.kind===kind).length);expect(data[key]!.truncated).toBe(false);
 }
 for(const item of data.items!){expect(item.text.length).toBeGreaterThan(0);expect(Number.isFinite(Date.parse(item.at))).toBe(true);}
}

for(const width of [1440,390])test(`two owners keep exactly their dashboard items and all destinations at ${width}px`,async({page,context,browser,baseURL},info)=>{
 test.setTimeout(150000);await page.setViewportSize({width,height:width===390?844:900});await page.emulateMedia({reducedMotion:'reduce'});
 await fixtureOwner(context,`dashboard-needs-a-${width}`);
 const second=await browser.newContext({baseURL,viewport:{width,height:width===390?844:900}}),reviewer=await browser.newContext({baseURL});
 try{
  const a=await prepare(context,'Owner A');
  await page.goto('/dashboard');
  // #362: zero activity folds into Scene options; the cards sit under All scenes.
  await openSceneOptions(page);await expect(page.getByTestId('needs-empty')).toHaveText('Nothing waiting on you.');
  await openAllScenes(page);await expect(page.getByTestId(`scene-card-${a.failed.id}`).getByTestId('review-state')).toHaveText('No review link');
  await fixtureOwner(second,`dashboard-needs-b-${width}`);const b=await prepare(second,'Owner B');
  const sa=await publish(a,reviewer),sb=await publish(b,reviewer);
  await failedJobs([[a,sa],[b,sb]]);
  const needs=await body(await a.api.get('/api/dashboard/needs-you')) as NeedsYou;
  const theirs=await body(await b.api.get('/api/dashboard/needs-you')) as NeedsYou;
  parity(needs,3);parity(theirs,3);
  expect(needs.items!.map(item=>[item.kind,item.sceneId,item.target,item.href]).sort()).toEqual([
   ['failed_job',a.failed.id,'queue','/queue?status=failed'],['review',a.pending.id,'review',`/studio/${a.pending.id}?review=1`],['decision',a.approved.id,'studio',`/studio/${a.approved.id}`],
  ].sort());
  expect(theirs.items!.every(item=>[b.failed.id,b.pending.id,b.approved.id].includes(item.sceneId!))).toBe(true);
  expect(needs.items!.some(item=>[b.failed.id,b.pending.id,b.approved.id].includes(item.sceneId!))).toBe(false);
  expect((await b.api.get(`/api/scenes/${a.pending.id}`)).status()).toBe(404);
  const cards=await body(await a.api.get('/api/dashboard/scenes')) as DashboardScene[];
  expect(cards).toHaveLength(3);expect(cards.find(card=>card.id===a.approved.id)!.latestReview).toBe('approved');
  const approved=cards.find(card=>card.id===a.approved.id)!;
  expect(approved.review).toMatchObject({state:'decided',decision:'approved',decidedBy:'Owner A reviewer',note:'Owner A approval note',openPins:0,outOfDatePins:0});
  await page.goto('/dashboard');await expect(page.getByTestId('needs-item')).toHaveCount(3);
  await expect(page.getByRole('list',{name:'Waiting on you'})).not.toContainText('Owner B');
  await openAllScenes(page);const approvedCard=page.getByTestId(`scene-card-${a.approved.id}`),pendingCard=page.getByTestId(`scene-card-${a.pending.id}`);
  await expect(pendingCard.getByTestId('review-state')).toHaveText('In review');await expect(approvedCard.getByTestId('review-state')).toHaveText('Approved');
  await expect(approvedCard.getByTestId('review-decision')).toContainText('Owner A reviewer');await expect(approvedCard.getByTestId('review-decision')).toContainText('Owner A approval note');
  await expect(approvedCard.getByTestId('review-decision').locator('time')).toHaveAttribute('datetime',approved.review!.decidedAt!);
  const audit=await new AxeBuilder({page}).include('section[aria-label="Needs you"]').analyze();await info.attach(`axe-needs-${width}`,{body:JSON.stringify(audit),contentType:'application/json'});expect(audit.violations).toEqual([]);
  const row=(title:string)=>page.getByTestId('needs-item').filter({hasText:title});
  const go=async(title:string,action:string)=>{const link=row(title).getByRole('link',{name:action,exact:true});await link.focus();await page.keyboard.press('Enter');};
  await go(a.pending.title,'Open review');await expect(page).toHaveURL(new RegExp(`/studio/${a.pending.id}\\?review=1$`));
  await expect(page.getByRole('dialog',{name:'Share for review'}).getByRole('heading',{name:'Review',exact:true})).toBeFocused();
  await page.goto('/dashboard');await go(a.approved.title,'Open in Studio');await expect(page).toHaveURL(new RegExp(`/studio/${a.approved.id}$`));await expect(page.getByRole('heading',{name:a.approved.title,exact:true})).toBeVisible();
  await page.goto('/dashboard');await go(a.failed.title,'Open queue');await expect(page).toHaveURL(/\/queue\?status=failed$/);await expect(page.getByLabel('Filter by status')).toHaveValue('failed');await expect(page.getByText('Owner A synthetic failure',{exact:true})).toBeVisible();await expect(page.getByText('Owner B synthetic failure',{exact:true})).toHaveCount(0);
  await page.goto('/dashboard');await openAllScenes(page);await page.getByTestId(`scene-card-${a.failed.id}`).getByRole('link',{name:'Share a take'}).click();await expect(page).toHaveURL(new RegExp(`/studio/${a.failed.id}\\?share=1$`));await expect(page.getByRole('dialog',{name:'Share for review'})).toBeVisible();
  parity(await body(await b.api.get('/api/dashboard/needs-you')) as NeedsYou,3);
  await info.attach('environment',{body:JSON.stringify({browser:browser.version(),width,providerCalls:'NONE',physicalPhone:'NOT RUN'}),contentType:'application/json'});
 }finally{await reviewer.close();await second.close();}
});

// Its own accounts: with the destinations above, one account came to more than the 100 requests it has in a minute.
for(const width of [1440,390])test(`a pin reaches only its owner and opens in the review at ${width}px`,async({page,context,browser,baseURL},info)=>{
 test.setTimeout(150000);await page.setViewportSize({width,height:width===390?844:900});await page.emulateMedia({reducedMotion:'reduce'});
 await fixtureOwner(context,`dashboard-pin-a-${width}`);
 const second=await browser.newContext({baseURL,viewport:{width,height:width===390?844:900}}),reviewer=await browser.newContext({baseURL});
 try{
  await fixtureOwner(second,`dashboard-pin-b-${width}`);
  const a=await prepare(context,'Owner A'),b=await prepare(second,'Owner B');
  const sa=await publish(a,reviewer),sb=await publish(b,reviewer);
  await failedJobs([[a,sa],[b,sb]]);
  await body(await reviewer.request.post(`/api/review/${sa.pendingLink.token}/comments`,{data:{authorName:'Owner A reviewer',body:'Owner A spatial pin',objectId:'screen',anchor:{x:0,y:0,z:0}}}));
  const current=await body(await a.api.get(`/api/scenes/${a.pending.id}`));
  await body(await a.api.post(`/api/scenes/${a.pending.id}/ops`,{data:{baseRevision:current.revision,ops:[{type:'move',id:'screen',position:{x:1,y:2,z:0}}]}}));
  await body(await a.api.post(`/api/scenes/${a.pending.id}/takes`,{data:{name:'Owner A revised pin take'}}));
  const withPin=await body(await a.api.get('/api/dashboard/needs-you')) as NeedsYou;parity(withPin,4);
  const pinItem=withPin.items!.find(item=>item.kind==='comment')!;expect(pinItem).toMatchObject({sceneId:a.pending.id,target:'review',href:`/studio/${a.pending.id}?review=1`});
  await page.goto('/dashboard');await openAllScenes(page);await expect(page.getByTestId(`scene-card-${a.pending.id}`).getByTestId('review-pins')).toHaveText(' · 1 open pin · 1 out of date');
  await page.getByTestId('needs-item').filter({hasText:'Owner A spatial pin'}).getByRole('link',{name:'Open review'}).click();await expect(page.getByRole('dialog',{name:'Share for review'})).toContainText('Owner A spatial pin');
  const otherPage=await second.newPage();await otherPage.goto('/dashboard');await expect(otherPage.getByTestId('needs-item')).toHaveCount(3);await expect(otherPage.getByRole('list',{name:'Waiting on you'})).not.toContainText('Owner A');
  parity(await body(await b.api.get('/api/dashboard/needs-you')) as NeedsYou,3);
  await info.attach('environment',{body:JSON.stringify({browser:browser.version(),width,providerCalls:'NONE',physicalPhone:'NOT RUN'}),contentType:'application/json'});
 }finally{await reviewer.close();await second.close();}
});
