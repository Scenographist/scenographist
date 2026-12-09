import {expect,test,type BrowserContext} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {PerspectiveCamera,Vector3} from 'three';
import {fixtureOwner} from './fixture-auth';
import {savedPreset} from '../fixtures/experience/saved-preset';
import {avObjects} from '../fixtures/experience/av';
import {experienceOp,reorderExperienceStops} from '../../shared/lens/experience/saved';
import type {Scene} from '../../shared/scene';

async function fixture(context:BrowserContext, key:string, expiresInHours?:number,reordered=true,password?:string) {
 await fixtureOwner(context,key);const api=context.request;
 const project=await(await api.post('/api/projects',{data:{title:'Synthetic three-stop review',category:'stage-design',chatType:'concept'}})).json();
 const scene=await(await api.post(`/api/projects/${project.id}/scenes`,{data:{title:'Three-room review',bounds:{width:20,depth:20,height:8}}})).json() as Scene;
 const plan=savedPreset(scene);
 expect((await api.post(`/api/scenes/${scene.id}/ops`,{data:{baseRevision:scene.revision,ops:[...avObjects().map(({provenance,...object})=>({type:'add',object})),experienceOp(plan)]}})).status()).toBe(200);
 const sourceTake=await(await api.post(`/api/scenes/${scene.id}/takes`,{data:{name:'Source three-stop take'}})).json();
 const source=await(await api.post(`/api/scenes/${scene.id}/review-links`,{data:{access:'comment',takeId:sourceTake.id,...(expiresInHours?{expiresInHours}:{})}})).json();
 const current=await(await api.get(`/api/scenes/${scene.id}`)).json() as Scene;
 const revisedPlan=reordered?reorderExperienceStops(plan,'route-journey',['stop-arrival','stop-return','stop-immersive']):structuredClone(plan);
 revisedPlan.zones[1].outline=revisedPlan.zones[1].outline.map(p=>({x:p.x+2,z:p.z}));
 expect((await api.post(`/api/scenes/${scene.id}/ops`,{data:{baseRevision:current.revision,ops:[experienceOp(revisedPlan)]}})).status()).toBe(200);
 const revisedTake=await(await api.post(`/api/scenes/${scene.id}/takes`,{data:{name:'Revised three-stop take'}})).json();
 const revised=await(await api.post(`/api/scenes/${scene.id}/review-links`,{data:{access:'view',takeId:revisedTake.id,...(password?{password}:{})}})).json();
 return {api,scene,source,sourceTake,revised,revisedTake};
}
const stop=(page:any,id:string)=>page.locator(`[data-review-stop="${id}"]`);
async function compare(page:any,path:string,password?:string){const summary=page.getByText('Compare a revised take',{exact:true});if(!await summary.evaluate((el:HTMLElement)=>el.parentElement!.hasAttribute('open')))await summary.click();await page.getByLabel('Revised take review link',{exact:true}).fill(path);await page.getByRole('button',{name:'Compare take',exact:true}).click();if(password){await expect.poll(async()=>await page.getByRole('region',{name:'Take comparison',exact:true}).isVisible()||await page.getByLabel('Revised review password',{exact:true}).isVisible()).toBe(true);if(await page.getByLabel('Revised review password',{exact:true}).isVisible()){await page.getByLabel('Revised review password',{exact:true}).fill(password);await page.getByRole('button',{name:'Retry comparison',exact:true}).click();}}await expect(page.getByRole('region',{name:'Take comparison',exact:true})).toBeVisible();}

