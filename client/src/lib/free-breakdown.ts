import { z } from 'zod';
import { shownAccount } from './shown-account';
import { manualBreakdownSchema, deterministicBreakdownSchema, breakdownSchema, type Breakdown } from '@shared/breakdown';
export const freeBreakdownRequestSchema = z.discriminatedUnion('method', [
  z.object({method:z.literal('manual'),input:manualBreakdownSchema}).strict(),
  z.object({method:z.literal('deterministic'),input:deterministicBreakdownSchema}).strict(),
]);
export type FreeBreakdownRequest = z.infer<typeof freeBreakdownRequestSchema>;
export class FreeDraftError extends Error {
  constructor(message:string, readonly uncertain:boolean) { super(message); }
}
/** Time-bounded, free authoring transport. Aborting cannot undo a committed
 * draft, so uncertain outcomes keep the same UUID and immutable body. */
export async function createFreeBreakdown(request:FreeBreakdownRequest, signal:AbortSignal = AbortSignal.timeout(20_000), account?:string):Promise<Breakdown> {
  let response:Response;
  try { response = await fetch(`/api/breakdowns/${request.method}`,{method:'POST',credentials:'include',headers:{'Content-Type':'application/json',...shownAccount(account)},body:JSON.stringify(request.input),signal}); }
  catch { throw new FreeDraftError('Draft acknowledgement was interrupted or timed out. Retry the original request to recover it.',true); }
  const body = await response.json().catch(()=>null);
  if (!response.ok) throw new FreeDraftError(body?.error ?? `Draft could not be read (${response.status})`,response.status>=500);
  const parsed = breakdownSchema.strip().safeParse(body);
  if (!parsed.success || parsed.data.projectId !== request.input.projectId) throw new FreeDraftError('Draft acknowledgement was incomplete. Retry to recover it.',true);
  return parsed.data;
}
