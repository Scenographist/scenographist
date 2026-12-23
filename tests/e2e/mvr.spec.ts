import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { unzipSync, strFromU8 } from 'fflate';
import rigs from '../fixtures/mvr/rigs.json' with { type: 'json' };

test('exports an oriented rig through the real queue/R2 package and the existing lighting lens', async ({ page, context }, info) => {
  const api=context.request;
  expect((await api.post('/api/auth/register',{data:{email:`mvr-${crypto.randomUUID()}@example.test`,password:'test-password-123'}})).status()).toBe(201);
  // One legitimate owner; independent scenes exercise both nested fixtures and
  // a logical position whose fixtures belong to a different parent.
  for (const rig of [rigs[0], rigs.find(r => r.id === 'architectural')!]) {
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
    const groups=Array.from(doc.querySelectorAll('GroupObject'));
    return {errors:doc.querySelectorAll('parsererror').length, fixtures:doc.querySelectorAll('Fixture').length, matrices:Array.from(doc.querySelectorAll('Fixture > Matrix'),m=>m.textContent),groups:groups.length,missingLists:groups.filter(g=>!Array.from(g.children).some(c=>c.tagName==='ChildList')).length,emptyGroups:groups.filter(g=>Array.from(g.children).some(c=>c.tagName==='ChildList'&&c.children.length===0)).map(g=>g.getAttribute('name'))};
  },xml);
  expect(result.errors).toBe(0);expect(result.fixtures).toBe(3);expect(result.groups).toBe(rig.id==='architectural'?3:2);
  expect(result.missingLists).toBe(0);
  if(rig.id==='architectural')expect(result.emptyGroups).toEqual(['Logical facade position']);
  expect(result.matrices.some(m=>!m!.startsWith('{1.000000000,0.000000000,0.000000000}{0.000000000,1.000000000,0.000000000}'))).toBe(true);
  await info.attach(`${rig.id}-rig.mvr`,{body:await artifact.body(),contentType:'application/octet-stream'});
  }
});

test('a refused DMX address never stays on screen, and the direct rig and Stage package hold the address shown', async ({ page, context }) => {
  const api=context.request;
  expect((await api.post('/api/auth/register',{data:{email:`patch-${crypto.randomUUID()}@example.test`,password:'test-password-123'}})).status()).toBe(201);
  const rig=rigs[0];
  const project=await (await api.post('/api/projects',{data:{title:'Patch input',category:'stage-design',chatType:'concept'}})).json();
  const scene=await (await api.post(`/api/projects/${project.id}/scenes`,{data:{title:rig.title,bounds:rig.scene.bounds}})).json();
  const objects=rig.scene.objects.map(({provenance,...object})=>object);
  expect((await api.post(`/api/scenes/${scene.id}/ops`,{data:{baseRevision:scene.revision,ops:objects.map(object=>({type:'add',object}))}})).status()).toBe(200);
  const read=async()=>await (await api.get(`/api/scenes/${scene.id}`)).json();
  const openLight=async()=>{await page.goto(`/studio/${scene.id}`);await page.getByRole('button',{name:'Light 3',exact:true}).click();};
  await openLight();
  const input=page.getByLabel(/^DMX address of /).first();
  const saved=await input.inputValue(), before=await read();
  // Paste, then leave with Tab; type, then press Enter.
  await input.focus();await input.selectText();
  await page.evaluate(()=>document.execCommand('insertText',false,'1.513'));
  await expect(input).toHaveValue('1.513');
  await page.keyboard.press('Tab');
  await expect(input).toHaveValue(saved);
  await expect(page.getByTestId('patch-refusal')).toContainText(`“1.513” was not saved: addresses run from 1 to 512. Still ${saved}.`);
  await input.fill('1.0');await input.press('Enter');
  await expect(input).toHaveValue(saved);
  await expect(page.getByTestId('patch-refusal')).toContainText('“1.0” was not saved');
  expect(await read()).toEqual(before);

  await input.fill('7.101');await input.press('Enter');
  await expect(input).toHaveValue('7.101');
  await expect(page.getByTestId('patch-refusal')).toHaveCount(0);
  await expect.poll(async()=>(await read()).revision).toBe(before.revision+1);
  await openLight();
  await expect(input).toHaveValue('7.101');

  const start=await api.post(`/api/scenes/${scene.id}/exports`,{data:{kind:'stage'}});
  expect(start.status()).toBe(202);
  const pack=await start.json();
  await expect.poll(async()=>(await (await api.get(`/api/exports/${pack.id}`)).json()).status,{timeout:30_000}).toBe('succeeded');
  const files=(await (await api.get(`/api/exports/${pack.id}`)).json()).files;
  const packaged=unzipSync(await (await api.get(files.find((file:any)=>file.path==='stage/rig.mvr').url)).body());
  const downloadPromise=page.waitForEvent('download');
  await page.getByRole('button',{name:'Rig MVR',exact:true}).click();
  const direct=unzipSync(await readFile((await (await downloadPromise).path())!));
  const xml=strFromU8(direct['GeneralSceneDescription.xml']);
  expect(xml).toBe(strFromU8(packaged['GeneralSceneDescription.xml']));
  const addresses=await page.evaluate(text=>Array.from(new DOMParser().parseFromString(text,'application/xml').querySelectorAll('Fixture Address'),a=>a.textContent),xml);
  expect(addresses).toContain(String((7-1)*512+101));
});
