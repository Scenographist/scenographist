/** Explicit v2 48 kHz score port. Stored v1 scores and their clock are unchanged. */
import {z} from 'zod';
import {scoreSchema,type Score} from './score';
import {MAX_TICK,TICKS_PER_SECOND,frameRateProblem,type FrameRate,type Rounding} from './ticks';
import {Playback,type Fire,type Input,type PlaybackEvent} from './engine';
import {canonicalJson,resolveTargets,sha256,type PlaybackManifest} from './targets';

export const SCORE48_VERSION=2 as const;
export const SCORE48_TICKS_PER_SECOND=48_000 as const;
const FACTOR=TICKS_PER_SECOND/SCORE48_TICKS_PER_SECOND;
export const MAX_TICK48=Math.floor(MAX_TICK/FACTOR);
export function assertTick48(n:number){if(!Number.isSafeInteger(n)||n<0||n>MAX_TICK48)throw new RangeError('Outside the whole 48 kHz tick range');return n;}
const up=(n:number)=>assertTick48(n)*FACTOR;
const down=(n:number)=>{if(!Number.isSafeInteger(n)||n<0||n%FACTOR!==0)throw new RangeError('Legacy time is not exactly representable at 48 kHz');return assertTick48(n/FACTOR);};
function scaleTimes<T extends {durationTicks:number;loop:{start:number;end:number}|null;cues:Score['cues']}>(score:T,f:(n:number)=>number){
  return {...score,durationTicks:f(score.durationTicks),loop:score.loop?{start:f(score.loop.start),end:f(score.loop.end)}:null,
    cues:score.cues.map(c=>({...c,trigger:c.trigger.type==='zone-entry'?{...c.trigger,after:f(c.trigger.after)}:{...c.trigger,at:f(c.trigger.at)},
      changes:c.changes.map(change=>({...change,points:change.points.map(p=>({...p,at:f(p.at)}))}))}))};
}
const raw48Schema=z.object({...scoreSchema.shape,version:z.literal(SCORE48_VERSION),ticksPerSecond:z.literal(SCORE48_TICKS_PER_SECOND)}).strict();
export const score48Schema=raw48Schema.superRefine((s,ctx)=>{
  try{
    const {ticksPerSecond:_,...scaled}=scaleTimes(s,up);
    const parsed=scoreSchema.safeParse({...scaled,version:1});
    if(!parsed.success)for(const issue of parsed.error.issues)ctx.addIssue({code:'custom',path:issue.path,message:issue.message});
  }catch(e){ctx.addIssue({code:'custom',message:e instanceof Error?e.message:'Invalid 48 kHz score'});}
});
export type Score48=z.infer<typeof score48Schema>;
export const versionedScoreSchema = z.union([scoreSchema, score48Schema]);
/** Explicit compatibility adapter. It never changes the caller's source or version. */
export function score48ToLegacy(raw:unknown):Score{
  const score=score48Schema.parse(raw),{ticksPerSecond:_,...scaled}=scaleTimes(score,up);
  return scoreSchema.parse({...scaled,version:1});
}
/** Lossy conversion is refused; no rounding or relabelling of historical data. */
export function legacyToScore48(raw:unknown):Score48{
  const score=scoreSchema.parse(raw);
  return score48Schema.parse({...scaleTimes(score,down),version:SCORE48_VERSION,ticksPerSecond:SCORE48_TICKS_PER_SECOND});
}
export function emptyScore48():Score48{return {version:2,ticksPerSecond:48000,frameRate:{num:24,den:1},durationTicks:60*48000,loop:null,tracks:[],cues:[]};}
export function frameToTick48(frame:number,rate:FrameRate,rounding:Rounding='nearest'){
  const problem=frameRateProblem(rate);if(problem)throw new RangeError(problem);
  if(!['floor','ceil','nearest'].includes(rounding))throw new RangeError('Unknown frame rounding');
  if(!Number.isSafeInteger(frame)||frame<0)throw new RangeError('Frame must be a nonnegative safe integer');
  const n=BigInt(frame)*BigInt(rate.den)*BigInt(48000),d=BigInt(rate.num),q=n/d,r=n%d;
  const tick=q+(r===BigInt(0)||rounding==='floor'?BigInt(0):rounding==='ceil'||r*BigInt(2)>=d?BigInt(1):BigInt(0));
  if(tick>BigInt(MAX_TICK48))throw new RangeError('Frame outside the playable range');
  return assertTick48(Number(tick));
}
/** Absolute boundaries retain fractional-frame remainder across every batch. */
export class FrameClock48 {
  private frame=0;
  constructor(readonly rate:FrameRate){if(frameRateProblem(rate))throw new RangeError(frameRateProblem(rate)!);this.rate={...rate};}
  next(frames=1){if(!Number.isSafeInteger(frames)||frames<0||!Number.isSafeInteger(this.frame+frames))throw new RangeError('Invalid frame batch');
    const start=frameToTick48(this.frame,this.rate),end=frameToTick48(this.frame+frames,this.rate);this.frame+=frames;return {frame:this.frame,start,end,ticks:end-start};}
}
function event48(e:PlaybackEvent):PlaybackEvent{return e.type==='seek'?{...e,from:down(e.from),to:down(e.to)}:{...e,tick:down(e.tick)};}
export type Occurrence48=Extract<PlaybackEvent,{type:'cue'}>&{occurrenceId:string};
const inputSchema48=z.discriminatedUnion('kind',[
  z.object({kind:z.literal('play')}).strict(),z.object({kind:z.literal('pause')}).strict(),z.object({kind:z.literal('go')}).strict(),
  z.object({kind:z.literal('seek'),to:z.number().refine(n=>Number.isSafeInteger(n)&&n>=0&&n<=MAX_TICK48)}).strict(),
  z.object({kind:z.literal('presence'),zoneIds:z.array(z.string().min(1).max(200)).max(1000)}).strict(),
]);
/** Existing deterministic trigger/curve semantics, with an explicit unit boundary. */
export class Playback48 {
  private readonly engine:Playback;
  constructor(raw:unknown,sampleTicks:readonly number[]=[],cueEnabled?:ConstructorParameters<typeof Playback>[2]){
    this.engine=new Playback(score48ToLegacy(raw),sampleTicks.map(up),cueEnabled);
  }
  get tick(){return down(this.engine.tick);}get pass(){return this.engine.pass;}get playing(){return this.engine.playing;}get held(){return this.engine.held;}
  get events(){return this.eventsSince(0);}
  eventsSince(index:number){return this.engine.events.slice(index).map(event48);}
  get fires():Fire[]{return this.engine.fires.map(f=>({...f,tick:down(f.tick)}));}
  /** Historical one-shot occurrences remain after looping clears chased state. */
  get occurrences():Occurrence48[]{return this.events.filter((e):e is Extract<PlaybackEvent,{type:'cue'}>=>e.type==='cue').map((e,i)=>({...e,occurrenceId:JSON.stringify([e.pass,e.cueId,i])}));}
  get samples(){return new Map(Array.from(this.engine.samples,([key,value])=>{const [pass,tick]=key.split('@');return [`${pass}@${down(Number(tick))}`,structuredClone(value)] as const;}));}
  sample(tick=this.tick){return this.engine.sample(up(tick));}
  advance(ticks:number){
    assertTick48(ticks);const loop=this.engine.score.loop,span=loop?down(loop.end-loop.start):null;
    const passes=span?Math.ceil(ticks/span)+2:1;
    if(passes>10000||this.engine.events.length+passes*(this.engine.score.cues.length+2)>100000)throw new RangeError('Playback exceeds the bounded occurrence budget');
    return down(this.engine.advance(up(ticks)));
  }
  apply(raw:Input){
    const input=inputSchema48.parse(raw);
    if(this.engine.events.length+this.engine.score.cues.length+2>100000)throw new RangeError('Playback exceeds the bounded occurrence budget');
    this.engine.apply(input.kind==='seek'?{...input,to:up(input.to)}:input);
  }
}
export interface Input48 {id:string;seq:number;wallTick:number;input:Input}
export interface Replay48Record {
  format:'scenographist.replay/2';scoreVersion:2;ticksPerSecond:48000;
  scoreDigest:string;takeId:string;takeDigest:string;assetDigests:Record<string,string|null>;seed:string;inputs:Input48[];
}
export async function makeReplay48(raw:unknown,manifest:PlaybackManifest,seed:string,inputs:readonly Input48[]):Promise<Replay48Record>{
  const score=score48Schema.parse(raw),bound=structuredClone(manifest),logged=structuredClone([...inputs]);
  if(!seed.trim()||seed.length>200)throw new Error('Replay seed is required');
  if(inputs.length>10000)throw new RangeError('Too many playback inputs');
  return {format:'scenographist.replay/2',scoreVersion:2,ticksPerSecond:48000,scoreDigest:await sha256(canonicalJson(score)),
    takeId:bound.takeId,takeDigest:bound.digest,assetDigests:{...bound.assetDigests},seed,inputs:logged};
}
export async function replayScore48(record:Replay48Record,raw:unknown,manifest:PlaybackManifest,options:{wallTicks:number;displayHz:number;sampleTicks?:number[]}){
  // Hashing is asynchronous; source identity and ordered inputs must not change
  // under the digest checks while awaiting Web Crypto.
  record=structuredClone(record);manifest=structuredClone(manifest);options=structuredClone(options);
  const score=score48Schema.parse(raw);
  if(record.format!=='scenographist.replay/2'||record.scoreVersion!==2||record.ticksPerSecond!==48000)throw new Error('Unsupported replay clock or version');
  if(!record.seed?.trim()||record.seed.length>200)throw new Error('Replay seed is required');
  if(record.takeId!==manifest.takeId||record.takeDigest!==manifest.digest)throw new Error('Frozen take differs from replay');
  if(record.scoreDigest!==await sha256(canonicalJson(score)))throw new Error('Frozen score differs from replay');
  if(canonicalJson(record.assetDigests)!==canonicalJson(manifest.assetDigests))throw new Error('Frozen assets differ from replay');
  return {...evaluateScore48(score,manifest,record.inputs,options),scoreDigest:record.scoreDigest,seed:record.seed};
}
/**
 * Pure finite replay. Ordered inputs use wall ticks; project ticks freeze on
 * pause/hold. Duplicate delivery IDs are idempotent, conflicting reuse refuses.
 * Display boundaries use absolute rational arithmetic, never rounded deltas.
 */
