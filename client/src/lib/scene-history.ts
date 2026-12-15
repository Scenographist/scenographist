import {replacementOps,type SceneObject,type SceneOp} from '@shared/scene';
export interface ObjectSnapshot {objects:SceneObject[];bytes:number}
export interface SceneHistory {sceneId:string;revision:number;past:ObjectSnapshot[];future:ObjectSnapshot[]}
export const HISTORY_STEPS=20,HISTORY_SERIALIZED_BYTES=8*1024*1024;
export function objectSnapshot(objects:SceneObject[]):ObjectSnapshot {
 const copy=structuredClone(objects);return {objects:copy,bytes:new TextEncoder().encode(JSON.stringify(copy)).byteLength};
}
export function boundHistory(history:SceneHistory):SceneHistory {
 const past=[...history.past],future=[...history.future];
 let bytes=[...past,...future].reduce((n,s)=>n+s.bytes,0);
 while(past.length+future.length>HISTORY_STEPS || bytes>HISTORY_SERIALIZED_BYTES){const removed=past.length?past.shift():future.shift();if(!removed)break;bytes-=removed.bytes;}
 return {...history,past,future};
}
/** Use the same validated operations as normal edits. Never send provenance
 * or restore settings/take pointers from an old document. */
export function historyOps(current:SceneObject[],target:ObjectSnapshot):SceneOp[]{
 return replacementOps(current,target.objects.map(({provenance,...object})=>object));
}
