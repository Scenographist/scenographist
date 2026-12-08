import { expect, it } from 'vitest';
import { applyOps, effectiveMaterialKey, meshPartsOf, paletteOf, partsMaterialsSchema, replacementOps, sceneContent, PARTS_MATERIALS_KEY, type Scene } from '../../shared/scene';
import { obj } from './lens-helpers';
import { initPaletteOps } from '../services/materials';
import { sceneFor } from './lens-helpers';
import { json, requestAs, resetDatabase } from './helpers';

const part=(id:string,parentId:string,key:string|null=null)=>obj(id,{kind:'part',parentId,params:{name:id,meshRef:0,source:'manual',confidence:null,hidden:false,materialId:key}});
const scene=():Scene=>({id:'s',projectId:'p',title:'Assembly',discipline:'architecture',revision:1,settings:{},bounds:{width:24,depth:18,height:12},objects:[obj('root',{material:'Oak'}),part('frame','root'),part('leg','frame'),part('cap','frame','Brass'),obj('authored',{parentId:'root',material:null}),part('authored-part','authored')]});

it('inherits material only through mesh-region ancestry and preserves explicit overrides',()=>{
  const s=scene();
  expect(s.objects.map(o=>[o.id,effectiveMaterialKey(s,o)])).toEqual([['root','Oak'],['frame','Oak'],['leg','Oak'],['cap','Brass'],['authored',null],['authored-part',null]]);
  expect(meshPartsOf(s.objects,'root').map(o=>o.id)).toEqual(['frame','leg','cap']);
});
it('canonicalizes direct part assignment and clears an override back to inheritance',()=>{
  const s=scene(), next=applyOps(s,[{type:'set material',id:'leg',material:'Steel'}]);
  const leg=next.objects.find(o=>o.id==='leg')!;
  expect(leg.params.materialId).toBe('Steel');expect(leg.material).toBeNull();
  expect(effectiveMaterialKey(next,leg)).toBe('Steel');
  const clear=applyOps(next,[{type:'set material',id:'frame',partId:'leg',material:null}]);
  expect(effectiveMaterialKey(clear,clear.objects.find(o=>o.id==='leg')!)).toBe('Oak');
  expect(next.objects.map(o=>o.provenance)).toEqual(s.objects.map(o=>o.provenance));
});
it('preserves the geometry-lock policy allowing surface edits on nested parts',()=>{
  for(const id of ['root','frame','leg']) for(const direct of [true,false]) {
    const s=scene();s.objects.find(o=>o.id===id)!.locked=true;
    const next=applyOps(s,[direct?{type:'set material',id:'leg',material:'Steel'}:{type:'set material',id:'frame',partId:'leg',material:'Steel'}]);
    expect(next.objects.find(o=>o.id==='leg')!.params.materialId).toBe('Steel');
    expect(s.objects.find(o=>o.id==='leg')!.params.materialId).toBeNull();
  }
});
it('invalidates all old mesh-region references when an asset changes, preserving independent authored children',()=>{
  const s=scene();
  const next=applyOps(s,[{type:'set asset',id:'root',asset:'users/u/new.glb'}]);
  expect(meshPartsOf(next.objects,'root').every(o=>o.params.meshRef===null)).toBe(true);
  expect(next.objects.find(o=>o.id==='authored-part')!.params.meshRef).toBe(0);
  expect(next.objects.find(o=>o.id==='cap')!.params.materialId).toBe('Brass');
  expect(next.objects.find(o=>o.id==='leg')!.parentId).toBe('frame');
});
it('preserves legacy user material names exactly and rejects duplicate catalogue identifiers',()=>{
  const s=scene(), name='Owner finish / '+ 'A'.repeat(300);
  s.objects=[obj('root',{material:name})];
  const next=applyOps(s,initPaletteOps(s));
  expect(paletteOf(next)!.materials[0].name).toBe(name);
  const material={id:'same',name:'Finish',color:'#abcdef',roughness:.4,metalness:0};
  expect(partsMaterialsSchema.safeParse({materials:[material,{...material,name:'Different'}],locked:false}).success).toBe(false);
  expect(next.settings[PARTS_MATERIALS_KEY]).toBeTruthy();
});

it('restores disjoint palettes and their part assignments together across take versions', async()=>{
  await resetDatabase();
  const {user,scene:s}=await sceneFor('palette-versions@example.test','architecture');
  const palette=(id:string)=>({materials:[{id,name:`Owner ${id}`,color:'#abcdef',roughness:.7,metalness:0}],locked:false});
  const first=await requestAs(user,`/api/scenes/${s.id}/ops`,json('POST',{baseRevision:s.revision,ops:[
    {type:'set scene setting',key:PARTS_MATERIALS_KEY,value:palette('a')},
    {type:'add',object:(({provenance,...object})=>object)(obj('root',{material:'a'}))},
    {type:'add',object:(({provenance,...object})=>object)(part('leaf','root','a'))},
  ]}));
  expect(first.status).toBe(200);
  const live:Scene=await first.json();
  const take=await requestAs(user,`/api/scenes/${s.id}/takes`,json('POST',{name:'Palette A'}));
  expect(take.status).toBe(201);const saved:any=await take.json();
  const current:Scene=await (await requestAs(user,`/api/scenes/${s.id}`)).json();
  const replacement={...current,settings:{...current.settings,[PARTS_MATERIALS_KEY]:palette('b')},objects:current.objects.map(o=>o.kind==='part'?{...o,params:{...o.params,materialId:'b'}}:{...o,material:'b'})};
  const {sceneContent}=await import('../../shared/scene');
  const changed=await requestAs(user,`/api/scenes/${s.id}`,json('PUT',{baseRevision:current.revision,...sceneContent(replacement)}));
  expect(changed.status).toBe(200);
  const restored=await requestAs(user,`/api/takes/${saved.id}/restore`,json('POST',{}));
  expect(restored.status).toBe(200);
  const result:Scene=await (await requestAs(user,`/api/scenes/${s.id}`)).json();
  expect(paletteOf(result)!.materials[0]).toMatchObject({id:'a',name:'Owner a'});
  expect(result.objects.map(o=>effectiveMaterialKey(result,o))).toEqual(['a','a']);
  expect(result.objects.map(o=>o.provenance)).toEqual(live.objects.map(o=>o.provenance));
});

it('restores newly added and reparented part bindings after an asset invalidates the previous tree',()=>{
  for(const mode of ['new','moved'] as const) {
    const s=scene();s.objects[0].asset='users/u/old.glb';
    if(mode==='new') s.objects=s.objects.filter(o=>o.kind!=='part');
    const desired=structuredClone(s);desired.objects[0].asset='users/u/new.glb';
    if(mode==='new') desired.objects.push(part('restored','root'));
    else desired.objects.find(o=>o.id==='leg')!.parentId='authored';
    const result=applyOps(s,replacementOps(s.objects,sceneContent(desired).objects));
    expect(result.objects).toEqual(desired.objects);
  }
});
