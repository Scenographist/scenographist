import { catalogue, catalogueReplaceOps, selectedRows, type CatalogueReplacementPreview } from '../../shared/lens/arch/schedule';
import { applyOps, blockoutSettings, materialName, meshPartsOf, paletteOf, PARTS_MATERIALS_KEY, validateScene, type Scene, type SceneOp } from '../../shared/scene';
import { ApiError } from '../lib/errors';
import { defaultColor } from './materials';

/** Reuses #58's row replacement. The preview and write derive from the same
 * owned snapshot/revision; source assignments and notes remain user data. */
export function cataloguePlan(scene:Scene, selected:string[], itemId:string, overrideFinish=false):CatalogueReplacementPreview & {next:Scene} {
  const item=catalogue.find(c=>c.id===itemId);
  if(!item) throw new ApiError(404,'Catalogue entry no longer exists; choose another item');
  const rows=selectedRows(scene.objects,selected);
  if(!rows.length) throw new ApiError(400,'Select a furniture schedule row');
  const ids=new Set(rows.flatMap(r=>r.objectIds));
  const targets=scene.objects.filter(o=>ids.has(o.id)), structureLocked=blockoutSettings(scene).structureLocked;
  const lockReason=(o:Scene['objects'][number])=>{
    if(structureLocked) return 'Structure is locked';
    if(o.locked) return 'Geometry is locked';
    const part=meshPartsOf(scene.objects,o.id).find(p=>p.locked);
    return part?`Part ${part.name} is geometry locked`:null;
  };
  const skipped=targets.flatMap(o=>{const reason=lockReason(o);return reason?[{id:o.id,name:o.name,reason}]:[];});
  const writable=targets.filter(o=>!lockReason(o)), allowed=new Set(writable.map(o=>o.id));
  const ops:SceneOp[]=[];
  const palette=paletteOf(scene);
  let material=item.finish as string, createdMaterial:null|{id:string;name:string}=null;
  if(palette && writable.some(o=>overrideFinish||o.material===null)) {
    const matching=palette.materials.filter(m=>m.name===item.finish);
    if(matching.length===1) material=matching[0].id;
    else {
      if(palette.materials.length>=500) throw new ApiError(422,'The scene palette is full; reuse an existing finish before adding a catalogue material');
      let id=`catalogue-${item.id}`, suffix=1;
      while(palette.materials.some(m=>m.id===id)) id=`catalogue-${item.id}-${suffix++}`;
      material=id; createdMaterial={id,name:item.finish};
      ops.push({type:'set scene setting',key:PARTS_MATERIALS_KEY,value:{...palette,materials:[...palette.materials,{id,name:item.finish,color:defaultColor(item.finish),roughness:.7,metalness:0}]}});
    }
  }
  ops.push(...catalogueReplaceOps(scene.objects,rows.map(r=>({...r,objectIds:r.objectIds.filter(id=>allowed.has(id))})),item,{material,overrideFinish}));
  const next=applyOps(scene,ops);
  const affected=writable.filter(o=>JSON.stringify(o)!==JSON.stringify(next.objects.find(n=>n.id===o.id))).map(o=>({id:o.id,name:o.name,from:materialName(scene,o.material),to:materialName(next,next.objects.find(n=>n.id===o.id)!.material),assetRemoved:!!o.asset}));
  const parts=writable.filter(o=>o.asset).flatMap(o=>meshPartsOf(scene.objects,o.id).map(p=>({id:p.id,name:String(p.params.name),ownerId:o.id})));
  return {next, revision:scene.revision, changed:affected.length, rows:rows.map(r=>({key:r.key,item:r.item,objectIds:r.objectIds})),affected,skipped,parts,createdMaterial,violations:validateScene(next),warnings:parts.length||writable.some(o=>o.asset)?['The old generated asset is detached. Existing parts keep their IDs, names, materials and visual-only provenance; their old mesh references become unmatched. The stored source asset is retained for history.']:[]};
}
