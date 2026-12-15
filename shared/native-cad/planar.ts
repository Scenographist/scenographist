/** Bounded rectilinear planar kernel. Exact planar boundary, not disconnected
 * boxes. General oblique sketch edges are deliberately refused in this v2
 * increment; v1 constructCadPart and historical STEP remain unchanged.
 */
import {z} from 'zod';
const id = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const scalar = z.number().finite().min(-100).max(100);
const point2 = z.tuple([scalar,scalar]);
const point3 = z.tuple([scalar,scalar,scalar]);
const loop = z.array(point2).min(5).max(65);
export const planarCadSchema = z.object({
  version:z.literal(2), units:z.literal('m'), id,
  revision:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  tolerance:z.number().finite().min(1e-9).max(.001),
  workplane:z.object({origin:point3,u:point3,v:point3}).strict(),
  profile:z.object({id,outer:loop,holes:z.array(z.object({id,loop}).strict()).max(8)}).strict(),
  extrusion:z.object({id,distance:z.number().finite().min(.001).max(100)}).strict(),
  pockets:z.array(z.object({id,loop,depth:z.number().finite().min(.001).max(100)}).strict()).max(8),
}).strict();
export type PlanarCad = z.infer<typeof planarCadSchema>;
type P2 = [number,number];
type P3 = [number,number,number];
export interface BoundaryFace {id:string;featureId:string;vertices:[number,number,number,number]}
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
function within(p:P2,closed:P2[]) {
  let inside = false;
  for(let i=0;i<closed.length-1;i++) {
    const a=closed[i],b=closed[i+1];
    if((a[1]>p[1])!==(b[1]>p[1]) && p[0]<(b[0]-a[0])*(p[1]-a[1])/(b[1]-a[1])+a[0]) inside=!inside;
  }
  return inside;
}
function normalizeLoop(points:P2[],feature:string,tol:number):P2[] {
  if(!same(points[0],points[points.length-1])) throw new Error(`${feature}: profile must be explicitly closed`);
  const n=points.length-1;
  for(let i=0;i<n;i++) {
    const a=points[i],b=points[i+1];
    if(same(a,b) || Math.hypot(b[0]-a[0],b[1]-a[1])<=tol) throw new Error(`${feature}: degenerate edge`);
    if(a[0]!==b[0] && a[1]!==b[1]) throw new Error(`${feature}: only rectilinear edges are supported by evaluator v2`);
    for(let j=i+1;j<n;j++) {
      if(j===i+1 || (i===0 && j===n-1)) continue;
      if(intersects(a,b,points[j],points[j+1])) throw new Error(`${feature}: self-intersecting profile`);
    }
  }
  const area=points.slice(0,-1).reduce((s,p,i) => s+p[0]*points[i+1][1]-points[i+1][0]*p[1],0)/2;
  if(Math.abs(area)<=tol*tol) throw new Error(`${feature}: empty profile`);
  return area>0 ? points.map(p => [...p]) : [...points].reverse().map(p => [...p]);
}
function separated(a:P2[],b:P2[],tol:number) {
  for(let i=0;i<a.length-1;i++) for(let j=0;j<b.length-1;j++) {
    if(intersects(a[i],a[i+1],b[j],b[j+1]) ||
      Math.min(distance(a[i],b[j],b[j+1]),distance(a[i+1],b[j],b[j+1]),distance(b[j],a[i],a[i+1]),distance(b[j+1],a[i],a[i+1]))<=tol) return false;
  }
  return true;
}

