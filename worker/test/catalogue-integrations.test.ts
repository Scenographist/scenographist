import { expect, it } from 'vitest';
import { cataloguePlan } from '../services/catalogue';
import { catalogueReplaceOps, selectedRows, scheduleRows } from '../../shared/lens/arch/schedule';
import { effectiveMaterialKey, paletteOf, sceneContent, PARTS_MATERIALS_KEY, type Scene } from '../../shared/scene';
import { input, obj, sceneFor } from './lens-helpers';
import { json, requestAs, resetDatabase } from './helpers';

const palette={locked:false,materials:[{id:'owner-oak',name:'Owner Oak / custom name',color:'#aabbcc',roughness:.4,metalness:.1},{id:'brass',name:'Owner brass',color:'#eedd88',roughness:.2,metalness:1}]};
function assembly():Scene {
  const chair=(id:string,x:number)=>obj(id,{name:'Chair',group:'props',role:'chair',material:'owner-oak',asset:'users/u/model.glb',size:{width:.5,depth:.5,height:.9},position:{x,y:.45,z:0},notes:'Owner assembly notes'});
  const part=(id:string,parentId:string,materialId:string|null)=>obj(id,{kind:'part',parentId,params:{name:id,meshRef:0,source:'automatic',confidence:null,hidden:false,materialId},provenance:'visual only'});
  return {id:'s',projectId:'p',title:'Assembly',discipline:'architecture',revision:1,settings:{[PARTS_MATERIALS_KEY]:palette},bounds:{width:24,depth:18,height:12},objects:[chair('a',-4),chair('b',0),{...chair('locked',4),locked:true},part('frame','a',null),part('cap','frame','brass'),obj('independent',{name:'Stool',position:{x:8,y:.5,z:0},material:'brass'})]};
}
it('plans whole rows, exposes skipped locks and preserves explicit material IDs, notes and part hierarchy',()=>{
  const s=assembly(), before=structuredClone(s), plan=cataloguePlan(s,['b'],'desk');
  expect(plan.changed).toBe(2);expect(plan.affected.map(o=>o.id)).toEqual(['a','b']);
  expect(plan.skipped.map(o=>o.id)).toEqual(['locked']);expect(plan.parts.map(o=>o.id)).toEqual(['frame','cap']);
  for(const id of ['a','b']) {
    const o=plan.next.objects.find(o=>o.id===id)!;
    expect(o.material).toBe('owner-oak');expect(o.asset).toBeNull();expect(o.notes).toContain('Owner assembly notes');expect(o.notes).toContain('Catalogue: desk');
  }
  expect(plan.next.objects.find(o=>o.id==='cap')).toMatchObject({parentId:'frame',params:{materialId:'brass',meshRef:null},provenance:'visual only'});
  expect(plan.next.objects.find(o=>o.id==='independent')).toEqual(s.objects.find(o=>o.id==='independent'));
  expect(paletteOf(plan.next)!.materials).toEqual(palette.materials);expect(s).toEqual(before);
});
it('resolves an opted-in catalogue finish to a real palette ID and retains all owner names',()=>{
  const s=assembly(), plan=cataloguePlan(s,['a'],'desk',true);
  expect(plan.createdMaterial?.name).toBe('Laminate');
  expect(plan.next.objects.find(o=>o.id==='a')!.material).toBe(plan.createdMaterial!.id);
  expect(plan.next.objects.find(o=>o.id==='locked')!.material).toBe('owner-oak');
  expect(paletteOf(plan.next)!.materials.slice(0,2)).toEqual(palette.materials);
  expect(effectiveMaterialKey(plan.next,plan.next.objects.find(o=>o.id==='frame')!)).toBe(plan.createdMaterial!.id);
  expect(effectiveMaterialKey(plan.next,plan.next.objects.find(o=>o.id==='cap')!)).toBe('brass');
});
it('keeps shared meshes with independent finishes or precise dimensions in separate rows; parts are not furniture',()=>{
  const s=assembly();s.objects.find(o=>o.id==='b')!.material='brass';s.objects.find(o=>o.id==='locked')!.size.width=.50001;
  const rows=scheduleRows(s.objects);
  expect(selectedRows(s.objects,['a'])[0].objectIds).toEqual(['a']);
  expect(rows.flatMap(r=>r.objectIds)).not.toContain('frame');expect(rows.flatMap(r=>r.objectIds)).not.toContain('cap');
  expect(()=>cataloguePlan(s,['a'],'deleted-entry')).toThrow('Catalogue entry no longer exists');
  expect(catalogueReplaceOps(s.objects,selectedRows(s.objects,['a']),{id:'desk',name:'Desk',category:'work',width:1.6,depth:.8,height:.74,finish:'Laminate',notes:'Generic'})).toHaveLength(6);
});
it('refuses overlong catalogue annotations without dropping owner notes or partially mutating a row',()=>{
  const s=assembly();s.objects.find(o=>o.id==='b')!.notes='x'.repeat(2000);
  const before=structuredClone(s);
  expect(()=>cataloguePlan(s,['a'],'desk')).toThrow(/note limit/);
  expect(s).toEqual(before);
});

