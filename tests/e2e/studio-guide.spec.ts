import { expect,test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { openRow, openTools, simpleEntry } from './simple-studio';
import type { Scene,SceneObject,SceneObjectInput } from '../../shared/scene';
import { buildSync } from 'esbuild';
import { createHash } from 'node:crypto';
import { Box3,Vector3 } from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
// Bundle the real writer for Node, keeping Worker-only ambient bindings out
// of the browser-test TypeScript target (same boundary as recorded fixtures).
const writerModule:{exports:{writeLayoutGlb?:(scene:Scene)=>Uint8Array}}={exports:{}};
new Function('module','exports',buildSync({entryPoints:['worker/services/export/glb.ts'],bundle:true,write:false,platform:'node',format:'cjs'}).outputFiles[0].text)(writerModule,writerModule.exports);
const writeLayoutGlb=writerModule.exports.writeLayoutGlb!;

const prism:SceneObject={id:'native-prism',parentId:null,name:'Native prism',group:'set',role:'platform',kind:'box',params:{},
 position:{x:0,y:1.5,z:0},size:{width:2,height:3,depth:4},rotation:{x:0,y:0,z:0},status:'blockout',asset:null,material:null,notes:null,visible:true,locked:false,provenance:'exact'};
async function sceneFor(context:import('@playwright/test').BrowserContext,group:string){
 await fixtureOwner(context,group);
 const project=await (await context.request.post('/api/projects',{data:{title:'Guide fixture',category:'stage-design',chatType:'concept'}})).json();
 return await (await context.request.post(`/api/projects/${project.id}/scenes`,{data:{title:'Guide fixture',discipline:'game'}})).json() as Scene;
}
for(const width of [1440,390]) test(`Guided and Advanced keep the same selection and scene, with contextual keyboard actions at ${width}px`,async({page,context})=>{
 const phone=width===390;
 await page.setViewportSize({width,height:900});
 const scene=await sceneFor(context,`b1-guide-${width}`);
 const {provenance,...input}=prism;
 expect((await context.request.post(`/api/scenes/${scene.id}/ops`,{data:{baseRevision:scene.revision,ops:[{type:'add',object:input}]}})).status()).toBe(200);
 await page.goto(`/studio/${scene.id}`);
 if(width===390)await page.getByRole('button',{name:'Outliner',exact:true}).click();
 await page.getByRole('button',{name:'Native prism',exact:true}).focus();await page.keyboard.press('Enter');
 const selected=page.getByRole('treeitem',{selected:true});await expect(selected).toContainText('Native prism');
 const before=await (await context.request.get(`/api/scenes/${scene.id}`)).json();
 // #5: Guided is one step away from Advanced, by command or by its button.
 const toGuided=async()=>{
  await page.locator('body').press('ControlOrMeta+k');
  await page.getByPlaceholder('Find a command').fill('toggle guided');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('region',{name:'Guided Studio'})).toBeVisible();
  if(phone)await expect(simpleEntry(page)).toHaveAttribute('aria-pressed','true');
  // The selection carries over.
  await expect(page.getByTestId('guided-selection-bar')).toContainText('Selected Native prism');
 };
 await toGuided();
 let actions=await openTools(page);
 await actions.getByRole('button',{name:phone?'Rehearse':'Rehearsal',exact:true}).focus();await page.keyboard.press('Enter');
 const rehearsal=page.getByRole('region',{name:'Rehearsal dock contents'});
 await expect(rehearsal).toBeFocused();
 await expect(rehearsal.getByText('This scene has no score yet. Nothing is stored until you save.')).toBeVisible();
 expect(await (await context.request.get(`/api/scenes/${scene.id}`)).json()).toEqual(before);
 await toGuided();
 actions=await openTools(page);
 if(phone)await expect(actions.getByRole('button',{name:'Render',exact:true})).toBeDisabled();
 else await openRow(page,'What a visitor sees');
 const walk=actions.getByRole('button',{name:phone?'Walk':'Walk in at eye height',exact:true});
 await expect(walk).toBeEnabled();
 await walk.focus();await page.keyboard.press('Enter');
 await expect(page.getByRole('button',{name:'Stop walking',exact:true})).toBeAttached();
 await page.keyboard.press('Escape');
 await expect(page.getByRole('button',{name:'Stop walking',exact:true})).toHaveCount(0);
 // Walking stays in Guided, with the selection it had.
 await expect(page.getByRole('region',{name:'Guided Studio'})).toBeVisible();
 await expect(page.getByTestId('guided-selection-bar')).toContainText('Selected Native prism');
 actions=await openTools(page);
 await actions.getByRole('button',{name:phone?'Draw primitives · Advanced Blockout':/^Draw/}).focus();await page.keyboard.press('Enter');
 await expect(page.getByRole('button',{name:'Blockout 1',exact:true})).toBeFocused();
 await toGuided();
 actions=await openTools(page);
 await actions.getByRole('button',{name:/^Export/}).focus();await page.keyboard.press('Enter');
 const dialog=page.getByRole('dialog');await expect(dialog).toBeVisible();
 await expect.poll(()=>dialog.evaluate(d=>d.contains(document.activeElement))).toBe(true);
 await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
 await expect(actions.getByRole('button',{name:/^Export/})).toBeFocused();
 const {default:AxeBuilder}=await import('@axe-core/playwright');const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa','wcag22aa']).analyze();expect(axe.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target)}))).toEqual([]);
 await page.keyboard.press('Escape');await expect(actions).toHaveCount(0);
 // The way out by keyboard returns to Advanced without losing anything.
 if(phone)await page.getByRole('group',{name:'Studio workspace'}).getByRole('button',{name:'Advanced',exact:true}).focus();
 else await (await openTools(page)).getByRole('button',{name:/^Full workspace/}).focus();await page.keyboard.press('Enter');
 await expect(page.getByRole('region',{name:'Guided Studio'})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Blockout 1',exact:true})).toBeFocused();
 if(width===390)await page.getByRole('button',{name:'Outliner',exact:true}).click();
 await expect(page.getByRole('treeitem',{selected:true})).toContainText('Native prism');
 expect(await (await context.request.get(`/api/scenes/${scene.id}`)).json()).toEqual(before);
});

test('a Scenographist-exported GLB keeps measured dimensions, digest, placement and last take across context loss and reopen',async({page,context},info)=>{
 const scene=await sceneFor(context,'b1-native-export-glb');
 const source:Scene={...scene,id:'synthetic-export-source',title:'Synthetic prism',objects:[prism]};
 const bytes=writeLayoutGlb(source), digest=createHash('sha256').update(bytes).digest('hex');
 const loaded=await new GLTFLoader().parseAsync(new Uint8Array(bytes).buffer,'');
 const measured=new Box3().setFromObject(loaded.scene).getSize(new Vector3());
 expect(measured.toArray()).toEqual([2,3,4]);
 const upload=await context.request.post('/api/assets',{data:Buffer.from(bytes),headers:{'Content-Type':'model/gltf-binary'}});expect(upload.status()).toBe(201);
 const {key}=await upload.json();const download=await context.request.get(`/api/assets/${key}`);expect(createHash('sha256').update(await download.body()).digest('hex')).toBe(digest);
 const {provenance,...drawn}=prism;const placed:SceneObjectInput={...drawn,position:{x:3,y:1.5,z:0},asset:key};
 expect((await context.request.post(`/api/scenes/${scene.id}/ops`,{data:{baseRevision:scene.revision,ops:[{type:'add',object:placed}]}})).status()).toBe(200);
 const takes=await (await context.request.get(`/api/scenes/${scene.id}/takes`)).json();const current=takes.takes.find((t:{current:boolean})=>t.current).id;
 await page.goto(`/studio/${scene.id}`);
 await page.getByRole('treeitem').getByRole('button',{name:'Native prism',exact:true}).click();
 // The lens reports the loaded asset's source measurement. Renderer totals
 // also include the ground/overlays and are not an asset triangle count.
 await expect(page.getByText('12 triangles',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Dress 2',exact:true}).click();
 const lost=await page.getByLabel('Scene viewport').locator('canvas').first().evaluate((canvas:HTMLCanvasElement)=>{const gl=canvas.getContext('webgl2');const ext=gl?.getExtension('WEBGL_lose_context');ext?.loseContext();return !!ext;});expect(lost).toBe(true);
 await expect(page.getByTestId('viewport-context-lost')).toContainText('outliner and inspector still edit');
 const x=page.getByLabel('position x',{exact:true});await x.fill('4');await x.press('Tab');
 await expect.poll(async()=> (await (await context.request.get(`/api/scenes/${scene.id}`)).json()).objects[0].position.x).toBe(4);
 const updated=await (await context.request.get(`/api/scenes/${scene.id}`)).json();expect(updated.settings.takes.currentTakeId).toBe(current);
 expect(updated.objects[0]).toMatchObject({size:{width:2,height:3,depth:4},position:{x:4,y:1.5,z:0},provenance:'visual only'});
 await page.reload();await page.getByRole('treeitem').getByRole('button',{name:'Native prism',exact:true}).click();await expect(page.getByText('12 triangles',{exact:true})).toBeVisible();
 expect(createHash('sha256').update(await (await context.request.get(`/api/assets/${key}`)).body()).digest('hex')).toBe(digest);
 expect((await (await context.request.get(`/api/scenes/${scene.id}`)).json()).objects[0].position.x).toBe(4);
 await info.attach('synthetic-native-export-evidence',{body:JSON.stringify({origin:'Scenographist handoff writer; synthetic fixture, not an admitted native model job',sha256:digest,bytes:bytes.length,measuredMetres:measured.toArray(),loadedTriangles:12,placementReopened:true,lastTakeRetained:true,hardwareAcceptance:false}),contentType:'application/json'});
});
