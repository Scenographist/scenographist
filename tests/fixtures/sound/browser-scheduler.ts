/** Native source scheduling at the production TakeScheduler port, not C1 admission. */
import {TakeScheduler,type VoiceSink} from '../../../client/src/lib/sound/take-clock';
const rate=48000;
async function render(ticksPerSecond:number,holdWall:boolean){
  const frames=192000,ctx=new OfflineAudioContext(1,frames,rate);
  const tick=(sample:number)=>Number(BigInt(sample)*BigInt(ticksPerSecond)/BigInt(rate));
  const bed=ctx.createBuffer(1,96000,rate),hit=ctx.createBuffer(1,128,rate);
  const data=bed.getChannelData(0);data[2400]=.25;data[30000]=.5;data[60000]=.75;hit.getChannelData(0)[0]=.125;
  const sources=new Map<string,AudioBufferSourceNode[]>(),calls:{kind:string;emitterId:string;cueId?:string;sample:number;offsetFrames?:number}[]=[];
  const sink:VoiceSink={start(emitterId,cueId,when,offsetFrames){
    const s=ctx.createBufferSource();s.buffer=emitterId==='bed'?bed:hit;s.connect(ctx.destination);
    const list=sources.get(emitterId)??[];list.push(s);sources.set(emitterId,list);
    calls.push({kind:'start',emitterId,cueId,sample:Math.round(when*rate),offsetFrames});s.start(when,offsetFrames/rate);
  },stop(emitterId,when){calls.push({kind:'stop',emitterId,sample:Math.round(when*rate)});for(const s of sources.get(emitterId)??[])s.stop(when);sources.delete(emitterId);}};
  const s=new TakeScheduler({timeBase:{ticksPerSecond,frameRate:{numerator:24,denominator:1}},sampleRate:rate,clock:{now:()=>ctx.currentTime},sink,
    cues:[{id:'bed-in',emitterId:'bed',tick:0,kind:'start'},{id:'first-hit',emitterId:'hit',tick:tick(12000),kind:'one_shot'},{id:'cancelled-hit',emitterId:'hit',tick:tick(36000),kind:'one_shot'}],
    stems:{bed:bed.length,hit:hit.length},lookahead:.1});
  const started=s.play('real-button'),duplicate=s.play('real-button');
  const commands=[9600,24064,48000,55296,57600,76800,81920,96000];
  const suspended=commands.map(frame=>ctx.suspend(frame/rate)),rendering=ctx.startRendering();
  let pausedSample=0,resumedSample=0,wallPauseMs=0;
  for(let i=0;i<commands.length;i++){
    await suspended[i];const frame=Math.round(ctx.currentTime*rate);
    if(frame!==commands[i])throw new Error('Native context did not suspend at the requested render quantum');
    if(frame===24064){s.pause();pausedSample=s.positionSample();const begin=performance.now();if(holdWall)await new Promise(resolve=>setTimeout(resolve,5000));wallPauseMs=performance.now()-begin;if(s.positionSample()!==pausedSample)throw new Error('Paused scheduler advanced with wall time');}
    else if(frame===48000){resumedSample=s.positionSample();s.play('resume-after-pause');}
    else if(frame===57600)s.seek(tick(48000));
    else if(frame===76800)s.seek(tick(4800));
    else if(frame===96000)s.pause();
    else s.pump();
    await ctx.resume();
  }
  const rendered=await rendering,pcm=rendered.getChannelData(0),impulses:{sample:number;value:number}[]=[];
  for(let sample=0;sample<pcm.length;sample++)if(pcm[sample]!==0)impulses.push({sample,value:pcm[sample]});
  for(const list of sources.values())for(const source of list)source.disconnect();
  return {ticksPerSecond,rate,frames,started,duplicate,pausedSample,resumedSample,wallPauseMs,impulses,calls,log:s.log,finalPlaying:s.isPlaying};
}
export async function browserSchedulerFixture(activation:Event){
  if(!activation.isTrusted)throw new Error('Native source fixture requires a trusted activation');
  return {schema:'scenographist.browser-scheduler-fixture/v1',activationTrusted:true,
    clock48:await render(48000,true),legacyClock:await render(705600000,false),
    hardwareAcceptance:false,listening:false,sourceAuthority:'synthetic native AudioBuffer/VoiceSink port, not a C1-released take'};
}
