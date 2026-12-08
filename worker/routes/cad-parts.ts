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
const routes=new Hono<AppEnv>();
const base='/api/scenes/:id/cad-parts';
routes.use(`${base}/*`,bodyLimit({maxSize:128*1024,onError:c=>c.json({error:"Parametric specifications can be at most 128 KiB"},413)}));
const inputSchema=z.union([z.object({spec:cadPartSchema}).strict(),z.object({description:z.string().trim().min(1).max(4000)}).strict()]);
async function construct(c:{env:AppEnv['Bindings'];get(k:'userId'):string;req:{param(k:string):string;json():Promise<unknown>}}){
 await ownedScene(c.env.DB,c.req.param('id'),c.get('userId'));
 const input=await parseBody(await c.req.json().catch(()=>null),inputSchema);
 try{return constructCadPart('spec'in input?input.spec:proposeCadPart(input.description));}
 catch(e){throw badRequest(e instanceof Error?e.message:'Invalid parametric part');}
}
routes.post(`${base}/preview`,async c=>c.json({...await construct(c),execution:{engine:'restricted-box-brep-v1',providerCalls:0,costCredits:0,appliedToScene:false}}));
routes.post(`${base}/step`,async c=>{
 const result=await construct(c);
 const body=stepFile({name:result.spec.name,primitives:result.solids,timestamp:new Date().toISOString(),description:`Custom restricted parametric part; source=${result.spec.source.kind}; assumed=${result.spec.source.assumed}; dimensional/fabrication review required`,geometryDescription:'Restricted custom parametric solids; unreviewed dimensional source, millimetres, CAD Z up'});
 return c.body(body,200,{'Content-Type':'model/step','Content-Disposition':'attachment; filename="custom-parametric-part.step"','Cache-Control':'private, no-store'});
});
export default routes;
