import {describe,expect,it} from 'vitest';
import {evaluatePlanarCad,planarCrossingEdges} from '../../../shared/native-cad/planar';
import {constructCadPart,proposeCadPart} from '../../../shared/cad-part';
const rectangle=(x:number,y:number,w:number,h:number) => [[x,y],[x+w,y],[x+w,y+h],[x,y+h],[x,y]];
const fixture={version:2,units:'m',id:'panel',revision:0,tolerance:1e-7,
  workplane:{origin:[0,0,0],u:[1,0,0],v:[0,1,0]},
  profile:{id:'outline',outer:[[0,0],[2,0],[2,.8],[1.5,.8],[1.5,1],[0,1],[0,0]],holes:[{id:'opening',loop:rectangle(.3,.3,.3,.2)}]},
  extrusion:{id:'thickness',distance:.1},pockets:[{id:'pocket',loop:rectangle(.9,.2,.4,.3),depth:.05}]};
function meshVolume(result:ReturnType<typeof evaluatePlanarCad>) {
  return result.triangles.reduce((sum,t)=>{
    const [a,b,c]=t.map(i=>result.vertices[i]);
    return sum+(a[0]*(b[1]*c[2]-b[2]*c[1])+a[1]*(b[2]*c[0]-b[0]*c[2])+a[2]*(b[0]*c[1]-b[1]*c[0]))/6;
  },0);
}
function assertClosed(out:ReturnType<typeof evaluatePlanarCad>) {
  const edges=new Map<string,{count:number;balance:number}>();
  out.triangles.forEach(t=>t.forEach((a,i)=>{
    const b=t[(i+1)%3],key=[a,b].sort((a,b)=>a-b).join(',');
    const e=edges.get(key)??{count:0,balance:0};e.count++;e.balance+=a<b?1:-1;edges.set(key,e);
  }));
  for(const e of edges.values())expect(e).toEqual({count:2,balance:0});
  return out.vertices.length-edges.size+out.triangles.length;
}
describe('native straight-edge planar boundary v2',()=>{
  it('identifies the crossing edge when an otherwise open sketch closes', () => {
    const vertices: [number, number][] = [[0, 0], [2, 0], [0, 2], [2, 2]];
    expect(planarCrossingEdges(vertices, false)).toBeNull();
    expect(planarCrossingEdges(vertices, true)).toEqual([1, 3]);
    expect(() => evaluatePlanarCad({
      ...fixture, profile: { ...fixture.profile, outer: [...vertices, vertices[0]], holes: [] }, pockets: [],
    })).toThrow('outline: self-intersecting profile');
  });
  it('unifies the notched/opened/pocketed panel at .178 m³ with a closed oriented connected shell',()=>{
    const out=evaluatePlanarCad(fixture);
    expect(out.volumeM3).toBeCloseTo(.178,12);expect(meshVolume(out)).toBeCloseTo(.178,12);
    expect(out.surfaceAreaM2).toBeCloseTo(4.45,12);
    expect(out.bounds).toEqual({min:[0,0,0],max:[2,1,.1]});
    // Independent triangle-edge incidence catches internal faces, open edges,
    // wrong orientation and mismatched subdivisions, not just nonempty output.
    const edges=new Map<string,{count:number;balance:number}>();
    out.triangles.forEach(t=>t.forEach((a,i)=>{
      const b=t[(i+1)%3],key=[a,b].sort((a,b)=>a-b).join(',');
      const row=edges.get(key)??{count:0,balance:0};row.count++;row.balance+=a<b?1:-1;edges.set(key,row);
    }));
    for(const row of edges.values())expect(row).toEqual({count:2,balance:0});
    out.halfEdges.forEach((e,i)=>{const twin=out.halfEdges[e.twin];expect(twin.twin).toBe(i);expect([twin.to,twin.from]).toEqual([e.from,e.to]);});
    // One through-opening: genus1, Euler characteristic0.
    expect(out.vertices.length-edges.size+out.triangles.length).toBe(0);
    expect(new Set(out.faces.map(f=>f.featureId))).toEqual(new Set(['outline','opening','pocket']));
  });
  it('normalizes winding without changing geometry or overwriting the supplied recipe',()=>{
    const raw=structuredClone(fixture),reversed={...raw,profile:{...raw.profile,outer:[...raw.profile.outer].reverse()}};
    const a=evaluatePlanarCad(raw),b=evaluatePlanarCad(reversed);
    expect(meshVolume(b)).toBeCloseTo(meshVolume(a),12);expect(b.volumeM3).toBeCloseTo(.178,12);
    expect(raw).toEqual(fixture);expect(b.featureIds).toEqual(a.featureIds);
  });
  it('uses an oriented metric workplane once, retaining volume under rotation and translation',()=>{
    const out=evaluatePlanarCad({...fixture,workplane:{origin:[10,5,3],u:[0,0,-1],v:[0,1,0]}});
    expect(out.bounds).toEqual({min:[10,5,1],max:[10.1,6,3]});
    expect(meshVolume(out)).toBeCloseTo(.178,10);expect(out.surfaceAreaM2).toBeCloseTo(4.45,12);
  });
  it('keeps logical feature IDs through a pocket-depth edit while the mesh changes',()=>{
    const a=evaluatePlanarCad(fixture),b=evaluatePlanarCad({...fixture,revision:1,pockets:[{...fixture.pockets[0],depth:.025}]});
    expect(b.featureIds).toEqual(a.featureIds);expect(b.volumeM3).toBeCloseTo(.181,12);
    expect(b.vertices).not.toEqual(a.vertices);
  });
  it('supports the former oblique-edge refusal as a measured trapezoid, not a silent approximation',()=>{
    const out=evaluatePlanarCad({...fixture,profile:{...fixture.profile,outer:[[0,0],[2,0],[1,1],[0,1],[0,0]]}});
    expect(out.volumeM3).toBeCloseTo(.138,12);expect(meshVolume(out)).toBeCloseTo(.138,12);
    expect(out.surfaceAreaM2).toBeCloseTo(2.88+(4+Math.SQRT2)*.1+.1+.07,12);
    expect(assertClosed(out)).toBe(0);
  });
  it('extrudes a three-edge profile into a closed triangular prism',()=>{
    const out=evaluatePlanarCad({...fixture,profile:{id:'triangle',outer:[[0,0],[2,0],[0,1],[0,0]],holes:[]},pockets:[]});
    expect(out.volumeM3).toBeCloseTo(.1,12);expect(meshVolume(out)).toBeCloseTo(.1,12);
    expect(out.surfaceAreaM2).toBeCloseTo(2+(3+Math.sqrt(5))*.1,12);
    expect(assertClosed(out)).toBe(2);
  });
  it.each([17,33,61,90,147])('preserves the notched/opened/pocketed geometry when its sketch rotates %d degrees',angle=>{
    const rad=angle*Math.PI/180,c=Math.cos(rad),s=Math.sin(rad);
    const rotate=(loop:number[][])=>loop.map(([x,y])=>[c*x-s*y,s*x+c*y]);
    const out=evaluatePlanarCad({...fixture,profile:{...fixture.profile,outer:rotate(fixture.profile.outer),holes:fixture.profile.holes.map(h=>({...h,loop:rotate(h.loop)}))},
      pockets:fixture.pockets.map(p=>({...p,loop:rotate(p.loop)}))});
    expect(out.volumeM3).toBeCloseTo(.178,12);expect(meshVolume(out)).toBeCloseTo(.178,12);
    expect(out.surfaceAreaM2).toBeCloseTo(4.45,12);expect(assertClosed(out)).toBe(0);
  });
  it('connects eight disjoint holes without duplicate bridge edges or disconnected solids',()=>{
    const holes=Array.from({length:8},(_,i)=>({id:`hole-${i}`,loop:rectangle(.3+(i%3)*1.1,.3+Math.floor(i/3)*1.1,.4,.3)}));
    const out=evaluatePlanarCad({...fixture,profile:{id:'outline',outer:rectangle(0,0,4,4),holes},pockets:[]});
    expect(out.volumeM3).toBeCloseTo((16-8*.12)*.1,12);expect(meshVolume(out)).toBeCloseTo(out.volumeM3,12);
    expect(assertClosed(out)).toBe(-14);
  });
  it.each([
    ['open profile',{profile:{...fixture.profile,outer:fixture.profile.outer.slice(0,-1)}}],
    ['unsupported curve record',{profile:{...fixture.profile,outer:[[0,0],[2,0],{arc:{center:[1,1],radius:1}},[0,1],[0,0]]}}],
    ['self-intersection',{profile:{...fixture.profile,outer:[[0,0],[2,0],[2,1],[1,1],[1,-1],[0,-1],[0,0]]}}],
    ['excessive depth',{pockets:[{...fixture.pockets[0],depth:.1}]}],
    ['negative depth',{pockets:[{...fixture.pockets[0],depth:-.1}]}],
    ['hole outside host',{profile:{...fixture.profile,holes:[{id:'outside',loop:rectangle(1.8,.9,.3,.3)}]}}],
    ['tangent pocket',{pockets:[{id:'pocket',loop:rectangle(0,.1,.2,.2),depth:.05}]}],
    ['pocket overlaps hole',{pockets:[{id:'pocket',loop:rectangle(.4,.3,.2,.2),depth:.05}]}],
    ['nonmetric basis',{workplane:{...fixture.workplane,u:[2,0,0]}}],
    ['duplicate feature identity',{extrusion:{...fixture.extrusion,id:'outline'}}],
    ['nonfinite geometry',{extrusion:{...fixture.extrusion,distance:NaN}}],
  ])('refuses %s while leaving the previous successful evaluation unchanged',(_label,patch)=>{
    const prior=evaluatePlanarCad(fixture);
    expect(()=>evaluatePlanarCad({...fixture,...patch})).toThrow();
    expect(evaluatePlanarCad(fixture)).toEqual(prior);
  });
  it('preserves the existing v1 evaluator and .200→.180 box-cut fixture',()=>{
    const spec=proposeCadPart('panel width 2 m depth 0.1 m height 1 m');
    const before=constructCadPart(spec);
    const after=constructCadPart({...spec,components:[{...spec.components[0],subtract:[{center:{x:0,y:0,z:0},size:{width:.4,height:.5,depth:.1}}]}]});
    expect(before.volumeM3).toBeCloseTo(.2,12);expect(after.volumeM3).toBeCloseTo(.18,12);
    expect(before.spec.version).toBe(1);
  });
  it('rejects a valid but over-budget sketch before allocating a boundary grid',()=>{
    const staircase=(x:number,y:number)=>{
      const points=[[x,y]];
      for(let i=1;i<=30;i++)points.push([x+i*.1,y+(i-1)*.1],[x+i*.1,y+i*.1]);
      return [...points,[x,y+3],[x,y]];
    };
    const holes=Array.from({length:8},(_,i)=>({id:`opening-${i}`,loop:staircase(1+i*4.001,1+i*4.003)}));
    expect(()=>evaluatePlanarCad({...fixture,profile:{...fixture.profile,outer:rectangle(0,0,40,40),holes},pockets:[]})).toThrow(/budget/);
  });
});
