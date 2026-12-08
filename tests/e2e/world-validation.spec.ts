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