export function evaluateScore48(raw:unknown,manifest:PlaybackManifest,inputs:readonly Input48[],options:{wallTicks:number;displayHz:number;sampleTicks?:number[]}){
  const score=score48Schema.parse(raw),resolution=resolveTargets(score48ToLegacy(score),manifest);
  if(!resolution.ok)throw new Error(`Missing frozen targets: ${resolution.dangling.map(d=>`${d.target.kind}:${d.target.id}`).join(', ')}`);
  const wallEnd=assertTick48(options.wallTicks),hz=options.displayHz;
  if(!Number.isSafeInteger(hz)||hz<1||hz>1000||Math.ceil(wallEnd*hz/48000)>1_000_000)throw new RangeError('Display replay exceeds the finite frame budget');
  const passes=score.loop?Math.ceil(wallEnd/(score.loop.end-score.loop.start))+2:1;
  if(passes>10000||passes*(score.cues.length+2)>100000)throw new RangeError('Replay exceeds the bounded occurrence budget');
  if(inputs.length>10000)throw new RangeError('Too many playback inputs');
  const seen=new Map<string,string>(),ordered:Input48[]=[];
  for(const source of inputs){
    const item=structuredClone(source);assertTick48(item.wallTick);
    if(!item.id||item.id.length>200||!Number.isSafeInteger(item.seq)||item.seq<1)throw new Error('Invalid playback input identity');
    const content=canonicalJson(item);
    if(seen.has(item.id)){if(seen.get(item.id)!==content)throw new Error('Conflicting duplicate playback input');continue;}
    const prev=ordered[ordered.length-1];if(prev&&(prev.seq>=item.seq||prev.wallTick>item.wallTick))throw new Error('Playback inputs are out of order');
    if(item.wallTick>wallEnd)throw new Error('Input is outside replay duration');
    seen.set(item.id,content);ordered.push(item);
  }
  const pb=new Playback48(score,options.sampleTicks??[]),ticksByFrame:number[]=[];let wall=0,cursor=0;
  const advance=(end:number)=>{
    while(cursor<ordered.length&&ordered[cursor].wallTick<=end){const event=ordered[cursor++];pb.advance(event.wallTick-wall);wall=event.wallTick;pb.apply(event.input);}
    pb.advance(end-wall);wall=end;
  };
  advance(0);
  for(let frame=1;wall<wallEnd;frame++){
    const n=BigInt(frame)*BigInt(48000),d=BigInt(hz),boundary=Number((n+d/BigInt(2))/d);
    advance(Math.min(wallEnd,boundary));ticksByFrame.push(pb.tick);
  }
  return {resolution,events:pb.events,occurrences:pb.occurrences,fires:pb.fires,samples:pb.samples,finalTick:pb.tick,ticksByFrame,source:{takeId:manifest.takeId,takeDigest:manifest.digest,manifestSource:manifest.source,scoreVersion:SCORE48_VERSION,ticksPerSecond:SCORE48_TICKS_PER_SECOND}};
}
