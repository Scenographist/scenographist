/** Restricted parametric CAD data, never executable model-generated code (#41). */
import {z} from 'zod';
const metre=z.number().finite().min(-100).max(100);
const dimension=z.number().finite().min(.001).max(100);
const vector=z.object({x:metre,y:metre,z:metre}).strict();
const size=z.object({width:dimension,depth:dimension,height:dimension}).strict();
const box=z.object({center:vector,size,id:z.string().regex(/^[a-zA-Z0-9_-]{1,60}$/).optional()}).strict();
export const cadPartSchema=z.object({
  version:z.literal(1),units:z.literal('m'),
  name:z.string().trim().min(1).max(120),
  source:z.object({kind:z.enum(['explicit-dimensions','generated-proposal']),phrase:z.string().max(4000),assumed:z.boolean()}).strict(),
  components:z.array(z.object({
    id:z.string().regex(/^[a-zA-Z0-9_-]{1,60}$/),name:z.string().trim().min(1).max(120),
    position:vector,size,material:z.string().trim().min(1).max(120).nullable(),
    subtract:z.array(box).max(8).default([]),
    repeat:z.object({count:z.number().int().min(1).max(16),offset:vector}).strict().optional(),
  }).strict()).min(1).max(64),
  maximumSize:size,
  minimumFeature:dimension.default(.001),
}).strict();
export type CadPartSpec=z.infer<typeof cadPartSchema>;
export interface CadSolid {id:string;componentId:string;name:string;center:{x:number;y:number;z:number};size:{width:number;depth:number;height:number};material:string|null}
type Bounds={min:number[];max:number[]};
const axes=['x','y','z'] as const;
const dims=['width','height','depth'] as const;
const EPS=1e-10;
export const MAX_CAD_SOLIDS=256;
export const CAD_REVIEW_NOTICE='Parametric geometry only. Check dimensions, materials, joints and loads before fabrication; no structural or regulatory certification.';
const bounds=(center:{x:number;y:number;z:number},size:{width:number;height:number;depth:number}):Bounds=>({min:axes.map((a,i)=>center[a]-size[dims[i]]/2),max:axes.map((a,i)=>center[a]+size[dims[i]]/2)});
function intersection(a:Bounds,b:Bounds):Bounds|null{
 const min=a.min.map((n,i)=>Math.max(n,b.min[i])),max=a.max.map((n,i)=>Math.min(n,b.max[i]));
 return min.every((n,i)=>max[i]-n>EPS)?{min,max}:null;
}
/** Exact rectangular subtraction decomposed into disjoint axis-aligned solids. */
function subtract(body:Bounds,cut:Bounds):Bounds[]{
 const overlap=intersection(body,cut);if(!overlap)return [body];
 const pieces:Bounds[]=[];const middle={min:[...body.min],max:[...body.max]};
 for(let axis=0;axis<3;axis++){
  if(overlap.min[axis]-middle.min[axis]>EPS){const slab={min:[...middle.min],max:[...middle.max]};slab.max[axis]=overlap.min[axis];pieces.push(slab);}
  if(middle.max[axis]-overlap.max[axis]>EPS){const slab={min:[...middle.min],max:[...middle.max]};slab.min[axis]=overlap.max[axis];pieces.push(slab);}
  middle.min[axis]=overlap.min[axis];middle.max[axis]=overlap.max[axis];
 }
 return pieces;
}
export function constructCadPart(raw:unknown){
 const spec=cadPartSchema.parse(raw),ids=new Set<string>(),solids:CadSolid[]=[];
 for(const component of spec.components){
  if(ids.has(component.id))throw new Error('Component IDs must be unique');ids.add(component.id);
  const body=bounds({x:0,y:0,z:0},component.size);
  let pieces=[body];
  for(const cut of component.subtract){
   const hole=bounds(cut.center,cut.size);
   if(!pieces.some(piece=>intersection(piece,hole)))throw new Error(`Cut does not intersect remaining geometry: ${component.id}`);
   // Measure the opening in the component, not an oversized cutting tool.
   // Use the original body: prior cuts split pieces along artificial seams.
   const opening=intersection(body,hole)!;
   if(opening.min.some((n,i)=>opening.max[i]-n+EPS<spec.minimumFeature))throw new Error(`Cut feature below minimum size: ${component.id}`);
   pieces=pieces.flatMap(piece=>subtract(piece,hole));
   if(pieces.length>MAX_CAD_SOLIDS)throw new Error('CAD solid budget exceeded');
  }
  if(!pieces.length)throw new Error(`Cut removed the entire component: ${component.id}`);
  const copies=component.repeat?.count??1;
  if(solids.length+pieces.length*copies>MAX_CAD_SOLIDS)throw new Error('CAD solid budget exceeded');
  for(let copy=0;copy<copies;copy++)for(const [index,piece] of Array.from(pieces.entries())){
   const lengths=piece.max.map((n,i)=>n-piece.min[i]);
   if(lengths.some(n=>n+EPS<spec.minimumFeature))throw new Error(`Feature below minimum size: ${component.id}`);
   const center=Object.fromEntries(axes.map((a,i)=>[a,(piece.min[i]+piece.max[i])/2+component.position[a]+copy*(component.repeat?.offset[a]??0)])) as CadSolid['center'];
   solids.push({id:`${component.id}:${copy}:${index}`,componentId:component.id,name:`${component.name}${copies>1?` ${copy+1}`:''}`,center,size:{width:lengths[0],height:lengths[1],depth:lengths[2]},material:component.material});
  }
 }
 const boxes=solids.map(s=>bounds(s.center,s.size));
 for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++)if(intersection(boxes[i],boxes[j]))throw new Error(`Overlapping components require an unsupported union: ${solids[i].id}, ${solids[j].id}`);
 const min=axes.map((_,i)=>Math.min(...boxes.map(b=>b.min[i]))),max=axes.map((_,i)=>Math.max(...boxes.map(b=>b.max[i])));
 const overall={width:max[0]-min[0],height:max[1]-min[1],depth:max[2]-min[2]};
 if(dims.some(d=>overall[d]>spec.maximumSize[d]+EPS))throw new Error('Part exceeds the explicit maximum dimensions');
 if([...min,...max].some(n=>!Number.isFinite(n)||Math.abs(n)>100))throw new Error('Part coordinates exceed the supported 100m frame');
 return {spec,solids,bounds:{min,max},overall,volumeM3:solids.reduce((n,s)=>n+s.size.width*s.size.height*s.size.depth,0),fidelity:'unreviewed' as const,notice:CAD_REVIEW_NOTICE};
}
/** Small explicit-dimension grammar; no inferred units, missing sizes or code. */
export function proposeCadPart(phrase:string):CadPartSpec{
 const number='([0-9]+(?:\\.[0-9]+)?|\\.[0-9]+)\\s*(mm|cm|m)';
 const match=new RegExp(`^(box|panel|platform)\\s+width\\s+${number}\\s+depth\\s+${number}\\s+height\\s+${number}\\s*$`,'i').exec(phrase.trim());
 if(!match)throw new Error('Unsupported description. Use explicit width, depth and height with units, or provide the restricted parametric specification.');
 const value=(i:number)=>Number(match[i])*({m:1,cm:.01,mm:.001}[match[i+1].toLowerCase()]!);
 const dimensions={width:value(2),depth:value(4),height:value(6)};
 return cadPartSchema.parse({version:1,units:'m',name:`Custom ${match[1].toLowerCase()}`,source:{kind:'explicit-dimensions',phrase,assumed:false},components:[{id:'body',name:'Body',position:{x:0,y:dimensions.height/2,z:dimensions.depth/2},size:dimensions,material:null,subtract:[]}],maximumSize:dimensions,minimumFeature:.001});
}
