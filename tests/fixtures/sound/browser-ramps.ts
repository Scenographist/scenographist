/** Actual browser automation on a continuous synthetic signal; never listening evidence. */
import {startPreview,type AudioContextLike} from '../../../client/src/lib/sound/preview';
import {encodeWav16} from '../../../shared/sound/wav';
import {resolveStem} from '../../../shared/sound/stems';
import {sha256Hex} from '../../../shared/export/take-publication';
import {DEFAULT_DISTANCE,type Emitter,type PlacedEmitter} from '../../../shared/sound/layout';
import {listenerFromCamera} from '../../../shared/sound/listener';
export async function browserRampFixture(activation:Event){
  if(!activation.isTrusted)throw new Error('Real button activation required');
  const rate=48000,frames=4800,signal=new Float32Array(frames).fill(.5),bytes=encodeWav16([signal],rate);
  const reference={assetId:'synthetic-ramp',projectId:'synthetic-ramp-project',version:1,sha256:await sha256Hex(bytes),mediaType:'audio/wav',byteLength:bytes.byteLength};
  const decoded=await resolveStem({actorId:'synthetic-owner',projectId:reference.projectId,reference},{async decide(){return {allowed:true as const};}},{async read(){return bytes;}});
  if(decoded.state!=='ready')throw new Error(decoded.state);
  const ctx=new OfflineAudioContext(2,frames,rate);
  const adapter:AudioContextLike={get currentTime(){return ctx.currentTime;},sampleRate:ctx.sampleRate,destination:ctx.destination,listener:ctx.listener,
    createGain:()=>ctx.createGain(),createPanner:()=>ctx.createPanner(),createBuffer:(c,f,r)=>ctx.createBuffer(c,f,r),createBufferSource:()=>ctx.createBufferSource(),resume:async()=>{},close:async()=>{}};
  const emitter:Emitter={kind:'point',id:'ramp-emitter',name:'Synthetic continuous signal',stem:{assetId:reference.assetId,version:1,sha256:reference.sha256},anchorObjectId:null,position:{x:0,y:0,z:-1},distance:DEFAULT_DISTANCE,gainDb:0,muted:false};
  const placed:PlacedEmitter={emitterId:emitter.id,state:'placed',kind:'point',position:emitter.position};
  const started=await startPreview({activation,createContext:()=>adapter,mode:'stereo',emitters:[emitter],placed:[placed],stems:()=>decoded.stem,listener:listenerFromCamera({position:[0,0,0],target:[0,0,-1]})});
  if(started.state!=='playing')throw new Error(started.state);
  const first=ctx.suspend(1920/rate),second=ctx.suspend(2048/rate),third=ctx.suspend(3200/rate);
  const rendering=ctx.startRendering();
  await first;const muteFrame=Math.round(ctx.currentTime*rate);started.preview.setMuted(emitter.id,true);await ctx.resume();
  await second;const reverseFrame=Math.round(ctx.currentTime*rate);started.preview.setMuted(emitter.id,false);await ctx.resume();
  await third;const soloFrame=Math.round(ctx.currentTime*rate);started.preview.setSolo(['unknown-emitter']);await ctx.resume();
  const output=await rendering,channel=output.getChannelData(0),steady=channel[1500];
  const indices=[0,120,240,479,480,1919,1920,1921,1984,2047,2048,2049,2176,2400,2528,3199,3200,3680,4799];
  let maxDelta=0;for(let i=1;i<channel.length;i++)maxDelta=Math.max(maxDelta,Math.abs(channel[i]-channel[i-1]));
  await started.preview.dispose();await started.preview.dispose();
  return {schema:'scenographist.browser-ramp-fixture/v1',rate,frames,muteFrame,reverseFrame,soloFrame,steady,maxDelta,
    observations:indices.map(frame=>({frame,value:channel[frame],gain:channel[frame]/steady})),
    activationTrusted:activation.isTrusted,stemSha256:reference.sha256,disposed:started.preview.isDisposed,hardwareAcceptance:false,listening:false};
}
