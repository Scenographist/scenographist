/** Bounded first-party ear clipping with visible vertex bridges for disjoint
 * holes. Inputs are validated simple, closed contours by the planar kernel.
 * No generated intersection point changes the analytic boundary.
 */
type Point=[number,number];
const equal=(a:Point,b:Point)=>a[0]===b[0]&&a[1]===b[1];
const turn=(a:Point,b:Point,c:Point)=>(b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]);
function inside(p:Point,poly:Point[]) {
  let result=false;
  for(let i=0,j=poly.length-1;i<poly.length;j=i++)if((poly[i][1]>p[1])!==(poly[j][1]>p[1])&&p[0]<(poly[j][0]-poly[i][0])*(p[1]-poly[i][1])/(poly[j][1]-poly[i][1])+poly[i][0])result=!result;
  return result;
}
function crosses(a:Point,b:Point,c:Point,d:Point) {
  return Math.max(Math.min(a[0],b[0]),Math.min(c[0],d[0]))<=Math.min(Math.max(a[0],b[0]),Math.max(c[0],d[0]))&&
    Math.max(Math.min(a[1],b[1]),Math.min(c[1],d[1]))<=Math.min(Math.max(a[1],b[1]),Math.max(c[1],d[1]))&&
    turn(a,b,c)*turn(a,b,d)<=0&&turn(c,d,a)*turn(c,d,b)<=0;
}
/** Whether `to` leaves corner `at` of a counter-clockwise contour through its interior. A corner
 * already used by a bridge appears more than once, and only one copy faces each way. */
function opensToward(contour:Point[],at:number,to:Point) {
  const before=contour[(at+contour.length-1)%contour.length],corner=contour[at],after=contour[(at+1)%contour.length];
  const left=turn(before,corner,to)>0,right=turn(corner,after,to)>0;
  return turn(before,corner,after)>=0?left&&right:left||right;
}
class Untriangulated extends Error {}
export function triangulateProfile(outerClosed:Point[],holesClosed:Point[][],tolerance:number):Point[][] {
  const outer=outerClosed.slice(0,-1),holes=holesClosed.map(h=>h.slice(0,-1));
  if(outer.length+holes.reduce((n,h)=>n+h.length+2,0)>512)throw new Error('CAD triangulation vertex budget exceeded (512)');
  let checks=0;
  const check=()=>{if(++checks>8_000_000)throw new Error('CAD triangulation complexity budget exceeded');};
  const edges=(poly:Point[])=>poly.map((a,i)=>[a,poly[(i+1)%poly.length]] as [Point,Point]);
  // Rounding puts a point that lies on an edge a hair to either side of it. Such a point must still
  // block an ear or a bridge, or the last points left over are in one line.
  const extent=Math.max(...outer.flat().map(Math.abs)),near=Math.max(tolerance*tolerance,1e-15*extent*extent);
  // Rightmost holes first make bridge choice and tie ordering reproducible.
  const ordered=holes.map(h=>{
    const loop=[...h].reverse();
    let at=0;for(let i=1;i<loop.length;i++)if(loop[i][0]>loop[at][0]||(loop[i][0]===loop[at][0]&&loop[i][1]<loop[at][1]))at=i;
    return {loop,at,point:loop[at]};
  }).sort((a,b)=>b.point[0]-a.point[0]||a.point[1]-b.point[1]);
  /** Whether a corner lies on the bridge h-o, between its ends. The bridge would run along or through that contour. */
  const meetsCorner=(h:Point,o:Point)=>[outer,...holes].some(contour=>contour.some(p=>{
    check();const along=(p[0]-h[0])*(o[0]-h[0])+(p[1]-h[1])*(o[1]-h[1]);
    return !equal(p,h)&&!equal(p,o)&&Math.abs(turn(h,o,p))<=near&&along>0&&along<(o[0]-h[0])**2+(o[1]-h[1])**2;
  }));
  const attempt=(clearOfCorners:boolean)=>{
    let polygon=[...outer];
    for(const hole of ordered) {
      const h=hole.point;
      const choices=polygon.map((point,index)=>({point,index,distance:(point[0]-h[0])**2+(point[1]-h[1])**2})).sort((a,b)=>a.distance-b.distance||a.point[0]-b.point[0]||a.point[1]-b.point[1]||a.index-b.index);
      const candidate=choices.find(({point:o,index})=>{
        check();
        if(!opensToward(polygon,index,h)||clearOfCorners&&meetsCorner(h,o))return false;
        const mid:Point=[(o[0]+h[0])/2,(o[1]+h[1])/2];
        if(!inside(mid,outer)||holes.some(p=>inside(mid,p)))return false;
        for(const contour of [polygon,...holes])for(const [a,b] of edges(contour)) {
          check();if(equal(a,o)||equal(b,o)||equal(a,h)||equal(b,h))continue;
          if(crosses(h,o,a,b))return false;
        }
        return true;
      });
      if(!candidate)throw new Untriangulated('No supported interior bridge for CAD opening');
      const path=[...hole.loop.slice(hole.at),...hole.loop.slice(0,hole.at)];
      polygon=[...polygon.slice(0,candidate.index+1),...path,h,candidate.point,...polygon.slice(candidate.index+1)];
    }
    const result:Point[][]=[];
    while(polygon.length>3) {
      let clipped=false;
      for(let i=0;i<polygon.length;i++) {
        check();const a=polygon[(i+polygon.length-1)%polygon.length],b=polygon[i],c=polygon[(i+1)%polygon.length];
        if(turn(a,b,c)<=tolerance*tolerance)continue;
        let blocked=false;
        for(const p of polygon) {
          check();if(equal(p,a)||equal(p,b)||equal(p,c))continue;
          if(turn(a,b,p)>=-near&&turn(b,c,p)>=-near&&turn(c,a,p)>=-near){blocked=true;break;}
        }
        if(blocked)continue;
        for(const [p,q] of edges(polygon)) {
          check();if(equal(p,a)||equal(q,a)||equal(p,c)||equal(q,c))continue;
          if(crosses(a,c,p,q)){blocked=true;break;}
        }
        if(blocked)continue;
        result.push([a,b,c]);polygon.splice(i,1);clipped=true;break;
      }
      if(!clipped)throw new Untriangulated('CAD profile cannot be triangulated within its tolerance');
    }
    if(polygon.length!==3||turn(polygon[0],polygon[1],polygon[2])<=tolerance*tolerance)throw new Untriangulated('Degenerate CAD triangulation');
    result.push(polygon);return result;
  };
  // A bridge through another corner usually still works, and saved recipes keep those meshes. Avoid one only when it does not.
  try{return attempt(false);}catch(error){
    if(!(error instanceof Untriangulated))throw error;
    return attempt(true);
  }
}
