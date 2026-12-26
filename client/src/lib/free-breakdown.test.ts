import { afterEach, expect, it, vi } from 'vitest';
import { createFreeBreakdown, type FreeBreakdownRequest } from './free-breakdown';
afterEach(()=>vi.unstubAllGlobals());
const request:FreeBreakdownRequest={method:'deterministic',input:{projectId:'owned',requestId:'668b9567-4997-4152-9bb7-771330e6316e',brief:'Room | set | 1 | 3m x 3m x 3m | wood',discipline:'stage'}};
it('network interruption or an aborted deadline is uncertain and preserves the same original UUID/body for retry',async()=>{
  const fetcher=vi.fn().mockRejectedValue(new DOMException('aborted','AbortError'));vi.stubGlobal('fetch',fetcher);
  const controller=new AbortController();controller.abort();
  for(let retry=0;retry<2;retry++) await expect(createFreeBreakdown(request,controller.signal)).rejects.toMatchObject({uncertain:true});
  expect(fetcher.mock.calls[0][1].body).toBe(fetcher.mock.calls[1][1].body);
  expect(JSON.parse(fetcher.mock.calls[0][1].body).requestId).toBe(request.input.requestId);
});
it('a malformed successful acknowledgement is uncertain; validation refusal is actionable',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(Response.json({id:'wrong',projectId:'owned'})).mockResolvedValueOnce(Response.json({error:'Missing scale'},{status:422})));
  await expect(createFreeBreakdown(request)).rejects.toMatchObject({uncertain:true});
  await expect(createFreeBreakdown(request)).rejects.toMatchObject({uncertain:false,message:'Missing scale'});
});
it('names the account the page shows, so the Worker can refuse another one', async () => {
  const sent = vi.fn().mockResolvedValue(new Response(JSON.stringify({error:'This browser is now signed in to another account. Nothing was saved.'}),{status:401}));
  vi.stubGlobal('fetch',sent);
  await expect(createFreeBreakdown(request,undefined,'account-a')).rejects.toMatchObject({uncertain:false,message:expect.stringContaining('another account')});
  expect(new Headers(sent.mock.calls[0][1].headers).get('X-Shown-Account')).toBe('account-a');
});
