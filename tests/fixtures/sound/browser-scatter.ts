/** The preview's scattered calls in a real browser's audio engine, beside the offline renderer (#1208). Numbers only; nobody listened. */
import {startPreview,type AudioContextLike} from '../../../client/src/lib/sound/preview';
import {DEFAULT_DISTANCE,placeEmitters,type ScatterEmitter} from '../../../shared/sound/layout';
import {listenerFromCamera} from '../../../shared/sound/listener';
import {renderOffline} from '../../../shared/sound/offline';
import {scatterCalls,scatterSources} from '../../../shared/sound/scatter';
import type {ResolvedStem} from '../../../shared/sound/stems';
export async function browserScatterFixture(activation:Event,pitchVary:number){
  const rate=48000,frames=4*rate;
  // Smooth tones, so that reading between samples can be compared.
  const samples=[220,330,440].map((hz)=>Float32Array.from({length:9600},(_,i)=>.3*Math.sin(2*Math.PI*hz*i/rate)*Math.sin(Math.PI*i/9599)));
  const stems=samples.map((s,i)=>({reference:{assetId:`call-${i}`},digest:'',channels:1,channelOrder:['M'],sampleRate:rate,frames:s.length,samples:[s]}) as unknown as ResolvedStem);
  const emitter:ScatterEmitter={kind:'scatter',id:'calls',name:'Calls',stems:stems.map((_,i)=>({assetId:`call-${i}`,version:1,sha256:'0'.repeat(64)})),anchorObjectId:null,position:{x:0,y:0,z:-4},region:{x:6,y:2,z:2},interval:{min:.3,max:.6},gainVaryDb:6,pitchVary,seed:11,gainDb:0,muted:false,distance:DEFAULT_DISTANCE};
  const placed=placeEmitters({version:1,emitters:[emitter]} as never,[]),listener=listenerFromCamera({position:[0,0,0],target:[0,0,-1]});
  const ctx=new OfflineAudioContext(2,frames,rate);
  const adapter:AudioContextLike={get currentTime(){return ctx.currentTime;},sampleRate:ctx.sampleRate,destination:ctx.destination,listener:ctx.listener,
    createGain:()=>ctx.createGain(),createPanner:()=>ctx.createPanner(),createBuffer:(c,f,r)=>ctx.createBuffer(c,f,r),createBufferSource:()=>ctx.createBufferSource(),resume:async()=>{},close:async()=>{}};
  const started=await startPreview({activation,createContext:()=>adapter,mode:'stereo',emitters:[emitter],placed,stems:()=>stems,listener});
  if(started.state!=='playing')throw new Error(started.state);
  const heard=await ctx.startRendering();await started.preview.dispose();
  const place=placed[0];if(place.state!=='placed'||place.kind!=='scatter')throw new Error(place.state);
  const want=renderOffline({frames,sources:scatterSources(emitter,place,samples,frames,rate),listenerAt:()=>listener});
  let worst=0,peak=0;
  [want.left,want.right].forEach((w,c)=>{const h=heard.getChannelData(c);for(let i=0;i<frames;i++){worst=Math.max(worst,Math.abs(h[i]-w[i]));peak=Math.max(peak,Math.abs(w[i]));}});
  return {calls:scatterCalls(emitter,0,frames).length,worst,peak};
}
