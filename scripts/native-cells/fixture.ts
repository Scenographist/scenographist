/** Port-level deterministic lifecycle readback. Not a wire/device benchmark. */
import {writeFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {NativeCellLoader} from '../../client/src/lib/native-cell-loader';
import {transitionFixture} from '../../tests/fixtures/native-cells/transition';
import {GLTFLoader} from 'three/examples/jsm/loaders/GLTFLoader.js';
import {Mesh} from 'three';
import {validateBytes} from 'gltf-validator';
const f=await transitionFixture(),reads:string[]=[],disposals=new Map<string,number>();
let decodedTriangles=0;
for(const bytes of f.bytes)assert.equal((await validateBytes(bytes,{})).issues.numErrors,0);
const loader=new NativeCellLoader(f.manifest,{projectId:'project-a',maximumConcurrent:2,maximumPayloadBytes:40*1024,
  readAuthorized:async(projectId,asset)=>{assert.equal(projectId,'project-a');reads.push(asset.sha256);return f.data.get(asset.sha256)!.slice();},
  decode:async(bytes,asset)=>{
    const gltf=await new GLTFLoader().parseAsync(bytes.slice().buffer,'');
    gltf.scene.traverse(o=>{if(o instanceof Mesh)decodedTriangles+=(o.geometry.index?.count??o.geometry.attributes.position.count)/3;});
    return {dispose(){
      gltf.scene.traverse(o=>{if(o instanceof Mesh){o.geometry.dispose();for(const m of Array.isArray(o.material)?o.material:[o.material])m.dispose();}});
      disposals.set(asset.sha256,(disposals.get(asset.sha256)??0)+1);
    }};
  },
});
loader.select(['a']);const a=await loader.settled();
loader.select(['b']);const b=await loader.settled();
assert.equal(b.deliveredPayloadBytes,60*1024);
assert.equal(reads.filter(id=>id===f.assets[0].sha256).length,1);
assert.equal(decodedTriangles,36);
assert.ok(b.peakActiveRequests<=2);assert.ok(b.peakReservedPayloadBytes<=40*1024);
assert.equal(disposals.get(f.assets[1].sha256),1);assert.equal(disposals.get(f.assets[0].sha256),undefined);
loader.dispose();loader.dispose();
for(const asset of f.assets)assert.equal(disposals.get(asset.sha256),1);
const report={contract:'scenographist.native-cell-port-fixture/v1',
  assets:f.assets.map(({sha256,byteLength})=>({sha256,byteLength})),
  before:a,after:b,readCount:reads.length,disposalCounts:Array.from(disposals,([sha256,count])=>({sha256,count})),
  transport:'synthetic authorized-read port',decoder:'Three GLTFLoader',decodedTriangles,validatedGlbs:3,
  wireBytesMeasured:false,gpuMemoryMeasured:false,viewportIntegration:false,hardwareAcceptance:false};
const text=JSON.stringify(report,null,2)+'\n';
if(process.argv[2])await writeFile(process.argv[2],text);
console.log(text);