for(const width of [1440,390])test(`three-stop source comment follows stable identity into a revised take at ${width}px`,async({browser,context,baseURL},info)=>{
 test.setTimeout(120000);const f=await fixture(context,`journey-review-${width}`,undefined,width===390,width===390?'synthetic-comparison-password':undefined);const revisedNumber=width===390?3:2;
 const reviewer=await browser.newContext({baseURL,viewport:{width,height:width===390?844:900},reducedMotion:'reduce'});
 try{
  const page=await reviewer.newPage();const cameras:any[]=[];page.on('websocket',ws=>ws.on('framesent',({payload})=>{if(typeof payload==='string'){const event=JSON.parse(payload);if(event.camera)cameras.push(event.camera);}}));
  await page.goto(f.source.path);await page.getByLabel('Your name',{exact:true}).fill('Synthetic reviewer');
  await stop(page,'stop-arrival').focus();await page.keyboard.press('ArrowRight');await expect(stop(page,'stop-immersive')).toHaveAttribute('aria-current','step');
  await expect.poll(()=>cameras.at(-1)?.target.x).toBeCloseTo(6,1);
  await expect.poll(async()=>{
    const pose=cameras.at(-1),box=await page.getByLabel('Scene viewport',{exact:true}).locator('canvas').boundingBox();if(!pose||!box)return false;
    const camera=new PerspectiveCamera(pose.fov??45,box.width/box.height,.01,10000);
    camera.position.set(pose.position.x,pose.position.y,pose.position.z);camera.lookAt(pose.target.x,pose.target.y,pose.target.z);camera.updateMatrixWorld();
    return [[5,-3],[7,-3],[7,-1],[5,-1]].every(([x,z])=>{const p=new Vector3(x,.04,z).project(camera);return Math.abs(p.x)<1&&Math.abs(p.y)<1;});
  }).toBe(true);
  if(width===390){await page.getByRole('button',{name:/^Comments \(/}).click();await expect(page.getByLabel('Source comment threads',{exact:true})).toBeFocused();}
  await expect(page.getByLabel('Journey stop to comment on')).toHaveValue('stop-immersive');
  await page.getByLabel('Comment on journey stop',{exact:true}).fill('Stop two needs a clearer arrival cue');
  await page.getByRole('button',{name:'Comment on stop',exact:true}).click();
  await expect(page.locator('article')).toContainText('Stop two needs a clearer arrival cue');
  const sourceAxe=await new AxeBuilder({page}).analyze();await info.attach(`axe-review-source-${width}`,{body:JSON.stringify(sourceAxe),contentType:'application/json'});expect(sourceAxe.violations.map(v=>({id:v.id,targets:v.nodes.map(n=>n.target)}))).toEqual([]);expect(sourceAxe.incomplete.filter(v=>['aria-prohibited-attr','aria-required-children','aria-valid-attr-value'].includes(v.id)).map(v=>v.id)).toEqual([]);
  const before=await(await reviewer.request.get(`/api/review/${f.source.token}/comments`)).json();expect(before.threads[0].stopId).toBe('stop-immersive');
  if(width===390){await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.getByRole('button',{name:/^Comments \(/})).toBeFocused();}
  await compare(page,f.revised.path,width===390?'synthetic-comparison-password':undefined);await expect(stop(page,'stop-immersive')).toHaveText(`${revisedNumber}. Immersive room / Exit · Selected`);
  const comparison=page.getByRole('region',{name:'Take comparison',exact:true});await expect(comparison).toContainText(`Compared stop ${revisedNumber}`);
  await expect(comparison).toContainText('Source three-stop take');await expect(comparison).toContainText('Revised three-stop take');
  if(width===390){await page.getByRole('button',{name:/^Comments \(/}).click();await expect(page.getByLabel('Source comment threads',{exact:true})).toBeFocused();}
  await expect(page.getByTestId('compared-stop-thread')).toContainText(`Compared take: stop ${revisedNumber}`);
  await expect(page.locator('article')).toContainText('Stop 2 · Immersive room / Exit');
  await expect(page.locator('article')).toContainText('Stop two needs a clearer arrival cue');
  await expect(page.getByRole('button',{name:'Comment on stop',exact:true})).toBeDisabled();
  if(width===390){await page.keyboard.press('Escape');await expect(page.getByRole('dialog')).toHaveCount(0);await expect(page.getByRole('button',{name:/^Comments \(/})).toBeFocused();}
  await page.getByRole('button',{name:'Return to source take',exact:true}).focus();await page.keyboard.press('Enter');
  await expect(stop(page,'stop-immersive')).toBeFocused();await expect(stop(page,'stop-immersive')).toHaveText('2. Immersive room / Exit · Selected');
  const after=await(await reviewer.request.get(`/api/review/${f.source.token}/comments`)).json();expect(after.threads).toEqual(before.threads);
  const sourceSnapshot=await(await f.api.get(`/api/takes/${f.sourceTake.id}`)).json();expect(sourceSnapshot.snapshot.settings['lens-experience'].routes[0].stopIds).toEqual(['stop-arrival','stop-immersive','stop-return']);
  await compare(page,f.revised.path,width===390?'synthetic-comparison-password':undefined);
  const axe=await new AxeBuilder({page}).analyze();await info.attach(`axe-review-comparison-${width}`,{body:JSON.stringify(axe),contentType:'application/json'});expect(axe.violations.map(v=>({id:v.id,targets:v.nodes.map(n=>n.target)}))).toEqual([]);expect(axe.incomplete.filter(v=>['aria-prohibited-attr','aria-required-children','aria-valid-attr-value'].includes(v.id)).map(v=>v.id)).toEqual([]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await info.attach(`private-review-comparison-${width}`,{body:await page.screenshot(),contentType:'image/png'});
  await info.attach('environment',{body:JSON.stringify({browser:browser.version(),physicalPhone:'NOT RUN',spokenAssistiveTechnology:'NOT RUN'}),contentType:'application/json'});
 }finally{await reviewer.close();}
});

test('revoking either comparison capability removes its data on an already-open phone without navigation',async({browser,context,baseURL})=>{
 const f=await fixture(context,'journey-review-revoke');const reviewer=await browser.newContext({baseURL,viewport:{width:390,height:844}});
 try{const page=await reviewer.newPage();let leases=0,navigations=0;page.on('websocket',ws=>ws.on('framereceived',({payload})=>{if(typeof payload==='string'&&JSON.parse(payload).type==='presence-state')leases++;}));
 await page.goto(f.source.path);await stop(page,'stop-immersive').click();await compare(page,f.revised.path);await expect.poll(()=>leases).toBe(2);
 page.on('framenavigated',frame=>{if(frame===page.mainFrame())navigations++;});
 expect((await f.api.delete(`/api/review-links/${f.revised.link.id}`)).status()).toBe(204);
 await expect(page.getByRole('region',{name:'Take comparison'})).toHaveCount(0);await expect(page.getByRole('alert')).toContainText(/revoked/i);
 expect((await reviewer.request.get(`/api/review/${f.revised.token}`)).status()).toBe(410);
 await expect(stop(page,'stop-immersive')).toHaveText('2. Immersive room / Exit · Selected');
 expect((await f.api.delete(`/api/review-links/${f.source.link.id}`)).status()).toBe(204);
 await expect(page.getByRole('heading',{name:"This review link can't be opened",exact:true})).toBeVisible();
 await expect(page.getByLabel('Scene viewport')).toHaveCount(0);await expect(page.getByRole('navigation',{name:'Journey walkthrough'})).toHaveCount(0);expect(navigations).toBe(0);
 }finally{await reviewer.close();}
});

test('expiry closes the already-open phone including a separately authorized revised snapshot',async({browser,context,baseURL})=>{
 const f=await fixture(context,'journey-review-expire',18/3600);const reviewer=await browser.newContext({baseURL,viewport:{width:390,height:844}});
 try{const page=await reviewer.newPage();await page.goto(f.source.path);await compare(page,f.revised.path);let navigations=0;page.on('framenavigated',frame=>{if(frame===page.mainFrame())navigations++;});
 await expect(page.getByRole('alert')).toContainText(/expired/i,{timeout:25000});await expect(page.getByLabel('Scene viewport')).toHaveCount(0);await expect(page.getByRole('region',{name:'Take comparison'})).toHaveCount(0);expect(navigations).toBe(0);
 expect((await reviewer.request.get(`/api/review/${f.source.token}`)).status()).toBe(410);
 }finally{await reviewer.close();}
});
