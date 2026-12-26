/** First-party native feature STEP port. This is not C1 release/admission authority. */
import {z} from 'zod';
import {evaluatePlanarCad,planarCadSchema} from '../../../shared/native-cad/planar';
import {analyticCadSchema,evaluateAnalyticCad} from '../../../shared/native-cad/analytic';
import {canonicalNativeJson,nativeDigest} from '../../../shared/native/recipe';
import {stepString} from '../buildsheet/step';
import {rotate} from '../../../shared/lens/geometry';
import {strToU8,zipSync} from 'fflate';

type V=[number,number,number];
/** Direction precision matters for oblique edges as well as coordinates. */
function stepReal(n:number){if(!Number.isFinite(n))throw new Error('Non-finite native STEP real');const value=Number(n.toPrecision(15));const text=String(Object.is(value,-0)?0:value);return /[.eE]/.test(text)?text:`${text}.`;}
const id=z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),name=z.string().trim().min(1).max(120);
const vec=z.tuple([z.number().finite().min(-100000).max(100000),z.number().finite().min(-100000).max(100000),z.number().finite().min(-100000).max(100000)]);
export const nativeStepSchema=z.object({
  version:z.literal(1),units:z.literal('m'),frame:z.literal('right-handed-Y-up'),id,
  revision:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),name,
  definitions:z.array(z.object({id,name,recipe:z.union([planarCadSchema,analyticCadSchema])}).strict()).min(1).max(32),
  nodes:z.array(z.object({id,name,parentId:id.nullable(),definitionId:id.nullable(),position:vec,rotation:vec}).strict()).min(2).max(64),
}).strict();
export type NativeStepInput=z.infer<typeof nativeStepSchema>;
const cross=(a:V,b:V):V=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const sub=(a:V,b:V)=>a.map((x,i)=>x-b[i]) as V;
const dot=(a:V,b:V)=>a.reduce((s,x,i)=>s+x*b[i],0);
const unit=(a:V)=>{const n=Math.hypot(...a);if(!(n>0))throw new Error('Degenerate native STEP direction');return a.map(x=>x/n) as V;};
/** 2 turns the scene onto Z up, as IFC, DXF and MVR do. 1 swapped Y and Z, which wrote the mirror image of
 * every part: solids stayed valid, with the right volume. It is kept only to write an earlier file again. */
export type NativeStepWriter=1|2;
const turn=([x,y,z]:V,writer:NativeStepWriter):V=>writer===1?[x,z,y]:[x,z===0?0:-z,y];
/** The sole source-to-file position map; do not apply it to already converted values. */
export const nativeStepPoint=(p:V,writer:NativeStepWriter=2):V=>turn(p,writer).map(x=>x*1000) as V;
/** R'=P R P^-1; file X is source X, file Z is source Y. */
export function nativeStepAxes(rotation:V,writer:NativeStepWriter=2){
  const permute=(v:V)=>turn(v,writer);
  const r={x:rotation[0],y:rotation[1],z:rotation[2]};
  const axis=(v:V)=>{const a=rotate({x:v[0],y:v[1],z:v[2]},r);return permute([a.x,a.y,a.z]);};
  return {x:axis([1,0,0]),z:axis([0,1,0])};
}

