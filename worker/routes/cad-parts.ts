/** Owner-only, free deterministic CAD preview/export. Never runs generated code. */
import {Hono} from 'hono';
import {bodyLimit} from 'hono/body-limit';
import {z} from 'zod';
import type {AppEnv} from '../env';
import {ownedScene,sceneRequest} from '../services/scene';
import {cadApplySchema} from '../../shared/native-cad/saved';
import {badRequest} from '../lib/errors';
import {parseBody} from './projects';
import {cadPartSchema,constructCadPart,proposeCadPart} from '../../shared/cad-part';
import {checkFabrication,fabricationInputSchema} from '../../shared/native-cad/fabrication';
import {stepFile} from '../services/buildsheet/step';
import {evaluatePlanarCad,planarBudgetProblem,planarCadSchema} from '../../shared/native-cad/planar';
import {evaluateAnalyticCad,analyticCadSchema} from '../../shared/native-cad/analytic';
import {nativeCadGlb} from '../services/export/native-cad-glb';
import {frozenCadStep} from '../services/export/cad-take-step';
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
/** The body, refused by the name of the feature when its recipe is too large. The schemas below only say it is invalid. */
async function recipeBody(c:{req:{json():Promise<unknown>}}){
 const body=await c.req.json().catch(()=>null),problem=planarBudgetProblem((body as {spec?:unknown}|null)?.spec);
 if(problem)throw badRequest(problem);
 return body;
}
async function constructNative(c:Parameters<typeof construct>[0]) {
 await ownedScene(c.env.DB,c.req.param('id'),c.get('userId'));
 const input=await parseBody(await recipeBody(c),nativeInputSchema);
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
  const input = await parseBody(await recipeBody(c), z.object({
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
 // stepFile puts the piece's z on file Y. These parts are in the right-handed Y-up scene frame, so -z keeps their hand.
 const body=stepFile({name:result.spec.name,primitives:result.solids.map(s=>({...s,center:{...s.center,z:-s.center.z}})),timestamp:new Date().toISOString(),description:`Custom restricted parametric part; source=${result.spec.source.kind}; assumed=${result.spec.source.assumed}; dimensional/fabrication review required`,geometryDescription:'Restricted custom parametric solids; unreviewed dimensional source, millimetres, CAD Z up, X=x Y=-z Z=y'});
 return c.body(body,200,{'Content-Type':'model/step','Content-Disposition':'attachment; filename="custom-parametric-part.step"','Cache-Control':'private, no-store'});
});
routes.post(`${base}/apply`, async c => {
  const input = await parseBody(await recipeBody(c), cadApplySchema);
  return sceneRequest(c.env, c.get('userId'), c.req.param('id'), '/cad-apply', 'POST', input);
});
routes.get(`${base}/:objectId/history`, async c => {
  const sceneId = c.req.param('id');
  await ownedScene(c.env.DB, sceneId, c.get('userId'));
  const rows = await c.env.DB.prepare(
    'SELECT receipt FROM cad_operations WHERE scene_id = ? AND object_id = ? ORDER BY scene_revision DESC LIMIT 30',
  ).bind(sceneId, c.req.param('objectId')).all<{receipt: string}>();
  return c.json(rows.results.map(row => JSON.parse(row.receipt)));
});
routes.get('/api/takes/:id/native-cad/step', async c => {
  // ?writer=1 writes the mirrored file an earlier release gave for this take, to compare with one already delivered.
  const writer = c.req.query('writer') ?? '2';
  if (writer !== '1' && writer !== '2') throw badRequest('writer must be 1 or 2');
  const bytes = await frozenCadStep(c.env, c.get('userId'), c.req.param('id'), writer === '1' ? 1 : 2);
  return c.body(Uint8Array.from(bytes), 200, {
    'Content-Type': 'application/zip',
    'Content-Disposition': 'attachment; filename="frozen-native-assembly.zip"',
    'Cache-Control': 'private, no-store',
  });
});
export default routes;
