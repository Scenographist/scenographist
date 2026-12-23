/** Reproducible v2 clock receipt; synthetic manifest port, no device/media/network. */
import {createHash} from 'node:crypto';
import {emptyScore48,frameToTick48,makeReplay48,replayScore48,Playback48,type Input48} from '../shared/playback/score48';
import {canonicalJson,type PlaybackManifest} from '../shared/playback/targets';
const S=48000,score={...emptyScore48(),cues:[{id:'start',order:0,trigger:{type:'time' as const,at:0},changes:[]},
  {id:'one-shot',order:0,trigger:{type:'time' as const,at:5*S},changes:[]}]};
const hash=(v:unknown)=>`sha256:${createHash('sha256').update(canonicalJson(v)).digest('hex')}`;
const frozen={id:'synthetic-clock-take',score,landmarksM:[[0,0,0],[2,0,0],[2,0,3]]},digest=hash(frozen);
const manifest:PlaybackManifest={takeId:frozen.id,digest,assetDigests:{},zones:[],source:'double',
  targets:{object:new Set(),zone:new Set(),stop:new Set(),light:new Set(),camera:new Set(),media:new Set()}};
const inputs:Input48[]=[{id:'play',seq:1,wallTick:0,input:{kind:'play'}},{id:'pause',seq:2,wallTick:2*S,input:{kind:'pause'}},{id:'resume',seq:3,wallTick:7*S,input:{kind:'play'}}];
const record=await makeReplay48(score,manifest,'fixture-seed-17',inputs),options={wallTicks:65*S,sampleTicks:[S,2*S,5*S,30*S]};
if(record.scoreDigest!==hash(score))throw new Error('Independent Node digest differs');
const a=await replayScore48(record,score,manifest,{...options,displayHz:30}),b=await replayScore48(record,score,manifest,{...options,displayHz:90});
if(canonicalJson(a.events)!==canonicalJson(b.events)||canonicalJson(Array.from(a.samples))!==canonicalJson(Array.from(b.samples))||a.finalTick!==60*S||b.finalTick!==60*S)throw new Error('Replay differs by display rate');
// Actual host wall time, separately from the recorded logical replay above.
const paused=new Playback48(score);paused.apply({kind:'play'});paused.advance(S);paused.apply({kind:'pause'});
const before=paused.tick,start=performance.now();let samples=0;
while(performance.now()-start<5000){await new Promise(resolve=>setTimeout(resolve,10));paused.advance(480);samples++;if(paused.tick!==before)throw new Error('Paused clock advanced');}
const wallDurationMs=performance.now()-start;
if(hash(frozen)!==digest)throw new Error('Frozen input mutated');
console.log(JSON.stringify({schema:'scenographist.score48-receipt/v1',host:{runtime:process.version,platform:`${process.platform}-${process.arch}`},
  fixture:frozen,record,frameProof:{rate:{num:30000,den:1001},frames:5,ticks:frameToTick48(5,{num:30000,den:1001}),expectedTicks:8008},
  replay:{displayHz:[30,90],logicalWallTicks:65*S,events:a.events,occurrences:a.occurrences,finalTick:a.finalTick,samples:Array.from(a.samples),equal:true},
  actualWallPause:{wallDurationMs,projectTickBefore:before,projectTickAfter:paused.tick,observations:samples,browser:false},
  frozenUnchanged:true,manifestSource:manifest.source,providerCalls:0,
  limitations:['Synthetic local take/manifest port; not #374 publication/admission.','No production UI clock migration or physical-device/listening/XR result.']},null,2));
