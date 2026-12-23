import {act, cleanup, renderHook, waitFor} from '@testing-library/react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {avScene} from '../../../../tests/fixtures/experience/av';
import {savedPreset} from '../../../../tests/fixtures/experience/saved-preset';
import * as THREE from 'three';
import {journeyOverview, journeyOverlay, reviewTokenFromUrl} from './journey';
import {useReviewComparison, type ReviewData} from './comparison';

const scene=avScene();scene.settings['lens-experience']=savedPreset(scene);
const source:ReviewData={scene,link:{takeId:'original',access:'comment',takeName:'Source',takeDate:'2026-12-09',sceneName:scene.title},viewpoints:[]};
const revised={...source,scene:{...scene,revision:scene.revision+1},link:{...source.link,takeId:'revised',takeName:'Revised'}};
const response=(body:unknown,status=200)=>Promise.resolve(Response.json(body,{status}));
class Lease {
 static instances:Lease[]=[];onclose?:(event:{code:number;reason:string})=>void;
 constructor(public url:string){Lease.instances.push(this);}close(){}
}
beforeEach(()=>{vi.stubGlobal('WebSocket',Lease);});
afterEach(()=>{cleanup();vi.unstubAllGlobals();sessionStorage.clear();Lease.instances=[];});

it('accepts only same-site review URLs, with no arbitrary take or external fetch',()=>{
 const origin=location.origin;
 expect(reviewTokenFromUrl('/review/revised?object=Screen',origin)).toBe('revised');
 for(const url of ['https://other.test/review/revised','/api/takes/revised','/review/a%2Fb','javascript:alert(1)'])expect(()=>reviewTokenFromUrl(url,origin)).toThrow();
});
it('focuses the stable visit zone with a geometric overview and never invents a route waypoint',()=>{
 const a=journeyOverview(scene,'stop-arrival')!,b=journeyOverview(scene,'stop-return')!;
 expect(a).toEqual(b);expect(a.target.y).toBe(0);expect(a.position.y).toBeGreaterThan(0);expect(a.fov).toBe(45);
 expect(journeyOverview(scene,'unknown')).toBeNull();
 const moved=structuredClone(scene);const plan=savedPreset(moved);plan.zones[0].outline=plan.zones[0].outline.map(p=>({x:p.x+3,z:p.z-2}));moved.settings['lens-experience']=plan;
 const c=journeyOverview(moved,'stop-arrival')!;expect(c.target.x-a.target.x).toBe(3);expect(c.target.z-a.target.z).toBe(-2);
});
it('uses the target capability without cookies and clears its snapshot on lease refusal',async()=>{
 const fetch=vi.fn((_url:string,_init?:RequestInit)=>response(revised));vi.stubGlobal('fetch',fetch);
 const h=renderHook(()=>useReviewComparison(source,'source-token'));
 await act(()=>h.result.current.load('/review/revised-token',''));
 expect(h.result.current.value?.data.link.takeId).toBe('revised');expect(fetch.mock.calls[0][1]).toMatchObject({credentials:'omit'});
 await waitFor(()=>expect(Lease.instances).toHaveLength(1));
 act(()=>Lease.instances[0].onclose?.({code:4403,reason:'Review link revoked'}));
 expect(h.result.current.value).toBeNull();expect(h.result.current.error).toContain('revoked');expect(source.link.takeId).toBe('original');
});
it('requires a different take of the same scene',async()=>{
 const fetch=vi.fn<(url:string,init?:RequestInit)=>Promise<Response>>().mockImplementationOnce(()=>response({...revised,scene:{...scene,id:'another-scene'}})).mockImplementationOnce(()=>response(source));vi.stubGlobal('fetch',fetch);
 const h=renderHook(()=>useReviewComparison(source,'source-token'));
 await act(()=>h.result.current.load('/review/target',''));expect(h.result.current.error).toContain('same scene');expect(h.result.current.value).toBeNull();
 await act(()=>h.result.current.load('/review/target',''));expect(h.result.current.error).toContain('same take');expect(Lease.instances).toHaveLength(0);
});
it('unlocks the revised link using its own password and grant',async()=>{
 const fetch=vi.fn<(url:string,init?:RequestInit)=>Promise<Response>>().mockImplementationOnce(()=>response({details:{passwordRequired:true}},401)).mockImplementationOnce(()=>response({grant:'target-grant'})).mockImplementationOnce(()=>response(revised));vi.stubGlobal('fetch',fetch);
 const h=renderHook(()=>useReviewComparison(source,'source-token'));
 await act(()=>h.result.current.load('/review/protected','fixture-password'));
 expect(fetch.mock.calls[1][0]).toBe('/api/review/protected/unlock');expect(JSON.parse(fetch.mock.calls[1][1]!.body as string)).toEqual({password:'fixture-password'});
 expect(new Headers(fetch.mock.calls[2][1]!.headers).get('X-Review-Grant')).toBe('target-grant');expect(sessionStorage.getItem('review-grant:protected')).toBe('target-grant');
 expect(h.result.current.value?.grant).toBe('target-grant');
});
it('does not restore a cancelled or superseded comparison from a late response',async()=>{
 let finish!:(r:Response)=>void;vi.stubGlobal('fetch',vi.fn(()=>new Promise<Response>(resolve=>{finish=resolve;})));
 const h=renderHook(()=>useReviewComparison(source,'source-token'));let pending!:Promise<void>;
 act(()=>{pending=h.result.current.load('/review/target','');});act(()=>h.result.current.clear());
 await act(async()=>{finish(Response.json(revised));await pending;});
 expect(h.result.current.value).toBeNull();expect(Lease.instances).toHaveLength(0);expect(h.result.current.working).toBe(false);
});

it('disposes shared zone overlay resources once and tolerates a legacy invalid plan',()=>{
 const world=new THREE.Scene();const cleanup=journeyOverlay(scene,'stop-arrival')({world} as any)!;
 const geometries=new Set<THREE.BufferGeometry>();world.traverse(o=>{const g=(o as THREE.Mesh).geometry;if(g)geometries.add(g);});
 const spies=Array.from(geometries).map(g=>vi.spyOn(g,'dispose'));cleanup();expect(world.children).toHaveLength(0);for(const spy of spies)expect(spy).toHaveBeenCalledTimes(1);
 expect(()=>journeyOverlay({...scene,settings:{'lens-experience':{version:'invalid'}}},null)({world} as any)).not.toThrow();
});

it('fits every zone corner in narrow and wide camera frames without changing the take',()=>{
 const before=structuredClone(scene);const zone=savedPreset(scene).zones[1];
 for(const aspect of [.5,.87,1.8]){
  const pose=journeyOverview(scene,'stop-immersive',aspect)!;
  const camera=new THREE.PerspectiveCamera(pose.fov!,aspect,.01,10000);
  camera.position.set(pose.position.x,pose.position.y,pose.position.z);camera.lookAt(pose.target.x,pose.target.y,pose.target.z);camera.updateMatrixWorld();
  for(const point of zone.outline){const projected=new THREE.Vector3(point.x,.04,point.z).project(camera);expect(Math.abs(projected.x)).toBeLessThan(1);expect(Math.abs(projected.y)).toBeLessThan(1);}
 }
 expect(scene).toEqual(before);
});
