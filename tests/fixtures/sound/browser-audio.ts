/** Actual production preview graph on native OfflineAudioContext; not listening evidence. */
import {startPreview,type AudioContextLike} from '../../../client/src/lib/sound/preview';
import {encodeWav16} from '../../../shared/sound/wav';
import {resolveStem,type ResolvedStem} from '../../../shared/sound/stems';
import {sha256Hex} from '../../../shared/export/take-publication';
import {DEFAULT_DISTANCE,type Emitter,type PlacedEmitter} from '../../../shared/sound/layout';
import {listenerFromCamera} from '../../../shared/sound/listener';
const RATE=48000,FRAMES=96000,CLICK=48000;
const pose=listenerFromCamera({position:[0,0,0],target:[0,0,-1]});
function measure(buffer:AudioBuffer){
  const channels=Array.from({length:buffer.numberOfChannels},(_,i)=>{
    const data=buffer.getChannelData(i);let energy=0,peak=0,onset:number|null=null,offset:number|null=null,nonzero=0;
    for(let i=0;i<data.length;i++){energy+=data[i]*data[i];peak=Math.max(peak,Math.abs(data[i]));if(Math.abs(data[i])>1e-9){onset??=i;offset=i;nonzero++;}}
    return {rms:Math.sqrt(energy/data.length),peak,onset,offset,nonzero};
  });
  return {sampleRate:buffer.sampleRate,frames:buffer.length,channels};
}
export async function browserAudioFixture(activation:Event){
  if(!activation.isTrusted)throw new Error('Fixture requires a real browser button activation');
  const samples=new Float32Array(FRAMES);samples[CLICK]=.5;
  const bytes=encodeWav16([samples],RATE),reference={assetId:'synthetic-click',projectId:'synthetic-audio-project',version:1,sha256:await sha256Hex(bytes),mediaType:'audio/wav',byteLength:bytes.byteLength};
  // Explicit local authority/store ports, not a #374 released-asset receipt.
  const authority={async decide(){return {allowed:true as const};}},store={async read(){return bytes;}};
  const request={actorId:'synthetic-owner',projectId:reference.projectId,reference};
  const resolved=await resolveStem(request,authority,store);
  if(resolved.state!=='ready')throw new Error(`Fixture stem refused: ${resolved.state}`);
  const stem:ResolvedStem=resolved.stem;
  const damaged=bytes.slice();damaged[damaged.length-1]^=1;
  const rejected=await resolveStem(request,authority,{async read(){return damaged;}}),missing=await resolveStem(request,authority,{async read(){return null;}});
  const render=async(distance:number,options:{count?:number;muted?:boolean;solo?:boolean;turned?:boolean;muteFirst?:boolean;secondDistance?:number}={})=>{
    const {count=1,muted=false,solo=false,turned=false,muteFirst=false,secondDistance=distance}=options;
    const context=new OfflineAudioContext(2,FRAMES,RATE),starts:number[]=[];
    // Offline rendering does not use the realtime resume/close lifecycle.
    // Adapt lifecycle only. Every gain,
    // panner, source, buffer, render and sample below is the native browser API.
    const adapter:AudioContextLike={get currentTime(){return context.currentTime;},sampleRate:context.sampleRate,destination:context.destination,listener:context.listener,
      createGain:()=>context.createGain(),createPanner:()=>context.createPanner(),createBuffer:(c,f,r)=>context.createBuffer(c,f,r),
      createBufferSource:()=>{const source=context.createBufferSource(),start=source.start.bind(source);source.start=(when=0,offset=0)=>{starts.push(when);start(when,offset);};return source;},
      resume:async()=>{},close:async()=>{}};
    const emitters:Emitter[]=Array.from({length:count},(_,i)=>({kind:'point',id:`emitter-${i}`,name:`Synthetic impulse ${i}`,stem:{assetId:reference.assetId,version:1,sha256:reference.sha256},anchorObjectId:null,
      position:{x:0,y:0,z:-(i===1?secondDistance:distance)},distance:DEFAULT_DISTANCE,gainDb:0,muted}));
    const placed:PlacedEmitter[]=emitters.map((e,i)=>({emitterId:e.id,state:'placed' as const,kind:'point' as const,position:{x:0,y:0,z:-(i===1?secondDistance:distance)}}));
    const result=await startPreview({activation,createContext:()=>adapter,mode:'stereo',emitters,placed,stems:()=>stem,listener:turned?listenerFromCamera({position:[0,0,0],target:[1,0,0]}):pose});
    if(result.state!=='playing')throw new Error(`Native preview failed: ${result.state}`);
    if(solo)result.preview.setSolo(['emitter-0']);
    if(muteFirst)result.preview.setMuted('emitter-0',true);
    const measured=measure(await context.startRendering());
    await result.preview.dispose();await result.preview.dispose();
    return {...measured,starts,disposed:result.preview.isDisposed};
  };
  let constructedWithoutActivation=false;
  const blocked=await startPreview({activation:null,createContext:()=>{constructedWithoutActivation=true;throw new Error('Must not construct');},mode:'stereo',emitters:[],placed:[],stems:()=>null,listener:pose});
  const one=await render(1),two=await render(2),pair=await render(1,{count:2}),muted=await render(1,{muted:true}),solo=await render(1,{count:2,solo:true}),turned=await render(1,{turned:true}),
    distinct=await render(1,{count:2,secondDistance:2}),independentMute=await render(1,{count:2,secondDistance:2,muteFirst:true});
  return {schema:'scenographist.browser-audio-fixture/v1',activationTrusted:activation.isTrusted,stem:{sha256:stem.digest,sampleRate:stem.sampleRate,frames:stem.frames,channels:stem.channels,layout:stem.layout},
    one,two,pair,muted,solo,turned,distinct,independentMute,distanceRatio:two.channels[0].rms/one.channels[0].rms,
    blocked:{state:blocked.state,constructed:constructedWithoutActivation},rejected:rejected.state,missing:missing.state,
    target:{tick:48000,ticksPerSecond:48000,sampleIndex:48000,sampleRate:48000,frame:24,frameRate:{num:24,den:1}},
    hardwareAcceptance:false,listening:false,manifestAuthority:'synthetic local port',notice:'Native OfflineAudioContext numeric output; not speakers/headphones, room acoustics or native released-asset admission'};
}
