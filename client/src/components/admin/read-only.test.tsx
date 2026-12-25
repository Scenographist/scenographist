import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { AuditView } from "./audit";
import { IncidentView } from "./incident";
import { OverviewView, OVERVIEW_KEY } from "./overview";
import { FleetView } from "./fleet";
import { GrantsView } from "./grants";
import { RecoveryCheck } from "./recovery";
import { adminGet, AdminRequestError } from "./api";

const at = "2026-12-09T12:00:00.000Z";
const entry = { id: "audit-fixture", at, actorUserId: "fixture-operator", action: "admin.grant", target: "fixture-target", reason: "Synthetic rotation", outcome: "success", correlationId: "fixture-correlation" };
const incident = { correlationId: "fixture-correlation", route: "POST /api/scenes/:id/jobs", status: 502, at, durationMs: 987654, job: null, export: null };
const overview = { contractVersion: 3, generatedAt: at, sections: { usage: { status: "ok", asOf: at, sourceAsOf: at, reason: null, data: { users: 987654, newUsers7d: 0, scenes: 1, jobsLast24h: 0, creditsLast24h: 0, creditsLast30d: 0, tiers: { concept: 1, studio: 0, production: 0 } } } } };
const clients: QueryClient[] = [];
const mount = (node: ReactNode, seed?: [readonly unknown[], unknown]) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });clients.push(client);
  if (seed) client.setQueryData(seed[0], seed[1]);
  render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
  return client;
};
const pending = () => { let finish!: (response: Response) => void;const response = new Promise<Response>(resolve => { finish = resolve; });return { response, finish }; };
afterEach(() => { cleanup();clients.forEach(client=>client.clear());clients.length=0;vi.unstubAllGlobals();vi.restoreAllMocks(); });

it('requests a current server authorization result instead of allowing an HTTP cached response',async()=>{
  const fetch=vi.fn(()=>Promise.resolve(Response.json(overview)));vi.stubGlobal('fetch',fetch);
  await adminGet('/api/admin/overview');expect(fetch).toHaveBeenCalledWith('/api/admin/overview',expect.objectContaining({credentials:'include',cache:'no-store'}));
});

it.each([
  ['overview', OVERVIEW_KEY, overview, 'admin-sections', (onDenied:()=>void)=><OverviewView onDenied={onDenied}/>],
  ['fleet', OVERVIEW_KEY, overview, 'fleet-telemetry', (onDenied:()=>void)=><FleetView onDenied={onDenied}/>],
  ['incident', ['/api/admin/incidents','fixture-correlation'], incident, 'admin-incident', (onDenied:()=>void)=><IncidentView correlationId="fixture-correlation" onDenied={onDenied}/>],
  ['audit', ['/api/admin/audit',{actor:'',action:'',from:'',to:''}], {pages:[{entries:[entry],nextCursor:null}],pageParams:[null]}, 'admin-audit-row', (onDenied:()=>void)=><AuditView onDenied={onDenied}/>],
  ['grants', ['/api/admin/grants'], {grants:[{userId:'fixture-target',grantedAt:at,grantedBy:null,revokedAt:null,revokedBy:null,reason:'Synthetic rotation'}]}, 'admin-grant-row', (onDenied:()=>void)=><GrantsView onDenied={onDenied}/>],
] as const)("does not render cached %s records before a new server access check", async (_name,key,cached,testId,view) => {
  const request=pending(),onDenied=vi.fn();vi.stubGlobal('fetch',vi.fn(()=>request.response));
  mount(view(onDenied),[key,cached]);
  expect(screen.queryByTestId(testId)).toBeNull();
  await act(async()=>{request.finish(Response.json({error:'Forbidden'},{status:403}));await request.response;});
  await waitFor(()=>expect(onDenied).toHaveBeenCalledTimes(1));expect(screen.queryByTestId(testId)).toBeNull();
});

it('does not reveal a cached overview when the initial access check fails, and retries the read',async()=>{
  let failed=true;
  vi.stubGlobal('fetch',vi.fn(()=>Promise.resolve(failed?Response.json({error:'Unavailable'},{status:503}):Response.json(overview))));
  mount(<OverviewView onDenied={vi.fn()}/>,[OVERVIEW_KEY,overview]);
  await screen.findByTestId('admin-failed');expect(screen.queryByTestId('admin-sections')).toBeNull();
  failed=false;fireEvent.click(screen.getByRole('button',{name:'Retry'}));await screen.findByTestId('admin-sections');
});

