/** Metre-based plan geometry. No crowd, accessibility or code-compliance model. */
import {footprint, pointInPolygon, polygonArea, unrotate, type Vec2, type Vec3} from '../geometry';
import {objectBox, type SceneObject} from '../../scene';
export {polygonArea};
const EPS = 1e-9;
const cross = (a:Vec2,b:Vec2,c:Vec2) => (b.x-a.x)*(c.z-a.z)-(b.z-a.z)*(c.x-a.x);
export const distance = (a:Vec2,b:Vec2) => Math.hypot(a.x-b.x,a.z-b.z);
export function pointSegmentDistance(p:Vec2,a:Vec2,b:Vec2) {
  const dx=b.x-a.x,dz=b.z-a.z,l2=dx*dx+dz*dz;
  const t=l2?Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.z-a.z)*dz)/l2)):0;
  return distance(p,{x:a.x+t*dx,z:a.z+t*dz});
}
export function onSegment(p:Vec2,a:Vec2,b:Vec2) {
  return pointSegmentDistance(p,a,b)<=EPS;
}
export function segmentsIntersect(a:Vec2,b:Vec2,c:Vec2,d:Vec2) {
  const abC=cross(a,b,c),abD=cross(a,b,d),cdA=cross(c,d,a),cdB=cross(c,d,b);
  if(((abC>EPS&&abD< -EPS)||(abC< -EPS&&abD>EPS))&&((cdA>EPS&&cdB< -EPS)||(cdA< -EPS&&cdB>EPS)))return true;
  return onSegment(c,a,b)||onSegment(d,a,b)||onSegment(a,c,d)||onSegment(b,c,d);
}
const edges = (p:Vec2[]) => p.map((a,i)=>[a,p[(i+1)%p.length]] as const);
export function containsPoint(p:Vec2,polygon:Vec2[]) {
  return edges(polygon).some(([a,b])=>onSegment(p,a,b))||pointInPolygon(p,polygon);
}
/** Includes touching. Suitable for arbitrary simple, including concave, polygons. */
export function polygonsIntersect(a:Vec2[],b:Vec2[]) {
  return edges(a).some(([p,q])=>edges(b).some(([r,s])=>segmentsIntersect(p,q,r,s)))||containsPoint(a[0],b)||containsPoint(b[0],a);
}
export function validPolygon(p:Vec2[]) {
  if(p.length<3||p.some(v=>!Number.isFinite(v.x)||!Number.isFinite(v.z))||polygonArea(p)<=EPS)return false;
  const e=edges(p);
  for(let i=0;i<e.length;i++) {
    if(distance(...e[i])<=EPS)return false;
    for(let j=i+1;j<e.length;j++) {
      if(j===i+1||(i===0&&j===e.length-1))continue;
      if(segmentsIntersect(...e[i],...e[j]))return false;
    }
    // Adjacent edges may share their vertex, but cannot fold back over one another.
    const prev=p[(i+p.length-1)%p.length],next=p[(i+1)%p.length];
    if(Math.abs(cross(prev,p[i],next))<=EPS && (onSegment(next,prev,p[i])||onSegment(prev,p[i],next)))return false;
  }
  return true;
}
export function polygonDistance(a:Vec2[],b:Vec2[]) {
  if(polygonsIntersect(a,b))return 0;
  return Math.min(...a.flatMap(p=>edges(b).map(([x,y])=>pointSegmentDistance(p,x,y))),...b.flatMap(p=>edges(a).map(([x,y])=>pointSegmentDistance(p,x,y))));
}
/** Shortest static footprint separation; not a traversable passage or route proof. */
export const passageWidth = polygonDistance;
export const routeDistance = (points:Vec2[]) => points.slice(1).reduce((n,p,i)=>n+distance(points[i],p),0);
/** Minimum centreline clearance along the full polyline, not sampled vertices. */
export function routeClearance(points:Vec2[],obstacles:Vec2[][]):number|null {
  if(!obstacles.length)return null;
  let minimum=Infinity;
  for(let i=1;i<points.length;i++)for(const polygon of obstacles) {
    const a=points[i-1],b=points[i];
    if(containsPoint(a,polygon)||containsPoint(b,polygon))return 0;
    for(const [c,d] of edges(polygon)) {
      if(segmentsIntersect(a,b,c,d))return 0;
      minimum=Math.min(minimum,pointSegmentDistance(a,c,d),pointSegmentDistance(b,c,d),pointSegmentDistance(c,a,b),pointSegmentDistance(d,a,b));
    }
  }
  return Number.isFinite(minimum)?minimum:null;
}
/** Rotated plan box; tilted objects use conservative world AABB projections. */
export function objectFootprint(o:SceneObject) {
  if(Math.abs(o.rotation.x)<EPS&&Math.abs(o.rotation.z)<EPS)return {outline:footprint(o),approximation:'yaw box' as const};
  const b=objectBox(o);
  return {outline:[{x:b.min.x,z:b.min.z},{x:b.max.x,z:b.min.z},{x:b.max.x,z:b.max.z},{x:b.min.x,z:b.max.z}],approximation:'conservative AABB' as const};
}
/** Screen normal is local +Z. Incidence 0° is face-on; >90° is behind. */
export function viewingGeometry(viewer:Vec3,surface:Pick<SceneObject,'position'|'rotation'|'size'>) {
  const local=unrotate({x:viewer.x-surface.position.x,y:viewer.y-surface.position.y,z:viewer.z-surface.position.z},surface.rotation);
  const d=Math.hypot(local.x,local.y,local.z);
  const left=-surface.size.width/2-local.x,right=surface.size.width/2-local.x,product=Math.hypot(left,local.z)*Math.hypot(right,local.z);
  return {distanceM:d,incidenceDegrees:d?Math.acos(Math.max(-1,Math.min(1,local.z/d)))*180/Math.PI:null,
    horizontalSpanDegrees:product?Math.acos(Math.max(-1,Math.min(1,(left*right+local.z*local.z)/product)))*180/Math.PI:null};
}
export function gridOffset(p:Vec2,origin:Vec2,spacing:number) {
  if(!Number.isFinite(spacing)||spacing<=0)throw new Error('Grid spacing must be positive metres');
  if([p.x,p.z,origin.x,origin.z].some(n=>!Number.isFinite(n)))throw new Error('Grid coordinates must be finite metres');
  const snapped={x:origin.x+Math.round((p.x-origin.x)/spacing)*spacing,z:origin.z+Math.round((p.z-origin.z)/spacing)*spacing};
  const offsetM=distance(p,snapped);
  if([snapped.x,snapped.z,offsetM].some(n=>!Number.isFinite(n)))throw new Error('Grid candidate exceeds numeric range');
  return {snapped,offsetM};
}
