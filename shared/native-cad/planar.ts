/** Bounded first-party planar kernel with explicit straight-edge profiles,
 * disjoint openings and blind pockets. Connected oriented boundary, not
 * disconnected boxes. Historical v1 CAD and STEP remain unchanged.
 */
import {z} from 'zod';
import {triangulateProfile} from './triangulate';
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const scalar = z.number().finite().min(-100).max(100);
const point2 = z.tuple([scalar,scalar]);
const point3 = z.tuple([scalar,scalar,scalar]);
/** Corners in one outline, openings and pockets in one part, and corners the triangulator takes on one face. */
const MAX_CORNERS = 64, MAX_VOIDS = 8, MAX_FACE_CORNERS = 512;
const loop = z.array(point2).min(4).max(MAX_CORNERS+1);
export const planarCadSchema = z.object({
  version:z.literal(2), units:z.literal('m'), id,
  revision:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  tolerance:z.number().finite().min(1e-9).max(.001),
  workplane:z.object({origin:point3,u:point3,v:point3}).strict(),
  profile:z.object({id,outer:loop,holes:z.array(z.object({id,loop}).strict()).max(MAX_VOIDS)}).strict(),
  extrusion:z.object({id,distance:z.number().finite().min(.001).max(100)}).strict(),
  pockets:z.array(z.object({id,loop,depth:z.number().finite().min(.001).max(100)}).strict()).max(MAX_VOIDS),
}).strict();
export type PlanarCad = z.infer<typeof planarCadSchema>;
/** What makes a planar recipe too large, and which feature. Null when its size is fine or it is not a planar recipe.
 * Asked before the schema, which reports only that the input is invalid. */
export function planarBudgetProblem(raw:unknown):string|null {
  const spec=raw as {version?:unknown;profile?:{id?:unknown;outer?:unknown;holes?:unknown};pockets?:unknown}|null;
  if(typeof spec!=='object' || spec?.version!==2) return null;
  const name=(value:unknown,otherwise:string) => id.safeParse(value).data ?? otherwise;
  const corners=(value:unknown,feature:string) => Array.isArray(value) && value.length>MAX_CORNERS+1
    ? `${feature}: ${value.length-1} corners exceed the budget of ${MAX_CORNERS} for one outline` : null;
  const outline=corners(spec.profile?.outer,name(spec.profile?.id,'outline'));
  if(outline) return outline;
  for(const [list,kind] of [[spec.profile?.holes,'opening'],[spec.pockets,'pocket']] as const) {
    if(!Array.isArray(list)) continue;
    for(let i=0;i<list.length;i++) {
      const item=list[i],feature=name(item?.id,`${kind} ${i+1}`);
      if(i>=MAX_VOIDS) return `${feature}: ${list.length} ${kind}s exceed the budget of ${MAX_VOIDS} for one part`;
      const problem=corners(item?.loop,feature);
      if(problem) return problem;
    }
  }
  return null;
}
type P2 = [number,number];
type P3 = [number,number,number];
export interface BoundaryFace {id:string;featureId:string;vertices:number[]}
export interface HalfEdge {from:number;to:number;face:number;next:number;twin:number}
const cross = (a:P3,b:P3):P3 => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const dot = (a:number[],b:number[]) => a.reduce((v,n,i) => v+n*b[i],0);
const same = (a:P2,b:P2) => a[0]===b[0] && a[1]===b[1];
function distance(p:P2,a:P2,b:P2) {
  const u:[number,number] = [b[0]-a[0],b[1]-a[1]];
  const t = Math.max(0,Math.min(1,((p[0]-a[0])*u[0]+(p[1]-a[1])*u[1])/dot(u,u)));
  return Math.hypot(p[0]-a[0]-t*u[0],p[1]-a[1]-t*u[1]);
}
function intersects(a:P2,b:P2,c:P2,d:P2) {
  const orient = (p:P2,q:P2,r:P2) => (q[0]-p[0])*(r[1]-p[1])-(q[1]-p[1])*(r[0]-p[0]);
  const o = [orient(a,b,c),orient(a,b,d),orient(c,d,a),orient(c,d,b)];
  return Math.max(Math.min(a[0],b[0]),Math.min(c[0],d[0]))<=Math.min(Math.max(a[0],b[0]),Math.max(c[0],d[0])) &&
    Math.max(Math.min(a[1],b[1]),Math.min(c[1],d[1]))<=Math.min(Math.max(a[1],b[1]),Math.max(c[1],d[1])) && o[0]*o[1]<=0 && o[2]*o[3]<=0;
}

