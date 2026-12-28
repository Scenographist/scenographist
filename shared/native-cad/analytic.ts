/** Exact analytic cylinder/plate-bore parameters plus bounded display meshes.
 * Analytic surfaces, feature IDs and display triangles are separate values.
 */
import {z} from 'zod';
import {planarCadSchema} from './planar';
const id=z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const length=z.number().finite().min(.001).max(100);
const common={version:z.literal(3),units:z.literal('m'),id,revision:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  workplane:planarCadSchema.shape.workplane,tolerance:z.number().finite().min(1e-9).max(.001),
  chordError:z.number().finite().min(1e-6).max(.05),maximumSegments:z.number().int().min(3).max(4096)};
export const analyticCadSchema=z.discriminatedUnion('kind',[
  z.object({...common,kind:z.literal('cylinder'),radius:length,height:length}).strict(),
  z.object({...common,kind:z.literal('plate-bore'),width:length,height:length,thickness:length,
    bore:z.object({id,center:z.tuple([z.number().finite().min(-100).max(100),z.number().finite().min(-100).max(100)]),radius:length}).strict()}).strict(),
]);
export type PlateBoreRecipe = Extract<z.infer<typeof analyticCadSchema>, { kind: 'plate-bore' }>;

/** Smallest planar distance between the circle and a plate edge, in metres. */
export function plateBoreClearance(spec: PlateBoreRecipe) {
  return Math.min(spec.width / 2 - Math.abs(spec.bore.center[0]), spec.height / 2 - Math.abs(spec.bore.center[1])) - spec.bore.radius;
}
type P2=[number,number];type P3=[number,number,number];
const TAU=Math.PI*2;
export function chordError(radius:number,segments:number) {
  if(!Number.isFinite(radius)||radius<=0||!Number.isSafeInteger(segments)||segments<3)throw new Error('Invalid circle tessellation');
  return radius*(1-Math.cos(Math.PI/segments));
}
/** Minimal equal-angle segment count. No repeated per-segment rounding. */
export function circleSegments(radius:number,error:number,budget:number) {
  if(!Number.isFinite(radius)||radius<=0||!Number.isFinite(error)||error<=0||!Number.isSafeInteger(budget)||budget<3||budget>4096)throw new Error('Invalid circle/error/segment budget');
  const count=Math.max(3,Math.ceil(Math.PI/Math.acos(Math.max(-1,1-error/radius))));
  if(!Number.isFinite(count)||count>budget)throw new Error('Circle segment budget cannot meet the requested chord error');
  // Guard floating point right at a boundary; never silently exceed the budget.
  const n=chordError(radius,count)<=error?count:count+1;
  if(n>budget)throw new Error('Circle segment budget cannot meet the requested chord error');
  return n;
}
export function evaluateAnalyticCad(raw:unknown) {
  const spec=analyticCadSchema.parse(raw),u=spec.workplane.u,v=spec.workplane.v;
  const dot=(a:number[],b:number[])=>a.reduce((n,x,i)=>n+x*b[i],0);
  if(Math.abs(dot(u,u)-1)>1e-10||Math.abs(dot(v,v)-1)>1e-10||Math.abs(dot(u,v))>1e-10)throw new Error('Workplane must be an orthonormal metric basis');
  const normal:P3=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
  const point=(p:P3)=>spec.workplane.origin.map((x,i)=>x+u[i]*p[0]+v[i]*p[1]+normal[i]*p[2]) as P3;
  const radius=spec.kind==='cylinder'?spec.radius:spec.bore.radius;
  const thickness=spec.kind==='cylinder'?spec.height:spec.thickness;
  const center:P2=spec.kind==='cylinder'?[0,0]:spec.bore.center;
  if(spec.kind==='plate-bore') {
    if(spec.id===spec.bore.id)throw new Error('CAD feature identities must be unique');
    if(plateBoreClearance(spec)<=spec.tolerance)throw new Error(`${spec.bore.id}: bore must clear every outer edge; tangency is unsupported`);
  }
  let segments:number;
  try {segments=circleSegments(radius,spec.chordError,spec.maximumSegments);}
  catch(error) {throw new Error(`${spec.kind==='cylinder'?spec.id:spec.bore.id}: ${(error as Error).message}`);}
  const circle=Array.from({length:segments},(_,i)=>[center[0]+radius*Math.cos(TAU*i/segments),center[1]+radius*Math.sin(TAU*i/segments)] as P2);
  const vertices:P3[]=[],localVertices:P3[]=[],triangles:number[][]=[],featureByTriangle:string[]=[],map=new Map<string,number>();
  const vertex=(p:P2,z:number)=>{
    const local:P3=[p[0],p[1],z],key=JSON.stringify(local),old=map.get(key);if(old!==undefined)return old;
    const i=vertices.length;map.set(key,i);localVertices.push(local);vertices.push(point(local));return i;
  };
  const triangle=(a:number,b:number,c:number,featureId:string)=>{triangles.push([a,b,c]);featureByTriangle.push(featureId);};
  const side=(a:P2,b:P2,inward:boolean,featureId:string)=>{
    const q=[vertex(a,0),vertex(b,0),vertex(b,thickness),vertex(a,thickness)];
    if(inward){triangle(q[0],q[2],q[1],featureId);triangle(q[0],q[3],q[2],featureId);}
    else{triangle(q[0],q[1],q[2],featureId);triangle(q[0],q[2],q[3],featureId);}
  };
  let volumeM3:number,surfaceAreaM2:number,centroidLocal:P3;
  if(spec.kind==='cylinder') {
    for(let i=0;i<segments;i++) {
      const a=circle[i],b=circle[(i+1)%segments];
      triangle(vertex([0,0],thickness),vertex(a,thickness),vertex(b,thickness),spec.id);
      triangle(vertex([0,0],0),vertex(b,0),vertex(a,0),spec.id);side(a,b,false,spec.id);
    }
    volumeM3=Math.PI*radius*radius*thickness;
    surfaceAreaM2=2*Math.PI*radius*(radius+thickness);centroidLocal=[0,0,thickness/2];
  } else {
    const w=spec.width/2,h=spec.height/2;
    const corners:P2[]=[[-w,-h],[w,-h],[w,h],[-w,h]];
    const cornerAngles=corners.map(p=>({p,angle:(Math.atan2(p[1]-center[1],p[0]-center[0])+TAU)%TAU})).sort((a,b)=>a.angle-b.angle);
    const outer=(angle:number):P2=>{
      const corner=cornerAngles.find(c=>Math.min(Math.abs(c.angle-angle),TAU-Math.abs(c.angle-angle))<1e-12);
      if(corner)return corner.p;
      const dx=Math.cos(angle),dy=Math.sin(angle);
      const t=Math.min(Math.abs(dx)<1e-15?Infinity:((dx>0?w:-w)-center[0])/dx,Math.abs(dy)<1e-15?Infinity:((dy>0?h:-h)-center[1])/dy);
      return [center[0]+t*dx,center[1]+t*dy];
    };
    const outerPoints=circle.map((_,i)=>outer(TAU*i/segments));
    for(let i=0;i<segments;i++) {
      const next=(i+1)%segments,start=TAU*i/segments,end=TAU*(i+1)/segments;
      const boundary=[outerPoints[i],...cornerAngles.filter(c=>c.angle>start+1e-12&&c.angle<end-1e-12).map(c=>c.p),outerPoints[next]];
      // Each wedge is convex: outer rectangle clipped between two rays and
      // the inner chord. The same ring vertices weld all sector boundaries.
      const polygon=[circle[i],...boundary,circle[next]];
      for(let j=1;j<polygon.length-1;j++) {
        triangle(vertex(polygon[0],thickness),vertex(polygon[j],thickness),vertex(polygon[j+1],thickness),spec.id);
        triangle(vertex(polygon[0],0),vertex(polygon[j+1],0),vertex(polygon[j],0),spec.id);
      }
      for(let j=0;j<boundary.length-1;j++)side(boundary[j],boundary[j+1],false,spec.id);
      side(circle[i],circle[next],true,spec.bore.id);
    }
    const full=spec.width*spec.height*thickness,removed=Math.PI*radius*radius*thickness;
    volumeM3=full-removed;
    surfaceAreaM2=2*(spec.width*spec.height-Math.PI*radius*radius)+2*(spec.width+spec.height)*thickness+TAU*radius*thickness;
    centroidLocal=[-removed*center[0]/volumeM3,-removed*center[1]/volumeM3,thickness/2];
  }
  // Exact surface descriptors are deliberately not derived from the mesh.
  const analyticBoundary={
    kind:spec.kind,frame:spec.workplane,
    cylindricalFace:{featureId:spec.kind==='cylinder'?spec.id:spec.bore.id,axis:normal,center:point([center[0],center[1],0]),radius,height:thickness,inward:spec.kind==='plate-bore'},
    circularEdges:[0,thickness].map(z=>({featureId:spec.kind==='cylinder'?spec.id:spec.bore.id,center:point([center[0],center[1],z]),radius,normal})),
    ...(spec.kind==='plate-bore'?{outerRectangle:{width:spec.width,height:spec.height}}:{}),
  };
  return {spec,evaluator:'scenographist.analytic-primitives/v3' as const,analyticBoundary,
    volumeM3,surfaceAreaM2,centroid:point(centroidLocal),vertices,localVertices,triangles,featureByTriangle,
    tessellation:{segments,chordErrorM:chordError(radius,segments),requestedChordErrorM:spec.chordError},
    featureIds:spec.kind==='cylinder'?[spec.id]:[spec.id,spec.bore.id],provenance:'authored' as const,fidelity:'unreviewed' as const};
}
