import {describe,expect,it} from 'vitest';
import {parseNativeCells,cellsAtPoint} from '../../shared/native-cells/manifest';
import {transitionFixture} from '../../tests/fixtures/native-cells/transition';
import {glbJson,glbParts} from '../../shared/glb-parts';
const bounds=(a:number,b:number)=>({min:[a,0,0],max:[b,10,10]});
const manifest={version:1,projectId:'project-a',worldId:'world',worldRevision:0,frame:'metres/Y-up/right-handed',
  assets:[{sha256:'a'.repeat(64),byteLength:1024,key:'users/synthetic/cell.glb'}],
  objects:[{id:'instance',name:'Spanning instance',bounds:bounds(9,11)}],
  cells:[{id:'a',bounds:bounds(0,10),objectIds:['instance'],assetDigests:['a'.repeat(64)]},{id:'b',bounds:bounds(10,20),objectIds:['instance'],assetDigests:['a'.repeat(64)]}]};
describe('native-cell producer manifest in the Worker runtime',()=>{
  it('retains one instance identity across both half-open cells',()=>{
    const m=parseNativeCells(manifest);expect(m.objects).toHaveLength(1);
    expect(cellsAtPoint(m,[10,5,5])).toEqual(['b']);
    expect(m.cells.every(c=>c.objectIds[0]===m.objects[0].id)).toBe(true);
  });
  it('refuses missing integrity references, duplicate IDs, URL locators and missing cross-cell summaries',()=>{
    for(const patch of [
      {assets:[]},{objects:[...manifest.objects,...manifest.objects]},
      {assets:[{...manifest.assets[0],key:'https://untrusted.test/file.glb'}]},
      {cells:[{...manifest.cells[0],objectIds:[]},manifest.cells[1]]},
    ])expect(()=>parseNativeCells({...manifest,...patch})).toThrow();
  });
  it('builds exact 10/20/30KiB GLB payloads with the same stable IDs as unloaded summaries',async()=>{
    const f=await transitionFixture();
    expect(f.bytes.map(b=>b.length)).toEqual([10240,20480,30720]);
    f.bytes.forEach((bytes,i)=>{
      const parts=glbParts(glbJson(bytes));expect(parts).toHaveLength(1);
      expect(parts[0].sourcePath).toBe(`id:${f.manifest.objects[i].id}`);
      expect(parts[0].min).toEqual(f.manifest.objects[i].bounds.min);
      expect(parts[0].max).toEqual(f.manifest.objects[i].bounds.max);
    });
  });
});