/** Non-adjacent edges that cross or touch, numbered from zero in sketch order. */
export function planarCrossingEdges(points: P2[], closed: boolean): [number, number] | null {
  const edges = closed ? points.length : points.length - 1;
  for (let i = 0; i < edges; i++) {
    for (let j = i + 2; j < edges; j++) {
      if (closed && i === 0 && j === edges - 1) continue;
      if (intersects(points[i], points[(i + 1) % points.length], points[j], points[(j + 1) % points.length])) return [i, j];
    }
  }
  return null;
}
function within(p:P2,closed:P2[]) {
  let inside = false;
  for(let i=0;i<closed.length-1;i++) {
    const a=closed[i],b=closed[i+1];
    if((a[1]>p[1])!==(b[1]>p[1]) && p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0]) inside=!inside;
  }
  return inside;
}
function normalizeLoop(points:P2[],feature:string,tol:number,saved:boolean):P2[] {
  if(!same(points[0],points[points.length-1])) throw new Error(`${feature}: profile must be explicitly closed`);
  const n=points.length-1;
  for(let i=0;i<n;i++) {
    const a=points[i],b=points[i+1];
    if(same(a,b) || Math.hypot(b[0]-a[0],b[1]-a[1])<=tol) throw new Error(`${feature}: degenerate edge`);
    const prev=points[(i+n-1)%n];
    if((a[0]-prev[0])*(b[1]-a[1])===(a[1]-prev[1])*(b[0]-a[0]) && dot([a[0]-prev[0],a[1]-prev[1]],[b[0]-a[0],b[1]-a[1]])<0) throw new Error(`${feature}: self-overlapping profile edge`);
  }
  if (planarCrossingEdges(points.slice(0, -1), true)) throw new Error(`${feature}: self-intersecting profile`);
  const clean=points.slice(0,-1).map(p=>[...p] as P2);
  for(let i=clean.length-1;i>=0&&clean.length>3;i--) {
    const a=clean[(i+clean.length-1)%clean.length],b=clean[i],c=clean[(i+1)%clean.length];
    if((b[0]-a[0])*(c[1]-b[1])===(b[1]-a[1])*(c[0]-b[0])) clean.splice(i,1);
  }
  clean.push(clean[0]);
  const area=signedArea(clean);
  if(Math.abs(area)<=tol*tol) throw new Error(`${feature}: empty profile`);
  if(saved) return area>0 ? clean : [...clean].reverse();
  // No larger than a triangle one tolerance high on the longest edge: at 14 m, area alone let a line through.
  const longest=Math.max(...clean.slice(1).map((p,i)=>Math.hypot(p[0]-clean[i][0],p[1]-clean[i][1])));
  if(Math.abs(area)<=tol*longest/2) throw new Error(`${feature}: empty profile`);
  if(narrowed(clean,tol)) throw new Error(`${feature}: outline comes within its tolerance of itself`);
  return area>0 ? clean : [...clean].reverse();
}
/** A neck, slot or spike no wider than the tolerance: its two sides are one line to anything working at that tolerance. */
function narrowed(loop:P2[],tol:number) {
  const n=loop.length-1;
  for(let i=0;i<n;i++) {
    // The next edge shares a corner with this one, so compare its far end, and this one's near end.
    if(distance(loop[(i+2)%n],loop[i],loop[i+1])<=tol || distance(loop[i],loop[i+1],loop[(i+2)%n])<=tol) return true;
    for(let j=i+2;j<n;j++) if(!(i===0&&j===n-1) && Math.min(distance(loop[i],loop[j],loop[j+1]),distance(loop[i+1],loop[j],loop[j+1]),distance(loop[j],loop[i],loop[i+1]),distance(loop[j+1],loop[i],loop[i+1]))<=tol) return true;
  }
  return false;
}
function signedArea(loop:P2[]) {
  const a=loop[0];
  return loop.slice(1,-2).reduce((sum,b,i)=>{
    const c=loop[i+2];return sum+((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]))/2;
  },0);
}

