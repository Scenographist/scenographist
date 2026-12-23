import { expect, it } from 'vitest';
import { glbParts } from '../../shared/glb-parts';
import { splitOps } from '../../shared/parts-split';
import { applyOps, meshPartsOf, type Scene } from '../../shared/scene';
import { obj } from './lens-helpers';

const source = (reordered=false) => {
  const body={name:'Body',mesh:0,extras:{id:'body-stable'},children:[reordered?1:2]};
  const cap={name:'Cap',mesh:0,extras:{id:'cap-stable'}};
  return glbParts({scene:0,scenes:[{nodes:[0]}],nodes:reordered?[{name:'Assembly',children:[2]},cap,body]:[{name:'Assembly',children:[1]},body,cap],meshes:[{primitives:[{attributes:{POSITION:0}}]}],accessors:[{min:[-.5,0,-.5],max:[.5,1,.5]}]});
};
const initial=():Scene=>({id:'s',projectId:'p',title:'Assembly',revision:1,discipline:'architecture',bounds:{width:24,depth:18,height:12},settings:{},objects:[obj('root',{asset:'users/u/old.glb',material:'Oak'})]});
it('retains nested mesh hierarchy, instance identities, owner labels and overrides across reordered source nodes',()=>{
  const first=initial();
  const split=applyOps(first,splitOps(first.objects,first.objects[0],source(),'users/u/new.glb',i=>`part-${i}`));
  expect(meshPartsOf(split.objects,'root').map(p=>[p.id,p.parentId,p.params.meshRef])).toEqual([['part-0','root','node:1'],['part-1','part-0','node:2']]);
  const edited=applyOps(split,[{type:'rename',id:'part-1',name:'Owner cap label'},{type:'set params',id:'part-1',params:{...split.objects[2].params,name:'Owner surface name',hidden:true,materialId:'Brass'}}]);
  const again=applyOps(edited,splitOps(edited.objects,edited.objects[0],source(true),'users/u/next.glb',i=>`new-${i}`));
  const cap=again.objects.find(o=>o.id==='part-1')!;
  expect(cap).toMatchObject({name:'Owner cap label',parentId:'part-0',params:{name:'Owner surface name',hidden:true,materialId:'Brass',sourcePath:'id:cap-stable',sourceNodeIndex:1}});
  expect(again.objects.map(o=>o.id)).toEqual(edited.objects.map(o=>o.id));
  expect(again.objects.map(o=>o.provenance)).toEqual(edited.objects.map(o=>o.provenance));
});
it('does not arbitrarily bind duplicate labels or steal parts from independent authored children',()=>{
  const s=initial();
  const p=(id:string,parentId:string)=>obj(id,{kind:'part',parentId,params:{name:'Duplicate',meshRef:null,source:'manual',confidence:null,hidden:false,materialId:'Owner finish'}});
  s.objects.push(p('a','root'),p('b','root'),obj('independent',{parentId:'root'}),p('other','independent'));
  const parts=glbParts({nodes:[{name:'Duplicate',mesh:0},{name:'Duplicate',mesh:0}],scenes:[{nodes:[0,1]}],meshes:[{primitives:[{attributes:{POSITION:0}}]}],accessors:[{min:[0,0,0],max:[1,1,1]}]});
  expect(parts.every(p=>p.sourcePath===undefined)).toBe(true);
  const next=applyOps(s,splitOps(s.objects,s.objects[0],parts,'users/u/new.glb',i=>`new-${i}`));
  expect(next.objects.find(o=>o.id==='a')!.params.meshRef).toBeNull();
  expect(next.objects.find(o=>o.id==='b')!.params.materialId).toBe('Owner finish');
  expect(next.objects.find(o=>o.id==='other')).toEqual(s.objects.find(o=>o.id==='other'));
  expect(next.objects.filter(o=>o.id.startsWith('new-'))).toHaveLength(2);
  expect(()=>splitOps(s.objects,s.objects[0],parts,'users/u/new.glb',()=> 'a')).toThrow(/identifier already exists/);
});
it('invalidates per-file node indices on asset replacement before another split',()=>{
  const s=initial();
  const split=applyOps(s,splitOps(s.objects,s.objects[0],source(),'users/u/segmented.glb',i=>`part-${i}`));
  const changed=applyOps(split,[{type:'set asset',id:'root',asset:'users/u/unrelated.glb'}]);
  expect(changed.objects.filter(o=>o.kind==='part').every(o=>o.params.sourceNodeIndex===undefined && o.params.meshRef===null)).toBe(true);
  const unrelated=source().map(p=>({...p,name:'Unrelated',sourcePath:undefined}));
  const next=applyOps(changed,splitOps(changed.objects,changed.objects[0],unrelated,'users/u/unrelated.glb',i=>`new-${i}`));
  expect(next.objects.filter(o=>o.id.startsWith('new-'))).toHaveLength(2);
  expect(next.objects.find(o=>o.id==='part-1')!.params.meshRef).toBeNull();
});

it.each(['id:replacement-cap', undefined])('keeps a finish on a missing explicit part when a same-name replacement has identity %s', (identity) => {
  const scene = initial();
  const original = source();
  const first = applyOps(scene, splitOps(scene.objects, scene.objects[0], original, 'first.glb', i => `part-${i}`));
  const cap = first.objects.find(part => part.id === 'part-1')!;
  const edited = applyOps(first, [{ type: 'set params', id: cap.id, params: { ...cap.params, name: 'Replacement label', materialId: 'Brass' } }]);
  const replacement = source(true).map(part => part.sourcePath === 'id:cap-stable'
    ? { ...part, sourcePath: identity, name: 'Replacement label' }
    : part);
  const changed = applyOps(edited, splitOps(edited.objects, edited.objects[0], replacement, 'replacement.glb', i => `replacement-${i}`));
  expect(changed.objects.find(part => part.id === cap.id)?.params).toMatchObject({
    meshRef: null, name: 'Replacement label', sourcePath: 'id:cap-stable', materialId: 'Brass',
  });
  const replacementPart = changed.objects.find(part => part.id.startsWith('replacement-'))!;
  expect(replacementPart.params).toMatchObject({ name: 'Replacement label', materialId: null });
  expect(changed.objects.find(part => part.id === 'part-0')?.params).toMatchObject({ sourcePath: 'id:body-stable', materialId: null });
  const repeated = splitOps(changed.objects, changed.objects[0], replacement, 'replacement.glb', i => `duplicate-${i}`);
  expect(repeated.some(op => op.type === 'add')).toBe(false);

  const restored = applyOps(changed, splitOps(changed.objects, changed.objects[0], original, 'first.glb', i => `restored-${i}`));
  expect(restored.objects.find(part => part.id === cap.id)?.params).toMatchObject({
    meshRef: 'node:2', materialId: 'Brass',
  });
  expect(restored.objects.find(part => part.id === replacementPart.id)?.params.meshRef).toBeNull();
});
