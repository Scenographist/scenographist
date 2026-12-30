import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { readFile } from 'node:fs/promises';
import type {SceneObject} from '../../shared/scene';

test('keeps two actual world layers independent across visibility, edits and scene switches',async({page,context},info)=>{
  await fixtureOwner(context,'world-multiple');
  const api=context.request;
  const project=await(await api.post('/api/projects',{data:{title:'Multiple actual splats',category:'stage-design',chatType:'concept'}})).json();
  const scene=await(await api.post(`/api/projects/${project.id}/scenes`,{data:{title:'Two worlds'}})).json();
  const empty=await(await api.post(`/api/projects/${project.id}/scenes`,{data:{title:'Empty switch'}})).json();
  const worlds:SceneObject[]=[];
  for(const filename of ['sample.spz','sample.ply']){
    const uploaded=await api.put(`/api/worlds/scans/upload?filename=${filename}`,{data:await readFile(`tests/fixtures/world/${filename}`)});expect(uploaded.status()).toBe(201);
    const created=await api.post(`/api/scenes/${scene.id}/worlds/scans`,{data:{key:(await uploaded.json()).key,name:filename}});expect(created.status()).toBe(201);worlds.push(await created.json());
  }
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const read=async()=>await(await api.get(`/api/scenes/${scene.id}`)).json();
  const edit=async(ops:unknown[])=>{const current=await read();const result=await api.post(`/api/scenes/${scene.id}/ops`,{data:{baseRevision:current.revision,ops}});expect(result.status()).toBe(200);return result.json();};
  await page.goto(`/studio/${scene.id}`);await page.getByRole('button',{name:'Dress 2',exact:true}).click();
  const legend=page.getByLabel('Viewport legend');await expect(legend.getByText(/10 splats loaded/)).toHaveCount(2);
  const params={...worlds[0].params,exposure:1,tint:'#88ccff',metricScale:2,groundOffset:.3,clip:{centre:{x:0,y:0,z:0},size:{width:5,depth:5,height:5}}};
  await edit([{type:'set params',id:worlds[0].id,params}]);
  await expect(legend.getByText(/10 splats loaded/)).toHaveCount(2);
  await edit([{type:'set visible',id:worlds[0].id,visible:false}]);await expect(legend.getByText(/10 splats loaded/)).toHaveCount(1);
  await page.reload();await expect(legend.getByText(/10 splats loaded/)).toHaveCount(1);
  expect((await read()).objects.find((o:any)=>o.id===worlds[0].id).params).toEqual(params);
  expect((await read()).objects.find((o:any)=>o.id===worlds[1].id).params).toEqual(worlds[1].params);
  await edit([{type:'set visible',id:worlds[0].id,visible:true}]);await expect(legend.getByText(/10 splats loaded/)).toHaveCount(2);
  for(let cycle=0;cycle<3;cycle++){
    await page.evaluate(id=>history.pushState(null,'',`/studio/${id}`),empty.id);await expect(page.getByRole('heading',{name:'Empty switch',exact:true})).toBeVisible();await expect(legend).toHaveCount(0);
    await page.evaluate(id=>history.pushState(null,'',`/studio/${id}`),scene.id);await expect(page.getByRole('heading',{name:'Two worlds',exact:true})).toBeVisible();await expect(legend.getByText(/10 splats loaded/)).toHaveCount(2);
  }
  await info.attach('two-world-lifecycle',{body:JSON.stringify({cycles:3,actualFiles:['sample.spz','sample.ply'],points:20,errors,scope:'Visibility, params and renderer lifecycle; not a GPU memory or phone benchmark'}),contentType:'application/json'});
  expect(errors).toEqual([]);
});

