/** Authored hierarchy/finish oracle; no generated mesh, provider result or fabrication claim. */
import base from './experiential.json';
import {sceneSchema,sceneObjectSchema,PARTS_MATERIALS_KEY} from '../../../shared/scene';
export function materialAssembly(){
  const root={...structuredClone(base.scene.objects[0]),material:'root-wood'};
  const part=(id:string,parentId:string,materialId:string|null)=>sceneObjectSchema.parse({
    ...root,id,name:id,parentId,kind:'part',material:null,provenance:'visual only',
    params:{name:id,meshRef:null,source:'manual',confidence:null,hidden:false,materialId},
  });
  const s=sceneSchema.parse({...structuredClone(base.scene),id:'authored-material-assembly',title:'Authored material inheritance',
    objects:[root,part('panel',root.id,'panel-finish'),part('inherited-panel','panel',null),part('root-inherited',root.id,null),{...root,id:'authored-child',parentId:root.id,material:null}],
    settings:{[PARTS_MATERIALS_KEY]:{locked:false,materials:[
      {id:'root-wood',name:'Root plywood',color:'#a07850',roughness:.7,metalness:0},
      {id:'panel-finish',name:'Panel "A", satin\nowner label',color:'#556677',roughness:.5,metalness:0},
    ]}},
  });
  const p={...structuredClone(base.plan),zones:[],routes:[],pointsOfInterest:[],sequence:[],
    equipment:s.objects.slice(1).map((o,i)=>({...base.plan.equipment[0],id:`item-${i}`,objectId:o.id,zoneId:null})),
  };
  return {s,p};
}