export function evaluatePlanarCad(raw:unknown) {
  const spec=planarCadSchema.parse(raw),tol=spec.tolerance;
  const u=spec.workplane.u,v=spec.workplane.v,n=cross(u,v);
  if(Math.abs(dot(u,u)-1)>1e-10 || Math.abs(dot(v,v)-1)>1e-10 || Math.abs(dot(u,v))>1e-10) throw new Error('Workplane must be an orthonormal metric basis');
  const ids=[spec.id,spec.profile.id,spec.extrusion.id,...spec.profile.holes.map(h=>h.id),...spec.pockets.map(p=>p.id)];
  if(new Set(ids).size!==ids.length) throw new Error('CAD feature identities must be unique');
  const outer=normalizeLoop(spec.profile.outer,spec.profile.id,tol);
  const holes=spec.profile.holes.map(h=>({...h,loop:normalizeLoop(h.loop,h.id,tol)}));
  const pockets=spec.pockets.map(p=>({...p,loop:normalizeLoop(p.loop,p.id,tol)}));
  const voids:{id:string;loop:P2[];depth?:number}[]=[...holes,...pockets];
  for(let i=0;i<voids.length;i++) {
    const a=voids[i];
    if(!a.loop.slice(0,-1).every(p=>within(p,outer)) || !separated(a.loop,outer,tol)) throw new Error(`${a.id}: opening/pocket must clear the outer boundary`);
    if(a.depth!==undefined && a.depth>=spec.extrusion.distance-tol) throw new Error(`${a.id}: pocket depth must be less than host thickness`);
    for(let j=0;j<i;j++) if(!separated(a.loop,voids[j].loop,tol) || within(a.loop[0],voids[j].loop) || within(voids[j].loop[0],a.loop)) throw new Error(`${a.id}: overlapping or touching operations are unsupported`);
  }
  const coordinates=(axis:0|1) => Array.from(new Set([outer,...voids.map(h=>h.loop)].flatMap(l=>l.map(p=>p[axis])))).sort((a,b)=>a-b);
  const x=coordinates(0),y=coordinates(1),z=Array.from(new Set([0,spec.extrusion.distance,...pockets.map(p=>spec.extrusion.distance-p.depth)])).sort((a,b)=>a-b);
  const grid=[x,y,z];
  if(grid.some(a=>a.slice(1).some((v,i)=>v-a[i]<=tol))) throw new Error('CAD grid features must exceed the explicit tolerance');
  const count=(x.length-1)*(y.length-1)*(z.length-1);
  if(count>16384) throw new Error('CAD cell budget exceeded (16384)');
  const occupied=new Set<string>(),key=(i:number,j:number,k:number)=>`${i},${j},${k}`;
  let volumeM3=0;
  for(let i=0;i<x.length-1;i++) for(let j=0;j<y.length-1;j++) for(let k=0;k<z.length-1;k++) {
    const p:P2=[(x[i]+x[i+1])/2,(y[j]+y[j+1])/2],height=(z[k]+z[k+1])/2;
    if(within(p,outer) && !holes.some(h=>within(p,h.loop)) && !pockets.some(h=>within(p,h.loop) && height>spec.extrusion.distance-h.depth)) {
      occupied.add(key(i,j,k)); volumeM3+=(x[i+1]-x[i])*(y[j+1]-y[j])*(z[k+1]-z[k]);
    }
  }
  const vertices:P3[]=[],localVertices:P3[]=[],vertexMap=new Map<string,number>(),faces:BoundaryFace[]=[];
  const vertex=(a:number,b:number,c:number) => {
    const id=key(a,b,c),found=vertexMap.get(id); if(found!==undefined) return found;
    const local:P3=[x[a],y[b],z[c]];
    const p=spec.workplane.origin.map((o,i)=>o+u[i]*local[0]+v[i]*local[1]+n[i]*local[2]) as P3;
    const index=vertices.length;vertexMap.set(id,index);vertices.push(p);localVertices.push(local);return index;
  };
  const sides:{d:P3;c:P3[]}[]=[
    {d:[1,0,0],c:[[1,0,1],[1,0,0],[1,1,0],[1,1,1]]},
    {d:[-1,0,0],c:[[0,0,0],[0,0,1],[0,1,1],[0,1,0]]},
    {d:[0,1,0],c:[[0,1,1],[1,1,1],[1,1,0],[0,1,0]]},
    {d:[0,-1,0],c:[[0,0,0],[1,0,0],[1,0,1],[0,0,1]]},
    {d:[0,0,1],c:[[0,0,1],[1,0,1],[1,1,1],[0,1,1]]},
    {d:[0,0,-1],c:[[1,0,0],[0,0,0],[0,1,0],[1,1,0]]},
  ];
  let surfaceAreaM2=0;
  for(const cell of Array.from(occupied)) {
    const [i,j,k]=cell.split(',').map(Number);
    for(const side of sides) {
      if(occupied.has(key(i+side.d[0],j+side.d[1],k+side.d[2]))) continue;
      const indices=side.c.map(c=>vertex(i+c[0],j+c[1],k+c[2])) as BoundaryFace['vertices'];
      const center=indices.reduce((p,index)=>p.map((v,k)=>v+localVertices[index][k]/4) as P3,[0,0,0] as P3);
      const voidFeature=voids.find(h=>h.loop.slice(0,-1).some((p,index)=>distance([center[0],center[1]],p,h.loop[index+1])<=tol) ||
        (h.depth!==undefined && Math.abs(center[2]-(spec.extrusion.distance-h.depth))<=tol && within([center[0],center[1]],h.loop)));
      faces.push({id:`derived-face:${faces.length}`,featureId:voidFeature?.id ?? spec.profile.id,vertices:indices});
      const a=localVertices[indices[0]],b=localVertices[indices[1]],c=localVertices[indices[3]];
      surfaceAreaM2+=Math.hypot(...cross(b.map((v,i)=>v-a[i]) as P3,c.map((v,i)=>v-a[i]) as P3));
    }
  }
  if(!faces.length || faces.length>32768) throw new Error('CAD boundary face budget exceeded or empty');
  const halfEdges:HalfEdge[]=[],directed=new Map<string,number>();
  faces.forEach((face,fi)=>face.vertices.forEach((from,i)=>{
    const to=face.vertices[(i+1)%4],edge=`${from},${to}`;
    if(directed.has(edge)) throw new Error('Non-manifold CAD boundary');
    directed.set(edge,halfEdges.length);halfEdges.push({from,to,face:fi,next:fi*4+(i+1)%4,twin:-1});
  }));
  halfEdges.forEach(e=>{const twin=directed.get(`${e.to},${e.from}`);if(twin===undefined) throw new Error('Open CAD boundary');e.twin=twin;});
  const reached=new Set<number>(),pending=[0];
  while(pending.length){const f=pending.pop()!;if(reached.has(f))continue;reached.add(f);for(let i=0;i<4;i++)pending.push(halfEdges[halfEdges[f*4+i].twin].face);}
  if(reached.size!==faces.length) throw new Error('Disconnected CAD shell is unsupported');
  return {spec,evaluator:'scenographist.rectilinear-boundary/v2' as const,vertices,faces,halfEdges,
    triangles:faces.flatMap(f=>[[f.vertices[0],f.vertices[1],f.vertices[2]],[f.vertices[0],f.vertices[2],f.vertices[3]]]),
    volumeM3,surfaceAreaM2,bounds:{min:[0,1,2].map(k=>Math.min(...vertices.map(p=>p[k]))),max:[0,1,2].map(k=>Math.max(...vertices.map(p=>p[k])))},
    featureIds:ids,provenance:'authored' as const,fidelity:'unreviewed' as const};
}
