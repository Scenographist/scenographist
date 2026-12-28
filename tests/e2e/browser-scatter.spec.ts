import {test,expect} from '@playwright/test';
import {build} from 'esbuild';
import type {browserScatterFixture} from '../fixtures/sound/browser-scatter';
type Receipt=Awaited<ReturnType<typeof browserScatterFixture>>;
// The page only holds the test's own code, which is written into it: the app's content policy forbids that (#1266).
test.use({ bypassCSP: true });
for(const [pitch,limit] of [[0,1e-6],[2,1e-4]] as const)test(`the browser plays the calls the offline renderer plays, pitch varied by ${pitch}`,async({page},info)=>{
  const bundle=await build({entryPoints:['tests/fixtures/sound/browser-scatter.ts'],bundle:true,write:false,format:'iife',globalName:'ScatterFixture',platform:'browser',alias:{'@shared':'./shared','@':'./client/src'}});
  await page.goto('/');await page.setContent('<button type="button">Render calls</button>');await page.addScriptTag({content:bundle.outputFiles[0].text});
  await page.evaluate((p)=>{const w=window as unknown as {ScatterFixture:{browserScatterFixture:typeof browserScatterFixture};receipt?:Receipt;failure?:string};document.querySelector('button')!.addEventListener('click',async e=>{try{w.receipt=await w.ScatterFixture.browserScatterFixture(e,p);}catch(error){w.failure=String(error);}});},pitch);
  await page.getByRole('button',{name:'Render calls'}).click();
  await expect.poll(()=>page.evaluate(()=>{const w=window as unknown as {receipt?:Receipt;failure?:string};return w.failure??!!w.receipt;})).toBe(true);
  const r=await page.evaluate(()=>(window as unknown as {receipt:Receipt}).receipt);
  await info.attach('scatter',{contentType:'application/json',body:JSON.stringify(r)});
  expect(r.calls).toBeGreaterThan(6);expect(r.peak).toBeGreaterThan(.02);
  expect(r.worst/r.peak).toBeLessThan(limit);
});
