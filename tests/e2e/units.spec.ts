import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput } from '../../shared/scene';

const platform: SceneObjectInput = { id:'platform', name:'Precise platform', kind:'platform', params:{deckThickness:.0185}, parentId:null, group:'set', role:'platform', position:{x:-1.23456789,y:.15,z:0}, size:{width:2.123456789,depth:1,height:.3}, rotation:{x:0,y:13.25,z:0}, status:'blockout', asset:null, material:null, notes:null, visible:true, locked:false };

for (const discipline of ['stage','film','architecture','interior','game'] as const) test(`${discipline}: display preferences reach dimensions and panels without changing metre geometry`, async ({page,context},info) => {
  test.setTimeout(90_000);
  const api=context.request;
  // Separate owners preserve each discipline's normal API request budget.
  await fixtureOwner(context,`units-${discipline}`);
  const project=await (await api.post('/api/projects',{data:{title:'Measurement regressions',category:'stage-design',chatType:'concept'}})).json();
  let scene:Scene=await (await api.post(`/api/projects/${project.id}/scenes`,{data:{title:`${discipline} units`,discipline,bounds:{width:24,depth:18,height:12}}})).json();
  const objects:SceneObjectInput[]=[structuredClone(platform)];
  if (discipline==='film') objects.push({...platform,id:'camera',name:'Camera A',kind:'camera',group:'cameras',role:'camera',position:{x:3,y:1.6,z:6},size:{width:.2,depth:.3,height:.2},params:{sensorFormat:'Full frame',sensorWidth:36,sensorHeight:24,focalLength:50,focusDistance:7.123456,aperture:2.8,aspect:'16:9'}});
  if (discipline==='stage') objects.push({...platform,id:'fixture',name:'Fixture A',kind:'fixture',group:'lights',role:'light',position:{x:4,y:4,z:0},size:{width:.3,depth:.3,height:.4},params:{type:'profile',mode:'Dimmer',channel:1,universe:1,address:1,colour:'#ffffff',purpose:'Key',positionId:null,offset:0,focus:{x:0,y:0,z:0},beamAngle:26}});
  if (discipline==='architecture'||discipline==='interior') objects.push({...platform,id:'chair',name:'Chair',kind:'box',role:'chair',group:'props',params:{},position:{x:4,y:.5,z:2},size:{width:.5,depth:.6,height:1}});
  const added=await api.post(`/api/scenes/${scene.id}/ops`,{data:{baseRevision:scene.revision,ops:objects.map(object=>({type:'add',object}))}});
  expect(added.status()).toBe(200);scene=await added.json();
  const read=async():Promise<Scene> => (await api.get(`/api/scenes/${scene.id}`)).json();
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button',{name:'Dress 2',exact:true}).click();
  await page.getByRole('button',{name:'Precise platform',exact:true}).click();
  const units=page.getByLabel('Display units',{exact:true});
  await expect(page.getByLabel('position x',{exact:true})).toHaveValue('-1.23456789');
  for(let i=0;i<3;i++) {
    await units.selectOption('imperial');
    await expect.poll(async()=> (await read()).settings['lens-arch']).toMatchObject({units:'imperial'});
    await expect(page.getByLabel('Selection height')).toHaveText(`0' 11 3/4"`);
    await expect(page.getByText(/stage ·|film ·|architecture ·|interior ·|game ·/).first()).toContainText(`78' 8 7/8"`);
    await expect(page.getByRole('group',{name:'position · ft & in'})).toBeVisible();
    await page.getByLabel('position x',{exact:true}).focus();await page.getByLabel('position x',{exact:true}).press('Tab');
    await units.selectOption('metric');
    await expect(page.getByLabel('position x',{exact:true})).toHaveValue('-1.23456789');
  }
  await units.selectOption('imperial');
  await expect(page.getByRole('group',{name:'size · ft & in'})).toBeVisible();
  await page.getByRole('button',{name:'measure M',exact:true}).click();
  const canvas=page.getByLabel('Scene viewport').locator('canvas'), box=(await canvas.boundingBox())!;
  await canvas.click({position:{x:box.width*.4,y:box.height*.7}});await canvas.click({position:{x:box.width*.6,y:box.height*.7}});
  await expect(page.getByText(/Distance · .*['"]|Distance · .* in/)).toBeVisible();
  await page.getByRole('button',{name:'select Q',exact:true}).click();
  if (discipline==='film') {
    await page.getByRole('button',{name:'Camera A',exact:true}).click();
    await expect(page.getByLabel('Height (ft & in)',{exact:true})).toBeVisible();
    await expect(page.getByLabel('Focus (ft & in)',{exact:true})).toBeVisible();
    await expect(page.getByLabel('Focal length (mm)',{exact:true})).toHaveValue('50');
    await expect(page.getByTestId('camera-fov')).toContainText('mm');
  } else if (discipline==='stage') {
    await page.getByRole('button',{name:'Fixture A',exact:true}).click();
    await expect(page.getByLabel('Focus x (ft & in)',{exact:true})).toBeVisible();
    await expect(page.getByLabel('Beam angle (°)',{exact:true})).toHaveValue('26');
  } else if (discipline==='architecture'||discipline==='interior') {
    await expect(page.getByTestId('arch-schedule-panel')).toContainText(`1' 7 5/8"`);
    await page.getByRole('button',{name:'Blockout 1',exact:true}).click();
    await expect(page.getByLabel('Minimum route width')).toHaveValue(/'/);
    await expect(page.getByLabel('Blockout summary')).toContainText('ft²');
  } else {
    await page.getByRole('button',{name:'Blockout 1',exact:true}).click();
    await page.getByRole('button',{name:'Player metrics',exact:true}).click();
    await expect(page.getByLabel('Capsule height (ft & in)',{exact:true})).toBeVisible();
    await page.keyboard.press('Escape');
  }
  await page.getByRole('button',{name:'Dress 2',exact:true}).click();
  await page.getByRole('button',{name:'Precise platform',exact:true}).click();
  await page.getByRole('button',{name:'Build sheet',exact:true}).click();
  await expect(page.getByTestId('build-sheet')).toContainText('ft²');
  await expect(page.getByRole('table',{name:'Cut list'})).toContainText(`0' 0 47/64"`);
  await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('button',{name:'Export',exact:true}).click();
  await expect(page.getByRole('dialog')).toContainText('ft³');
  await expect(page.getByRole('dialog')).toContainText('MVR/STEP mm');
  await page.getByRole('dialog').getByRole('button',{name:'Close',exact:true}).click();
  await page.reload();
  await expect(units).toHaveValue('imperial');
  const final=await read();expect(final.objects).toEqual(scene.objects);expect(final.bounds).toEqual(scene.bounds);
  const ops=await (await api.get(`/api/scenes/${scene.id}/ops?since=${scene.revision}`)).json();
  expect(ops.flatMap((entry:any)=>entry.ops).every((op:any)=>op.type==='set scene setting' && op.key==='lens-arch')).toBe(true);
  if (discipline==='game') {
    const neighbour=await (await api.post(`/api/projects/${project.id}/scenes`,{data:{title:'Metric neighbour',discipline:'game',bounds:{width:10,depth:8,height:4}}})).json();
    await page.evaluate(id=>history.pushState(null,'',`/studio/${id}`),neighbour.id);
    await expect(page.getByRole('heading',{name:'Metric neighbour',exact:true})).toBeVisible();
    await expect(units).toHaveValue('metric');
    await page.evaluate(()=>history.pushState(null,'','/studio'));
    const card=page.getByRole('link').filter({has:page.getByRole('heading',{name:scene.title,exact:true})});
    await expect(card).toContainText(`78' 8 7/8"`);
    await card.click();
    await expect(units).toHaveValue('imperial');
    expect((await read()).objects).toEqual(scene.objects);
  }
  if (discipline==='stage') {
    await page.getByRole('button',{name:'Dress 2',exact:true}).click();
    await page.getByRole('button',{name:'Precise platform',exact:true}).click();
    const input=page.getByLabel('position x',{exact:true});
    await input.fill(`-2' 3/8"`);await input.press('Enter');
    await expect.poll(async()=> (await read()).objects.find(o=>o.id==='platform')!.position.x).toBeCloseTo(-.619125,12);
    const revision=(await read()).revision;
    await input.fill('1/0 in');await input.press('Tab');
    await expect(input).toHaveAttribute('aria-invalid','true');
    expect((await read()).revision).toBe(revision);
    await input.press('Escape');
    for(let i=0;i<3;i++) {
      await units.selectOption('metric');await units.selectOption('imperial');
      await input.focus();await input.press('Tab');
    }
    const edited=await read();
    expect(edited.objects.find(o=>o.id==='platform')!.position.x).toBeCloseTo(-.619125,12);
    expect(edited.objects.find(o=>o.id==='platform')!.size).toEqual(platform.size);
  }
  expect(errors).toEqual([]);
  await info.attach('measurement-evidence',{body:JSON.stringify({discipline,before:scene,after:final,errors}),contentType:'application/json'});
});

test('Inspector shows readable lengths, writes nothing on Tab, and names a unit change in history (#839, #840)', async ({page,context}) => {
  const api=context.request;
  await fixtureOwner(context,'units-readable');
  const project=await (await api.post('/api/projects',{data:{title:'Readable lengths',category:'stage-design',chatType:'concept'}})).json();
  let scene:Scene=await (await api.post(`/api/projects/${project.id}/scenes`,{data:{title:'Readable lengths',discipline:'stage',bounds:{width:24,depth:18,height:12}}})).json();
  const size={width:3.8,depth:2.9999999999999996,height:3}, position={x:-(.1+.2),y:1.5,z:0};
  const added=await api.post(`/api/scenes/${scene.id}/ops`,{data:{baseRevision:scene.revision,ops:[{type:'add',object:{...platform,params:{},kind:'volume',name:'Measured box',size,position}}]}});
  expect(added.status()).toBe(200);scene=await added.json();
  const read=async():Promise<Scene> => (await api.get(`/api/scenes/${scene.id}`)).json();
  await page.goto(`/studio/${scene.id}`);
  const history=page.getByRole('region',{name:'Scene history'});
  const units=page.getByLabel('Display units',{exact:true});
  await units.selectOption('imperial');
  await expect(history).toContainText('display units metres → feet & inches · labels only, sizes unchanged');
  await units.selectOption('metric');
  await expect(history).toContainText('display units feet & inches → metres · labels only, sizes unchanged');
  await page.getByRole('button',{name:'Measured box',exact:true}).click();
  const depth=page.getByLabel('Depth',{exact:true}), width=page.getByLabel('Width',{exact:true});
  await expect(depth).toHaveValue('3');
  await expect(page.getByLabel('size depth',{exact:true})).toHaveValue('3');
  await expect(page.getByLabel('position x',{exact:true})).toHaveValue('-0.3');
  await expect(page.getByLabel('Elevation',{exact:true})).toHaveValue('0');
  const revision=(await read()).revision;
  for(const label of ['Width','Depth','Height','Elevation','Rotation','position x','size depth']) {
    const field=page.getByLabel(label,{exact:true});await field.focus();await field.press('Tab');
  }
  await width.fill('-1');await width.press('Tab');
  await expect(page.getByText('Length must be more than 0, for example 0.5 m or 5 mm.')).toBeVisible();
  await width.press('Escape');
  let saved=await read();
  expect(saved.revision).toBe(revision);expect(saved.objects).toEqual(scene.objects);
  await depth.fill('0.000001');await depth.press('Tab');
  await expect.poll(async()=>(await read()).objects[0].size).toEqual({...size,depth:.000001});
  await page.reload();
  await page.getByRole('button',{name:'Measured box',exact:true}).click();
  await expect(depth).toHaveValue('0.000001');
  await expect(page.getByText('0.001 mm').first()).toBeVisible();
  saved=await read();expect(saved.revision).toBe(revision+1);expect(saved.objects[0].position).toEqual(position);
});
