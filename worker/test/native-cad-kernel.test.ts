import {beforeEach,describe,expect,it} from 'vitest';
import {env} from 'cloudflare:test';
import {registerUser,requestAs,request,resetDatabase,json} from './helpers';
import {createScene} from './scene-fixtures';
import {glbJson,glbParts} from '../../shared/glb-parts';
import {evaluatePlanarCad} from '../../shared/native-cad/planar';
import {circleSegments,evaluateAnalyticCad} from '../../shared/native-cad/analytic';
const plane={origin:[0,0,0],u:[1,0,0],v:[0,1,0]};
describe('native CAD kernels in the Worker runtime',()=>{
  it('evaluates a connected .178m³ panel without any service bindings',()=>{
    const spec={version:2,units:'m',id:'panel',revision:0,tolerance:1e-7,workplane:plane,
      profile:{id:'outline',outer:[[0,0],[2,0],[2,.8],[1.5,.8],[1.5,1],[0,1],[0,0]],holes:[{id:'opening',loop:[[.3,.3],[.6,.3],[.6,.5],[.3,.5],[.3,.3]]}]},
      extrusion:{id:'thickness',distance:.1},pockets:[{id:'pocket',loop:[[.9,.2],[1.3,.2],[1.3,.5],[.9,.5],[.9,.2]],depth:.05}]};
    const result=evaluatePlanarCad(spec);
    expect(result.volumeM3).toBeCloseTo(.178,12);expect(result.halfEdges.every(e=>e.twin>=0)).toBe(true);
    expect(evaluatePlanarCad(spec)).toEqual(result);
  });
  it('evaluates outlines whose openings line up or share a bridge corner',()=>{
    type P=[number,number];
    const rect=(x:number,y:number,w:number,h:number):P[]=>([[x,y],[x+w,y],[x+w,y+h],[x,y+h],[x,y]] as P[]).map(([a,b])=>[a/10,b/10]);
    // Expected volumes are plain width × height sums; the last part is a five-sided outline with three voids.
    const part=(outer:P[],holes:P[][],pockets:{id:string;loop:P[];depth:number}[]=[])=>evaluatePlanarCad({version:2,units:'m',id:'panel',revision:0,tolerance:1e-7,workplane:plane,
      profile:{id:'outline',outer,holes:holes.map((loop,i)=>({id:`h${i}`,loop}))},extrusion:{id:'thickness',distance:.1},pockets});
    for(const holes of [[[3,2,2,1],[8,2,2,1],[15,3,1,1]],[[5,6,1,2],[11,4,1,3],[16,6,2,1]],[[2,5,3,1],[9,4,3,3],[15,3,1,2]]]) {
      const result=part(rect(0,0,20,10),holes.map(h=>rect(...h as [number,number,number,number])));
      expect(result.volumeM3).toBeCloseTo((200-holes.reduce((sum,h)=>sum+h[2]*h[3],0))/1000,12);
      expect(result.halfEdges.every(e=>e.twin>=0)).toBe(true);
    }
    const result=part([[1.92,-3.7],[-1.28,-4.58],[-2.79,1.71],[1.22,4.64],[3.8,2.59],[1.92,-3.7]],
      [[[1.42,.13],[.89,.19],[.76,-.15],[1.27,-.4],[1.42,.13]],[[-.63,.87],[-1.06,1.16],[-1.35,.71],[-.76,.4],[-.63,.87]]],
      [{id:'pocket',loop:[[-.44,-.67],[-.81,-.8],[-1.15,-.91],[-1.11,-1.36],[-.54,-1.3],[-.44,-.67]],depth:.05}]);
    const shoelace=(l:P[])=>Math.abs(l.slice(1).reduce((sum,b,i)=>sum+l[i][0]*b[1]-b[0]*l[i][1],0))/2;
    const top=result.spec.profile;
    expect(result.volumeM3).toBeCloseTo((shoelace(top.outer)-shoelace(top.holes[0].loop)-shoelace(top.holes[1].loop))*.1-shoelace(result.spec.pockets[0].loop)*.05,12);
  });
  it('evaluates slanted openings whose edge points straight at a panel corner',()=>{
    type P=[number,number];
    const part=(width:number,holes:P[][])=>evaluatePlanarCad({version:2,units:'m',id:'panel',revision:0,tolerance:1e-7,workplane:plane,
      profile:{id:'outline',outer:[[0,0],[width,0],[width,1],[0,1],[0,0]],holes:holes.map((loop,i)=>({id:`h${i}`,loop}))},extrusion:{id:'thickness',distance:.1},pockets:[]});
    // Areas by hand: the first diamond is .4 × .4 / 2, the second .6 × .2 / 2, the rectangle .8 × .6.
    for(const [result,area] of [
      [part(1,[[[.1,.5],[.3,.3],[.5,.5],[.3,.7],[.1,.5]]]),1-.08],
      [part(3,[[[2.1,.2],[2.9,.2],[2.9,.8],[2.1,.8],[2.1,.2]],[[.3,.3],[.6,.2],[.9,.3],[.6,.4],[.3,.3]]]),3-.48-.06],
    ] as const) {
      expect(result.volumeM3).toBeCloseTo(area*.1,12);
      expect(result.halfEdges.every(e=>e.twin>=0)).toBe(true);
    }
  });
  it('keeps exact analytic bore dimensions separate from the display error budget',()=>{
    const result=evaluateAnalyticCad({version:3,units:'m',id:'plate',revision:0,tolerance:1e-7,workplane:plane,
      kind:'plate-bore',width:.5,height:.4,thickness:.02,bore:{id:'hole',center:[.05,0],radius:.1},chordError:.001,maximumSegments:23});
    expect(result.volumeM3).toBeCloseTo(.004-.0002*Math.PI,14);
    expect(result.tessellation.segments).toBe(23);expect(result.analyticBoundary.cylindricalFace.radius).toBe(.1);
    expect(()=>circleSegments(.1,.001,22)).toThrow(/budget/);
  });
});
describe('owned free native CAD preview API',()=>{
  beforeEach(resetDatabase);
  const triangle={version:2,units:'m',id:'panel',revision:0,tolerance:1e-7,workplane:plane,
    profile:{id:'outline',outer:[[0,0],[2,0],[0,1],[0,0]],holes:[]},extrusion:{id:'thickness',distance:.1},pockets:[]};
  it('requires ownership and returns real native geometry with zero jobs, cost or scene changes',async()=>{
    const owner=await registerUser('native-owner@example.test'),other=await registerUser('native-other@example.test'),scene=await createScene(owner);
    const path=`/api/scenes/${scene.id}/cad-parts/native-preview`;
    expect((await request(path,json('POST',{spec:triangle}))).status).toBe(401);
    expect((await requestAs(other,path,json('POST',{spec:triangle}))).status).toBe(404);
    const response=await requestAs(owner,path,json('POST',{spec:triangle}));expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({volumeM3:.1,fidelity:'unreviewed',evaluator:'scenographist.planar-boundary/v2',execution:{costCredits:0,providerCalls:0,appliedToScene:false}});
    const saved=await (await requestAs(owner,`/api/scenes/${scene.id}`)).json();expect(saved).toEqual(scene);
    expect((await env.DB.prepare('SELECT COUNT(*) n FROM generation_jobs').first<{n:number}>())!.n).toBe(0);
  });
  it('returns the analytic bore and separately bounded display mesh through the actual owned endpoint',async()=>{
    const owner=await registerUser('native-bore@example.test'),scene=await createScene(owner);
    const response=await requestAs(owner,`/api/scenes/${scene.id}/cad-parts/native-preview`,json('POST',{spec:{version:3,units:'m',id:'plate',revision:0,tolerance:1e-7,workplane:plane,
      kind:'plate-bore',width:.5,height:.4,thickness:.02,bore:{id:'hole',center:[.05,0],radius:.1},chordError:.001,maximumSegments:23}}));
    expect(response.status).toBe(200);const result=await response.json() as {volumeM3:number;tessellation:{segments:number};execution:{costCredits:number}};
    expect(result.volumeM3).toBeCloseTo(.004-.0002*Math.PI,14);expect(result.tessellation.segments).toBe(23);expect(result.execution.costCredits).toBe(0);
  });
  it('downloads a private deterministic native GLB with separate source/mesh hashes and no scene mutation',async()=>{
    const owner=await registerUser('native-glb@example.test'),other=await registerUser('native-glb-other@example.test'),scene=await createScene(owner);
    const path=`/api/scenes/${scene.id}/cad-parts/native-glb`,body=json('POST',{spec:triangle});
    expect((await request(path,json('POST',{spec:triangle}))).status).toBe(401);
    expect((await requestAs(other,path,json('POST',{spec:triangle}))).status).toBe(404);
    const response=await requestAs(owner,path,body);expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toContain('model/gltf-binary');
    expect(response.headers.get('Cache-Control')).toBe('private, no-store');
    const recipe=response.headers.get('X-Scenographist-Recipe-Sha256'),mesh=response.headers.get('X-Scenographist-Mesh-Sha256');
    expect(recipe).toMatch(/^[a-f0-9]{64}$/);expect(mesh).toMatch(/^[a-f0-9]{64}$/);expect(recipe).not.toBe(mesh);
    const bytes=new Uint8Array(await response.arrayBuffer());expect(glbParts(glbJson(bytes))).toHaveLength(1);
    const replay=await requestAs(owner,path,json('POST',{spec:triangle}));expect(new Uint8Array(await replay.arrayBuffer())).toEqual(bytes);
    expect(await (await requestAs(owner,`/api/scenes/${scene.id}`)).json()).toEqual(scene);
    expect((await env.DB.prepare('SELECT COUNT(*) n FROM generation_jobs').first<{n:number}>())!.n).toBe(0);
  });
  it('rejects invalid, unsupported and oversized native input while preserving the last stored scene',async()=>{
    const owner=await registerUser('native-invalid@example.test'),scene=await createScene(owner),path=`/api/scenes/${scene.id}/cad-parts/native-preview`;
    for(const spec of [{...triangle,version:999},{...triangle,profile:{...triangle.profile,outer:[[0,0],[2,1],[0,1],[2,0],[0,0]]}},{...triangle,code:'execute arbitrary code'}])expect((await requestAs(owner,path,json('POST',{spec}))).status).toBe(400);
    expect((await requestAs(owner,path,json('POST',{spec:triangle,extra:'x'.repeat(140000)}))).status).toBe(413);
    expect(await (await requestAs(owner,`/api/scenes/${scene.id}`)).json()).toEqual(scene);
    expect((await env.DB.prepare('SELECT COUNT(*) n FROM generation_jobs').first<{n:number}>())!.n).toBe(0);
  });
});
