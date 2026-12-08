import { expect, it } from 'vitest';
import { materialManifest, linearColor } from '../../shared/materials';
import { PARTS_MATERIALS_KEY, type Scene } from '../../shared/scene';
import { writeLayoutGlb, readGlbJson } from '../services/export/glb';
import { writeLayoutUsda } from '../services/export/usda';
import { writeIfc } from '../services/export/ifc';
import { writeSchedule } from '../services/export/contributors';
import { planPackage } from '../services/export/manifest';
import { obj } from './lens-helpers';

it('keeps palette IDs, exact owner names and inherited part assignments consistent in exchange metadata and PBR previews',()=>{
  const material={id:'owner-finish',name:'Owner Oak, "édition"',color:'#808080',roughness:.25,metalness:.6};
  const scene:Scene={id:'s',projectId:'p',title:'Materials',discipline:'architecture',revision:2,bounds:{width:24,depth:18,height:12},settings:{[PARTS_MATERIALS_KEY]:{materials:[material],locked:false}},objects:[obj('root',{name:'Chair',material:material.id,asset:'users/u/source.glb',provenance:'visual only'}),obj('part',{kind:'part',parentId:'root',provenance:'visual only',params:{name:'Surface',meshRef:0,source:'automatic',confidence:null,hidden:false,materialId:null}})]};
  const gltf=readGlbJson(writeLayoutGlb(scene)), node=gltf.nodes[0], pbr=gltf.materials[gltf.meshes[node.mesh].primitives[0].material];
  expect(pbr).toMatchObject({name:material.name,extras:{materialId:material.id},pbrMetallicRoughness:{baseColorFactor:[...linearColor(material.color),1],roughnessFactor:.25,metallicFactor:.6}});
  expect(pbr.pbrMetallicRoughness.baseColorFactor[0]).toBeCloseTo(.2158605,6);
  expect(node.extras).toMatchObject({id:'root',materialId:material.id,materialName:material.name,provenance:'visual only'});
  const manifest=materialManifest(scene);
  expect(manifest.palette).toEqual([material]);
  expect(manifest.assignments[1]).toMatchObject({objectId:'part',parentId:'root',explicit:null,effective:material.id,material,provenance:'visual only'});
  expect(manifest.warnings.join(' ')).toContain('not baked');
  expect(writeSchedule(scene)).toContain('"Owner Oak, ""édition"""');
  expect(writeSchedule(scene)).toContain(',owner-finish');
  expect(writeLayoutUsda(scene)).toContain('string scenographist:materialId = "owner-finish"');
  expect(writeIfc(scene)).toContain("'MaterialId',$,IFCIDENTIFIER('owner-finish')");
  expect(scene.objects[0].provenance).toBe('visual only');
  for(const pack of ['previs','stage','bim','engine'] as const) {
    const plan=planPackage(scene,pack,{'engine-manifest':{target:'godot4'}});
    expect(plan.files.find(f=>f.path==='materials.json')?.fidelity).toBe('visual_only');
    expect(plan.warnings.join(' ')).toContain('not baked');
  }
});

it('preserves long owner names and non-BMP Unicode in IFC material text properties',()=>{
  const name='Owner 🌳 / '+ 'A'.repeat(300);
  const scene:Scene={id:'s',projectId:'p',title:'Unicode materials',discipline:'architecture',revision:1,bounds:{width:24,depth:18,height:12},settings:{[PARTS_MATERIALS_KEY]:{locked:false,materials:[{id:'owner',name,color:'#abcdef',roughness:.7,metalness:0}]}},objects:[obj('root',{material:'owner'})]};
  const text=writeIfc(scene);
  // STEP's 32-bit Unicode escape for U+1F333; IfcText has no 255-char label cap.
  expect(text).toContain("'MaterialName',$,IFCTEXT('Owner \\X4\\0001F333\\X0\\ / "+'A'.repeat(300)+"')");
  expect(readGlbJson(writeLayoutGlb(scene)).materials.find((m:any)=>m.extras?.materialId==='owner').name).toBe(name);
});
