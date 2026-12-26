import {test,expect} from '@playwright/test';
import {build} from 'esbuild';
import type {browserAudioFixture} from '../fixtures/sound/browser-audio';
type Receipt=Awaited<ReturnType<typeof browserAudioFixture>>;
// The page only holds the test's own code, which is written into it: the app's content policy forbids that (#1266).
test.use({ bypassCSP: true });
test('the actual preview graph meets browser onset, inverse-distance, mute, solo and listener-turn contracts',async({page,browser},info)=>{
  const bundle=await build({entryPoints:['tests/fixtures/sound/browser-audio.ts'],bundle:true,write:false,format:'iife',globalName:'NativeAudioFixture',platform:'browser'});
  await page.goto('/');await page.setContent('<button type="button" id="run">Render synthetic offline audio</button>');
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.evaluate(()=>{
    const w=window as unknown as {NativeAudioFixture:{browserAudioFixture:typeof browserAudioFixture};receipt?:Receipt;failure?:string};
    document.querySelector('#run')!.addEventListener('click',async e=>{try{w.receipt=await w.NativeAudioFixture.browserAudioFixture(e);}catch(error){w.failure=String(error);}});
  });
  await page.getByRole('button',{name:'Render synthetic offline audio'}).click();
  await expect.poll(()=>page.evaluate(()=>{const w=window as unknown as {receipt?:Receipt;failure?:string};return w.failure??!!w.receipt;})).toBe(true);
  const r=await page.evaluate(()=>(window as unknown as {receipt:Receipt}).receipt);
  expect(r.activationTrusted).toBe(true);expect(r.stem).toMatchObject({sampleRate:48000,frames:96000,channels:1,layout:'mono'});
  for(const result of [r.one,r.two,r.pair,r.solo,r.distinct,r.independentMute]){
    expect(result.sampleRate).toBe(48000);expect(result.frames).toBe(96000);expect(result.disposed).toBe(true);
    for(const channel of result.channels){expect(channel.onset).toBe(48000);expect(channel.offset).toBe(48000);expect(channel.nonzero).toBe(1);}
    expect(result.starts.every(t=>t===0)).toBe(true);
  }
  const tolerance=1e-6;
  expect(Math.abs(r.distanceRatio-.5)).toBeLessThan(tolerance);
  expect(Math.abs(r.one.channels[0].peak-.5*Math.SQRT1_2)).toBeLessThan(tolerance);
  expect(Math.abs(r.one.channels[0].rms-r.one.channels[1].rms)).toBeLessThan(tolerance);
  expect(Math.abs(r.pair.channels[0].rms/r.one.channels[0].rms-2)).toBeLessThan(tolerance);
  expect(Math.abs(r.solo.channels[0].rms/r.one.channels[0].rms-1)).toBeLessThan(tolerance);
  expect(Math.abs(r.distinct.channels[0].rms/r.one.channels[0].rms-1.5)).toBeLessThan(tolerance);
  expect(Math.abs(r.independentMute.channels[0].rms/r.two.channels[0].rms-1)).toBeLessThan(tolerance);
  expect(r.muted.channels.every(c=>c.onset===null&&c.offset===null&&c.rms===0)).toBe(true);
  expect(Math.abs(r.turned.channels[0].peak-.5)).toBeLessThan(tolerance);expect(r.turned.channels[1].peak).toBeLessThan(tolerance);
  expect(r.blocked).toEqual({state:'needs_activation',constructed:false});expect(r.rejected).toBe('digest_mismatch');expect(r.missing).toBe('missing_bytes');
  expect(r.hardwareAcceptance).toBe(false);expect(r.listening).toBe(false);
  await info.attach('native-browser-audio',{contentType:'application/json',body:JSON.stringify({browser:browser.version(),...r,tolerances:{onsetSamples:0,offsetSamples:0,gainAbsolute:tolerance}})});
});
