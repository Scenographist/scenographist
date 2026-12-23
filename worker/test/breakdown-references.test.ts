import { env } from 'cloudflare:test';
import { beforeEach, expect, it, vi } from 'vitest';
import { createApp } from '../index';
import { json, registerUser, requestAs, resetDatabase, type TestUser } from './helpers';
import { MAX_REFERENCE_IMAGE_BYTES } from '../../shared/breakdown';
import cases from '../../evals/breakdown/cases.json';

let user: TestUser, projectId: string;
const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQkAAAAASUVORK5CYII='), c => c.charCodeAt(0));
beforeEach(async () => {
  await resetDatabase(); user = await registerUser('references@example.test');
  projectId = (await (await requestAs(user,'/api/projects',json('POST',{ title:'References',category:'stage-design',chatType:'concept' }))).json() as {id:string}).id;
});
async function upload(name:string, bytes: Uint8Array, contentType = 'image/png') {
  const key = `users/${user.id}/uploads/${name}`;
  await env.BUCKET.put(key, bytes, { httpMetadata: {contentType} }); return key;
}
function create(keys:string[]) {
  const model = vi.fn(async () => cases[0].response), app = createApp(model);
  return {model, response: app.fetch(new Request('https://example.com/api/breakdowns',{ ...json('POST',{projectId,brief:cases[0].brief,discipline:'stage',referenceKeys:keys}),headers:{'Content-Type':'application/json',Cookie:user.cookie}}),env)};
}
it('rejects missing, foreign, duplicate, unsupported, empty and disguised reference files before model execution', async () => {
  const good = await upload('good.png',png);
  const bad = await upload('bad.png', new TextEncoder().encode('<svg>disguised</svg>'));
  const gif = await upload('animated.gif',new Uint8Array([71,73,70,56,57,97]),'image/gif');
  const empty = await upload('empty.png',new Uint8Array());
  for (const keys of [[`users/other/ref.png`],[`users/${user.id}/missing.png`],[good,good],[bad],[gif],[empty]]) {
    const {model,response} = create(keys); expect((await response).status).toBe(400);expect(model).not.toHaveBeenCalled();
  }
  expect(await env.DB.prepare('SELECT id FROM breakdowns LIMIT 1').first()).toBeNull();
});
it('enforces individual and aggregate byte limits without silently dropping references', async () => {
  const padded = (size:number) => { const bytes=new Uint8Array(size);bytes.set(png);return bytes; };
  const tooLarge = await upload('too-large.png',padded(MAX_REFERENCE_IMAGE_BYTES+1));
  const refused = create([tooLarge]);expect((await refused.response).status).toBe(400);expect(refused.model).not.toHaveBeenCalled();
  const boundary = await upload('boundary.png',padded(MAX_REFERENCE_IMAGE_BYTES));
  const allowed = create([boundary]);expect((await allowed.response).status).toBe(201);expect(allowed.model).toHaveBeenCalledOnce();
  const keys=[];
  for(let i=0;i<4;i++)keys.push(await upload(`total-${i}.png`,padded(4*1024*1024)));
  const total = create(keys);expect((await total.response).status).toBe(400);expect(total.model).not.toHaveBeenCalled();
});
