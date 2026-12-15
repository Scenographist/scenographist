import {describe,it,expect} from 'vitest';
import {assemblyFixture} from '../../shared/native-cad/assembly-fixture';
import {nativeStepAxes,nativeStepBundle,nativeStepPoint} from '../services/export/native-step';
const time='2026-12-15T12:00:00Z';
describe('native STEP assembly port',()=>{
  it('reuses two definitions for three part occurrences and retains nested identity despite duplicate names',async()=>{
    const b=await nativeStepBundle(assemblyFixture,time);
    expect(b.step.match(/MANIFOLD_SOLID_BREP\(/g)).toHaveLength(2);
    expect(b.step.match(/NEXT_ASSEMBLY_USAGE_OCCURRENCE\(/g)).toHaveLength(4);
    expect(b.step.match(/CYLINDRICAL_SURFACE\(/g)).toHaveLength(1);
    expect(b.manifest.definitions).toHaveLength(2);
    expect(b.manifest.occurrences.filter(n=>n.definitionId==='panel-def').map(n=>[n.id,n.parentId,n.name])).toEqual([['panel-a','rig','Panel'],['panel-b','rotated-group','Panel']]);
    expect(b.manifest.occurrences.find(n=>n.id==='panel-b')!.translationMm).toEqual([250,1500,750]);
    expect(b.manifest.source.frozenTake).toBe(false);
    expect(b.manifest.fidelity).toBe('unreviewed');
  });
  it('converts a position once and conjugates the full orientation rather than swapping Euler angles',()=>{
    expect(nativeStepPoint([.25,.75,1.5])).toEqual([250,1500,750]);
    const ry=nativeStepAxes([0,90,0]);expect(ry.x[0]).toBeCloseTo(0,14);expect(ry.x[1]).toBeCloseTo(-1,14);expect(ry.z).toEqual([0,0,1]);
    const mixed=nativeStepAxes([20,30,40]);
    expect(mixed.x).toEqual(expect.arrayContaining([expect.any(Number)]));
    expect(mixed.x[0]).toBeCloseTo(.6634139481689384,13);
    expect(mixed.x[1]).toBeCloseTo(-.5,13);
    expect(mixed.z[0]).toBeCloseTo(-.4730214584403612,13);
    expect(mixed.z[2]).toBeCloseTo(.8297694655894313,13);
  });
  it('reopens the bundled editable recipe with stable feature IDs and deterministic STEP/digests',async()=>{
    const b=await nativeStepBundle(assemblyFixture,time),again=await nativeStepBundle(JSON.parse(b.recipe),time);
    expect(again).toEqual(b);
    expect(b.step).toContain("'panel-def:offset-bore'");
    const changed=structuredClone(assemblyFixture);changed.revision++;const panel=changed.definitions[1].recipe;if(panel.version!==3||panel.kind!=='plate-bore')throw new Error('fixture');panel.bore.center[0]=.06;panel.revision++;
    const next=await nativeStepBundle(changed,time);
    expect(next.manifest.recipeSha256).not.toBe(b.manifest.recipeSha256);
    expect(next.manifest.stepSha256).not.toBe(b.manifest.stepSha256);
    expect(next.manifest.occurrences.map(n=>n.id)).toEqual(b.manifest.occurrences.map(n=>n.id));
  });
  for(const [label,mutate] of [
    ['missing definition',(x:typeof assemblyFixture)=>{x.nodes[2].definitionId='absent';}],
    ['duplicate instance',(x:typeof assemblyFixture)=>{x.nodes[2].id=x.nodes[1].id;}],
    ['part used as parent',(x:typeof assemblyFixture)=>{x.nodes[4].parentId='panel-a';}],
    ['cycle',(x:typeof assemblyFixture)=>{x.nodes[3].parentId='rotated-group';}],
    ['unplaced root required',(x:typeof assemblyFixture)=>{x.nodes[0].rotation[1]=90;}],
    ['tangent bore',(x:typeof assemblyFixture)=>{const p=x.definitions[1].recipe;if(p.version===3&&p.kind==='plate-bore')p.bore.radius=.2;}],
  ] as const)it(`refuses ${label} before producing output`,async()=>{const x=structuredClone(assemblyFixture);mutate(x);await expect(nativeStepBundle(x,time)).rejects.toThrow();});
});
