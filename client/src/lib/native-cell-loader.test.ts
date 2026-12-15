import {describe,expect,it,vi} from 'vitest';
import {NativeCellLoader} from './native-cell-loader';
import {cellsAtPoint,parseNativeCells,type NativeCells,type CellAsset} from '../../../shared/native-cells/manifest';
import {transitionFixture} from '../../../tests/fixtures/native-cells/transition';
import {validateBytes} from 'gltf-validator';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {Box3,Mesh} from 'three';
const KiB=1024;
async function fixture() {
  const {manifest,assets,bytes,data}=await transitionFixture();
  const reads=vi.fn(async(projectId:string,asset:CellAsset,_signal:AbortSignal)=>{expect(projectId).toBe('project-a');return data.get(asset.sha256)!.slice();});
  const resources:{digest:string;dispose:ReturnType<typeof vi.fn>}[]=[];
  const decode=vi.fn(async(_bytes:Uint8Array,a:CellAsset)=>{const r={digest:a.sha256,dispose:vi.fn()};resources.push(r);return r;});
  const options={projectId:'project-a',maximumConcurrent:2,maximumPayloadBytes:40*KiB,readAuthorized:reads,decode};
  return {manifest,assets,bytes,data,reads,resources,decode,options};
}
const deferred=<T>()=>{let resolve!:(value:T)=>void;const promise=new Promise<T>(r=>resolve=r);return {promise,resolve};};
describe('native-cell loader',()=>{
  it('uses valid 10/20/30KiB GLBs with independently decoded summary bounds',async()=>{
    const f=await fixture();
    for(let i=0;i<f.bytes.length;i++) {
      expect((await validateBytes(f.bytes[i],{})).issues.numErrors).toBe(0);
      const gltf=await new GLTFLoader().parseAsync(f.bytes[i].slice().buffer,'');
      const box=new Box3().setFromObject(gltf.scene);
      expect(box.min.toArray()).toEqual(f.manifest.objects[i].bounds.min);
      expect(box.max.toArray()).toEqual(f.manifest.objects[i].bounds.max);
      gltf.scene.traverse(o=>{if(o instanceof Mesh){o.geometry.dispose();for(const material of Array.isArray(o.material)?o.material:[o.material])material.dispose();}});
    }
  });
  it('delivers exactly 60KiB over A→B, reads common mesh once, and disposes only evicted resources',async()=>{
    const f=await fixture(),loader=new NativeCellLoader(f.manifest,f.options);
    loader.select(['a']);await loader.settled();
    const common=loader.resource(f.assets[0].sha256);
    loader.select(['b']);const state=await loader.settled();
    expect(state.deliveredPayloadBytes).toBe(60*KiB);expect(state.peakActiveRequests).toBeLessThanOrEqual(2);
    expect(state.peakReservedPayloadBytes).toBeLessThanOrEqual(40*KiB);
    expect(loader.resource(f.assets[0].sha256)).toBe(common);
    expect(f.reads.mock.calls.filter(([,a])=>a.sha256===f.assets[0].sha256)).toHaveLength(1);
    expect(f.resources.find(r=>r.digest===f.assets[1].sha256)!.dispose).toHaveBeenCalledTimes(1);
    expect(common!.dispose).not.toHaveBeenCalled();
    loader.dispose();loader.dispose();f.resources.forEach(r=>expect(r.dispose).toHaveBeenCalledTimes(1));
  });
  it('retains one cross-cell identity and per-digest reference count while detail is unloaded',async()=>{
    const f=await fixture();const loader=new NativeCellLoader(f.manifest,{...f.options,maximumPayloadBytes:60*KiB});
    expect(loader.snapshot().objects).toHaveLength(3);expect(loader.snapshot().assets).toEqual([]);
    loader.select(['a','b','a']);const state=await loader.settled();
    expect(state.objects.filter(o=>o.id==='shared-object')).toHaveLength(1);
    expect(state.assets.find(a=>a.sha256===f.assets[0].sha256)!.references).toBe(2);
    loader.select(['b']);expect(loader.snapshot().assets.find(a=>a.sha256===f.assets[0].sha256)!.references).toBe(1);
    loader.dispose();
  });
  it('uses half-open point ownership and explicit spanning-object membership',async()=>{
    const f=await fixture();expect(cellsAtPoint(f.manifest,[10,5,5])).toEqual(['b']);
    expect(cellsAtPoint(f.manifest,[0,0,0])).toEqual(['a']);expect(cellsAtPoint(f.manifest,[20,5,5])).toEqual([]);
    expect(()=>parseNativeCells({...f.manifest,cells:[{...f.manifest.cells[0],objectIds:['object-a']},f.manifest.cells[1]]})).toThrow(/membership/);
  });
  it('rejects over-budget selection before losing the current usable view',async()=>{
    const f=await fixture(),loader=new NativeCellLoader(f.manifest,f.options);loader.select(['a']);await loader.settled();
    const previous=loader.snapshot();expect(()=>loader.select(['a','b'])).toThrow(/budget/);
    expect(loader.snapshot()).toEqual(previous);expect(()=>loader.select(['missing'])).toThrow(/Unknown/);loader.dispose();
  });
  it('checks length/digest before decode, retains summaries, and recovers through explicit retry',async()=>{
    const f=await fixture();f.data.set(f.assets[1].sha256,new Uint8Array(20*KiB).fill(99));
    const loader=new NativeCellLoader(f.manifest,f.options);loader.select(['a']);let state=await loader.settled();
    expect(state.assets.find(a=>a.sha256===f.assets[1].sha256)).toMatchObject({state:'error',error:expect.stringContaining('digest mismatch')});
    expect(state.objects).toHaveLength(3);expect(f.decode).toHaveBeenCalledTimes(1);
    f.data.set(f.assets[1].sha256,f.bytes[1]);loader.retry();state=await loader.settled();
    expect(state.assets.every(a=>a.state==='ready')).toBe(true);loader.dispose();
    const short=await fixture();short.data.set(short.assets[1].sha256,new Uint8Array(4));
    const other=new NativeCellLoader(short.manifest,short.options);other.select(['a']);
    expect((await other.settled()).assets.find(a=>a.sha256===short.assets[1].sha256)!.error).toContain('length mismatch');other.dispose();
  });
  it('aborts obsolete fetches and does not attach late bytes from a superseded revision',async()=>{
    const f=await fixture(),pending=deferred<Uint8Array>();let signal:AbortSignal|undefined;
    const read=vi.fn(async(_p:string,a:CellAsset,s:AbortSignal)=>{if(a.sha256===f.assets[1].sha256){signal=s;return pending.promise;}return f.data.get(a.sha256)!.slice();});
    const loader=new NativeCellLoader(f.manifest,{...f.options,readAuthorized:read});loader.select(['a']);
    await vi.waitFor(()=>expect(signal).toBeDefined());
    loader.replaceManifest({...f.manifest,worldRevision:2});loader.select(['b']);
    expect(signal!.aborted).toBe(true);pending.resolve(f.bytes[1]);const state=await loader.settled();
    expect(state.worldRevision).toBe(2);expect(loader.resource(f.assets[1].sha256)).toBeUndefined();
    expect(f.decode.mock.calls.some(([,a])=>a.sha256===f.assets[1].sha256)).toBe(false);
    expect(state.peakActiveRequests).toBeLessThanOrEqual(2);expect(state.peakReservedPayloadBytes).toBeLessThanOrEqual(40*KiB);loader.dispose();
  });
  it('disposes a decoded resource that finishes after scene switching',async()=>{
    const f=await fixture(),pending=deferred<{dispose:ReturnType<typeof vi.fn>}>(),stale={dispose:vi.fn()};
    const decode=vi.fn(async(b:Uint8Array,a:CellAsset)=>a.sha256===f.assets[1].sha256?pending.promise:f.options.decode(b,a));
    const loader=new NativeCellLoader(f.manifest,{...f.options,decode});loader.select(['a']);
    await vi.waitFor(()=>expect(decode).toHaveBeenCalledTimes(2));
    loader.replaceManifest({...f.manifest,worldId:'another-world',worldRevision:0});loader.select(['b']);pending.resolve(stale);
    await loader.settled();expect(stale.dispose).toHaveBeenCalledTimes(1);expect(loader.resource(f.assets[1].sha256)).toBeUndefined();loader.dispose();
  });
  it('re-fetches evicted detail on re-entry, never re-fetching retained shared geometry',async()=>{
    const f=await fixture(),loader=new NativeCellLoader(f.manifest,f.options);
    for(const cell of ['a','b','a']){loader.select([cell]);await loader.settled();}
    expect(f.reads.mock.calls.filter(([,a])=>a.sha256===f.assets[1].sha256)).toHaveLength(2);
    expect(f.reads.mock.calls.filter(([,a])=>a.sha256===f.assets[0].sha256)).toHaveLength(1);loader.dispose();
  });
  it('keeps principal/project caches separate and refuses stale manifests and unsafe locators',async()=>{
    const f=await fixture(),loader=new NativeCellLoader(f.manifest,f.options);
    expect(()=>loader.replaceManifest({...f.manifest,projectId:'foreign'})).toThrow(/scope/);
    expect(()=>loader.replaceManifest(f.manifest)).toThrow(/Stale/);
    for(const key of ['../foreign','https://external.test/x','users/%2e%2e/file','users/a?token=secret'])expect(()=>parseNativeCells({...f.manifest,assets:[{...f.assets[0],key},...f.assets.slice(1)]})).toThrow();
    expect(f.reads).not.toHaveBeenCalled();loader.dispose();
  });
  it('does not display transport secrets and remains usable after a decoder or disposal failure',async()=>{
    const f=await fixture();let refuse=true;
    const loader=new NativeCellLoader(f.manifest,{...f.options,readAuthorized:async(p,a,s)=>{if(refuse)throw new Error('https://private.test/file?token=secret');return f.reads(p,a,s);},
      decode:async()=>({dispose:()=>{throw new Error('private cleanup');}})});
    loader.select(['a']);let state=await loader.settled();
    expect(JSON.stringify(state)).not.toMatch(/secret|private\.test/);refuse=false;loader.retry();await loader.settled();
    loader.dispose();state=loader.snapshot();expect(state.cleanupFailures).toBe(2);expect(state.reservedPayloadBytes).toBe(0);
  });
  it('bounds actual port requests and cancels active work without starting queued reads on disposal',async()=>{
    const f=await fixture();let active=0,maximum=0;
    const reads=vi.fn((_p:string,_a:CellAsset,signal:AbortSignal)=>new Promise<Uint8Array>((_resolve,reject)=>{
      active++;maximum=Math.max(maximum,active);
      signal.addEventListener('abort',()=>{active--;reject(new DOMException('Cancelled','AbortError'));},{once:true});
    }));
    const loader=new NativeCellLoader(f.manifest,{...f.options,maximumPayloadBytes:60*KiB,readAuthorized:reads});
    loader.select(['a','b']);expect(active).toBe(2);expect(maximum).toBe(2);expect(reads).toHaveBeenCalledTimes(2);
    loader.dispose();await vi.waitFor(()=>expect(loader.snapshot().activeRequests).toBe(0));
    expect(active).toBe(0);expect(reads).toHaveBeenCalledTimes(2);expect(loader.snapshot().reservedPayloadBytes).toBe(0);
    expect(f.decode).not.toHaveBeenCalled();expect(()=>loader.select(['a'])).toThrow(/disposed/);
  });
});
