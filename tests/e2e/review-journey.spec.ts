import {expect,test,type BrowserContext,type WebSocketRoute} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {PerspectiveCamera,Vector3} from 'three';
import {fixtureOwner} from './fixture-auth';
import {savedPreset} from '../fixtures/experience/saved-preset';
import {avObjects} from '../fixtures/experience/av';
import {experienceOp,reorderExperienceStops} from '../../shared/lens/experience/saved';
import { emptyScore, PLAYBACK_SETTINGS_KEY, type Score } from '../../shared/playback/score';
import { framesToTicks } from '../../shared/playback/ticks';
import type {Scene} from '../../shared/scene';

async function fixture(context:BrowserContext, key:string, expiresInHours?:number,reordered=true,password?:string,scores?:{source:Score;revised:Score}) {
 await fixtureOwner(context,key);const api=context.request;
 const project=await(await api.post('/api/projects',{data:{title:'Synthetic three-stop review',category:'stage-design',chatType:'concept'}})).json();
 const scene=await(await api.post(`/api/projects/${project.id}/scenes`,{data:{title:'Three-room review',bounds:{width:20,depth:20,height:8}}})).json() as Scene;
 const plan=savedPreset(scene);
 const scoreOp = (value: Score) => ({ type: 'set scene setting', key: PLAYBACK_SETTINGS_KEY, value });
 expect((await api.post(`/api/scenes/${scene.id}/ops`,{data:{baseRevision:scene.revision,ops:[...avObjects().map(({provenance,...object})=>({type:'add',object})),experienceOp(plan),...(scores ? [scoreOp(scores.source)] : [])]}})).status()).toBe(200);
 const sourceTake=await(await api.post(`/api/scenes/${scene.id}/takes`,{data:{name:'Source three-stop take'}})).json();
 const source=await(await api.post(`/api/scenes/${scene.id}/review-links`,{data:{access:'comment',takeId:sourceTake.id,...(expiresInHours?{expiresInHours}:{})}})).json();
 const current=await(await api.get(`/api/scenes/${scene.id}`)).json() as Scene;
 const revisedPlan=reordered?reorderExperienceStops(plan,'route-journey',['stop-arrival','stop-return','stop-immersive']):structuredClone(plan);
 revisedPlan.zones[1].outline=revisedPlan.zones[1].outline.map(p=>({x:p.x+2,z:p.z}));
 expect((await api.post(`/api/scenes/${scene.id}/ops`,{data:{baseRevision:current.revision,ops:[experienceOp(revisedPlan),...(scores ? [scoreOp(scores.revised)] : [])]}})).status()).toBe(200);
 const revisedTake=await(await api.post(`/api/scenes/${scene.id}/takes`,{data:{name:'Revised three-stop take'}})).json();
 const revised=await(await api.post(`/api/scenes/${scene.id}/review-links`,{data:{access:scores ? 'comment' : 'view',takeId:revisedTake.id,...(password?{password}:{})}})).json();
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

test('a cue-only comment survives retry and reconnect and compares the saved instant at a new rate', async ({ browser, context, baseURL }) => {
  test.setTimeout(120_000);
  const source = emptyScore();
  const tick = framesToTicks(37, source.frameRate);
  source.cues = [{ id: 'opening-bell', label: 'Opening bell', order: 0, trigger: { type: 'time', at: tick }, changes: [] }];
  const revisedRate = { num: 30, den: 1 };
  const revised: Score = {
    ...source, frameRate: revisedRate,
    cues: [{ ...source.cues[0], trigger: { type: 'time', at: framesToTicks(50, revisedRate) } }],
  };
  const f = await fixture(context, 'journey-review-cue', undefined, true, undefined, { source, revised });
  const reviewer = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  try {
    const page = await reviewer.newPage();
    const loseAcknowledgement = () => page.route(new RegExp(`/api/review/${f.source.token}/comments$`), async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      expect((await route.fetch()).status()).toBe(201);
      await route.abort('failed');
    }, { times: 1 });
    const sockets: WebSocketRoute[] = [];
    await page.routeWebSocket(new RegExp(`/api/review/${f.source.token}/live`), (socket) => {
      const server = socket.connectToServer();
      server.onMessage((message) => {
        if (typeof message === 'string' && JSON.parse(message).type === 'presence-state') sockets.push(socket);
        socket.send(message);
      });
    });
    const beforeB = await reviewer.request.post(`/api/review/${f.revised.token}/decision`, {
      data: { decision: 'changes_requested', note: 'Keep the later fade for review', reviewerName: 'Revised take reviewer' },
    });
    expect(beforeB.status()).toBe(201);
    const decisionB = await beforeB.json();

    await page.goto(f.source.path);
    await page.getByLabel('Your name').fill('Cue reviewer');
    await expect.poll(() => sockets.length).toBe(1);
    await stop(page, 'stop-immersive').click();
    await page.getByRole('button', { name: /^Comments \(/ }).click();
    await page.getByText('Comment on a cue', { exact: true }).click();
    await page.getByLabel('Cue to comment on').selectOption('opening-bell');
    await page.getByLabel('Comment on cue', { exact: true }).fill('Opening bell timing');
    await loseAcknowledgement();
    await page.getByRole('button', { name: 'Post cue comment' }).click();
    const retry = page.getByRole('button', { name: 'Retry cue comment' });
    await expect(retry).toBeVisible();
    for (let attempt = 0; attempt < 2; attempt++) {
      await sockets[attempt].close({ code: 1012 });
      await expect.poll(() => sockets.length).toBe(attempt + 2);
      await expect(page.getByLabel('Comment on cue', { exact: true })).toHaveValue('Opening bell timing');
    }
    const replay = page.waitForResponse((response) => response.request().method() === 'POST' && response.url().endsWith('/comments'));
    await retry.click();
    expect(await (await replay).json()).toMatchObject({ replayed: true });
    await expect(page.getByTestId('cue-comment-position')).toContainText('Opening bell · 00:00:01:12 at 25 fps');
    const reply = page.getByLabel('Reply to comment');
    await reply.fill('Keep this timing');
    await loseAcknowledgement();
    await page.getByRole('button', { name: 'Reply', exact: true }).click();
    await expect(reply).toHaveValue('Keep this timing');
    await page.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(reply).toHaveValue('');
    const before = await (await reviewer.request.get(`/api/review/${f.source.token}/comments`)).json();
    expect(before.threads).toHaveLength(1);
    expect(before.threads[0]).toMatchObject({
      stopId: null,
      playback: { takeId: f.sourceTake.id, sceneRevision: f.sourceTake.sceneRevision, cueId: 'opening-bell', tick, frameRate: source.frameRate },
      replies: [{ body: 'Keep this timing' }],
    });
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await compare(page, f.revised.path);
    await expect(stop(page, 'stop-immersive')).toHaveText('3. Immersive room / Exit · Selected');
    await expect(page.getByRole('region', { name: 'Decision' })).toContainText('Comparison is read only.');
    await page.getByRole('button', { name: /^Comments \(/ }).click();
    await expect(page.getByTestId('compared-cue-time')).toHaveText('Compared time 00:00:01:14 at 30 fps.');
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Return to source take' }).click();
    await page.getByRole('button', { name: 'Approve', exact: true }).click();
    await expect(page.getByRole('region', { name: 'Decision' })).toContainText('Approved by Cue reviewer');
    const afterB = await (await reviewer.request.get(`/api/review/${f.revised.token}/comments`)).json();
    expect(afterB.decisions).toEqual([decisionB]);
    const afterA = await (await reviewer.request.get(`/api/review/${f.source.token}/comments`)).json();
    expect(afterA.threads).toEqual(before.threads);
  } finally {
    await reviewer.close();
  }
});

for (const [width, height] of [[1440, 900], [1024, 768], [390, 844]])
  test(`the client's answer says what it covers and can be changed at ${width}px`, async ({ browser, context, baseURL }, info) => {
    test.setTimeout(120_000);
    const f = await fixture(context, `journey-review-answer-${width}`, 24 * 30);
    const reviewer = await browser.newContext({ baseURL, viewport: { width, height }, reducedMotion: 'reduce' });
    try {
      const page = await reviewer.newPage();
      const settled = async (name: string) => {
        expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await info.attach(name, { body: await page.screenshot({ path: info.outputPath(`${name}.png`) }), contentType: 'image/png' });
      };
      await page.goto(f.source.path);
      await expect(page.getByText(/^This link works until \S/)).toBeVisible();
      await page.getByLabel('Your name', { exact: true }).fill('Kim');
      const bar = page.getByRole('region', { name: 'Decision' });
      // A cancelled request leaves nothing behind for the approval.
      await bar.getByRole('button', { name: 'Request changes', exact: true }).click();
      await bar.getByLabel('Requested changes').fill('Cancelled words');
      await bar.getByRole('button', { name: 'Cancel', exact: true }).click();
      await bar.getByRole('button', { name: 'Approve', exact: true }).focus();
      await page.keyboard.press('Enter');
      await expect(bar.getByRole('status')).toHaveText('Approved by Kim. This is for Source three-stop take only; a later take needs a new answer.');
      await expect(bar).toBeFocused();
      await settled(`review-approved-${width}`);
      await page.keyboard.press('Tab');
      await expect(bar.getByRole('button', { name: 'Change my answer', exact: true })).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(bar).toContainText('The newest answer counts.');
      await bar.getByRole('button', { name: 'Request changes', exact: true }).click();
      await bar.getByLabel('Requested changes').fill('Raise the rail');
      await bar.getByRole('button', { name: 'Send request', exact: true }).click();
      await expect(bar.getByRole('status')).toContainText('Changes requested by Kim');
      await expect(bar.getByRole('status')).toContainText('“Raise the rail”');
      await settled(`review-changes-${width}`);
      const { decisions } = await (await reviewer.request.get(`/api/review/${f.source.token}/comments`)).json();
      expect(decisions.map((d: { decision: string; note: string | null }) => [d.decision, d.note])).toEqual([
        ['changes_requested', 'Raise the rail'],
        ['approved', null],
      ]);
      // The answer is still explained, and still theirs to change, on the next visit.
      await page.reload();
      await expect(bar.getByRole('button', { name: 'Change my answer', exact: true })).toBeVisible();
      expect((await f.api.delete(`/api/review-links/${f.source.link.id}`)).status()).toBe(204);
      await expect(page.getByText('Comments and answers already given are kept.')).toBeVisible();
    } finally {
      await reviewer.close();
    }
  });