function separated(a:P2[],b:P2[],tol:number) {
  for(let i=0;i<a.length-1;i++) for(let j=0;j<b.length-1;j++) {
    if(intersects(a[i],a[i+1],b[j],b[j+1]) ||
      Math.min(distance(a[i],b[j],b[j+1]),distance(a[i+1],b[j],b[j+1]),distance(b[j],a[i],a[i+1]),distance(b[j+1],a[i],a[i+1]))<=tol) return false;
  }
  return true;
}

/** `saved` is for a recipe an earlier release accepted into a take: it skips the thin-outline rules
 * added in #378, so that a frozen take still exports. New and edited parts must pass them. */
export function evaluatePlanarCad(raw:unknown,{saved=false}:{saved?:boolean}={}) {
  const tooLarge=planarBudgetProblem(raw);
  if(tooLarge) throw new Error(tooLarge);
  const spec=planarCadSchema.parse(raw),tol=spec.tolerance;
  const u=spec.workplane.u,v=spec.workplane.v,n=cross(u,v);
  if(Math.abs(dot(u,u)-1)>1e-10 || Math.abs(dot(v,v)-1)>1e-10 || Math.abs(dot(u,v))>1e-10) throw new Error('Workplane must be an orthonormal metric basis');
  const ids=[spec.id,spec.profile.id,spec.extrusion.id,...spec.profile.holes.map(h=>h.id),...spec.pockets.map(p=>p.id)];
  if(new Set(ids).size!==ids.length) throw new Error('CAD feature identities must be unique');
  const outer=normalizeLoop(spec.profile.outer,spec.profile.id,tol,saved);
  const holes=spec.profile.holes.map(h=>({...h,loop:normalizeLoop(h.loop,h.id,tol,saved)}));
  const pockets=spec.pockets.map(p=>({...p,loop:normalizeLoop(p.loop,p.id,tol,saved)}));
  const voids:{id:string;loop:P2[];depth?:number}[]=[...holes,...pockets];
  for(let i=0;i<voids.length;i++) {
    const a=voids[i];
    if(!a.loop.slice(0,-1).every(p=>within(p,outer)) || !separated(a.loop,outer,tol)) throw new Error(`${a.id}: opening/pocket must clear the outer boundary`);
    if(a.depth!==undefined && a.depth>=spec.extrusion.distance-tol) throw new Error(`${a.id}: pocket depth must be less than host thickness`);
    for(let j=0;j<i;j++) if(!separated(a.loop,voids[j].loop,tol) || within(a.loop[0],voids[j].loop) || within(voids[j].loop[0],a.loop)) throw new Error(`${a.id}: overlapping or touching operations are unsupported`);
  }
  // Each opening costs its corners and the two ends of the cut that joins it to the outline.
  let used=outer.length-1;
  for(const a of voids) if((used+=a.loop.length+1)>MAX_FACE_CORNERS) throw new Error(`${a.id}: brings this face to ${used} corners, over the budget of ${MAX_FACE_CORNERS}`);
  if(spec.extrusion.distance<=tol || pockets.some(p=>p.depth<=tol)) throw new Error('Extrusion/pocket must exceed the explicit tolerance');
  const vertices:P3[]=[],localVertices:P3[]=[],vertexMap=new Map<string,number>(),faces:BoundaryFace[]=[];
  const vertex=(local:P3) => {
    const key=JSON.stringify(local),found=vertexMap.get(key);if(found!==undefined)return found;
    const p=spec.workplane.origin.map((o,i)=>o+u[i]*local[0]+v[i]*local[1]+n[i]*local[2]) as P3;
    const index=vertices.length;vertexMap.set(key,index);vertices.push(p);localVertices.push(local);return index;
  };
  const face=(points:P3[],featureId:string) => faces.push({id:`derived-face:${faces.length}`,featureId,vertices:points.map(vertex)});
  const cap=(outer:P2[],inner:P2[][],z:number,reverse:boolean,featureId:string) => {
    let cut:P2[][];
    try {cut=triangulateProfile(outer,inner,tol);} catch(error) {throw new Error(`${featureId}: ${(error as Error).message}`);}
    for(const triangle of cut) {
      const points=triangle.map(p=>[p[0],p[1],z] as P3);
      face(reverse?points.reverse():points,featureId);
    }
  };
  const wall=(loop:P2[],low:number,high:number,inward:boolean,featureId:string) => {
    for(let i=0;i<loop.length-1;i++) {
      const a=loop[i],b=loop[i+1];
      const points:P3[]=[[a[0],a[1],low],[b[0],b[1],low],[b[0],b[1],high],[a[0],a[1],high]];
      face(inward?points.reverse():points,featureId);
    }
  };
  const height=spec.extrusion.distance;
  cap(outer,holes.map(h=>h.loop),0,true,spec.profile.id);
  cap(outer,voids.map(h=>h.loop),height,false,spec.profile.id);
  wall(outer,0,height,false,spec.profile.id);
  holes.forEach(h=>wall(h.loop,0,height,true,h.id));
  for(const pocket of pockets) {
    cap(pocket.loop,[],height-pocket.depth,false,pocket.id);
    wall(pocket.loop,height-pocket.depth,height,true,pocket.id);
  }
  if(!faces.length||faces.length>32768)throw new Error('CAD boundary face budget exceeded or empty');
  const triangles=faces.flatMap(f=>f.vertices.length===3?[f.vertices]:[[f.vertices[0],f.vertices[1],f.vertices[2]],[f.vertices[0],f.vertices[2],f.vertices[3]]]);
  const surfaceAreaM2=triangles.reduce((sum,t)=>{
    const [a,b,c]=t.map(i=>localVertices[i]);
    return sum+Math.hypot(...cross(b.map((v,i)=>v-a[i]) as P3,c.map((v,i)=>v-a[i]) as P3))/2;
  },0);
  const volumeM3=(signedArea(outer)-holes.reduce((a,h)=>a+signedArea(h.loop),0))*height-pockets.reduce((a,p)=>a+signedArea(p.loop)*p.depth,0);
  const halfEdges:HalfEdge[]=[],directed=new Map<string,number>(),offsets:number[]=[];
  faces.forEach((face,fi)=>{
    const start=halfEdges.length;offsets.push(start);
    face.vertices.forEach((from,i)=>{
      const to=face.vertices[(i+1)%face.vertices.length],edge=`${from},${to}`;
      if(directed.has(edge))throw new Error('Non-manifold CAD boundary');
      directed.set(edge,halfEdges.length);halfEdges.push({from,to,face:fi,next:start+(i+1)%face.vertices.length,twin:-1});
    });
  });
  halfEdges.forEach(e=>{const twin=directed.get(`${e.to},${e.from}`);if(twin===undefined)throw new Error('Open CAD boundary');e.twin=twin;});
  const reached=new Set<number>(),pending=[0];
  while(pending.length){const f=pending.pop()!;if(reached.has(f))continue;reached.add(f);for(let i=0;i<faces[f].vertices.length;i++)pending.push(halfEdges[halfEdges[offsets[f]+i].twin].face);}
  if(reached.size!==faces.length)throw new Error('Disconnected CAD shell is unsupported');
  return {spec,evaluator:'scenographist.planar-boundary/v2' as const,vertices,faces,halfEdges,triangles,
    volumeM3,surfaceAreaM2,bounds:{min:[0,1,2].map(k=>Math.min(...vertices.map(p=>p[k]))),max:[0,1,2].map(k=>Math.max(...vertices.map(p=>p[k])))},
    featureIds:ids,provenance:'authored' as const,fidelity:'unreviewed' as const};
}
