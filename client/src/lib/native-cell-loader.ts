import {parseNativeCells,type NativeCells,type CellAsset} from '../../../shared/native-cells/manifest';
export interface CellResource {dispose():void}
class CellLoadFailure extends Error {}
interface Entry<T> {asset:CellAsset;state:'queued'|'loading'|'ready'|'error';controller:AbortController;resource?:T;error?:string;reserved:boolean;generation:number}
export interface CellLoaderOptions<T extends CellResource> {
  /** Fixed authorization scope. Never reuse a loader after account change. */
  projectId:string;maximumConcurrent:number;maximumPayloadBytes:number;
  /** Must authorize every asset against the caller and this project. A digest
   * is integrity, never permission. No global cross-project cache is used. */
  readAuthorized:(projectId:string,asset:CellAsset,signal:AbortSignal)=>Promise<Uint8Array>;
  decode:(bytes:Uint8Array,asset:CellAsset)=>Promise<T>;
}

/** Mesh payload reservations include ready and still-running obsolete reads.
 * Neither payload counters nor this deterministic loader measure GPU memory,
 * process memory, HTTP overhead or bytes consumed by partial transport reads.
 */
export class NativeCellLoader<T extends CellResource> {
  private manifest:NativeCells;
  private entries=new Map<string,Entry<T>>();
  private desired=new Set<string>();
  private references=new Map<string,number>();private cleanupFailures=0;
  private active=0;private reserved=0;private generation=0;private closed=false;
  private waiters:(()=>void)[]=[];
  private deliveredBytes=0;private peakReserved=0;private peakRequests=0;
  constructor(raw:unknown,private options:CellLoaderOptions<T>) {
    if(!Number.isInteger(options.maximumConcurrent)||options.maximumConcurrent<1||options.maximumConcurrent>8||!Number.isSafeInteger(options.maximumPayloadBytes)||options.maximumPayloadBytes<1||options.maximumPayloadBytes>256*1024*1024)throw new Error('Invalid native-cell loader budgets');
    this.manifest=parseNativeCells(raw);this.assertScope(this.manifest);
  }
  private assertScope(m:NativeCells) {if(m.projectId!==this.options.projectId)throw new Error('Native-cell project scope mismatch');}
  private release(e:Entry<T>) {
    e.controller.abort();
    if(e.resource){this.disposeResource(e.resource);e.resource=undefined;}
    if(e.reserved&&e.state!=='loading'){this.reserved-=e.asset.byteLength;e.reserved=false;}
  }
  private disposeResource(resource:T) {try{resource.dispose();}catch{this.cleanupFailures++;}}
  /** Validate a complete view before abandoning the current usable resources. */
  select(cellIds:string[]) {
    if(this.closed)throw new Error('Native-cell loader is disposed');
    const cells=new Map(this.manifest.cells.map(c=>[c.id,c]));
    if(cellIds.some(id=>!cells.has(id)))throw new Error('Unknown native cell');
    const references=new Map<string,number>();
    for(const cell of Array.from(new Set(cellIds)))for(const digest of cells.get(cell)!.assetDigests)references.set(digest,(references.get(digest)??0)+1);
    const desired=new Set(references.keys());
    const assets=new Map(this.manifest.assets.map(a=>[a.sha256,a]));
    const total=Array.from(desired).reduce((n,d)=>n+assets.get(d)!.byteLength,0);
    if(total>this.options.maximumPayloadBytes)throw new Error('Selected cells exceed mesh payload budget; choose reduced detail');
    this.desired=desired;this.references=references;
    for(const [id,e] of Array.from(this.entries))if(!desired.has(id)){this.release(e);this.entries.delete(id);}
    for(const id of Array.from(desired))if(!this.entries.has(id))this.entries.set(id,{asset:assets.get(id)!,state:'queued',controller:new AbortController(),reserved:false,generation:this.generation});
    this.pump();this.notify();
  }
  replaceManifest(raw:unknown) {
    if(this.closed)throw new Error('Native-cell loader is disposed');
    const next=parseNativeCells(raw);this.assertScope(next);
    if(next.worldId===this.manifest.worldId&&next.worldRevision<=this.manifest.worldRevision)throw new Error('Stale native world revision');
    this.generation++;
    for(const e of Array.from(this.entries.values()))this.release(e);
    this.entries.clear();this.desired.clear();this.references.clear();this.manifest=next;this.notify();
  }
  retry() {
    if(this.closed)throw new Error('Native-cell loader is disposed');
    for(const e of Array.from(this.entries.values()))if(e.state==='error'){e.state='queued';e.error=undefined;e.controller=new AbortController();}
    this.pump();
  }
  snapshot() {
    return {worldId:this.manifest.worldId,worldRevision:this.manifest.worldRevision,
      objects:this.manifest.objects.map(o=>structuredClone(o)),
      assets:Array.from(this.entries,([sha256,e])=>({sha256,state:e.state,references:this.references.get(sha256)??0,error:e.error??null})),
      deliveredPayloadBytes:this.deliveredBytes,reservedPayloadBytes:this.reserved,peakReservedPayloadBytes:this.peakReserved,
      activeRequests:this.active,peakActiveRequests:this.peakRequests,cleanupFailures:this.cleanupFailures,disposed:this.closed};
  }
  resource(digest:string):T|undefined {return this.entries.get(digest)?.resource;}
  settled():Promise<ReturnType<NativeCellLoader<T>['snapshot']>> {
    if(this.done())return Promise.resolve(this.snapshot());
    return new Promise(resolve=>this.waiters.push(()=>resolve(this.snapshot())));
  }
  private done(){return this.closed||Array.from(this.entries.values()).every(e=>e.state==='ready'||e.state==='error');}
  private notify(){if(this.done())this.waiters.splice(0).forEach(resolve=>resolve());}
  private current(e:Entry<T>) {return !this.closed&&!e.controller.signal.aborted&&e.generation===this.generation&&this.entries.get(e.asset.sha256)===e&&this.desired.has(e.asset.sha256);}
  private pump() {
    if(this.closed)return;
    while(this.active<this.options.maximumConcurrent) {
      const e=Array.from(this.entries.values()).find(e=>e.state==='queued'&&this.reserved+e.asset.byteLength<=this.options.maximumPayloadBytes);
      if(!e)break;
      e.state='loading';e.reserved=true;this.reserved+=e.asset.byteLength;this.active++;
      this.peakRequests=Math.max(this.peakRequests,this.active);this.peakReserved=Math.max(this.peakReserved,this.reserved);
      void this.load(e);
    }
  }
  private async load(e:Entry<T>) {
    try {
      const bytes=await this.options.readAuthorized(this.options.projectId,e.asset,e.controller.signal);
      this.deliveredBytes+=bytes.byteLength;
      if(!this.current(e))return;
      if(bytes.byteLength!==e.asset.byteLength)throw new CellLoadFailure('Asset byte length mismatch; retry or restore the verified asset');
      const digest=await crypto.subtle.digest('SHA-256',Uint8Array.from(bytes));
      const hex=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
      if(hex!==e.asset.sha256)throw new CellLoadFailure('Asset digest mismatch; retry or restore the verified asset');
      if(!this.current(e))return;
      const resource=await this.options.decode(bytes,e.asset);
      if(!this.current(e)){this.disposeResource(resource);return;}
      e.resource=resource;e.state='ready';
    } catch(error) {
      if(this.current(e)){e.state='error';e.error=error instanceof CellLoadFailure?error.message:'Asset unavailable or could not be decoded; retry';}
    } finally {
      this.active--;
      if(e.reserved&&e.state!=='ready'){this.reserved-=e.asset.byteLength;e.reserved=false;}
      this.pump();this.notify();
    }
  }
  dispose() {
    if(this.closed)return;
    this.closed=true;this.generation++;
    for(const e of Array.from(this.entries.values()))this.release(e);
    this.entries.clear();this.desired.clear();this.references.clear();this.notify();
  }
}