export async function nativeStepBundle(raw:unknown,timestamp:string,writer:NativeStepWriter=2){
  const point3=(p:V)=>nativeStepPoint(p,writer),permute=(v:V)=>turn(v,writer);
  const input=nativeStepSchema.parse(raw);
  if(!z.iso.datetime({offset:true}).safeParse(timestamp).success)throw new Error('Native STEP requires a real zoned timestamp');
  const defs=new Map(input.definitions.map(d=>[d.id,d])),nodes=new Map(input.nodes.map(n=>[n.id,n]));
  if(defs.size!==input.definitions.length||nodes.size!==input.nodes.length)throw new Error('Native STEP identities must be unique');
  if(input.definitions.some(d=>nodes.has(d.id)))throw new Error('Definition and instance identities must be distinct');
  const roots=input.nodes.filter(n=>n.parentId===null);
  if(roots.length!==1||roots[0].definitionId!==null||roots[0].position.some(x=>x!==0)||roots[0].rotation.some(x=>x!==0))throw new Error('One unplaced assembly root is required');
  for(const n of input.nodes){
    if(n.definitionId!==null&&!defs.has(n.definitionId))throw new Error('Missing native part definition');
    if(n.parentId!==null&&(!nodes.has(n.parentId)||nodes.get(n.parentId)!.definitionId!==null))throw new Error('Missing assembly parent or part used as parent');
    const seen=new Set<string>();let at:typeof n|undefined=n;
    while(at){if(seen.has(at.id))throw new Error('Native assembly cycle');seen.add(at.id);at=at.parentId===null?undefined:nodes.get(at.parentId);}
    if(!seen.has(roots[0].id))throw new Error('Disconnected native assembly');
    if(n.definitionId===null&&!input.nodes.some(child=>child.parentId===n.id))throw new Error('Empty native assembly group');
  }
  if(input.definitions.some(d=>!input.nodes.some(n=>n.definitionId===d.id)))throw new Error('Unused native definition');
  const evaluated=input.definitions.map(d=>({definition:d,result:d.recipe.version===2?evaluatePlanarCad(d.recipe,{saved:true}):evaluateAnalyticCad(d.recipe)}));
  // Bound topology independently of input byte count and display tessellation.
  if(evaluated.reduce((sum,d)=>sum+d.result.vertices.length,0)>20000||evaluated.reduce((sum,d)=>sum+d.result.triangles.length,0)>32768)throw new Error('Native STEP topology budget exceeded');
  const lines:string[]=[];let serial=0;
  const add=(e:string)=>{const ref=`#${++serial}`;lines.push(`${ref}=${e};`);return ref;};
  const point=(v:V)=>add(`CARTESIAN_POINT('',(${v.map(stepReal).join(',')}))`);
  const dir=(v:V)=>add(`DIRECTION('',(${unit(v).map(stepReal).join(',')}))`);
  const axes=(p:V,z:V=[0,0,1],x:V=[1,0,0])=>add(`AXIS2_PLACEMENT_3D('',${point(p)},${dir(z)},${dir(x)})`);
  const app=add("APPLICATION_CONTEXT('core data for automotive mechanical design processes')");
  add(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,${app})`);
  const productContext=add(`PRODUCT_CONTEXT('',${app},'mechanical')`),defContext=add(`PRODUCT_DEFINITION_CONTEXT('part definition',${app},'design')`);
  const mm=add('(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.))'),rad=add('(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.))'),sr=add('(NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT())');
  const uncertainty=add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-06),${mm},'distance_accuracy_value','numerical writer precision')`);
  const context=add(`(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${uncertainty})) GLOBAL_UNIT_ASSIGNED_CONTEXT((${mm},${rad},${sr})) REPRESENTATION_CONTEXT('native','3D'))`);
  const origin=axes([0,0,0]);
  function product(identity:string,label:string){
    const p=add(`PRODUCT(${stepString(identity)},${stepString(label)},'Authored native recipe; unreviewed',(${productContext}))`);
    add(`PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(${p}))`);
    const f=add(`PRODUCT_DEFINITION_FORMATION('','',${p})`),d=add(`PRODUCT_DEFINITION('design','',${f},${defContext})`);
    return {d,shape:add(`PRODUCT_DEFINITION_SHAPE('','',${d})`)};
  }
  const parts=new Map<string,{d:string;representation:string}>();
  const properties:object[]=[];
  for(const {definition,result} of evaluated){
    const vertices:V[]=[],vertexRefs:string[]=[],vertexMap=new Map<string,number>(),edges=new Map<string,string>();
    const vertex=(p:V)=>{const key=p.map(stepReal).join(','),old=vertexMap.get(key);if(old!==undefined)return old;const i=vertices.length;vertices.push(p);vertexRefs.push(add(`VERTEX_POINT('',${point(p)})`));vertexMap.set(key,i);return i;};
    const lineEdge=(a:number,b:number)=>{
      const lo=Math.min(a,b),hi=Math.max(a,b),key=`${lo}:${hi}`;
      if(!edges.has(key)){const delta=sub(vertices[hi],vertices[lo]);const line=add(`LINE('',${point(vertices[lo])},${add(`VECTOR('',${dir(delta)},${stepReal(Math.hypot(...delta))})`)})`);edges.set(key,add(`EDGE_CURVE('',${vertexRefs[lo]},${vertexRefs[hi]},${line},.T.)`));}
      return {ref:edges.get(key)!,forward:a===lo};
    };
    type Edge={ref:string;forward:boolean};
    const reverse=(loop:Edge[])=>[...loop].reverse().map(e=>({...e,forward:!e.forward}));
    const loop=(e:Edge[])=>add(`EDGE_LOOP('',(${e.map(x=>add(`ORIENTED_EDGE('',*,*,${x.ref},${x.forward?'.T.':'.F.'})`)).join(',')}))`);
    const boundary=(e:Edge[],outer=true)=>add(`${outer?'FACE_OUTER_BOUND':'FACE_BOUND'}('',${loop(e)},.T.)`);
    const polygon=(indices:number[],normal:V)=>{
      let q=indices;
      if(dot(cross(sub(vertices[q[1]],vertices[q[0]]),sub(vertices[q[2]],vertices[q[0]])),normal)<0)q=[...q].reverse();
      const e=q.map((a,i)=>lineEdge(a,q[(i+1)%q.length]));
      return {e,p:vertices[q[0]],x:unit(sub(vertices[q[1]],vertices[q[0]]))};
    };
    const planeFace=(normal:V,outer:{e:Edge[];p:V;x:V},holes:Edge[][]=[],featureId=result.spec.id)=>{
      const plane=add(`PLANE('',${axes(outer.p,normal,outer.x)})`);
      return add(`ADVANCED_FACE(${stepString(definition.id+':'+featureId)},(${[boundary(outer.e),...holes.map(e=>boundary(e,false))].join(',')}),${plane},.T.)`);
    };
    const faces:string[]=[];
    if(result.spec.version===2&&'faces' in result){
      const indices=result.vertices.map(p=>vertex(point3(p)));
      for(const face of result.faces){
        const original=face.vertices.map(i=>result.vertices[i]);
        const normal=permute(unit(cross(sub(original[1],original[0]),sub(original[2],original[0]))));
        // planeFace takes the loop counter-clockwise about its outward normal; writer 1's map reflects, so it reverses there.
        faces.push(planeFace(normal,polygon(face.vertices.map(i=>indices[i]),normal),[],face.featureId));
      }
    }else if('analyticBoundary' in result){
      const s=result.spec,b=result.analyticBoundary.cylindricalFace;
      const n=unit(permute(b.axis)),u=unit(permute(s.workplane.u)),v=cross(n,u);
      const base=point3(b.center),radius=b.radius*1000,h=b.height*1000;
      const circlePoint=(angle:number,z:number)=>base.map((x,i)=>x+radius*(u[i]*Math.cos(angle)+v[i]*Math.sin(angle))+n[i]*z) as V;
      const center=(z:number)=>base.map((x,i)=>x+n[i]*z) as V;
      const low=[vertex(circlePoint(0,0)),vertex(circlePoint(Math.PI,0))],high=[vertex(circlePoint(0,h)),vertex(circlePoint(Math.PI,h))];
      const arcs=(z:number,ids:number[])=>{
        const circle=add(`CIRCLE('',${axes(center(z),n,u)},${stepReal(radius)})`);
        return [0,1].map(i=>({ref:add(`EDGE_CURVE('',${vertexRefs[ids[i]]},${vertexRefs[ids[1-i]]},${circle},.T.)`),forward:true}));
      };
      const bottom=arcs(0,low),top=arcs(h,high);
      const surface=add(`CYLINDRICAL_SURFACE('',${axes(base,n,u)},${stepReal(radius)})`);
      for(let i=0;i<2;i++){
        const next=1-i,e=[bottom[i],lineEdge(low[next],high[next]),{...top[i],forward:false},lineEdge(high[i],low[i])];
        faces.push(add(`ADVANCED_FACE(${stepString(definition.id+':'+b.featureId)},(${boundary(b.inward?reverse(e):e)}),${surface},${b.inward?'.F.':'.T.'})`));
      }
      if(s.kind==='cylinder'){
        faces.push(planeFace(n,{e:top,p:center(h),x:u}));
        faces.push(planeFace(n.map(x=>-x) as V,{e:reverse(bottom),p:base,x:u}));
      }else{
        const normal=cross(s.workplane.u,s.workplane.v),corners=[[-s.width/2,-s.height/2],[s.width/2,-s.height/2],[s.width/2,s.height/2],[-s.width/2,s.height/2]];
        const cornersAt=(z:number)=>corners.map(([a,b])=>vertex(point3(s.workplane.origin.map((x,i)=>x+s.workplane.u[i]*a+s.workplane.v[i]*b+normal[i]*z) as V)));
        const lo=cornersAt(0),hi=cornersAt(s.thickness);
        faces.push(planeFace(n,polygon(hi,n),[reverse(top)]));
        faces.push(planeFace(n.map(x=>-x) as V,polygon(lo,n.map(x=>-x) as V),[bottom]));
        for(let i=0;i<4;i++){
          const j=(i+1)%4,q=[lo[i],lo[j],hi[j],hi[i]],middle=vertices[lo[i]].map((x,k)=>(x+vertices[lo[j]][k])/2) as V;
          const origin=point3(s.workplane.origin),radial=sub(middle,origin);
          const outward=unit(radial.map((x,k)=>x-n[k]*dot(radial,n)) as V);
          faces.push(planeFace(outward,polygon(q,outward)));
        }
      }
    }else throw new Error('Unsupported native STEP feature');
    const solid=add(`MANIFOLD_SOLID_BREP(${stepString(definition.id)},${add(`CLOSED_SHELL('',(${faces.join(',')}))`)})`);
    const p=product(definition.id,definition.name),representation=add(`ADVANCED_BREP_SHAPE_REPRESENTATION(${stepString(definition.id)},(${origin},${solid}),${context})`);
    add(`SHAPE_DEFINITION_REPRESENTATION(${p.shape},${representation})`);parts.set(definition.id,{d:p.d,representation});
    let centroid:V;
    if('centroid' in result)centroid=result.centroid;
    else{
      const anchor=result.vertices[0];let signed=0;const moment=[0,0,0];
      for(const triangle of result.triangles){const [a,b,c]=triangle.map(i=>sub(result.vertices[i],anchor));const w=dot(a,cross(b,c));signed+=w;for(let i=0;i<3;i++)moment[i]+=w*(a[i]+b[i]+c[i]);}
      if(!(signed>0))throw new Error('Native STEP requires outward, positive-volume geometry');
      centroid=anchor.map((x,i)=>x+moment[i]/(4*signed)) as V;
    }
    properties.push({id:definition.id,featureIds:result.featureIds,recipeId:result.spec.id,recipeRevision:result.spec.revision,recipeSha256:await nativeDigest(new TextEncoder().encode(canonicalNativeJson(result.spec))),volumeM3:result.volumeM3,surfaceAreaM2:result.surfaceAreaM2,centroidM:centroid});
  }
  const placements=new Map(input.nodes.filter(n=>n.parentId!==null).map(n=>{const r=nativeStepAxes(n.rotation,writer);return [n.id,axes(point3(n.position),r.z,r.x)];}));
  const groups=new Map<string,{d:string;representation:string}>();
  for(const n of input.nodes.filter(n=>n.definitionId===null)){
    const p=product(n.id,n.name),children=input.nodes.filter(c=>c.parentId===n.id).map(c=>placements.get(c.id)!);
    const representation=add(`SHAPE_REPRESENTATION(${stepString(n.id)},(${[origin,...children].join(',')}),${context})`);
    add(`SHAPE_DEFINITION_REPRESENTATION(${p.shape},${representation})`);groups.set(n.id,{d:p.d,representation});
  }
  for(const n of input.nodes.filter(n=>n.parentId!==null)){
    const parent=groups.get(n.parentId!)!,child=n.definitionId===null?groups.get(n.id)!:parts.get(n.definitionId)!;
    const occurrence=add(`NEXT_ASSEMBLY_USAGE_OCCURRENCE(${stepString(n.id)},${stepString(n.name)},'',${parent.d},${child.d},$)`);
    const shape=add(`PRODUCT_DEFINITION_SHAPE('Placement','Parent-relative native occurrence',${occurrence})`);
    const transform=add(`ITEM_DEFINED_TRANSFORMATION('','',${origin},${placements.get(n.id)})`);
    const relationship=add(`(REPRESENTATION_RELATIONSHIP('','',${child.representation},${parent.representation}) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(${transform}) SHAPE_REPRESENTATION_RELATIONSHIP())`);
    add(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(${relationship},${shape})`);
  }
  const step=['ISO-10303-21;','HEADER;',"FILE_DESCRIPTION(('Scenographist native recipe port: authored, unreviewed, not a released take'),'2;1');",`FILE_NAME(${stepString(input.id+'.step')},${stepString(timestamp)},('Scenographist'),('Scenographist'),'Scenographist native STEP/v${writer}','Scenographist','');`,"FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));",'ENDSEC;','DATA;',...lines,'ENDSEC;','END-ISO-10303-21;',''].join('\n');
  const recipe=canonicalNativeJson(input)+'\n';
  const manifest={schema:'scenographist.native-step-port/v1',source:{id:input.id,revision:input.revision,authority:'caller-supplied-recipe-port',frozenTake:false},
    units:'mm',...(writer===1?{axes:'X=x,Y=z,Z=y'}:{writer,axes:'X=x,Y=-z,Z=y',handedness:'right'}),orientation:'P R P^-1',provenance:'authored',fidelity:'unreviewed',
    stepSha256:await nativeDigest(new TextEncoder().encode(step)),recipeSha256:await nativeDigest(new TextEncoder().encode(recipe)),
    definitions:properties,occurrences:input.nodes.map(n=>({...n,translationMm:point3(n.position),axes:nativeStepAxes(n.rotation,writer)})),
    notices:['No native release/admission, structural certification or receiving-application compatibility is implied.',
      ...(input.definitions.some(d=>/[^\x20-\x7e]/.test(d.name))||input.nodes.some(n=>/[^\x20-\x7e]/.test(n.name))?['STEP display labels use the established ASCII writer; full Unicode names remain in the editable recipe and manifest.']:[])]};
  return {step,recipe,manifest};
}

/** Portable editable handoff; no persistence, ownership or release claim. */
export async function nativeStepZipBundle(raw:unknown,timestamp:string,writer:NativeStepWriter=2){
  const bundle=await nativeStepBundle(raw,timestamp,writer);
  const bytes=zipSync({'assembly.step':strToU8(bundle.step),'recipe.json':strToU8(bundle.recipe),'manifest.json':strToU8(canonicalNativeJson(bundle.manifest)+'\n')},{level:6,mtime:new Date(1980,0,1)});
  return {...bundle,bytes,archiveSha256:await nativeDigest(bytes)};
}
