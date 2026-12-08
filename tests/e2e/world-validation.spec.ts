import { expect, test } from '@playwright/test';

test('cancels a scan transfer then retries and renders an existing CC0 SPZ beside mesh geometry', async ({ page, context }, testInfo) => {
  expect((await context.request.post('/api/auth/register',{data:{email:`world-${crypto.randomUUID()}@example.test`,password:'test-password-123'}})).status()).toBe(201);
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
  expect((await context.request.post('/api/auth/register',{data:{email:`format-${crypto.randomUUID()}@example.test`,password:'test-password-123'}})).status()).toBe(201);
  // One owner, independent projects/scenes. Avoid exhausting the production
  // registration rate limit when this runs after the full browser suite.
  for(const fixture of [{file:'sample.ply',points:10},{file:'sample.ksplat',points:10},{file:'sample.sog',points:10},{file:'sample.splat',points:10},{file:'cat.spz',points:105128}]) await test.step(fixture.file,async()=>{
  const project=await(await context.request.post('/api/projects',{data:{title:fixture.file,category:'stage-design',chatType:'concept'}})).json();
  const scene=await(await context.request.post(`/api/projects/${project.id}/scenes`,{data:{title:fixture.file}})).json();
  const bytes=await readFile(`tests/fixtures/world/${fixture.file}`), started=performance.now();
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
  await info.attach('world-format-result',{body:JSON.stringify({file:fixture.file,points:fixture.points,bytes:bytes.length,uploadAndRenderMs:performance.now()-started,stats:await page.getByLabel('Scene viewport').getByText(/fps/).last().textContent(),renderer:'Chromium desktop; not a physical phone benchmark'}),contentType:'application/json'});
  await info.attach('world-format',{body:await page.screenshot(),contentType:'image/png'});
  expect(errors).toEqual([]);
  });
});