test('streams a labelled 32MB synthetic scan, serves ranges and refuses full-detail phone admission',async({page,context},info)=>{
  test.setTimeout(90_000);await fixtureOwner(context,'world-large-upload');
  const api=context.request,source=await readFile('tests/fixtures/world/sample.splat');
  // Repeated valid records stress transport only, not a real captured environment.
  const bytes=Buffer.alloc(source.length*100000);for(let at=0;at<bytes.length;at+=source.length)source.copy(bytes,at);
  const started=performance.now();
  const uploaded=await api.put('/api/worlds/scans/upload?filename=synthetic-transport.splat',{data:bytes,headers:{'Content-Type':'application/octet-stream'}});expect(uploaded.status()).toBe(201);const {key}=await uploaded.json();
  const project=await(await api.post('/api/projects',{data:{title:'Synthetic transport only',category:'stage-design',chatType:'concept'}})).json();
  const scene=await(await api.post(`/api/projects/${project.id}/scenes`,{data:{title:'Large scan admission'}})).json();
  const registered=await api.post(`/api/scenes/${scene.id}/worlds/scans`,{data:{key,name:'Synthetic transport fixture'}});expect(registered.status()).toBe(201);expect((await registered.json()).params.pointCount).toBe(1000000);
  const ranged=await api.get(`/api/assets/${key}`,{headers:{Range:'bytes=0-319'}});expect(ranged.status()).toBe(206);expect(ranged.headers()['content-range']).toBe(`bytes 0-319/${bytes.length}`);expect(await ranged.body()).toEqual(source);
  let assetRequests=0;page.on('request',r=>{if(r.url().includes(encodeURI(key)))assetRequests++;});
  await page.setViewportSize({width:390,height:844});await page.goto(`/studio/${scene.id}`);
  // Scans are drawn only in 3D, which a phone shows on request (#156).
  await page.getByRole('group',{name:'Scene view'}).getByRole('button',{name:'3D'}).click();
  await expect(page.getByLabel('Viewport legend')).toContainText('not loaded on this layout · 1,000,000 points (budget 150,000)');
  expect(assetRequests).toBe(0);
  await info.attach('large-scan-transport',{body:JSON.stringify({synthetic:true,bytes:bytes.length,points:1000000,uploadRegistrationRangeMs:performance.now()-started,phoneEmulationAssetRequests:assetRequests,physicalPhoneBenchmark:false}),contentType:'application/json'});
});

