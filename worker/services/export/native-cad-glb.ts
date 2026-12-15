/** Ephemeral native CAD display export. Admission/release remains separate. */
import type {evaluatePlanarCad} from '../../../shared/native-cad/planar';
import type {evaluateAnalyticCad} from '../../../shared/native-cad/analytic';
import {canonicalJson,sha256Hex} from '../../../shared/export/take-publication';
import {packGlb} from './glb';
type NativeCad=ReturnType<typeof evaluatePlanarCad>|ReturnType<typeof evaluateAnalyticCad>;
type P3=[number,number,number];
const boundsOf=(points:number[][])=>{
  const min=[Infinity,Infinity,Infinity],max=[-Infinity,-Infinity,-Infinity];
  for(const p of points)for(let i=0;i<3;i++){min[i]=Math.min(min[i],p[i]);max[i]=Math.max(max[i],p[i]);}
  return {min,max};
};
export async function nativeCadGlb(result:NativeCad) {
  const triangleFeatures='featureByTriangle' in result?result.featureByTriangle:result.faces.flatMap(f=>Array.from({length:f.vertices.length-2},()=>f.featureId));
  if(triangleFeatures.length!==result.triangles.length)throw new Error('Native CAD feature/triangle mismatch');
  const groups=new Map<string,number[]>();
  triangleFeatures.forEach((id,i)=>{const g=groups.get(id)??[];g.push(i);groups.set(id,g);});
  const recipeSha256=await sha256Hex(canonicalJson(result.spec));
  const chunks:Uint8Array[]=[],views:object[]=[],accessors:object[]=[],meshes:object[]=[],nodes:object[]=[],materials:object[]=[];
  let length=0,maximumVertexErrorM=0;
  const append=(data:Float32Array|Uint16Array|Uint32Array,type:string,count:number,target:number,bounds?:{min:number[];max:number[]})=>{
    const padding=(4-length%4)%4;if(padding){chunks.push(new Uint8Array(padding));length+=padding;}
    const view=views.length,accessor=accessors.length;
    views.push({buffer:0,byteOffset:length,byteLength:data.byteLength,target});
    chunks.push(new Uint8Array(data.buffer));length+=data.byteLength;
    accessors.push({bufferView:view,componentType:data instanceof Float32Array?5126:data instanceof Uint16Array?5123:5125,type,count,...bounds});
    return accessor;
  };
  for(const [featureId,triangles] of Array.from(groups)) {
    const index=meshes.length;
    const points=triangles.flatMap(i=>result.triangles[i].map(v=>result.vertices[v]));
    const {min,max}=boundsOf(points);
    const center=min.map((v,k)=>(v+max[k])/2) as P3;
    const positions=new Float32Array(points.length*3),normals=new Float32Array(points.length*3),uv=new Float32Array(points.length*2);
    points.forEach((p,i)=>{
      const local=p.map((v,k)=>v-center[k]);positions.set(local,i*3);
      maximumVertexErrorM=Math.max(maximumVertexErrorM,Math.hypot(...local.map((v,k)=>v-positions[i*3+k])));
    });
    for(let i=0;i<points.length;i+=3) {
      const p=[0,1,2].map(j=>[positions[(i+j)*3],positions[(i+j)*3+1],positions[(i+j)*3+2]]);
      const a=p[1].map((v,k)=>v-p[0][k]),b=p[2].map((v,k)=>v-p[0][k]);
      const cross=[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]],size=Math.hypot(...cross);
      if(!(size>0)||!Number.isFinite(size))throw new Error('Native GLB preview precision collapses a triangle; use a local origin or larger display tolerance');
      const normal=cross.map(v=>v/size),drop=normal.map(Math.abs).indexOf(Math.max(...normal.map(Math.abs))),axes=[0,1,2].filter(k=>k!==drop);
      for(let j=0;j<3;j++) {
        normals.set(normal,(i+j)*3);
        uv.set(axes.map(k=>max[k]===min[k]?0:(points[i+j][k]-min[k])/(max[k]-min[k])),(i+j)*2);
      }
    }
    const bounds=boundsOf(Array.from({length:points.length},(_,i)=>[positions[i*3],positions[i*3+1],positions[i*3+2]]));
    const indices=points.length>65535?Uint32Array.from(points.map((_,i)=>i)):Uint16Array.from(points.map((_,i)=>i));
    meshes.push({name:featureId,primitives:[{attributes:{POSITION:append(positions,'VEC3',points.length,34962,bounds),NORMAL:append(normals,'VEC3',points.length,34962),TEXCOORD_0:append(uv,'VEC2',points.length,34962)},indices:append(indices,'SCALAR',points.length,34963),material:index}]});
    const globalId=`native:${result.spec.id}:${featureId}`;
    nodes.push({name:featureId,mesh:index,translation:center,extras:{id:globalId,featureId:globalId,localFeatureId:featureId,parentFeatureId:`native:${result.spec.id}`,materialSlotId:`${globalId}:surface`}});
    materials.push({name:`${globalId}:surface`,pbrMetallicRoughness:{baseColorFactor:[.6,.6,.6,1],metallicFactor:0,roughnessFactor:.8}});
  }
  const tessellation='tessellation' in result?result.tessellation:null;
  const errorBoundM=maximumVertexErrorM+(tessellation?.chordErrorM??0),requestedErrorM=tessellation?.requestedChordErrorM??result.spec.tolerance;
  if(errorBoundM>requestedErrorM)throw new Error('Native GLB display cannot meet the requested tolerance; use a local origin or larger display-error budget');
  const json={asset:{version:'2.0',generator:'scenographist.native-cad-glb/v1'},scene:0,scenes:[{nodes:[0]}],
    nodes:[{name:result.spec.id,children:nodes.map((_,i)=>i+1),extras:{id:`native:${result.spec.id}`}},...nodes],meshes,materials,
    buffers:[{byteLength:length}],bufferViews:views,accessors,
    extras:{units:'m',upAxis:'Y',handedness:'right',recipeSha256,evaluator:result.evaluator,sourceRevision:result.spec.revision,
      provenance:'authored',fidelity:'unreviewed',maximumVertexErrorM,errorBoundM,requestedErrorM}};
  const binary=new Uint8Array(length);let offset=0;chunks.forEach(c=>{binary.set(c,offset);offset+=c.length;});
  const bytes=packGlb(json,binary);
  return {bytes,recipeSha256,meshSha256:await sha256Hex(bytes),maximumVertexErrorM,errorBoundM,requestedErrorM};
}
