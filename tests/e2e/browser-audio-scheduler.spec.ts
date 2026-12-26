import {test,expect} from '@playwright/test';
import {build} from 'esbuild';
import type {browserSchedulerFixture} from '../fixtures/sound/browser-scheduler';
type Receipt=Awaited<ReturnType<typeof browserSchedulerFixture>>;
// The page only holds the test's own code, which is written into it: the app's content policy forbids that (#1266).
test.use({ bypassCSP: true });
test('native sources cancel a queued one-shot, pause without drift and rejoin at exact sample offsets after seeks',async({page,browser},info)=>{
  const bundle=await build({entryPoints:['tests/fixtures/sound/browser-scheduler.ts'],bundle:true,write:false,format:'iife',globalName:'NativeSchedulerFixture',platform:'browser'});
  await page.goto('/');await page.setContent('<button type="button">Render synthetic transport</button>');await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.evaluate(()=>{const w=window as unknown as {NativeSchedulerFixture:{browserSchedulerFixture:typeof browserSchedulerFixture};receipt?:Receipt;failure?:string};document.querySelector('button')!.addEventListener('click',async e=>{try{w.receipt=await w.NativeSchedulerFixture.browserSchedulerFixture(e);}catch(error){w.failure=String(error);}});});
  await page.getByRole('button',{name:'Render synthetic transport'}).click();
  await expect.poll(()=>page.evaluate(()=>{const w=window as unknown as {receipt?:Receipt;failure?:string};return w.failure??!!w.receipt;})).toBe(true);
  const r=await page.evaluate(()=>(window as unknown as {receipt:Receipt}).receipt);
  await info.attach('native-browser-audio-scheduler',{contentType:'application/json',body:JSON.stringify({browser:browser.version(),...r})});
  const expected=[{sample:2400,value:.25},{sample:12000,value:.125},{sample:53936,value:.5},{sample:69600,value:.75},{sample:84000,value:.125}];
  for(const result of [r.clock48,r.legacyClock]){
    expect(result).toMatchObject({rate:48000,frames:192000,started:'started',duplicate:'duplicate',pausedSample:24064,resumedSample:24064,finalPlaying:false});
    expect(result.impulses).toEqual(expected);
    const queued=result.calls.filter(c=>c.kind==='start'&&c.cueId==='cancelled-hit');expect(queued).toHaveLength(1);expect(queued[0].sample).toBe(59936);
    expect(result.calls.some(c=>c.kind==='stop'&&c.emitterId==='hit'&&c.sample===57600)).toBe(true);
    expect(result.impulses.some(c=>c.sample===59936)).toBe(false);
    expect(result.calls.filter(c=>c.kind==='start'&&c.emitterId==='bed').map(c=>[c.sample,c.offsetFrames])).toEqual([[0,0],[48000,24064],[57600,48000],[76800,4800]]);
  }
  expect(r.clock48.wallPauseMs).toBeGreaterThanOrEqual(4950);
  expect(r.clock48.impulses).toEqual(r.legacyClock.impulses);
  expect(r.activationTrusted).toBe(true);expect(r.hardwareAcceptance).toBe(false);expect(r.listening).toBe(false);
});
