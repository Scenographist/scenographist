import {describe,it,expect} from 'vitest';
import {assemblyFixture,handedStepFixture} from '../../shared/native-cad/assembly-fixture';
import {TEMPLATES} from '../services/buildsheet/templates';
import cases from '../../scripts/export-validation/template-cases.json';
import recorded from '../../scripts/intelligence/fixtures/int-09/native/manifest.json';
import {nativeStepAxes,nativeStepBundle,nativeStepPoint,nativeStepZipBundle} from '../services/export/native-step';
import {unzipSync,strFromU8} from 'fflate';
const time='2026-12-15T12:00:00Z';
describe('native STEP assembly port',()=>{
  it('reuses two definitions for three part occurrences and retains nested identity despite duplicate names',async()=>{
    const b=await nativeStepBundle(assemblyFixture,time);
    expect(b.step.match(/MANIFOLD_SOLID_BREP\(/g)).toHaveLength(2);
    expect(b.step.match(/NEXT_ASSEMBLY_USAGE_OCCURRENCE\(/g)).toHaveLength(4);
    expect(b.step.match(/CYLINDRICAL_SURFACE\(/g)).toHaveLength(1);
    expect(b.manifest.definitions).toHaveLength(2);
    expect(b.manifest.occurrences.filter(n=>n.definitionId==='panel-def').map(n=>[n.id,n.parentId,n.name])).toEqual([['panel-a','rig','Panel'],['panel-b','rotated-group','Panel']]);
    expect(b.manifest.occurrences.find(n=>n.id==='panel-b')!.translationMm).toEqual([250,-1500,750]);
    expect(b.manifest.source.frozenTake).toBe(false);
    expect(b.manifest.fidelity).toBe('unreviewed');
  });
  it('converts a position once and conjugates the full orientation rather than swapping Euler angles',()=>{
    expect(nativeStepPoint([.25,.75,1.5])).toEqual([250,-1500,750]);
    const ry=nativeStepAxes([0,90,0]);expect(ry.x[0]).toBeCloseTo(0,14);expect(ry.x[1]).toBeCloseTo(1,14);expect(ry.z).toEqual([0,0,1]);
    const mixed=nativeStepAxes([20,30,40]);
    expect(mixed.x).toEqual(expect.arrayContaining([expect.any(Number)]));
    expect(mixed.x[0]).toBeCloseTo(.6634139481689384,13);
    expect(mixed.x[1]).toBeCloseTo(.5,13);
    expect(mixed.z[0]).toBeCloseTo(-.4730214584403612,13);
    expect(mixed.z[2]).toBeCloseTo(.8297694655894313,13);
  });
  it('keeps the hand of a part: the foot of a left-hand hook points to scene +z, file -Y',async()=>{
    const corners=(step:string)=>Array.from(step.matchAll(/VERTEX_POINT\('',(#\d+)\)/g),([,ref])=>
      new RegExp(`${ref}=CARTESIAN_POINT\\(''\\s*,\\(([^)]*)\\)\\)`).exec(step)![1].split(',').map(Number));
    const now=corners((await nativeStepBundle(handedStepFixture,time)).step),before=corners((await nativeStepBundle(handedStepFixture,time,1)).step);
    expect(now).toHaveLength(20);
    expect([Math.min(...now.map(p=>p[1])),Math.max(...now.map(p=>p[1]))]).toEqual([-1000,0]);
    expect(before).toEqual(now.map(([x,y,z])=>[x,y===0?0:-y,z]));
  });
  it('still writes the file an earlier release gave',async()=>{
    const {step,manifest}=await nativeStepBundle(assemblyFixture,time,1);
    expect(manifest.stepSha256).toBe(recorded.stepSha256);
    expect(manifest).toEqual(recorded);
    expect(step).toContain('native STEP/v1');
    expect((await nativeStepBundle(assemblyFixture,time)).manifest).toMatchObject({writer:2,axes:'X=x,Y=-z,Z=y',handedness:'right'});
  });
  it('has no build-sheet template with a left and a right hand, so its front-to-back axis cannot mirror one',()=>{
    expect(new Set(cases.map(c=>c.kind))).toEqual(new Set(Object.keys(TEMPLATES)));
    for(const sample of cases){
      const {primitives}=TEMPLATES[sample.kind]({...sample,material:'plywood'}),middle=(Math.min(...primitives.map(p=>p.center.x-p.size.width/2))+Math.max(...primitives.map(p=>p.center.x+p.size.width/2)))/2;
      const boxes=(flip:boolean)=>primitives.map(({center:c,size:s})=>[flip?2*middle-c.x:c.x,c.y,c.z,s.width,s.height,s.depth].map(n=>(n+0).toFixed(9)).join()).sort();
      expect(boxes(true)).toEqual(boxes(false));
    }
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
  it('packages only STEP, editable recipe and the honest revision/identity manifest with deterministic bytes',async()=>{
    const a=await nativeStepZipBundle(assemblyFixture,time),b=await nativeStepZipBundle(assemblyFixture,time);
    expect(a.archiveSha256).toBe(b.archiveSha256);
    const files=unzipSync(a.bytes);expect(Object.keys(files).sort()).toEqual(['assembly.step','manifest.json','recipe.json']);
    expect(strFromU8(files['assembly.step'])).toBe(a.step);
    expect(JSON.parse(strFromU8(files['recipe.json']))).toEqual(assemblyFixture);
    expect(JSON.parse(strFromU8(files['manifest.json']))).toEqual(a.manifest);
  });
  it('refuses a zoneless timestamp and warns explicitly about ASCII-only STEP display labels',async()=>{
    await expect(nativeStepBundle(assemblyFixture,'2026-12-15T12:00:00')).rejects.toThrow('zoned timestamp');
    const input=structuredClone(assemblyFixture);input.nodes[2].name='Panneau été';
    const b=await nativeStepBundle(input,time);expect(b.manifest.notices.some(n=>n.includes('Unicode'))).toBe(true);
    expect(JSON.parse(b.recipe).nodes[2].name).toBe('Panneau été');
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
