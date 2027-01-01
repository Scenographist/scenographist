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
 // The server's reason stands in its place, and no paid button does.
 await screen.findByText(state==='unconfigured'||state==='disabled'?/Analysis is unavailable$/:/availability could not be established/);
 expect(screen.queryByRole('button',{name:/^Read the brief/})).toBeNull();
 expect(screen.queryByTestId('breakdown-price')).toBeNull();
 await waitFor(()=>expect(screen.getByRole('button',{name:'List the parts yourself · free'})).toHaveProperty('disabled',false));
 expect(writes).toEqual([]);
});

it('a late availability response starts nothing over rows chosen by hand',async()=>{
 let release!:(response:Response)=>void;const pending=new Promise<Response>(resolve=>release=resolve),writes:string[]=[];
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
  const path=String(input);if(init?.method==='POST')writes.push(path);
  if(path==='/api/capabilities')return pending;
  if(path.includes('/price'))return Response.json({state:'known',credits:1,usd:.02,unit:'credits',minutes:1,model:'recorded-only'});
  if(path==='/api/breakdowns/manual')return Response.json({id:'manual-owned',projectId:'owned-project',sceneId:null,brief:'Manual scene',discipline:'stage',fixedDimensions:null,referenceKeys:[],header:{period:'',mood:'',palette:[],performerCount:0},rows:[{element:'New element',type:'set',quantity:1,size:{width:1,depth:1,height:1},material:'',sourcePhrase:null,source:null,assumed:true}],status:'draft',modelId:'manual',durationMs:null,error:null,quotedCredits:0,createdAt:'2026-12-15T00:00:00Z',updatedAt:'2026-12-15T00:00:00Z',proposal:null});
  return Response.json([]);
 }));
 const client=new QueryClient({defaultOptions:{queries:{retry:false,queryFn:getQueryFn({on401:'throw'})}}});
 render(<QueryClientProvider client={client}><NewSceneSheet/></QueryClientProvider>);
 act(()=>openNewScene({projectId:'owned-project',brief:'An exhibition hall with three quiet rooms and a well marked visitor route.',startBreakdown:true}));
 const {fireEvent}=await import('@testing-library/react');
 // The project list still decides: nothing is offered before it has loaded.
 await waitFor(()=>expect(screen.getByRole('button',{name:'List the parts yourself · free'})).toHaveProperty('disabled',false));
 fireEvent.click(screen.getByRole('button',{name:'List the parts yourself · free'}));
 await screen.findByLabelText('Element 1');
 // The starting box says of itself that nobody gave its size.
 const sent=vi.mocked(fetch).mock.calls.find(([path])=>path==='/api/breakdowns/manual')![1]!.body as string;
 expect(JSON.parse(sent).rows).toMatchObject([{size:{width:1,depth:1,height:1},assumedSize:{width:1,depth:1,height:1}}]);
 await act(async()=>release(Response.json({contract:'scenographist.capabilities/v1',capabilities:[{id:'analysis.breakdown',state:'available',message:'Synthetic test only'}]})));
 await waitFor(()=>expect(client.getQueryState(['/api/capabilities'])?.status).toBe('success'));
 expect(writes).toEqual(['/api/breakdowns/manual']);expect(screen.getByLabelText('Element 1')).toHaveProperty('value','New element');
});

it('a failed availability refresh cannot keep cached assistance enabled',async()=>{
 const {renderHook}=await import('@testing-library/react');
 const {useAssistanceAvailability}=await import('@/hooks/use-assistance-availability');
 vi.stubGlobal('fetch',vi.fn(async()=>Response.json({error:'Unavailable'},{status:503})));
 const client=new QueryClient({defaultOptions:{queries:{retry:false,queryFn:getQueryFn({on401:'throw'})}}});
 client.setQueryData(['/api/capabilities'],{contract:'scenographist.capabilities/v1',capabilities:[{id:'analysis.breakdown',state:'available',message:'Synthetic prior reading'}]});
 const wrapper=({children}:{children:React.ReactNode})=><QueryClientProvider client={client}>{children}</QueryClientProvider>;
 const {result}=renderHook(()=>useAssistanceAvailability(),{wrapper});
 expect(result.current.available).toBe(true);
 await act(async()=>{await client.invalidateQueries({queryKey:['/api/capabilities']});});
 await waitFor(()=>expect(result.current.query.isError).toBe(true));
 expect(result.current.available).toBe(false);
 expect(result.current.reason).toContain('could not be established');client.clear();
});