it('retries the first audit page after a failed history refresh instead of loading the next page',async()=>{
  const urls:string[]=[];let failed=false;
  vi.stubGlobal('fetch',vi.fn((url:string)=>{urls.push(url);return Promise.resolve(failed?Response.json({error:'Unavailable'},{status:503}):Response.json({entries:[entry],nextCursor:'next-fixture'}));}));
  const client=mount(<AuditView onDenied={vi.fn()}/>);await screen.findByTestId('admin-audit-row');
  failed=true;await act(async()=>{await client.invalidateQueries({queryKey:['/api/admin/audit']});});
  await screen.findByTestId('admin-failed');failed=false;fireEvent.click(screen.getByRole('button',{name:'Retry'}));
  await waitFor(()=>expect(screen.queryByTestId('admin-failed')).toBeNull());
  expect(urls).toEqual(['/api/admin/audit','/api/admin/audit','/api/admin/audit']);expect(screen.getAllByTestId('admin-audit-row')).toHaveLength(1);
});

it('still retries the same failed audit cursor without duplicating the existing page',async()=>{
  const urls:string[]=[];let failed=true;
  vi.stubGlobal('fetch',vi.fn((url:string)=>{urls.push(url);return Promise.resolve(url.includes('cursor=')?(failed?Response.json({error:'Unavailable'},{status:503}):Response.json({entries:[{...entry,id:'audit-fixture-2'}],nextCursor:null})):Response.json({entries:[entry],nextCursor:'next-fixture'}));}));
  mount(<AuditView onDenied={vi.fn()}/>);await screen.findByTestId('admin-audit-row');fireEvent.click(screen.getByRole('button',{name:'Load more'}));
  await screen.findByTestId('admin-failed');failed=false;fireEvent.click(screen.getByRole('button',{name:'Retry'}));
  await waitFor(()=>expect(screen.getAllByTestId('admin-audit-row')).toHaveLength(2));
  expect(urls).toEqual(['/api/admin/audit','/api/admin/audit?cursor=next-fixture','/api/admin/audit?cursor=next-fixture']);
});

it('a refused recovery check hides its old report and denies the console',async()=>{
  let denied=false;const onDenied=vi.fn();
  const report={status:'ok',asOf:at,sourceAsOf:at,reason:null,data:{generatedAt:at,retries:{continuationsLast24h:987654,failedLast24h:0},deadLetters:{observable:false,reason:'not observable'},missing:[],orphans:{objectsListed:0,orphanedObjects:0,orphanedOwners:[],truncated:false}}};
  vi.stubGlobal('fetch',vi.fn(()=>Promise.resolve(denied?Response.json({error:'Forbidden'},{status:403}):Response.json(report))));
  mount(<RecoveryCheck onDenied={onDenied}/>);fireEvent.click(screen.getByTestId('button-recovery-run'));
  await screen.findByText('987,654');denied=true;fireEvent.click(screen.getByTestId('button-recovery-run'));
  await waitFor(()=>expect(screen.queryByText('987,654')).toBeNull());expect(onDenied).toHaveBeenCalledTimes(1);
});

it('refuses an inverted audit range locally, keeps the current entries and focuses the correction',async()=>{
  const fetch=vi.fn(()=>Promise.resolve(Response.json({entries:[entry],nextCursor:null})));vi.stubGlobal('fetch',fetch);
  mount(<AuditView onDenied={vi.fn()}/>);await screen.findByTestId('admin-audit-row');
  const from=screen.getByLabelText('From (local time)'),to=screen.getByLabelText('To (local time)');
  fireEvent.change(from,{target:{value:'2026-12-09T12:00'}});fireEvent.change(to,{target:{value:'2026-12-08T12:00'}});
  fireEvent.click(screen.getByRole('button',{name:'Apply filters'}));
  expect(screen.getByRole('alert').textContent).toContain('From must be earlier than To');expect(document.activeElement).toBe(from);
  expect(fetch).toHaveBeenCalledTimes(1);expect(screen.getAllByTestId('admin-audit-row')).toHaveLength(1);
  fireEvent.change(to,{target:{value:'2026-12-10T12:00'}});fireEvent.click(screen.getByRole('button',{name:'Apply filters'}));
  await waitFor(()=>expect(fetch).toHaveBeenCalledTimes(2));expect(screen.queryByRole('alert')).toBeNull();
});

