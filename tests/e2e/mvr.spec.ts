import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { unzipSync, strFromU8 } from 'fflate';
import rigs from '../fixtures/mvr/rigs.json' with { type: 'json' };

test('exports an oriented rig through the real queue/R2 package and the existing lighting lens', async ({ page, context }, info) => {
  const api=context.request, rig=rigs[0];
  expect((await api.post('/api/auth/register',{data:{email:`mvr-${crypto.randomUUID()}@example.test`,password:'test-password-123'}})).status()).toBe(201);
  const project=await (await api.post('/api/projects',{data:{title:'MVR regression',category:'stage-design',chatType:'concept'}})).json();
  const scene=await (await api.post(`/api/projects/${project.id}/scenes`,{data:{title:rig.title,bounds:rig.scene.bounds}})).json();
  const objects=rig.scene.objects.map(({provenance,...object})=>object);
  expect((await api.post(`/api/scenes/${scene.id}/ops`,{data:{baseRevision:scene.revision,ops:objects.map(object=>({type:'add',object}))}})).status()).toBe(200);
  const plan=await (await api.post(`/api/scenes/${scene.id}/exports/plan`,{data:{kind:'stage'}})).json();
  expect(plan.warnings.join(' ')).toContain('manufacturer-verified');
  expect(plan.files.find((file:any)=>file.path==='stage/rig.mvr').fidelity).toBe('visual_only');
  const start=await api.post(`/api/scenes/${scene.id}/exports`,{data:{kind:'stage'}});
  expect(start.status()).toBe(202);
  const pack=await start.json();
  await expect.poll(async()=> (await (await api.get(`/api/exports/${pack.id}`)).json()).status,{timeout:30_000}).toBe('succeeded');
  const files=(await (await api.get(`/api/exports/${pack.id}`)).json()).files;
  const artifact=await api.get(files.find((file:any)=>file.path==='stage/rig.mvr').url);
  expect(artifact.ok()).toBe(true);
  const packaged=unzipSync(await artifact.body());
  const xml=strFromU8(packaged['GeneralSceneDescription.xml']);
  expect(Object.keys(packaged).filter(n=>n.endsWith('.gdtf'))).toHaveLength(3);
  await page.goto(`/studio/${scene.id}`);
  await page.getByRole('button',{name:'Light 3',exact:true}).click();
  await expect(page.getByText('MVR uses generic GDTF profiles for visual reference.',{exact:false})).toBeVisible();
  const downloadPromise=page.waitForEvent('download');
  await page.getByRole('button',{name:'Rig MVR',exact:true}).click();
  const download=await downloadPromise;
  const direct=unzipSync(await readFile((await download.path())!));
  const directXml=strFromU8(direct['GeneralSceneDescription.xml']);
  // The queue and browser writer must agree on stable identities and poses.
  expect(directXml).toBe(xml);
  const result=await page.evaluate((xml)=>{
    const doc=new DOMParser().parseFromString(xml,'application/xml');
    return {errors:doc.querySelectorAll('parsererror').length, fixtures:doc.querySelectorAll('Fixture').length, matrices:Array.from(doc.querySelectorAll('Fixture > Matrix'),m=>m.textContent),groups:doc.querySelectorAll('GroupObject').length};
  },xml);
  expect(result.errors).toBe(0);expect(result.fixtures).toBe(3);expect(result.groups).toBe(2);
  expect(result.matrices.some(m=>!m!.startsWith('{1.000000000,0.000000000,0.000000000}{0.000000000,1.000000000,0.000000000}'))).toBe(true);
  await info.attach('theatre-rig.mvr',{body:await artifact.body(),contentType:'application/octet-stream'});
});
