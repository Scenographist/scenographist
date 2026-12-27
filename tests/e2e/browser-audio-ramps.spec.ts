import {test,expect} from '@playwright/test';
import {build} from 'esbuild';
import type {browserRampFixture} from '../fixtures/sound/browser-ramps';
type Receipt=Awaited<ReturnType<typeof browserRampFixture>>;
// The page only holds the test's own code, which is written into it: the app's content policy forbids that (#1266).
test.use({ bypassCSP: true });
test('native gain ramps fade in and reverse mid-mute continuously without an instantaneous target assignment',async({page,browser},info)=>{
  const bundle=await build({entryPoints:['tests/fixtures/sound/browser-ramps.ts'],bundle:true,write:false,format:'iife',globalName:'NativeRampFixture',platform:'browser'});
  await page.goto('/');await page.setContent('<button type="button">Render synthetic gain ramps</button>');await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.evaluate(()=>{const w=window as unknown as {NativeRampFixture:{browserRampFixture:typeof browserRampFixture};receipt?:Receipt;failure?:string};document.querySelector('button')!.addEventListener('click',async e=>{try{w.receipt=await w.NativeRampFixture.browserRampFixture(e);}catch(error){w.failure=String(error);}});});
  await page.getByRole('button',{name:'Render synthetic gain ramps'}).click();
  await expect.poll(()=>page.evaluate(()=>{const w=window as unknown as {receipt?:Receipt;failure?:string};return w.failure??!!w.receipt;})).toBe(true);
  const r=await page.evaluate(()=>(window as unknown as {receipt:Receipt}).receipt);
  await info.attach('native-browser-gain-ramp',{contentType:'application/json',body:JSON.stringify({browser:browser.version(),...r})});
  expect(r).toMatchObject({rate:48000,frames:4800,muteFrame:1920,reverseFrame:2048,soloFrame:3200,activationTrusted:true,disposed:true,hardwareAcceptance:false,listening:false});
  expect(Math.abs(r.steady-.5*Math.SQRT1_2)).toBeLessThan(1e-6);
  const gain=(frame:number)=>r.observations.find(x=>x.frame===frame)!.gain;
  for(const frame of [0,120,240,479,480])expect(Math.abs(gain(frame)-Math.min(1,frame/480)),`initial ramp at${frame}`).toBeLessThan(1e-6);
  for(const frame of [1920,1921,1984,2047,2048])expect(Math.abs(gain(frame)-(1-(frame-1920)/480)),`mute ramp at${frame}`).toBeLessThan(1e-6);
  const from=1-128/480;
  for(const frame of [2049,2176,2400,2528])expect(Math.abs(gain(frame)-(from+(1-from)*Math.min(1,(frame-2048)/480))),`reverse ramp at${frame}`).toBeLessThan(1e-6);
  for(const frame of [3199,3200,3680,4799])expect(Math.abs(gain(frame)-1),`unknown solo preserves mix at${frame}`).toBeLessThan(1e-6);
  expect(r.maxDelta/r.steady).toBeLessThanOrEqual(1/480+1e-6);
});