it('rechecks cached incident keys when changing views, including returning after another key fails',async()=>{
  const other=pending(),again=pending();let firstReads=0;
  vi.stubGlobal('fetch',vi.fn((url:string)=>url.endsWith('/first')?(++firstReads===1?Promise.resolve(Response.json({...incident,correlationId:'first'})):again.response):other.response));
  const client=new QueryClient({defaultOptions:{queries:{retry:false,refetchOnWindowFocus:false}}});clients.push(client);
  client.setQueryData(['/api/admin/incidents','other'],{...incident,correlationId:'other'});
  const view=(id:string)=><QueryClientProvider client={client}><IncidentView correlationId={id} onDenied={()=>{}}/></QueryClientProvider>;
  const {rerender}=render(view('first'));await screen.findByTestId('admin-incident');
  rerender(view('other'));expect(screen.queryByTestId('admin-incident')).toBeNull();
  await act(async()=>{other.finish(Response.json({error:'Unavailable'},{status:503}));await other.response;});await screen.findByTestId('admin-failed');expect(screen.queryByTestId('admin-incident')).toBeNull();
  rerender(view('first'));expect(screen.queryByTestId('admin-incident')).toBeNull();
  await act(async()=>{again.finish(Response.json({...incident,correlationId:'first'}));await again.response;});await screen.findByTestId('admin-incident');
});

it('does not treat a cached overview refusal as the current session result',async()=>{
  const request=pending(),onDenied=vi.fn();vi.stubGlobal('fetch',vi.fn(()=>request.response));
  const client=new QueryClient({defaultOptions:{queries:{retry:false}}});clients.push(client);client.setQueryData(OVERVIEW_KEY,overview);
  await client.fetchQuery({queryKey:OVERVIEW_KEY,queryFn:async()=>{throw new AdminRequestError('denied',403,null);}}).catch(()=>{});
  render(<QueryClientProvider client={client}><OverviewView onDenied={onDenied}/></QueryClientProvider>);
  expect(onDenied).not.toHaveBeenCalled();expect(screen.queryByTestId('admin-sections')).toBeNull();
  await act(async()=>{request.finish(Response.json(overview));await request.response;});await screen.findByTestId('admin-sections');expect(onDenied).not.toHaveBeenCalled();
});

it('a cached recovery refusal does not deny a new mount or run a check without asking',async()=>{
  const onDenied=vi.fn(),fetch=vi.fn(()=>Promise.resolve(Response.json({status:'unavailable',asOf:at,sourceAsOf:null,reason:'Synthetic empty source'})));vi.stubGlobal('fetch',fetch);
  const client=new QueryClient({defaultOptions:{queries:{retry:false}}});clients.push(client);client.setQueryData(['/api/admin/recovery'],{status:'ok',asOf:at,sourceAsOf:at,reason:null,data:{}});
  await client.fetchQuery({queryKey:['/api/admin/recovery'],queryFn:async()=>{throw new AdminRequestError('denied',403,null);}}).catch(()=>{});
  render(<QueryClientProvider client={client}><RecoveryCheck onDenied={onDenied}/></QueryClientProvider>);
  expect(onDenied).not.toHaveBeenCalled();expect(fetch).not.toHaveBeenCalled();expect(screen.queryByTestId('admin-failed')).toBeNull();
  fireEvent.click(screen.getByTestId('button-recovery-run'));await screen.findByText('Synthetic empty source');expect(fetch).toHaveBeenCalledTimes(1);
});

it('ends a person\'s access only after a second confirmation, and says what ended',async()=>{
  const posts:[string,unknown][]=[];
  vi.stubGlobal('fetch',vi.fn((url:string,init?:RequestInit)=>{
    if(init?.method==='POST'){posts.push([url,JSON.parse(String(init.body))]);return Promise.resolve(Response.json({ended:{userId:'fixture-leaver',sessionsEnded:2,appsEnded:1}}));}
    return Promise.resolve(Response.json({grants:[]}));
  }));
  mount(<GrantsView onDenied={vi.fn()}/>);
  const type=(label:string,value:string)=>fireEvent.change(screen.getByLabelText(label),{target:{value}});
  type("Person's user id",'fixture-leaver');type('Reason for ending access','Left the company');
  fireEvent.click(screen.getByRole('button',{name:'End access'}));expect(posts).toEqual([]);
  // Changing the person asks again.
  type("Person's user id",'fixture-leaver ');fireEvent.click(screen.getByRole('button',{name:'End access'}));expect(posts).toEqual([]);
  fireEvent.click(screen.getByRole('button',{name:'Confirm end access'}));
  expect((await screen.findByTestId('admin-end-access-done')).textContent).toBe('Access ended for fixture-leaver: 2 sign-ins and 1 connected apps.');
  expect(posts).toEqual([['/api/admin/users/fixture-leaver/end-access',{reason:'Left the company'}]]);
});
