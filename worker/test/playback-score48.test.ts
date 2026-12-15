import {describe,it,expect} from 'vitest';
import {FrameClock48,Playback48,emptyScore48,evaluateScore48,frameToTick48,legacyToScore48,score48ToLegacy,score48Schema,MAX_TICK48,makeReplay48,replayScore48,type Score48,type Input48} from '../../shared/playback/score48';
import {emptyScore,readScore} from '../../shared/playback/score';
import {TICKS_PER_SECOND} from '../../shared/playback/ticks';
import {canonicalJson,type PlaybackManifest} from '../../shared/playback/targets';
const S=48000,manifest:PlaybackManifest={takeId:'frozen-48',digest:'fixture-not-an-admission',assetDigests:{},zones:[],source:'double',
  targets:{object:new Set(['object']),zone:new Set(['zone']),stop:new Set(['stop-1','stop-repeat']),light:new Set(),camera:new Set(),media:new Set()}};
function fixture():Score48{return {...emptyScore48(),tracks:[{id:'level',target:{kind:'object',id:'object'},param:'level',base:0}],
  cues:[
    {id:'fade',order:0,stopId:'stop-1',trigger:{type:'time',at:S},changes:[{trackId:'level',curve:'linear',points:[{at:S,value:1}]}]},
    {id:'a',order:1,trigger:{type:'time',at:5*S},changes:[]},{id:'b',order:1,trigger:{type:'time',at:5*S},changes:[]},
    {id:'repeat',order:2,stopId:'stop-repeat',trigger:{type:'zone-entry',zoneId:'zone',after:0,rearm:'every-entry'},changes:[]},
    {id:'hold',order:0,trigger:{type:'manual',at:20*S},changes:[]},
  ]};}
