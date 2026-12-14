/** Test-only declaration for tests already serving recorded model responses.
 * It never changes runtime/provider policy or represents deployed availability. */
import {render} from '@testing-library/react';
import type {ReactElement} from 'react';
import {vi} from 'vitest';
export function renderRecording(ui:ReactElement){
  const recordedFetch=globalThis.fetch;
  vi.stubGlobal('fetch',vi.fn((input:RequestInfo|URL,init?:RequestInit)=>String(input)==='/api/capabilities'
    ?Promise.resolve(Response.json({contract:'scenographist.capabilities/v1',capabilities:[{id:'analysis.breakdown',state:'available',message:'Synthetic recorded-response test only'}]}))
    :recordedFetch(input,init)));
  return render(ui);
}
