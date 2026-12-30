import { env } from 'cloudflare:test';
import { beforeEach, expect, it, vi } from 'vitest';
import { json, requestAs, registerUser, resetDatabase, type TestUser } from './helpers';
import { createApp } from '../index';
import { THREE_ROOM_BRIEF, DETERMINISTIC_BREAKDOWN, deterministicBreakdown } from '../../shared/deterministic-breakdown';
import fixtures from '../../evals/breakdown/explicit-lines-v1.json';
import type { Breakdown } from '../../shared/breakdown';
let user:TestUser, projectId:string;
beforeEach(async()=>{await resetDatabase();user=await registerUser('free-brief@example.test');
  projectId=((await (await requestAs(user,'/api/projects',json('POST',{title:'Exhibition',category:'stage-design',chatType:'concept'}))).json()) as {id:string}).id;
});
const row={element:'Plinth',type:'prop',quantity:1,size:{width:1,depth:1,height:1},material:'',sourcePhrase:null};
const manual=()=>({requestId:crypto.randomUUID(),projectId,brief:'Plinth dimensions need review',discipline:'stage',rows:[row]});
const call=(path:string,body:unknown)=>requestAs(user,path,json('POST',body));
it('concurrent manual retry recovers one immutable create, preserving later draft edits',async()=>{
  const input=manual();
  const responses=await Promise.all([call('/api/breakdowns/manual',input),call('/api/breakdowns/manual',input)]);
  expect(responses.every(r=>r.ok)).toBe(true);
  const drafts=await Promise.all(responses.map(r=>r.json() as Promise<Breakdown>));
  expect(drafts[0].id).toBe(drafts[1].id); expect(drafts[0].quotedCredits).toBe(0);
  const updated=await requestAs(user,`/api/breakdowns/${drafts[0].id}`,json('PATCH',{expectedUpdatedAt:drafts[0].updatedAt,rows:[{...row,element:'Edited plinth'}]}));
  expect(updated.ok).toBe(true);
  const replay=await (await call('/api/breakdowns/manual',input)).json() as Breakdown;
  expect(replay.rows[0].element).toBe('Edited plinth');
  expect((await call('/api/breakdowns/manual',{...input,brief:'Changed original'})).status).toBe(409);
  expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM breakdowns').first<{n:number}>())!.n).toBe(1);
});
it('the deterministic three-room recipe keeps supplied metre values and sources with zero AI calls even when configured',async()=>{
  const run=vi.fn(async()=>{throw new Error('model must not run');});
  const target={...env,AI:{run}} as unknown as typeof env;
  const app=createApp();
  const body={requestId:crypto.randomUUID(),projectId,brief:THREE_ROOM_BRIEF,discipline:'stage'};
  const request=()=>app.fetch(new Request('https://example.com/api/breakdowns/deterministic',{...json('POST',body),headers:{'Content-Type':'application/json',Cookie:user.cookie}}),target);
  const made=await request(); expect(made.status).toBe(201);
  const b=await made.json() as Breakdown & {price:{credits:number}};
  expect(b).toMatchObject({modelId:DETERMINISTIC_BREAKDOWN,quotedCredits:0,price:{credits:0}});
  expect(b.proposal!.rooms.map(r=>r.label)).toEqual(['Entrance','Projection','Quiet exit']);
  expect(b.proposal!.rooms[0].width).toMatchObject({value:4,basis:'supplied'});
  expect(b.rows.every(r=>r.source && !r.assumed)).toBe(true);
  // Every size is in the lines: checked, and nothing assumed.
  expect(b.rows.map(r=>r.assumedSize)).toEqual([{},{},{}]);
  expect((await request()).status).toBe(200);
  expect(run).not.toHaveBeenCalled();
});
it('foreign projects, malformed proposals and incomplete dimensions cannot store or replace a draft',async()=>{
  const other=await registerUser('foreign-free@example.test');
  expect((await requestAs(other,'/api/breakdowns/manual',json('POST',manual()))).status).toBe(404);
  expect((await call('/api/breakdowns/deterministic',{projectId,discipline:'stage',brief:'Room | set | 1 | unknown x 3m x 2m | wood'})).status).toBe(422);
  expect((await call('/api/breakdowns/manual',{...manual(),proposal:{version:1,rooms:[],objects:[{row:0,roomId:'foreign-room'}],ambience:[],cues:[]}})).status).toBe(422);
  expect((await env.DB.prepare('SELECT COUNT(*) AS n FROM breakdowns').first<{n:number}>())!.n).toBe(0);
});
for(const fixture of fixtures.cases) it(`versioned deterministic fixture ${fixture.id}`,()=>{
  expect(fixtures.version).toBe(DETERMINISTIC_BREAKDOWN);
  if(fixture.refused) {expect(()=>deterministicBreakdown(fixture.brief)).toThrow();return;}
  const parsed=deterministicBreakdown(fixture.brief), expected=fixture.expected!;
  expect(parsed.rows).toHaveLength(expected.rows);expect(parsed.proposal.rooms).toHaveLength(expected.rooms);
  for(const axis of ['width','depth','height'] as const) expect(parsed.rows[0].size[axis]).toBeCloseTo(expected.size[axis],10);
});
