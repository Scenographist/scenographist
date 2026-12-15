import {describe,expect,it} from 'vitest';
import {chordError,circleSegments,evaluateAnalyticCad} from '../../../shared/native-cad/analytic';
const fixture={version:3,units:'m',id:'plate',revision:0,tolerance:1e-7,
  workplane:{origin:[0,0,0],u:[1,0,0],v:[0,1,0]},kind:'plate-bore',width:.5,height:.4,thickness:.02,
  bore:{id:'offset-hole',center:[.05,0],radius:.1},chordError:.001,maximumSegments:4096};
function measuredVolume(out:ReturnType<typeof evaluateAnalyticCad>) {
  return out.triangles.reduce((v,t)=>{
    const[a,b,c]=t.map(i=>out.vertices[i]);
    return v+(a[0]*(b[1]*c[2]-b[2]*c[1])+a[1]*(b[2]*c[0]-b[0]*c[2])+a[2]*(b[0]*c[1]-b[1]*c[0]))/6;
  },0);
}
function verifyTopology(out:ReturnType<typeof evaluateAnalyticCad>) {
  const edges=new Map<string,{count:number;balance:number}>();
  for(const t of out.triangles) {
    const[a,b,c]=t.map(i=>out.vertices[i]),u=b.map((v,k)=>v-a[k]),v=c.map((v,k)=>v-a[k]);
    expect(Math.hypot(u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0])).toBeGreaterThan(1e-15);
    t.forEach((a,i)=>{const b=t[(i+1)%3],k=[a,b].sort((a,b)=>a-b).join(',');const row=edges.get(k)??{count:0,balance:0};row.count++;row.balance+=a<b?1:-1;edges.set(k,row);});
  }
  for(const row of edges.values())expect(row).toEqual({count:2,balance:0});
  return out.vertices.length-edges.size+out.triangles.length;
}
describe('native analytic curves and bounded tessellation',()=>{
  it('proves 23 segments meet 1mm chord error and 22 fail for the 0.10m radius',()=>{
    expect(circleSegments(.1,.001,23)).toBe(23);
    expect(chordError(.1,23)).toBeLessThanOrEqual(.001);
    expect(chordError(.1,22)).toBeGreaterThan(.001);
    expect(()=>circleSegments(.1,.001,22)).toThrow(/budget/);
  });
  it('retains an analytic 200mm bore and independent remaining volume, area and centroid',()=>{
    const out=evaluateAnalyticCad(fixture);
    const removed=Math.PI*.1**2*.02;
    expect(out.analyticBoundary.cylindricalFace.radius*2).toBe(.2);
    expect(out.volumeM3).toBeCloseTo(.004-.0002*Math.PI,14);
    expect(out.surfaceAreaM2).toBeCloseTo(2*(.5*.4-Math.PI*.1**2)+2*(.5+.4)*.02+2*Math.PI*.1*.02,14);
    expect(out.centroid).toEqual([expect.closeTo(-removed*.05/(.004-removed),12),0,.01]);
    expect(out.analyticBoundary.cylindricalFace.inward).toBe(true);
    expect(out.featureIds).toEqual(['plate','offset-hole']);
    expect(verifyTopology(out)).toBe(0);
    // Polygonal hole is smaller than the true circle. Bound the excess mesh
    // volume by perimeter × maximum radial error × extrusion thickness.
    expect(measuredVolume(out)).toBeGreaterThan(out.volumeM3);
    expect(measuredVolume(out)-out.volumeM3).toBeLessThanOrEqual(2*Math.PI*.1*.001*.02);
  });
  it('keeps analytic identity unchanged when choosing a finer display error',()=>{
    const coarse=evaluateAnalyticCad(fixture),fine=evaluateAnalyticCad({...fixture,chordError:.0001});
    expect(fine.analyticBoundary).toEqual(coarse.analyticBoundary);
    expect(fine.volumeM3).toBe(coarse.volumeM3);expect(fine.featureIds).toEqual(coarse.featureIds);
    expect(fine.triangles.length).toBeGreaterThan(coarse.triangles.length);
    expect(measuredVolume(fine)-fine.volumeM3).toBeLessThan(measuredVolume(coarse)-coarse.volumeM3);
    expect(verifyTopology(fine)).toBe(0);
  });
  it('builds an independent closed cylinder with exact analytic area and volume',()=>{
    const{bore,width,height,thickness,...rest}=fixture;
    const out=evaluateAnalyticCad({...rest,kind:'cylinder',radius:.1,height:.02});
    expect(out.volumeM3).toBeCloseTo(Math.PI*.1*.1*.02,14);
    expect(out.surfaceAreaM2).toBeCloseTo(2*Math.PI*.1*(.1+.02),14);
    expect(out.centroid).toEqual([0,0,.01]);expect(verifyTopology(out)).toBe(2);
    expect(measuredVolume(out)).toBeLessThan(out.volumeM3);
  });
  it('matches the requested radial error by independently sampling every bore mesh chord',()=>{
    const out=evaluateAnalyticCad(fixture),radial=out.localVertices.filter(p=>p[2]===0&&Math.abs(Math.hypot(p[0]-.05,p[1])-.1)<1e-12).sort((a,b)=>Math.atan2(a[1],a[0]-.05)-Math.atan2(b[1],b[0]-.05));
    expect(radial).toHaveLength(23);
    const errors=radial.map((p,i)=>{const q=radial[(i+1)%radial.length];return .1-Math.hypot((p[0]+q[0])/2-.05,(p[1]+q[1])/2);});
    expect(Math.max(...errors)).toBeLessThan(.001);
    expect(Math.max(...errors)).toBeCloseTo(out.tessellation.chordErrorM,14);
  });
  it.each([
    {bore:{...fixture.bore,radius:0}}, {bore:{...fixture.bore,radius:.2}},
    {bore:{...fixture.bore,center:[.15,0]}}, {bore:{...fixture.bore,id:'plate'}},
    {chordError:0}, {maximumSegments:22}, {thickness:Infinity}, {units:'mm'},
  ])('rejects invalid or tangent analytic features: %o',patch=>{
    const saved=evaluateAnalyticCad(fixture);
    expect(()=>evaluateAnalyticCad({...fixture,...patch})).toThrow();
    expect(evaluateAnalyticCad(fixture)).toEqual(saved);
  });
});
