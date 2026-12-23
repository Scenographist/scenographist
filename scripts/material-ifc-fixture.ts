/** Original, provider-free material-name corpus for independent IFC parsers.
 * Usage: npx tsx scripts/material-ifc-fixture.ts /tmp/material-encoding */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { writeIfc } from '../worker/services/export/ifc';
import type { Scene, SceneObject } from '../shared/scene';

const directory=process.argv[2];
if(!directory) throw new Error('Provide an output directory');
const names=['Owner 🌳 / '+'A'.repeat(300),"Owner 'quoted' \\ finish",'照明 🔦 / '+'木'.repeat(300)];
const scene:Scene={
  id:'unicode-material',projectId:'p',title:'Material encoding',discipline:'architecture',revision:1,
  bounds:{width:24,depth:18,height:12},
  settings:{'parts-materials':{locked:false,materials:names.map((name,i)=>({id:`m${i}`,name,color:'#abcdef',roughness:.7,metalness:0}))}},
  objects:names.map((_,i):SceneObject=>({
    id:`o${i}`,name:`Object ${i}`,parentId:null,group:'set',role:'box',kind:'box',params:{},
    position:{x:i*3,y:.5,z:0},size:{width:1,depth:1,height:1},rotation:{x:0,y:0,z:0},
    status:'draft',provenance:'exact',asset:null,material:`m${i}`,notes:null,visible:true,locked:false,
  })),
};
mkdirSync(directory,{recursive:true});
writeFileSync(join(directory,'material-encoding.ifc'),writeIfc(scene));
writeFileSync(join(directory,'material-names.json'),JSON.stringify(names));
