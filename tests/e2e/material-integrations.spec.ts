import { test, expect, type BrowserContext, type Page } from '@playwright/test';
import { PARTS_MATERIALS_KEY, sceneContent, type Scene, type SceneObjectInput } from '../../shared/scene';
import { cubeGlb } from './fixture-glb';
const readGlbJson=(bytes:Buffer)=>JSON.parse(bytes.subarray(20,20+bytes.readUInt32LE(12)).toString('utf8'));

const palette={locked:false,materials:[{id:'owner-oak',name:'Owner Oak / custom',color:'#aabbcc',roughness:.4,metalness:.1},{id:'brass',name:'Owner brass',color:'#eedd88',roughness:.2,metalness:1}]};
const object=(id:string,x:number,extra:Partial<SceneObjectInput>={}):SceneObjectInput=>({id,name:'Chair',kind:'box',group:'props',role:'chair',params:{},parentId:null,position:{x,y:.45,z:0},size:{width:.5,depth:.5,height:.9},rotation:{x:0,y:0,z:0},status:'draft',asset:null,material:'owner-oak',notes:'Owner notes',visible:true,locked:false,...extra});
// Related cases reuse one authenticated owner; scene/project data stay separate.
let ownerCookies:Awaited<ReturnType<BrowserContext['cookies']>>|undefined;
async function setup(context:BrowserContext) {
  const api=context.request;
  if(ownerCookies) await context.addCookies(ownerCookies);
  else {
    expect((await api.post('/api/auth/register',{data:{email:`material-${crypto.randomUUID()}@example.test`,password:'test-password-123'}})).status()).toBe(201);
    ownerCookies=await context.cookies();
  }
  const created=await api.post('/api/projects',{data:{title:'Material assemblies',category:'architecture-concept',chatType:'concept'}});
  expect(created.status()).toBe(201);const project=await created.json();
  const response=await api.post(`/api/projects/${project.id}/scenes`,{data:{title:'Material assembly',discipline:'architecture',bounds:{width:24,depth:18,height:12}}});
  expect(response.status()).toBe(201);const empty:Scene=await response.json();
  const bytes=cubeGlb();
  const uploaded=await api.post('/api/assets',{data:Buffer.from(bytes),headers:{'Content-Type':'model/gltf-binary'}});
  expect(uploaded.status()).toBe(201);const {key}=await uploaded.json();
  const part=(id:string,parentId:string,materialId:string|null)=>object(id,-4,{kind:'part',name:id,parentId,asset:null,material:null,params:{name:id,meshRef:0,source:'automatic',confidence:null,hidden:false,materialId},size:{width:.1,depth:.1,height:.1}});
  const objects=[object('a',-4,{asset:key}),object('b',0,{asset:key}),object('locked',4,{asset:key,locked:true}),object('independent',8,{name:'Stool',material:'brass'}),part('frame','a',null),part('cap','frame','brass')];
  const added=await api.post(`/api/scenes/${empty.id}/ops`,{data:{baseRevision:empty.revision,ops:[{type:'set scene setting',key:PARTS_MATERIALS_KEY,value:palette},...objects.map(object=>({type:'add',object}))]}});
  expect(added.status()).toBe(200);return {scene:await added.json() as Scene,bytes,key};
}
async function open(page:Page,scene:Scene) {
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByRole('heading',{name:scene.title,exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Dress 2',exact:true}).click();
  await expect(page.getByLabel('Scene viewport').getByText(/fps/).first()).toBeVisible({timeout:60_000});
}
test('previews whole-row catalogue scope, preserves materials and nested parts, undoes/redoes and exports consistent assignments',async({page,context},info)=>{
  test.setTimeout(120_000);
  const {scene,bytes,key}=await setup(context), api=context.request;
  const read=async():Promise<Scene>=>(await api.get(`/api/scenes/${scene.id}`)).json();
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  await open(page,scene);
  const panel=page.getByTestId('arch-schedule-panel');
  await panel.getByRole('row').filter({hasText:'Chair'}).click();
  await panel.getByLabel('Catalogue item').selectOption('desk');
  expect((await read()).revision).toBe(scene.revision);
  await panel.getByRole('button',{name:'Preview replacement',exact:true}).click();
  const preview=panel.getByRole('dialog',{name:'Catalogue replacement preview'});
  await expect(preview).toContainText('2 objects will change; 1 locked objects skipped.');
  await expect(preview.getByLabel('Catalogue affected objects')).toContainText('a');
  await expect(preview.getByLabel('Catalogue affected objects')).not.toContainText('independent');
  await expect(preview).toContainText('2 existing part mesh references');
  expect((await read()).revision).toBe(scene.revision);
  await preview.getByRole('button',{name:'Apply catalogue replacement'}).click();
  await expect.poll(async()=>(await read()).objects.find(o=>o.id==='a')!.asset).toBeNull();
  const after=await read();
  expect(after.revision).toBe(scene.revision+1);
  expect(after.objects.filter(o=>['a','b'].includes(o.id)).map(o=>[o.name,o.material])).toEqual([['Desk','owner-oak'],['Desk','owner-oak']]);
  expect(after.objects.find(o=>o.id==='cap')).toMatchObject({parentId:'frame',params:{meshRef:null,materialId:'brass'},provenance:'visual only'});
  expect(after.objects.find(o=>o.id==='locked')).toEqual(scene.objects.find(o=>o.id==='locked'));
  expect(after.objects.find(o=>o.id==='independent')).toEqual(scene.objects.find(o=>o.id==='independent'));
  expect(after.objects.map(o=>o.provenance)).toEqual(scene.objects.map(o=>o.provenance));
  await panel.getByRole('button',{name:'Undo material change'}).click();
  await expect.poll(async()=>sceneContent(await read())).toEqual(sceneContent(scene));
  await panel.getByRole('button',{name:'Redo material change'}).click();
  await expect.poll(async()=>sceneContent(await read())).toEqual(sceneContent(after));
  // Explicit finish opt-in creates a palette ID rather than writing raw text.
  await panel.getByRole('row').filter({hasText:'Desk'}).click();
  await panel.getByLabel('Use catalogue finish').check();
  await panel.getByRole('button',{name:'Preview replacement',exact:true}).click();
  await expect(preview).toContainText('Add scene material: Laminate');
  await preview.getByRole('button',{name:'Apply catalogue replacement'}).click();
  await expect.poll(async()=>(await read()).objects.find(o=>o.id==='a')!.material).toBe('catalogue-desk');
  const final=await read();
  expect((final.settings[PARTS_MATERIALS_KEY] as typeof palette).materials.slice(0,2)).toEqual(palette.materials);
  const exported=await api.post(`/api/scenes/${scene.id}/exports`,{data:{kind:'engine'}});expect(exported.status()).toBe(202);
  const pack=await exported.json();
  await expect.poll(async()=>(await (await api.get(`/api/exports/${pack.id}`)).json()).status,{timeout:30_000}).toBe('succeeded');
  const result=await (await api.get(`/api/exports/${pack.id}`)).json();
  const download=async(path:string)=>{const f=result.files.find((f:{path:string})=>f.path===path);expect(f).toBeTruthy();return api.get(f.url);};
  const manifest=await (await download('materials.json')).json();
  expect(manifest.assignments.find((a:any)=>a.objectId==='frame')).toMatchObject({explicit:null,effective:'catalogue-desk',parentId:'a',provenance:'visual only'});
  expect(manifest.assignments.find((a:any)=>a.objectId==='cap')).toMatchObject({effective:'brass',parentId:'frame'});
  expect(manifest.warnings.join(' ')).toContain('not baked');
  const gltf=readGlbJson(await (await download('engine/scene.glb')).body()), node=gltf.nodes.find((n:any)=>n.extras.id==='a');
  expect(gltf.materials[gltf.meshes[node.mesh].primitives[0].material].name).toBe('Laminate');
  // Unchanged generated sibling is copied byte-for-byte, never rebaked.
  expect(await (await download('models/locked.glb')).body()).toEqual(Buffer.from(bytes));
  expect((await api.get(`/api/assets/${key}`)).ok()).toBe(true);
  expect(errors).toEqual([]);
  await info.attach('material-export-evidence',{body:JSON.stringify({revision:final.revision,manifest},null,2),contentType:'application/json'});
});

test('previews inherited material effects, recalculates the target and refuses stale previews',async({page,context})=>{
  const {scene}=await setup(context), api=context.request;
  const read=async():Promise<Scene>=>(await api.get(`/api/scenes/${scene.id}`)).json();
  await open(page,scene);await page.getByRole('button',{name:'Materials',exact:true}).click();
  const palette=page.getByRole('region',{name:'Material palette'}), oak=palette.getByRole('listitem').filter({hasText:'Owner Oak / custom'});
  await oak.getByRole('button',{name:'Replace',exact:true}).click();
  const preview=palette.getByRole('dialog',{name:'Replace material'});
  await expect(preview).toContainText('3 explicit assignments will change; 4 objects or parts affected.');
  await expect(preview.getByLabel('Affected material surfaces')).toContainText('frame');
  await expect(preview.getByLabel('Affected material surfaces')).not.toContainText('cap');
  await preview.getByLabel('Replacement material').selectOption('');
  await expect(preview).toContainText('4 objects or parts affected.');
  expect((await read()).revision).toBe(scene.revision);
  const live=await read();expect((await api.post(`/api/scenes/${scene.id}/ops`,{data:{baseRevision:live.revision,ops:[{type:'set notes',id:'independent',notes:'Concurrent edit'}]}})).ok()).toBe(true);
  await expect(preview).toContainText('Scene changed.');
  await expect(preview.getByRole('button',{name:'Replace 3',exact:true})).toBeDisabled();
  await preview.getByRole('button',{name:'Cancel',exact:true}).click();
  await oak.getByRole('button',{name:'Replace',exact:true}).click();
  await expect(preview.getByRole('button',{name:'Replace 3',exact:true})).toBeEnabled();
  await preview.getByRole('button',{name:'Replace 3',exact:true}).click();
  await expect.poll(async()=>(await read()).objects.find(o=>o.id==='a')!.material).toBe('brass');
  await palette.getByRole('button',{name:'Undo material change'}).click();
  await expect.poll(async()=>(await read()).objects.find(o=>o.id==='a')!.material).toBe('owner-oak');
  expect((await read()).objects.find(o=>o.id==='independent')!.notes).toBe('Concurrent edit');
});