it('previews without writes, rejects stale/deleted choices, applies atomically and restores material content through undo/redo snapshots',async()=>{
  await resetDatabase();const {user,scene}=await sceneFor('catalogue-preview@example.test','architecture');
  const objects=assembly().objects.reverse().map(({provenance,...o})=>({...o,asset:o.asset?`users/${user.id}/model.glb`:null}));
  const created=await requestAs(user,`/api/scenes/${scene.id}/ops`,json('POST',{baseRevision:scene.revision,ops:[{type:'set scene setting',key:PARTS_MATERIALS_KEY,value:palette},...objects.map(object=>({type:'add',object}))]}));
  expect(created.status).toBe(200);const before:Scene=await created.json();
  const path=`/api/scenes/${scene.id}/catalogue/replace`, body={baseRevision:before.revision,objectIds:['b'],itemId:'desk',overrideFinish:true};
  expect((await requestAs(user,path,json('POST',{...body,itemId:'deleted',dryRun:true}))).status).toBe(404);
  const preview=await requestAs(user,path,json('POST',{...body,dryRun:true}));expect(preview.status).toBe(200);
  expect(await preview.json()).toMatchObject({changed:2,revision:before.revision});
  const read=async():Promise<Scene>=>(await requestAs(user,`/api/scenes/${scene.id}`)).json();
  expect((await read()).revision).toBe(before.revision);
  const applied=await requestAs(user,path,json('POST',body));expect(applied.status).toBe(200);
  const after:Scene=(await applied.json() as any).scene;
  expect((await requestAs(user,path,json('POST',body))).status).toBe(409);
  expect(after.objects.map(o=>o.provenance)).toEqual(before.objects.map(o=>o.provenance));
  const undo=await requestAs(user,`/api/scenes/${scene.id}`,json('PUT',{baseRevision:after.revision,...sceneContent(before)}));expect(undo.status).toBe(200);
  const restored:Scene=await undo.json();expect(restored.objects).toEqual(before.objects);
  const redo=await requestAs(user,`/api/scenes/${scene.id}`,json('PUT',{baseRevision:restored.revision,...sceneContent(after)}));expect(redo.status).toBe(200);
  expect((await redo.json() as Scene).objects).toEqual(after.objects);
});

it('replaces a maximum-size 500-object row as one revision rather than a partial batch',async()=>{
  await resetDatabase();const {user,scene}=await sceneFor('catalogue-500@example.test','architecture',{width:100,depth:100,height:8});
  const objects=Array.from({length:500},(_,i)=>input(`chair-${i}`,{name:'Chair',group:'props',role:'chair',size:{width:.5,depth:.5,height:.9},position:{x:(i%25)*2-24,y:.45,z:Math.floor(i/25)*2-19}}));
  const added=await requestAs(user,`/api/scenes/${scene.id}/ops`,json('POST',{baseRevision:scene.revision,ops:objects.map(object=>({type:'add',object}))}));expect(added.status).toBe(200);
  const live:Scene=await added.json();
  const result=await requestAs(user,`/api/scenes/${scene.id}/catalogue/replace`,json('POST',{baseRevision:live.revision,objectIds:['chair-0'],itemId:'desk'}));expect(result.status).toBe(200);
  const next:Scene=(await result.json() as any).scene;
  expect(next.revision).toBe(live.revision+1);expect(next.objects).toHaveLength(500);expect(next.objects.every(o=>o.name==='Desk')).toBe(true);
},30_000);

it('does not report unchanged catalogue instances as affected or create empty history revisions',()=>{
  const first=cataloguePlan(assembly(),['a'],'desk');
  const again=cataloguePlan(first.next,['a'],'desk');
  expect(again.changed).toBe(0);expect(again.affected).toEqual([]);
});

it('previews a locked nested mesh region as an assembly skip rather than failing after Apply',()=>{
  const s=assembly();s.objects.find(o=>o.id==='cap')!.locked=true;
  const plan=cataloguePlan(s,['a'],'desk');
  expect(plan.affected.map(o=>o.id)).toEqual(['b']);
  expect(plan.skipped.find(o=>o.id==='a')?.reason).toContain('cap');
  expect(plan.next.objects.find(o=>o.id==='a')).toEqual(s.objects.find(o=>o.id==='a'));
});
