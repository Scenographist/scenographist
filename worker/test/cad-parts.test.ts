import {beforeEach,expect,it} from 'vitest';
import cases from '../../tests/fixtures/cad/cases.json';
import {cadPartSchema,constructCadPart,proposeCadPart} from '../../shared/cad-part';
import {stepFile} from '../services/buildsheet/step';
import {registerUser,requestAs,request,resetDatabase,json} from './helpers';
import {createScene} from './scene-fixtures';
import {env} from 'cloudflare:test';
beforeEach(resetDatabase);
for(const sample of cases)it(`constructs analytic ${sample.name} with known dimensions and volume`,()=>{
 const result=constructCadPart(sample.spec);expect(result.overall.width).toBeCloseTo(sample.expected.overall.width,9);expect(result.overall.depth).toBeCloseTo(sample.expected.overall.depth,9);expect(result.overall.height).toBeCloseTo(sample.expected.overall.height,9);expect(result.volumeM3).toBeCloseTo(sample.expected.volumeM3,9);
 const step=stepFile({name:sample.name,primitives:result.solids,timestamp:'2026-12-08T00:00:00Z',geometryDescription:'Restricted custom part, unreviewed'});
 expect((step.match(/MANIFOLD_SOLID_BREP\(/g)??[])).toHaveLength(result.solids.length);
 expect(step).toContain('SI_UNIT(.MILLI.,.METRE.)');expect(step).toContain('unreviewed');expect(step).not.toContain('NaN');
 expect(result.fidelity).toBe('unreviewed');
});
it('parses only explicit named dimensions and preserves the source phrase',()=>{
 const phrase='panel width 2000mm depth 18mm height 1m';const proposal=proposeCadPart(phrase);
 expect(constructCadPart(proposal).volumeM3).toBeCloseTo(.036,9);expect(proposal.source).toEqual({kind:'explicit-dimensions',phrase,assumed:false});
 for(const brief of ['build a safe platform','box 2 x 1 x .2','run print(1)','panel width 2m depth 1m'])expect(()=>proposeCadPart(brief)).toThrow(/Unsupported/);
});
it('rejects code, unsupported primitives, duplicate IDs, overlap, empty cuts and thin slivers',()=>{
 const base=cases[0].spec;
 for(const edit of [
  (s:any)=>{s.code='import os';},(s:any)=>{s.components[0].kind='cylinder';},
  (s:any)=>{s.components.push(structuredClone(s.components[0]));},
  (s:any)=>{s.components[0].repeat={count:2,offset:{x:0,y:0,z:0}};},
  (s:any)=>{s.components[0].subtract=[{center:{x:0,y:0,z:0},size:{width:3,depth:3,height:3}}];},
  (s:any)=>{s.components[0].subtract=[{center:{x:0,y:0,z:0},size:{width:1.999,depth:1,height:1}}];s.minimumFeature=.002;},
  (s:any)=>{s.maximumSize.width=1;},(s:any)=>{s.components[0].position.x=100;},
 ]){const spec=structuredClone(base);edit(spec);expect(()=>constructCadPart(spec)).toThrow();}
 expect(()=>cadPartSchema.parse({...base,units:'mm'})).toThrow();
});
it('caps expanded output before serialization',()=>{
 const spec=structuredClone(cases[0].spec) as any;
 spec.components=Array.from({length:17},(_,i)=>({...structuredClone(spec.components[0]),id:`copy${i}`,position:{x:i*3,y:0,z:0},repeat:{count:16,offset:{x:0,y:0,z:2}}}));
 spec.maximumSize={width:100,height:100,depth:100};
 expect(()=>constructCadPart(spec)).toThrow(/budget/);
});
it('requires scene ownership and exports custom STEP without changing the scene or queuing work',async()=>{
 const user=await registerUser('cad-owner@example.test'),other=await registerUser('cad-other@example.test'),scene=await createScene(user);
 const path=`/api/scenes/${scene.id}/cad-parts`;const data={description:'box width 2m depth 1m height .2m'};
 expect((await request(`${path}/preview`,json('POST',data))).status).toBe(401);
 expect((await requestAs(other,`${path}/preview`,json('POST',data))).status).toBe(404);
 const preview=await requestAs(user,`${path}/preview`,json('POST',data));expect(preview.status).toBe(200);
 expect(await preview.json()).toMatchObject({volumeM3:.4,fidelity:'unreviewed',execution:{providerCalls:0,costCredits:0,appliedToScene:false}});
 const output=await requestAs(user,`${path}/step`,json('POST',data));expect(output.status).toBe(200);expect(output.headers.get('Content-Type')).toContain('model/step');const text=await output.text();expect(text).toContain('Restricted custom');expect(text).toContain('X=x Y=-z Z=y');expect(text).not.toContain('exact template');
 expect((await env.DB.prepare('SELECT COUNT(*) n FROM generation_jobs').first<{n:number}>())!.n).toBe(0);
 const unchanged=await requestAs(user,`/api/scenes/${scene.id}`);expect((await unchanged.json() as {objects:unknown[]}).objects).toHaveLength(0);
 expect((await requestAs(user,`${path}/preview`,json('POST',{description:'a certified freeform stair'}))).status).toBe(400);
 expect((await requestAs(user,`${path}/preview`,json('POST',{description:'x'.repeat(140000)}))).status).toBe(413);
});

for(const [axis,dimension] of [['x','width'],['y','height'],['z','depth']] as const){
 it(`rejects a ${axis}-axis slot narrower than the explicit minimum feature`,()=>{
  const spec=structuredClone(cases[0].spec);
  spec.minimumFeature=.01;
  const size={width:4,height:4,depth:4};size[dimension]=.001;
  spec.components[0].subtract=[{center:{x:0,y:0,z:0},size}];
  expect(()=>constructCadPart(spec)).toThrow(/Cut feature below minimum size/);
 });
 it(`checks the clipped ${axis}-axis cut opening rather than the tool dimensions`,()=>{
  const spec=structuredClone(cases[0].spec);
  const size={width:4,height:4,depth:4};size[dimension]=.01;
  const center={x:0,y:0,z:0};center[axis]=spec.components[0].size[dimension]/2+.0045;
  spec.components[0].subtract=[{center,size}];
  expect(()=>constructCadPart(spec)).toThrow(/Cut feature below minimum size/);
 });
 it(`accepts an exact-minimum ${axis}-axis edge opening with analytic remaining volume`,()=>{
  const spec=structuredClone(cases[0].spec);
  const size={width:4,height:4,depth:4};size[dimension]=.01;
  const center={x:0,y:0,z:0};center[axis]=spec.components[0].size[dimension]/2+.004;
  spec.components[0].subtract=[{center,size}];
  const part=constructCadPart(spec);
  const body=spec.components[0].size;
  expect(part.volumeM3).toBeCloseTo(body.width*body.depth*body.height*(1-.001/body[dimension]),10);
  expect(part.overall[dimension]).toBeCloseTo(body[dimension]-.001,10);
 });
}
it('rejects undersized cut openings in both owner-only CAD endpoints without side effects',async()=>{
 const user=await registerUser('cad-cut-owner@example.test'),scene=await createScene(user);
 const spec=structuredClone(cases[0].spec);spec.minimumFeature=.01;
 spec.components[0].subtract=[{center:{x:0,y:0,z:0},size:{width:.001,height:1,depth:2}}];
 for(const endpoint of ['preview','step']){
  const output=await requestAs(user,`/api/scenes/${scene.id}/cad-parts/${endpoint}`,json('POST',{spec}));
  expect(output.status).toBe(400);expect(await output.json()).toMatchObject({error:expect.stringContaining('Cut feature below minimum size')});
 }
 expect((await env.DB.prepare('SELECT COUNT(*) n FROM generation_jobs').first<{n:number}>())!.n).toBe(0);
 const unchanged=await requestAs(user,`/api/scenes/${scene.id}`);expect((await unchanged.json() as {objects:unknown[]}).objects).toHaveLength(0);
});

it('allows overlapping cuts with a small incremental removal when the final opening remains wide',()=>{
 const spec=structuredClone(cases[0].spec);spec.minimumFeature=.01;
 spec.components[0].subtract=[-1,-.995].map(x=>({center:{x,y:0,z:0},size:{width:1,height:4,depth:4}}));
 const part=constructCadPart(spec);
 expect(part.solids).toHaveLength(1);expect(part.overall.width).toBeCloseTo(1.495,10);
 expect(part.volumeM3).toBeCloseTo(.299,10);
});
