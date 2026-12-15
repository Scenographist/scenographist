import {describe,expect,it} from 'vitest';
import {createHash} from 'node:crypto';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {Box3,Mesh} from 'three';
import {validateBytes} from 'gltf-validator';
import {evaluatePlanarCad} from '../../../shared/native-cad/planar';
import {evaluateAnalyticCad} from '../../../shared/native-cad/analytic';
import {nativeCadGlb} from '../../../worker/services/export/native-cad-glb';
import {glbJson,glbParts} from '../../../shared/glb-parts';
const plane={origin:[0,0,0],u:[1,0,0],v:[0,1,0]};
const panel={version:2,units:'m',id:'panel',revision:0,tolerance:1e-7,workplane:plane,
  profile:{id:'outline',outer:[[0,0],[2,0],[0,1],[0,0]],holes:[]},extrusion:{id:'thickness',distance:.1},pockets:[]};
const bore={version:3,units:'m',id:'plate',revision:0,tolerance:1e-7,workplane:plane,kind:'plate-bore',width:.5,height:.4,thickness:.02,
  bore:{id:'offset-hole',center:[.05,0],radius:.1},chordError:.001,maximumSegments:4096};
describe('native CAD GLB display export',()=>{
  it.each(['panel','bore'] as const)('validates and independently decodes the %s with material slots, UVs, normals and metric bounds',async kind=>{
    const result=kind==='panel'?evaluatePlanarCad(panel):evaluateAnalyticCad(bore);
    const artifact=await nativeCadGlb(result);
    expect((await validateBytes(artifact.bytes,{})).issues.numErrors).toBe(0);
    expect(createHash('sha256').update(artifact.bytes).digest('hex')).toBe(artifact.meshSha256);
    expect(artifact.recipeSha256).toMatch(/^[a-f0-9]{64}$/);expect(artifact.errorBoundM).toBeLessThanOrEqual(artifact.requestedErrorM);
    const gltf=await new GLTFLoader().parseAsync(artifact.bytes.slice().buffer,'');
    const bounds=new Box3().setFromObject(gltf.scene);
    const expected=kind==='panel'?{min:[0,0,0],max:[2,1,.1]}:{min:[-.25,-.2,0],max:[.25,.2,.02]};
    bounds.min.toArray().forEach((v,i)=>expect(v).toBeCloseTo(expected.min[i],6));
    bounds.max.toArray().forEach((v,i)=>expect(v).toBeCloseTo(expected.max[i],6));
    let triangles=0;
    const featureIds:string[]=[];
    gltf.scene.traverse(o=>{
      if(!(o instanceof Mesh))return;
      const geometry=o.geometry,p=geometry.attributes.position,n=geometry.attributes.normal,uv=geometry.attributes.uv;
      triangles+=geometry.index!.count/3;expect(n.count).toBe(p.count);expect(uv.count).toBe(p.count);
      featureIds.push(o.userData.featureId);expect(o.userData.materialSlotId).toBe(`${o.userData.featureId}:surface`);
      for(let i=0;i<n.count;i++){expect(Math.hypot(n.getX(i),n.getY(i),n.getZ(i))).toBeCloseTo(1,6);expect(Number.isFinite(uv.getX(i))&&Number.isFinite(uv.getY(i))).toBe(true);}
      geometry.dispose();for(const material of Array.isArray(o.material)?o.material:[o.material])material.dispose();
    });
    expect(triangles).toBe(result.triangles.length);
    expect(new Set(glbParts(glbJson(artifact.bytes)).map(p=>p.sourcePath))).toEqual(new Set(featureIds.map(id=>`id:${encodeURIComponent(id)}`)));
  });
  it('reproduces exact bytes and separate source/mesh digests without a released-asset claim',async()=>{
    const a=await nativeCadGlb(evaluatePlanarCad(panel)),b=await nativeCadGlb(evaluatePlanarCad({...panel}));
    expect(b.bytes).toEqual(a.bytes);expect(b.meshSha256).toBe(a.meshSha256);expect(b.recipeSha256).toBe(a.recipeSha256);
    const changed=await nativeCadGlb(evaluatePlanarCad({...panel,revision:1,extrusion:{...panel.extrusion,distance:.2}}));
    expect(changed.meshSha256).not.toBe(a.meshSha256);expect(changed.recipeSha256).not.toBe(a.recipeSha256);
  });
  it('refuses display precision beyond Float32 capability rather than relaxing the requested tolerance',async()=>{
    const input={...panel,tolerance:1e-9,profile:{...panel.profile,outer:[[0,0],[2.123456789,0],[0,1],[0,0]]}};
    const saved=evaluatePlanarCad(input);
    await expect(nativeCadGlb(saved)).rejects.toThrow(/requested tolerance/);
    expect(evaluatePlanarCad(input)).toEqual(saved);
    const permitted=await nativeCadGlb(evaluatePlanarCad({...input,tolerance:1e-6}));
    expect(permitted.errorBoundM).toBeLessThanOrEqual(1e-6);
  });
});
