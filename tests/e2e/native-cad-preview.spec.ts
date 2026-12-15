import {expect,test} from '@playwright/test';
import {createHash} from 'node:crypto';
import type {Scene,SceneObjectInput} from '../../shared/scene';
import {fixtureOwner} from './fixture-auth';
import {glbJson,glbParts,modelBounds} from '../../shared/glb-parts';

test('a real native CAD preview GLB survives private R2 upload, Studio rendering, edits and reopen',async({page,context},info)=>{
  test.setTimeout(120_000);
  await fixtureOwner(context,'native-cad-preview');
  const projectResponse=await context.request.post('/api/projects',{data:{title:'Synthetic native CAD',category:'stage-design',chatType:'concept'}});
  expect(projectResponse.status()).toBe(201);const project=await projectResponse.json();
  const sceneResponse=await context.request.post(`/api/projects/${project.id}/scenes`,{data:{title:'Native CAD pipeline',bounds:{width:8,depth:6,height:4}}});
  expect(sceneResponse.status()).toBe(201);let scene:Scene=await sceneResponse.json();
  const spec={version:3,units:'m',id:'plate',revision:0,tolerance:1e-7,workplane:{origin:[0,0,0],u:[1,0,0],v:[0,1,0]},
    kind:'plate-bore',width:.5,height:.4,thickness:.02,bore:{id:'offset-hole',center:[.05,0],radius:.1},chordError:.001,maximumSegments:4096};
  const response=await context.request.post(`/api/scenes/${scene.id}/cad-parts/native-glb`,{data:{spec}});
  expect(response.status()).toBe(200);expect(response.headers()['cache-control']).toBe('private, no-store');
  const bytes=await response.body(),meshSha256=createHash('sha256').update(bytes).digest('hex');
  expect(meshSha256).toBe(response.headers()['x-scenographist-mesh-sha256']);
  const bounds=modelBounds(glbParts(glbJson(bytes)));
  [0,1,2].forEach(i=>expect(bounds.max[i]-bounds.min[i]).toBeCloseTo([.5,.4,.02][i],6));
  const uploaded=await context.request.post('/api/assets',{data:bytes,headers:{'Content-Type':'model/gltf-binary'}});
  expect(uploaded.status()).toBe(201);const asset=await uploaded.json();
  const stored=await context.request.get(`/api/assets/${asset.key}`);expect(stored.status()).toBe(200);
  expect(createHash('sha256').update(await stored.body()).digest('hex')).toBe(meshSha256);
  const object:SceneObjectInput={id:'native-bore-object',name:'Native drilled panel',parentId:null,group:'set',role:'panel',kind:'box',params:{},
    position:{x:0,y:.2,z:0},rotation:{x:0,y:0,z:0},size:{width:.5,height:.4,depth:.02},status:'blockout',asset:null,material:null,notes:null,visible:true,locked:false};
  const add=await context.request.post(`/api/scenes/${scene.id}/ops`,{data:{baseRevision:scene.revision,ops:[{type:'add',object}]}});
  expect(add.status()).toBe(200);
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await page.goto(`/studio/${scene.id}`);await expect(page.getByRole('heading',{name:scene.title,exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Dress 2',exact:true}).click();
  const stats=page.getByLabel('Scene viewport').getByText(/tris/).first();
  await expect(stats).toBeVisible();
  const baseline=Number((await stats.textContent())?.match(/([\d,]+) tris/)?.[1].replaceAll(',','')??0);
  scene=await(await context.request.get(`/api/scenes/${scene.id}`)).json();
  const assigned=await context.request.post(`/api/scenes/${scene.id}/ops`,{data:{baseRevision:scene.revision,ops:[{type:'set asset',id:object.id,asset:asset.key}]}});
  expect(assigned.status()).toBe(200);
  // Include the existing renderer's static geometry in the measured baseline;
  // wait for async native attachment rather than accepting the fallback frame.
  await expect.poll(async()=>Number((await stats.textContent())?.match(/([\d,]+) tris/)?.[1].replaceAll(',','')??0)).toBeGreaterThan(baseline);
  const loadedTriangles=Number((await stats.textContent())?.match(/([\d,]+) tris/)?.[1].replaceAll(',','')??0);
  expect(loadedTriangles).toBeGreaterThanOrEqual(200);
  await page.getByRole('button',{name:object.name,exact:true}).click();
  await page.getByLabel('position x',{exact:true}).fill('1.25');await page.getByLabel('position x',{exact:true}).press('Enter');
  await expect.poll(async()=>{
    const saved:Scene=await(await context.request.get(`/api/scenes/${scene.id}`)).json();return saved.objects.find(o=>o.id===object.id)?.position.x;
  }).toBe(1.25);
  scene=await(await context.request.get(`/api/scenes/${scene.id}`)).json();
  // An ordinary private upload is not C1 native admission, even for our writer.
  expect(scene.objects.find(o=>o.id===object.id)?.provenance).toBe('visual only');
  const invalid=await context.request.post(`/api/scenes/${scene.id}/cad-parts/native-preview`,{data:{spec:{...spec,bore:{...spec.bore,radius:.2}}}});
  expect(invalid.status()).toBe(400);
  expect(await(await context.request.get(`/api/scenes/${scene.id}`)).json()).toEqual(scene);
  await page.reload();await page.getByRole('button',{name:'Dress 2',exact:true}).click();
  await expect.poll(async()=>Number((await stats.textContent())?.match(/([\d,]+) tris/)?.[1].replaceAll(',','')??0)).toBeGreaterThanOrEqual(loadedTriangles);
  await page.getByRole('button',{name:object.name,exact:true}).click();await expect(page.getByLabel('position x',{exact:true})).toHaveValue('1.25');
  expect(await(await context.request.get(`/api/scenes/${scene.id}/jobs`)).json()).toBeNull();
  expect((await(await context.request.get('/api/projects')).json()).map((p:{id:string})=>p.id)).toEqual([project.id]);
  expect(errors).toEqual([]);
  await info.attach('native-cad-pipeline',{contentType:'application/json',body:JSON.stringify({meshSha256,recipeSha256:response.headers()['x-scenographist-recipe-sha256'],dimensionsM:[.5,.4,.02],triangles:200,
    rendererTrianglesBefore:baseline,rendererTrianglesLoaded:loadedTriangles,sceneEditReopened:true,invalidPreviewPreservedScene:true,providerCalls:0,assetAdmission:false,recipeApplied:false,hardwareAcceptance:false})});
});
