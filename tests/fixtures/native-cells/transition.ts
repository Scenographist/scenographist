/** Synthetic GLBs from the existing layout writer, padded to fixed payload
 * sizes. They are not admitted assets, provider exports or device evidence. */
import {parseNativeCells} from '../../../shared/native-cells/manifest';
import {writeLayoutGlb,packGlb,readGlbJson} from '../../../worker/services/export/glb';
import type {Scene} from '../../../shared/scene';
const KiB=1024;
const bounds=(a:number,b:number)=>({min:[a,0,0],max:[b,10,10]});
function paddedGlb(id:string,min:number,max:number,size:number) {
  const scene:Scene={id:'synthetic-cells',projectId:'project-a',title:'Cell fixture',discipline:'stage',bounds:{width:20,height:10,depth:10},revision:1,settings:{},
    objects:[{id,parentId:null,name:id,group:'set',role:'platform',kind:'box',params:{},position:{x:(min+max)/2,y:5,z:5},size:{width:max-min,height:10,depth:10},
      rotation:{x:0,y:0,z:0},status:'blockout',asset:null,material:null,notes:null,visible:true,locked:false,provenance:'exact'}]};
  const original=writeLayoutGlb(scene),json=readGlbJson(original);
  const offset=20+new DataView(original.buffer).getUint32(12,true);
  const source=original.subarray(offset+8),payloadSize=size-original.length+source.length;
  let length=payloadSize;
  for(let i=0;i<8;i++) {
    const payload=new Uint8Array(length);payload.set(source);json.buffers[0].byteLength=length;
    const out=packGlb(json,payload);
    if(out.length===size)return out;
    length+=size-out.length;
  }
  throw new Error('Could not produce exact GLB payload budget fixture');
}
export async function transitionFixture() {
  const bytes=[paddedGlb('shared-object',9,11,10*KiB),paddedGlb('object-a',1,2,20*KiB),paddedGlb('object-b',12,13,30*KiB)];
  const assets=await Promise.all(bytes.map(async(b,i)=>({sha256:Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),n=>n.toString(16).padStart(2,'0')).join(''),byteLength:b.length,key:`users/synthetic/cells/${i}.glb`})));
  const raw={version:1,projectId:'project-a',worldId:'world',worldRevision:1,frame:'metres/Y-up/right-handed',assets,
    objects:[{id:'shared-object',name:'Spanning object',bounds:bounds(9,11)},{id:'object-a',name:'A',bounds:bounds(1,2)},{id:'object-b',name:'B',bounds:bounds(12,13)}],
    cells:[{id:'a',bounds:bounds(0,10),objectIds:['shared-object','object-a'],assetDigests:[assets[0].sha256,assets[1].sha256]},
      {id:'b',bounds:bounds(10,20),objectIds:['shared-object','object-b'],assetDigests:[assets[0].sha256,assets[2].sha256]}]};
  const manifest=parseNativeCells(raw),data=new Map(assets.map((a,i)=>[a.sha256,bytes[i]]));
  return {manifest,assets,bytes,data};
}