test('cancels a scan transfer then retries and renders an existing CC0 SPZ beside mesh geometry', async ({ page, context }, testInfo) => {
  await fixtureOwner(context,'world');
  const project=await (await context.request.post('/api/projects',{data:{title:'World validation',category:'stage-design',chatType:'concept'}})).json();
  const scene=await (await context.request.post(`/api/projects/${project.id}/scenes`,{data:{title:'Existing splat'}})).json();
  expect((await context.request.post(`/api/scenes/${scene.id}/ops`,{data:{baseRevision:scene.revision,ops:[{type:'add',object:{id:'deck',parentId:null,name:'Editable deck',group:'set',role:'deck',kind:'box',params:{},position:{x:4,y:.5,z:0},size:{width:1,height:1,depth:1},rotation:{x:0,y:0,z:0},status:'blockout',asset:null,material:null,notes:null,visible:true,locked:false}}]}})).ok()).toBe(true);
  await page.goto(`/studio/${scene.id}`);await page.getByRole('button',{name:'Dress 2',exact:true}).click();await page.getByRole('button',{name:'+ Add world',exact:true}).click();
  await page.getByRole('radio',{name:'Scan upload',exact:true}).click();
  await page.getByLabel('Location',{exact:true}).fill('CC0 ten-Gaussian fixture');
  // Hold only the first transfer at the browser network boundary; cancellation
  // must abort XHR and must never register this incomplete upload.
  let intercepted=0, registrations=0;
  await page.route('**/api/worlds/scans/upload?*',()=>{intercepted++;});
  page.on('request',request=>{if(request.method()==='POST'&&request.url().endsWith('/worlds/scans'))registrations++;});
  await page.getByLabel('Splat file',{exact:true}).setInputFiles('tests/fixtures/world/sample.spz');
  await expect(page.getByRole('button',{name:'Cancel upload',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Cancel upload',exact:true}).click();
  await expect(page.getByRole('status').filter({hasText:'Upload cancelled.'})).toBeVisible();
  expect(intercepted).toBe(1);expect(registrations).toBe(0);
  await page.unroute('**/api/worlds/scans/upload?*');
  await page.getByRole('button',{name:'Retry upload',exact:true}).click();
  await expect(page.getByLabel('Scan result',{exact:true})).toContainText('10 points');
  await expect(page.getByLabel('Viewport legend')).toContainText('10 splats loaded');
  expect(registrations).toBe(1);
  await testInfo.attach('world-spz-retry',{body:await page.screenshot(),contentType:'image/png'});
});

test('loads all five real splat formats through authenticated local R2 and Studio',async({page,context},info)=>{
  test.setTimeout(90_000);
  const {readFile}=await import('node:fs/promises');
  // Six scenes use most of one account's requests for a minute, so the test before this one has its own account.
  await fixtureOwner(context,'world-formats');
  // One owner, independent projects/scenes. Avoid exhausting the production
  // registration rate limit when this runs after the full browser suite.
  for(const fixture of [{file:'sample.ply',points:10},{file:'sample.ply',points:10,whitespace:true},{file:'sample.ksplat',points:10},{file:'sample.sog',points:10},{file:'sample.splat',points:10},{file:'cat.spz',points:105128}]) await test.step(`${fixture.file}${'whitespace' in fixture ? ' with element whitespace' : ''}`,async()=>{
  const project=await(await context.request.post('/api/projects',{data:{title:fixture.file,category:'stage-design',chatType:'concept'}})).json();
  const scene=await(await context.request.post(`/api/projects/${project.id}/scenes`,{data:{title:fixture.file}})).json();
  const original=await readFile(`tests/fixtures/world/${fixture.file}`), started=performance.now();
  let bytes=original;
  if ('whitespace' in fixture) {
    const line=Buffer.from('element vertex 10\n'), offset=original.indexOf(line);
    expect(offset).toBeGreaterThan(0);
    bytes=Buffer.concat([original.subarray(0,offset),Buffer.from('element  vertex\t10  \n'),original.subarray(offset+line.length)]);
  }
  const uploaded=await context.request.put(`/api/worlds/scans/upload?filename=${fixture.file}`,{data:bytes,headers:{'Content-Type':'application/octet-stream','Content-Length':String(bytes.length)}});
  expect(uploaded.status()).toBe(201);const {key}=await uploaded.json();
  const registered=await context.request.post(`/api/scenes/${scene.id}/worlds/scans`,{data:{key,pointCount:1,name:fixture.file}});
  expect(registered.status()).toBe(201);expect((await registered.json()).params.pointCount).toBe(fixture.points);
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole("button",{name:"Dress 2",exact:true}).click();
  await expect(page.getByLabel('Viewport legend')).toContainText(`${fixture.points.toLocaleString('en-US')} splats loaded`,{timeout:30000});
  await expect(page.getByLabel('Scene viewport').getByText(/fps/).last()).toContainText('tris');
  await page.getByLabel('Scene viewport').locator('canvas').hover();await page.mouse.wheel(0,-650);
  await info.attach('world-format-result',{body:JSON.stringify({file:fixture.file,variant:'whitespace' in fixture?'element-whitespace':'original-fixture',points:fixture.points,bytes:bytes.length,uploadAndRenderMs:performance.now()-started,stats:await page.getByLabel('Scene viewport').getByText(/fps/).last().textContent(),renderer:'Chromium desktop; not a physical phone benchmark'}),contentType:'application/json'});
  await info.attach('world-format',{body:await page.screenshot(),contentType:'image/png'});
  expect(errors).toEqual([]);
  });
});

test('stops an in-flight splat transfer when its world is hidden', async ({ page, context }) => {
  await fixtureOwner(context, 'world-transfer-lifecycle');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'World transfer cancellation', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'World transfer cancellation' } })).json();
  const bytes = await readFile('tests/fixtures/world/sample.spz');
  const upload = await api.put('/api/worlds/scans/upload?filename=cancel-load.spz', { data: bytes });
  expect(upload.status()).toBe(201);
  const { key } = await upload.json();
  const world = await (await api.post(`/api/scenes/${scene.id}/worlds/scans`, { data: { key } })).json();
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  let held = false, cancelled = false, release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await context.route(`**/api/assets/${key}`, async route => {
    held = true;
    await gate;
    await route.fulfill({ status: 200, contentType: 'application/octet-stream', body: bytes }).catch(() => {});
  });
  page.on('requestfailed', request => { if (request.url().includes(key)) cancelled = true; });
  try {
    await page.goto(`/studio/${scene.id}`);
    await page.getByRole('button', { name: 'Dress 2', exact: true }).click();
    await expect.poll(() => held).toBe(true);
    const current = await (await api.get(`/api/scenes/${scene.id}`)).json();
    expect((await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: current.revision, ops: [{ type: 'set visible', id: world.id, visible: false }] } })).status()).toBe(200);
    await expect.poll(() => cancelled, { timeout: 2500 }).toBe(true);
    await expect(page.getByLabel('Viewport legend').getByText(/splats loaded/)).toHaveCount(0);
    expect(errors).toEqual([]);
  } finally { release(); }
});
