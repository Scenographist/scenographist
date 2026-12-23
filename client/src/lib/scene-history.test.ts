import {expect,it} from 'vitest';
import {boundHistory,HISTORY_SERIALIZED_BYTES,HISTORY_STEPS,type ObjectSnapshot} from './scene-history';
it('bounds history by complete snapshots and serialized size, never partial objects',()=>{
 const small:ObjectSnapshot={objects:[],bytes:10};
 const result=boundHistory({sceneId:'scene',revision:2,past:Array.from({length:HISTORY_STEPS+3},()=>small),future:[]});
 expect(result.past).toHaveLength(HISTORY_STEPS);
 expect(boundHistory({...result,past:[{objects:[],bytes:HISTORY_SERIALIZED_BYTES+1}]}).past).toHaveLength(0);
});
