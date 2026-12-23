/** Native mesh-cell producer contract, separate from historical splat budgets
 * and from the pending #374 full-fidelity publication/admission contract. */
import {z} from 'zod';
const id=z.string().min(1).max(128);
const digest=z.string().regex(/^[a-f0-9]{64}$/);
const point=z.tuple([z.number().finite(),z.number().finite(),z.number().finite()]);
const bounds=z.object({min:point,max:point}).strict().refine(b=>b.min.every((v,i)=>Math.abs(v)<=1e6&&Math.abs(b.max[i])<=1e6&&v<b.max[i]),'Empty or out-of-range cell bounds');
const asset=z.object({sha256:digest,byteLength:z.number().int().min(1).max(64*1024*1024),
  key:z.string().min(1).max(512).refine(s=>!s.startsWith('/')&&!/[\\%?#:\x00-\x1f]/.test(s)&&!s.split('/').some(p=>p==='.'||p==='..'||!p),'Expected a private asset key, not a URL'),
}).strict();
export const nativeCellsSchema=z.object({
  version:z.literal(1),projectId:id,worldId:id,worldRevision:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  frame:z.literal('metres/Y-up/right-handed'),
  assets:z.array(asset).max(512),
  objects:z.array(z.object({id,name:z.string().min(1).max(160),bounds}).strict()).max(5000),
  cells:z.array(z.object({id,bounds,objectIds:z.array(id).max(5000),assetDigests:z.array(digest).max(512)}).strict()).max(256),
}).strict();
export type NativeCells=z.infer<typeof nativeCellsSchema>;
export type CellAsset=NativeCells['assets'][number];
const unique=(values:string[])=>new Set(values).size===values.length;
export const boundsOverlap=(a:NativeCells['cells'][number]['bounds'],b:NativeCells['cells'][number]['bounds'])=>a.min.every((v,i)=>Math.max(v,b.min[i])<Math.min(a.max[i],b.max[i]));
export function parseNativeCells(raw:unknown):NativeCells {
  const m=nativeCellsSchema.parse(raw);
  if(!unique(m.assets.map(a=>a.sha256))||!unique(m.assets.map(a=>a.key))||!unique(m.objects.map(o=>o.id))||!unique(m.cells.map(c=>c.id)))throw new Error('Duplicate native-cell identity');
  const assets=new Set(m.assets.map(a=>a.sha256)),objects=new Map(m.objects.map(o=>[o.id,o]));
  for(let i=0;i<m.cells.length;i++) {
    const c=m.cells[i];
    if(!unique(c.objectIds)||!unique(c.assetDigests))throw new Error(`Duplicate cell member: ${c.id}`);
    if(c.assetDigests.some(d=>!assets.has(d)))throw new Error(`Missing cell asset: ${c.id}`);
    if(c.objectIds.some(id=>!objects.has(id)))throw new Error(`Missing cell object: ${c.id}`);
    const declared=new Set(c.objectIds);
    for(const o of m.objects)if(boundsOverlap(c.bounds,o.bounds)!==declared.has(o.id))throw new Error(`Incorrect cross-cell summary membership: ${o.id}`);
    for(let j=0;j<i;j++)if(boundsOverlap(c.bounds,m.cells[j].bounds))throw new Error('Native cells must not overlap in their interiors');
  }
  return m;
}
/** Half-open point ownership. An object may span cells; its identity does not. */
export function cellsAtPoint(manifest:NativeCells,point:[number,number,number]) {
  if(point.length!==3||point.some(v=>!Number.isFinite(v)))throw new Error('Invalid cell query point');
  return manifest.cells.filter(c=>point.every((v,i)=>v>=c.bounds.min[i]&&v<c.bounds.max[i])).map(c=>c.id);
}
