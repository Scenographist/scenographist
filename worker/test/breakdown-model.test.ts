import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { assistanceModel, overrideAssistanceModel, overrideRuntimePolicy, workersAiAllowedPolicy } from '../services/assistanceModels';
import { defaultBreakdownModel, BREAKDOWN_MODEL, BREAKDOWN_VISION_MODEL, BREAKDOWN_JSON_SCHEMA } from '../services/breakdown';
import type { Env } from '../env';
import type { Breakdown } from '../../shared/breakdown';
import cases from '../../evals/breakdown/cases.json';
const breakdown: Breakdown = { id:'fixture',projectId:'fixture',sceneId:null,brief:cases[0].brief,discipline:'stage',fixedDimensions:cases[0].fixedDimensions,referenceKeys:[],header:cases[0].response.header,rows:[],status:'working',modelId:BREAKDOWN_MODEL,durationMs:null,error:null,quotedCredits:1,createdAt:'',updatedAt:'',proposal:null };
// Request shape only: stand in an approved text model and a policy allowing its host (both refuse by default; see breakdown-model-list.test.ts).
let restore: () => void;
beforeAll(() => { const m = overrideAssistanceModel({ ...assistanceModel(BREAKDOWN_MODEL)!, status: 'available', retiredOn: null }), p = overrideRuntimePolicy(workersAiAllowedPolicy); restore = () => { m(); p(); }; });
afterAll(() => restore());
it('uses schema-bound text and guided vision requests with recorded responses only', async () => {
  const run = vi.fn(async (..._args: unknown[]) => ({response: JSON.stringify(cases[0].response)}));
  // Deliberately has no network-capable binding or credentials.
  const env = { AI: { run } } as unknown as Env;
  expect(await defaultBreakdownModel(env,breakdown,{model:BREAKDOWN_MODEL,images:[]})).toEqual(cases[0].response);
  expect(run.mock.calls[0].slice(0, 2)).toMatchObject([BREAKDOWN_MODEL,{max_tokens:4096,response_format:{type:'json_schema',json_schema:BREAKDOWN_JSON_SCHEMA}}]);
  expect(await defaultBreakdownModel(env,breakdown,{model:BREAKDOWN_VISION_MODEL,images:['data:image/png;base64,fixture']})).toEqual(cases[0].response);
  expect(run.mock.calls[1].slice(0, 2)).toMatchObject([BREAKDOWN_VISION_MODEL,{max_tokens:4096,guided_json:BREAKDOWN_JSON_SCHEMA,messages:[{role:'system'},{role:'user',content:[{type:'text'},{type:'image_url',image_url:{url:'data:image/png;base64,fixture'}}]}]}]);
});
it('reports malformed provider JSON as invalid output rather than a successful draft', async () => {
  const env = {AI:{run:vi.fn(async () => ({response:'{"truncated":'}))}} as unknown as Env;
  await expect(defaultBreakdownModel(env,breakdown,{model:BREAKDOWN_MODEL,images:[]})).rejects.toMatchObject({status:502});
});