const input=(id:string,seq:number,wallTick:number,event:Input48['input']):Input48=>({id,seq,wallTick,input:event});
describe('explicit score v2 48 kHz contract',()=>{
  it('retains historical v1 bytes/semantics and converts only on explicit request',()=>{
    const old=emptyScore(),bytes=canonicalJson(old),newScore=legacyToScore48(old);
    expect(newScore).toMatchObject({version:2,ticksPerSecond:48000,durationTicks:60*S});
    expect(score48ToLegacy(newScore)).toEqual(old);expect(canonicalJson(old)).toBe(bytes);
    expect(TICKS_PER_SECOND).toBe(705600000);expect(readScore(newScore).status).toBe('unsupported');
    const fractional=structuredClone(old);fractional.durationTicks=1;expect(()=>legacyToScore48(fractional)).toThrow(/not exactly representable/);
  });
  it('round trips every nested time field and preserves track/cue/stop identity',()=>{
    const source=fixture();source.loop={start:S,end:30*S};source.cues[3].trigger={type:'zone-entry',zoneId:'zone',after:7*S,rearm:'every-entry'};
    expect(legacyToScore48(score48ToLegacy(source))).toEqual(source);
  });
  it('uses exact absolute rational frame boundaries and retains remainder across batches',()=>{
    const rate={num:30000,den:1001};expect(frameToTick48(24,{num:24,den:1})).toBe(S);expect(frameToTick48(48,{num:24,den:1})).toBe(2*S);
    expect(frameToTick48(5,rate)).toBe(8008);const one=new FrameClock48(rate);
    expect(Array.from({length:5},()=>one.next().ticks)).toEqual([1602,1601,1602,1601,1602]);
    const batches=new FrameClock48(rate);expect(batches.next(3).ticks+batches.next(2).ticks).toBe(8008);
    let total=8008;for(let i=0;i<999;i++)total+=one.next(5).ticks;
    expect(total).toBe(8_008_000);expect(frameToTick48(5000,rate)).toBe(total);
    expect(()=>frameToTick48(1,{num:0,den:1})).toThrow();expect(()=>frameToTick48(-1,rate)).toThrow();
    expect(()=>frameToTick48(Number.MAX_SAFE_INTEGER,rate)).toThrow();
  });
  it('compares a sixty-second take at30/90 display Hz through a five-second recorded wall-time pause',()=>{
    const log=[input('play',1,0,{kind:'play'}),input('pause',2,2*S,{kind:'pause'}),input('resume',3,7*S,{kind:'play'}),
      input('in',4,10*S,{kind:'presence',zoneIds:['zone']}),input('out',5,11*S,{kind:'presence',zoneIds:[]}),input('again',6,12*S,{kind:'presence',zoneIds:['zone']}),input('go',7,25*S,{kind:'go'})];
    const options={wallTicks:65*S,sampleTicks:[0,S,S+S/2,2*S,5*S,7*S,20*S]};
    const a=evaluateScore48(fixture(),manifest,log,{...options,displayHz:30}),b=evaluateScore48(fixture(),manifest,log,{...options,displayHz:90});
    expect(a.events).toEqual(b.events);expect(a.samples).toEqual(b.samples);expect(a.occurrences).toEqual(b.occurrences);
    expect(a.finalTick).toBe(60*S);expect(b.finalTick).toBe(60*S);
    for(const r of [a,b]){const hz=r===a?30:90;expect(new Set(r.ticksByFrame.slice(2*hz,7*hz))).toEqual(new Set([2*S]));
      expect(r.occurrences.filter(e=>e.cueId==='repeat')).toHaveLength(2);expect(r.occurrences.filter(e=>e.cueId==='hold')).toHaveLength(1);
      expect(r.occurrences.filter(e=>e.tick===5*S).map(e=>e.cueId)).toEqual(['repeat','a','b']);}
    expect(a.samples.get(`0@${S+S/2}`)?.[0].value).toBe(.5);
  });
  it('deduplicates identical delivery IDs and refuses conflicting reuse or unordered inputs',()=>{
    const e=input('play',1,0,{kind:'play'}),o={wallTicks:S,displayHz:30};
    expect(evaluateScore48(fixture(),manifest,[e,e],o)).toEqual(evaluateScore48(fixture(),manifest,[e],o));
    expect(()=>evaluateScore48(fixture(),manifest,[e,{...e,input:{kind:'pause'}}],o)).toThrow(/Conflicting/);
    expect(()=>evaluateScore48(fixture(),manifest,[e,{...e,id:'other'}],o)).toThrow(/out of order/);
  });
  it('seeks reconstruct continuous values without dispatching skipped one-shots',()=>{
    const p=new Playback48(fixture());p.apply({kind:'seek',to:S+S/2});expect(p.sample()[0].value).toBe(.5);
    expect(p.occurrences).toEqual([]);expect(p.fires).toMatchObject([{cueId:'fade',chased:true}]);
    p.apply({kind:'seek',to:0});expect(p.sample()[0].value).toBe(0);
  });
  it('keeps each loop occurrence identity distinct and stable across display rates',()=>{
    const score:Score48={...emptyScore48(),durationTicks:6*S,loop:{start:S,end:3*S},cues:[{id:'once',order:0,trigger:{type:'time',at:2*S},changes:[]}]};
    const log=[input('play',1,0,{kind:'play'})],a=evaluateScore48(score,manifest,log,{wallTicks:8*S,displayHz:30}),b=evaluateScore48(score,manifest,log,{wallTicks:8*S,displayHz:90});
    expect(a.occurrences).toEqual(b.occurrences);expect(a.occurrences).toHaveLength(3);
    expect(new Set(a.occurrences.map(o=>o.occurrenceId)).size).toBe(3);expect(a.occurrences.map(o=>o.pass)).toEqual([0,1,2]);
  });
  it('refuses missing frozen targets, invalid references/times/versions and excessive replay',()=>{
    const p=fixture();p.tracks[0].target.id='deleted';expect(()=>evaluateScore48(p,manifest,[],{wallTicks:S,displayHz:30})).toThrow(/Missing frozen targets/);
    expect(()=>score48Schema.parse({...fixture(),ticksPerSecond:705600000})).toThrow();
    expect(()=>score48Schema.parse({...fixture(),durationTicks:MAX_TICK48+1})).toThrow();
    expect(()=>score48Schema.parse({...fixture(),cues:[fixture().cues[0],fixture().cues[0]]})).toThrow();
    expect(()=>evaluateScore48(fixture(),manifest,[],{wallTicks:MAX_TICK48,displayHz:1000})).toThrow(/frame budget/);
    expect(()=>new Playback48(fixture()).apply({kind:'seek',to:.5})).toThrow();
    expect(()=>evaluateScore48({...fixture(),loop:{start:0,end:1}},manifest,[],{wallTicks:60*S,displayHz:30})).toThrow(/occurrence budget/);
    const tiny=new Playback48({...emptyScore48(),loop:{start:0,end:1}});tiny.apply({kind:'play'});expect(()=>tiny.advance(60*S)).toThrow(/occurrence budget/);
  });
  it('replays the original frozen value after a separate live score changes',()=>{
    const frozen=fixture(),bytes=canonicalJson(frozen),log=[input('play',1,0,{kind:'play'})];
    const a=evaluateScore48(frozen,manifest,log,{wallTicks:10*S,displayHz:30});
    const live=structuredClone(frozen);live.cues[0].trigger={type:'time',at:8*S};live.tracks[0].base=.75;
    expect(evaluateScore48(live,manifest,log,{wallTicks:10*S,displayHz:30}).events).not.toEqual(a.events);
    expect(evaluateScore48(frozen,manifest,log,{wallTicks:10*S,displayHz:90}).events).toEqual(a.events);expect(canonicalJson(frozen)).toBe(bytes);
  });
  it('pins the versioned replay to original score/take/assets/seed and refuses mismatches',async()=>{
    const frozen=fixture(),log=[input('play',1,0,{kind:'play'})],record=await makeReplay48(frozen,manifest,'seed-17',log),options={wallTicks:10*S,displayHz:30};
    expect(record).toMatchObject({format:'scenographist.replay/2',scoreVersion:2,ticksPerSecond:48000,seed:'seed-17'});
    const a=await replayScore48(record,frozen,manifest,options);expect(a.source.manifestSource).toBe('double');
    expect((await replayScore48(record,frozen,manifest,{...options,displayHz:90})).events).toEqual(a.events);
    const changed=structuredClone(frozen);changed.cues[0].trigger={type:'time',at:8*S};
    await expect(replayScore48(record,changed,manifest,options)).rejects.toThrow(/score differs/);
    await expect(replayScore48(record,frozen,{...manifest,takeId:'other'},options)).rejects.toThrow(/take differs/);
    await expect(replayScore48(record,frozen,{...manifest,assetDigests:{unexpected:'fixture'}},options)).rejects.toThrow(/assets differ/);
    await expect(replayScore48({...record,ticksPerSecond:705600000 as any},frozen,manifest,options)).rejects.toThrow(/clock or version/);
    log[0].input={kind:'pause'};expect(record.inputs[0].input.kind).toBe('play');
    const mutable={...structuredClone(manifest)},copy=structuredClone(record),pending=replayScore48(copy,frozen,mutable,options);
    copy.takeId='changed-during-hash';mutable.digest='changed-during-hash';
    expect((await pending).source.takeId).toBe('frozen-48');
  });
});
