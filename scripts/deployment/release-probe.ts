import { publicRelease, releasePair, RELEASE_CONTRACT } from '../../shared/release';
/** Independent GETs traverse Pages' existing API proxy when used on Pages.
 * Return allowlisted values only, never bodies, configuration or redirects. */
export async function probeReleasePair(base:URL,read:typeof fetch=fetch){
  const get=async(path:string)=>{
    try {
      const res=await read(new URL(path,base),{method:'GET',redirect:'error',cache:'no-store',signal:AbortSignal.timeout(10_000)});
      if(!res.ok || !res.headers.get('content-type')?.includes('application/json')) {await res.body?.cancel();return null;}
      // Release documents are tiny. Bound bytes even when Content-Length lies.
      const reader=res.body?.getReader();if(!reader)return null;
      const chunks:Uint8Array[]=[];let bytes=0;
      try {while(true){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;if(bytes>16*1024){await reader.cancel();return null;}chunks.push(part.value);}}
      finally {reader.releaseLock();}
      const buffer=new Uint8Array(bytes);let offset=0;for(const part of chunks){buffer.set(part,offset);offset+=part.byteLength;}
      return JSON.parse(new TextDecoder().decode(buffer));
    } catch {return null;}
  };
  const [front,back,capabilities]=await Promise.all([get('/release.json'),get('/api/release'),get('/api/capabilities')]);
  const frontend=publicRelease(front?.contract===RELEASE_CONTRACT && front.release?.component==='frontend'?front.release:null,'frontend');
  const api=publicRelease(back?.contract===RELEASE_CONTRACT && back.release?.component==='api'?back.release:null,'api');
  const pair=releasePair(frontend,api);
  const capabilityMatch=typeof capabilities?.contract==='string' && capabilities.contract===api.capabilityContract;
  const checkedAt=publicRelease({builtAt:capabilities?.checkedAt},'api').builtAt;
  return {...pair,...(api.capabilityContract && capabilities?.contract && !capabilityMatch?{state:'incompatible' as const,reason:'capability_inventory_mismatch'}:{}),
    ...(!capabilities?.contract && pair.state!=='incompatible'?{state:'unknown' as const,reason:'capability_inventory_unknown'}:{}),
    ...(!checkedAt && capabilityMatch && pair.state!=='incompatible'?{state:'unknown' as const,reason:'capability_timestamp_unknown'}:{}),
    capabilitiesCheckedAt:checkedAt,observedAt:new Date().toISOString()};
}
