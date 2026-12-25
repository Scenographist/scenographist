import {act,cleanup,fireEvent,render,renderHook,screen,waitFor} from '@testing-library/react';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {afterEach,expect,it,vi} from 'vitest';
import type {SceneCreation} from '@shared/scene-creation';
const auth=vi.hoisted(()=>({user:undefined as {id:string}|undefined}));
const navigate=vi.hoisted(()=>vi.fn());
vi.mock('@/hooks/use-auth',()=>({useAuth:()=>auth}));
vi.mock('wouter',async original=>({...await original<typeof import('wouter')>(),useLocation:()=>['/',navigate]}));
import {useFreeSceneRecovery} from './free-scene-recovery';
import {NewSceneSheet,openNewScene} from '@/components/new-scene/new-scene-sheet';
import {getQueryFn} from '@/lib/queryClient';
const request=(title:string):SceneCreation=>({requestId:'847f69c7-d5a5-4fc5-a0eb-633b433d70b3',project:{kind:'new',title,category:'stage-design'},title,discipline:'stage',bounds:{width:24,depth:18,height:12}});
afterEach(async()=>{
 // Radix restores focus asynchronously on unmount. Await that actual event
 // before Vitest restores the global Event constructors for another jsdom.
 const restored=screen.queryAllByRole('dialog').map(dialog=>new Promise<void>(resolve=>{
  dialog.addEventListener('focusScope.autoFocusOnUnmount',()=>resolve(),{once:true});
 }));
 cleanup();await Promise.all(restored);
 sessionStorage.clear();auth.user=undefined;navigate.mockReset();vi.unstubAllGlobals();
});
it('loads the authenticated recovery request when identity becomes known after mount',()=>{
 const saved=request('Owner A');sessionStorage.setItem('free-scene-creation:a',JSON.stringify(saved));
 const {result,rerender}=renderHook(()=>useFreeSceneRecovery());
 expect(result.current.pendingCreation).toBeNull();
 auth.user={id:'a'};rerender();expect(result.current.pendingCreation).toEqual(saved);
});
it('switches recovery scope immediately and rejects an old acknowledgement without clearing the new owner',()=>{
 const a=request('Owner A'),b=request('Owner B');
 sessionStorage.setItem('free-scene-creation:a',JSON.stringify(a));sessionStorage.setItem('free-scene-creation:b',JSON.stringify(b));
 auth.user={id:'a'};const {result,rerender}=renderHook(()=>useFreeSceneRecovery());
 const old=result.current;expect(old.pendingCreation).toEqual(a);
 auth.user={id:'b'};rerender();expect(result.current.pendingCreation).toEqual(b);expect(old.isCreationOwner()).toBe(false);
 act(()=>old.clearCreation(a.requestId));expect(result.current.pendingCreation).toEqual(b);
 expect(result.current.isCreationOwner()).toBe(true);
 auth.user=undefined;rerender();expect(result.current.pendingCreation).toBeNull();
});
it('closes account-bound drafts on a switch and never navigates on the old committed acknowledgement',async()=>{
 auth.user={id:'a'};sessionStorage.setItem('free-scene-creation:a',JSON.stringify(request('Owner A')));
 let accept!:(response:Response)=>void;
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
  if(String(input)==='/api/scenes/create' && init?.method==='POST')return new Promise<Response>(resolve=>accept=resolve);
  if(String(input).includes('/price'))return Response.json({state:'known',credits:1,usd:.02,unit:'credits',minutes:1,model:'unused-test-recording',readsImages:false});
  return Response.json([]);
 }));
 const client=new QueryClient({defaultOptions:{queries:{retry:false,queryFn:getQueryFn({on401:'throw'})}}});
 const app=<QueryClientProvider client={client}><NewSceneSheet/></QueryClientProvider>;
 const {rerender}=render(app);act(()=>openNewScene());
 // #353: the interrupted view keeps the original choices and retries the same request once.
 const interrupted=await screen.findByTestId('creation-interrupted');expect(interrupted.textContent).toContain('Owner A');
 fireEvent.click(screen.getByRole('button',{name:'Retry once'}));await waitFor(()=>expect(accept).toBeTruthy());
 auth.user={id:'b'};rerender(<QueryClientProvider client={client}><NewSceneSheet/></QueryClientProvider>);
 expect(screen.queryByRole('dialog')).toBeNull();
 await act(async()=>{accept(Response.json({id:'scene-a',projectId:'project-a'}));});
 expect(navigate).not.toHaveBeenCalled();
 act(()=>openNewScene());await screen.findByRole('dialog',{name:'New scene'});
 expect(screen.queryByTestId('creation-interrupted')).toBeNull();expect(screen.queryByText('Owner A')).toBeNull();client.clear();
});
