/** Owner-only, free deterministic CAD preview/export. Never runs generated code. */
import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {z} from 'zod';
import type {AppEnv} from '../env';
import {ownedScene} from '../services/scene';
import {badRequest} from '../lib/errors';
import {parseBody} from './projects';
import {cadPartSchema,constructCadPart,proposeCadPart} from '../../shared/cad-part';
import {stepFile} from '../services/buildsheet/step';
import {evaluatePlanarCad,planarCadSchema} from '../../shared/native-cad/planar';
import {evaluateAnalyticCad,analyticCadSchema} from '../../shared/native-cad/analytic';
import {nativeCadGlb} from '../services/export/native-cad-glb';
import {checkFabrication,fabricationInputSchema} from '../../shared/native-cad/fabrication';
const routes=new Hono<AppEnv>();
const base='/api/scenes/:id/cad-parts';
routes.use(`${base}/*`,bodyLimit({maxSize:128*1024,onError:c=>c.json({error:"Parametric specifications can be at most 128 KiB"},413)}));
const inputSchema=z.union([z.object({spec:cadPartSchema}).strict(),z.object({description:z.string().trim().min(1).max(4000)}).strict()]);
const nativeInputSchema=z.object({spec:z.union([planarCadSchema,analyticCadSchema])}).strict();
async function construct(c:{env:AppEnv['Bindings'];get(k:'userId'):string;req:{param(k:string):string;json():Promise<unknown>}}){
 await ownedScene(c.env.DB,c.req.param('id'),c.get('userId'));
 const input=await parseBody(await c.req.json().catch(()=>null),inputSchema);
 try{return constructCadPart('spec'in input?input.spec:proposeCadPart(input.description));}
 catch(e){throw badRequest(e instanceof Error?e.message:'Invalid parametric part');}
}
routes.post(`${base}/preview`,async c=>c.json({...await construct(c),execution:{engine:'restricted-box-brep-v1',providerCalls:0,costCredits:0,appliedToScene:false}}));
async function constructNative(c:Parameters<typeof construct>[0]) {
 await ownedScene(c.env.DB,c.req.param('id'),c.get('userId'));
 const input=await parseBody(await c.req.json().catch(()=>null),nativeInputSchema);
 try {return input.spec.version===2?evaluatePlanarCad(input.spec):evaluateAnalyticCad(input.spec);}
 catch(e) {throw badRequest(e instanceof Error?e.message:'Invalid native parametric part');}
}
/** Additive, free native preview. Deliberately separate from v1 STEP: the
 * historical flat writer cannot encode these connected/analytic boundaries. */
routes.post(`${base}/native-preview`,async c=>{
 const result=await constructNative(c);
 c.header('Cache-Control','private, no-store');
 return c.json({...result,notice:'Parametric preview only; review dimensions and fabrication before use.',execution:{engine:result.evaluator,providerCalls:0,costCredits:0,appliedToScene:false}});
});
routes.post(`${base}/fabrication-check`, async c => {
  await ownedScene(c.env.DB, c.req.param('id'), c.get('userId'));
  const input = await parseBody(await c.req.json().catch(() => null), z.object({
    spec: z.union([cadPartSchema, planarCadSchema, analyticCadSchema]),
    checks: fabricationInputSchema,
  }).strict());
  try {
    const part = input.spec.version === 1 ? constructCadPart(input.spec)
      : input.spec.version === 2 ? evaluatePlanarCad(input.spec) : evaluateAnalyticCad(input.spec);
    return c.json(checkFabrication(input.checks, part.volumeM3));
  } catch (error) {
    throw badRequest(error instanceof Error ? error.message : 'Invalid fabrication check');
  }
});
routes.post(`${base}/native-glb`,async c=>{
 const result=await constructNative(c);
 try {
  const artifact=await nativeCadGlb(result);
  return c.body(Uint8Array.from(artifact.bytes),200,{'Content-Type':'model/gltf-binary','Content-Disposition':'attachment; filename="native-cad-preview.glb"','Cache-Control':'private, no-store',
   'X-Scenographist-Recipe-Sha256':artifact.recipeSha256,'X-Scenographist-Mesh-Sha256':artifact.meshSha256});
 } catch(e) {throw badRequest(e instanceof Error?e.message:'Native GLB preview unavailable');}
});
routes.post(`${base}/step`,async c=>{
 const result=await construct(c);
 const body=stepFile({name:result.spec.name,primitives:result.solids,timestamp:new Date().toISOString(),description:`Custom restricted parametric part; source=${result.spec.source.kind}; assumed=${result.spec.source.assumed}; dimensional/fabrication review required`,geometryDescription:'Restricted custom parametric solids; unreviewed dimensional source, millimetres, CAD Z up'});
 return c.body(body,200,{'Content-Type':'model/step','Content-Disposition':'attachment; filename="custom-parametric-part.step"','Cache-Control':'private, no-store'});
});
export default routes;
