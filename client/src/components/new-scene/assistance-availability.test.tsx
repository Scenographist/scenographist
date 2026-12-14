import {act,cleanup,render,screen,waitFor} from '@testing-library/react';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {afterEach,expect,it,vi} from 'vitest';
import {getQueryFn} from '@/lib/queryClient';
import {NewSceneSheet,openNewScene} from './new-scene-sheet';
afterEach(()=>{cleanup();sessionStorage.clear();vi.unstubAllGlobals();});
for(const state of ['unconfigured','disabled','unknown','error']) it(`${state} assistance cannot auto-start or expose a historical model quote, while manual authoring remains usable`,async()=>{
 const writes:string[]=[];
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const path=String(input);if(init?.method==='POST')writes.push(path);
  if(path==='/api/capabilities')return state==='error'?Response.json({error:'unavailable'},{status:503}):Response.json(state==='unknown'?{}:{contract:'scenographist.capabilities/v1',capabilities:[{id:'analysis.breakdown',state,message:'Analysis is unavailable'}]});
  if(path.includes('/price'))return Response.json({state:'known',credits:1,usd:.02,unit:'credits',minutes:1,model:'historical-model'});
  return Response.json([]);
 }));
 const client=new QueryClient({defaultOptions:{queries:{retry:false,queryFn:getQueryFn({on401:'throw'})}}});
 render(<QueryClientProvider client={client}><NewSceneSheet/></QueryClientProvider>);
 act(()=>openNewScene({projectId:'owned-project',brief:'An exhibition hall with three quiet rooms and a well marked visitor route.',startBreakdown:true}));
 await waitFor(()=>expect(client.getQueryState(['/api/capabilities'])?.status).toBe(state==='error'?'error':'success'));
 await waitFor(()=>expect(screen.getByRole('button',{name:'Start breakdown'})).toHaveProperty('disabled',true));
 expect(screen.queryByTestId('breakdown-price')).toBeNull();
 expect(screen.getByRole('button',{name:'Write rows manually'})).toHaveProperty('disabled',false);
 expect(writes).toEqual([]);
});
