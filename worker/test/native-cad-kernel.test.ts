import {describe,expect,it} from 'vitest';
import {evaluatePlanarCad} from '../../shared/native-cad/planar';
import {circleSegments,evaluateAnalyticCad} from '../../shared/native-cad/analytic';
const plane={origin:[0,0,0],u:[1,0,0],v:[0,1,0]};
describe('native CAD kernels in the Worker runtime',()=>{
  it('evaluates a connected .178m³ panel without any service bindings',()=>{
    const spec={version:2,units:'m',id:'panel',revision:0,tolerance:1e-7,workplane:plane,
      profile:{id:'outline',outer:[[0,0],[2,0],[2,.8],[1.5,.8],[1.5,1],[0,1],[0,0]],holes:[{id:'opening',loop:[[.3,.3],[.6,.3],[.6,.5],[.3,.5],[.3,.3]]}]},
      extrusion:{id:'thickness',distance:.1},pockets:[{id:'pocket',loop:[[.9,.2],[1.3,.2],[1.3,.5],[.9,.5],[.9,.2]],depth:.05}]};
    const result=evaluatePlanarCad(spec);
    expect(result.volumeM3).toBeCloseTo(.178,12);expect(result.halfEdges.every(e=>e.twin>=0)).toBe(true);
    expect(evaluatePlanarCad(spec)).toEqual(result);
  });
  it('keeps exact analytic bore dimensions separate from the display error budget',()=>{
    const result=evaluateAnalyticCad({version:3,units:'m',id:'plate',revision:0,tolerance:1e-7,workplane:plane,
      kind:'plate-bore',width:.5,height:.4,thickness:.02,bore:{id:'hole',center:[.05,0],radius:.1},chordError:.001,maximumSegments:23});
    expect(result.volumeM3).toBeCloseTo(.004-.0002*Math.PI,14);
    expect(result.tessellation.segments).toBe(23);expect(result.analyticBoundary.cylindricalFace.radius).toBe(.1);
    expect(()=>circleSegments(.1,.001,22)).toThrow(/budget/);
  });
});
