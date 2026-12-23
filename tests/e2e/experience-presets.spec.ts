import {test,expect,type Page} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {fixtureOwner} from './fixture-auth';
import type {Scene} from '../../shared/scene';
import type {ExperiencePlan} from '../../shared/lens/experience/schema';
const key='lens-experience';
async function point(page:Page,x:number,z:number) {
  await page.getByLabel('Planning X (m)',{exact:true}).fill(String(x));
  await page.getByLabel('Planning Z (m)',{exact:true}).fill(String(z));
  await page.getByRole('button',{name:'Add point',exact:true}).click();
}
test('draws and reloads saved zones and ordered routes; preserves IDs through undo, takes and export',async({page,context},info)=>{
  await fixtureOwner(context,'experience-presets');
  const api=context.request;
  const project=await (await api.post('/api/projects',{data:{title:'Authored visitor journey',category:'stage-design',chatType:'concept'}})).json();
  const response=await api.post(`/api/projects/${project.id}/scenes`,{data:{title:'Entry, immersive room and exit',bounds:{width:20,depth:12,height:8}}});
  expect(response.status()).toBe(201);const initial=await response.json() as Scene;
  const read=async()=>await (await api.get(`/api/scenes/${initial.id}`)).json() as Scene;
  const plan=async()=>(await read()).settings[key] as ExperiencePlan;
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`/studio/${initial.id}`);
  await page.getByText('Experience / Exhibition planning',{exact:true}).click();
  await page.getByLabel('Planning preset',{exact:true}).selectOption('experiential');
  await page.getByRole('button', { name: 'Apply preset', exact: true }).click();
  await expect(page.getByRole('button',{name:'Draw venue',exact:true})).toBeEnabled();
  await page.getByRole('button',{name:'Draw venue',exact:true}).click();
  for(const [x,z] of [[-8,-4],[8,-4],[8,4],[2,4],[2,0],[-2,0],[-2,4],[-8,4]])await point(page,x,z);
  await page.getByRole('button',{name:'Finish venue',exact:true}).click();
  await expect(page.getByLabel('Planning draft')).toHaveCount(0);
  for(const zone of [{name:'Entry',x:-6},{name:'Immersive room / Exit',x:6}]) {
    await page.getByRole('button',{name:'Draw zone',exact:true}).click();
    await page.getByLabel('Planning name',{exact:true}).fill(zone.name);
    for(const [dx,z] of [[-1,-3],[1,-3],[1,-1],[-1,-1]])await point(page,zone.x+dx,z);
    await page.getByRole('button',{name:'Finish zone',exact:true}).click();
    await expect(page.getByLabel('Planning draft')).toHaveCount(0);
  }
  await page.getByRole('button',{name:'Draw route',exact:true}).click();
  await page.getByLabel('Planning name',{exact:true}).fill('Visitor journey');
  // Real ground-plane picking on the existing Plan renderer, no DOM callback.
  const viewport=page.getByLabel('Scene viewport',{exact:true}).first();
  await expect(viewport.getByText(/fps/).first()).toBeVisible();
  expect((await viewport.boundingBox())!.height,'Planning controls must not clip the renderer minimum').toBeGreaterThanOrEqual(200);
  const canvas=viewport.locator('canvas'),box=(await canvas.boundingBox())!;
  // The plan starts north-up, centred, with vertical half-span20*.65=13m.
  for(const [x,z] of [[-6,-2],[-4,2],[4,2],[6,-2]]) {
    const pxPerM=box.height/26;
    await canvas.click({position:{x:box.width/2+x*pxPerM,y:box.height/2+z*pxPerM}});
  }
  await expect(page.getByRole('status').filter({hasText:'Draw route · 4 points'})).toBeVisible();
  await page.getByRole('button',{name:'Finish route',exact:true}).click();
  await expect(page.getByLabel('Planning draft')).toHaveCount(0);
  const saved=await plan(),route=saved.routes[0];
  expect(saved.zones).toHaveLength(2);expect(route.zoneIds).toEqual(saved.zones.map(z=>z.id));
  expect(route.waypointIds).toHaveLength(4);expect(route.segmentIds).toHaveLength(3);
  expect(route.stopIds).toHaveLength(2);expect(new Set(route.stopIds).size).toBe(2);
  expect(route.points).toEqual([{x:-6,z:-2},{x:-4,z:2},{x:4,z:2},{x:6,z:-2}]);
  await expect(page.getByRole('status').filter({hasText:`segment ${route.segmentIds![1]}`})).toBeVisible();
  const takeResponse=await api.post(`/api/scenes/${initial.id}/takes`,{data:{name:'Authored journey'}});
  expect(takeResponse.status()).toBe(201);const take=await takeResponse.json();
  await page.reload();await page.getByText('Experience / Exhibition planning',{exact:true}).click();
  expect(await plan()).toEqual(saved);
  await page.getByRole('button',{name:'Edit Entry outline',exact:true}).click();
  for(const [x,z] of [[-7.5,-3],[-5,-3],[-5,-1],[-7.5,-1]])await point(page,x,z);
  await page.getByRole('button',{name:'Finish zone',exact:true}).click();
  await expect(page.getByLabel('Planning draft')).toHaveCount(0);
  const changed=await plan();expect(changed.zones[0].id).toBe(saved.zones[0].id);expect(changed.routes).toEqual(saved.routes);
  await page.getByRole('button',{name:'Undo planning edit',exact:true}).click();
  await expect.poll(async()=>await plan()).toEqual(saved);
  await page.getByRole('button',{name:'Redo planning edit',exact:true}).click();
  await expect.poll(async()=>await plan()).toEqual(changed);
  await page.getByRole('button',{name:'Move Visitor journey zone 2 earlier',exact:true}).click();
  await expect.poll(async()=>(await plan()).routes[0].zoneIds).toEqual([...route.zoneIds!].reverse());
  expect((await plan()).routes[0].segmentIds).toEqual(route.segmentIds);
  expect((await plan()).routes[0].stopIds).toEqual([...route.stopIds!].reverse());
  expect((await api.post(`/api/takes/${take.id}/restore`,{data:{}})).status()).toBe(200);
  await expect.poll(async()=>await plan()).toEqual(saved);
  const created=await api.post(`/api/scenes/${initial.id}/exports`,{data:{kind:'stage'}});
  expect(created.status()).toBe(202);const pkg=await created.json();let status:any;
  await expect.poll(async()=>{status=await (await api.get(`/api/exports/${pkg.id}`)).json();return status.status;},{timeout:30000}).toBe('succeeded');
  const file=status.files.find((f:any)=>f.path==='experience/plan.json');expect(file).toBeTruthy();
  expect(await (await api.get(file.url)).json()).toEqual(saved);
  expect(errors).toEqual([]);
  const a11y=await new AxeBuilder({page}).include('details').withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();
  expect(a11y.violations).toEqual([]);
  await page.screenshot({path:info.outputPath('authored-preset-desktop.png')});
  // Public evidence contains authored synthetic planning data only.
  await info.attach('saved-experience-contract',{body:JSON.stringify({zones:saved.zones.map(z=>z.id),route},null,2),contentType:'application/json'});
});
