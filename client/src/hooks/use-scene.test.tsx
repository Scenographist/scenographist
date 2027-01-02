import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { Scene } from "@shared/scene";
import { getQueryFn } from "@/lib/queryClient";
import { sceneReviewersKey, useScene } from "./use-scene";

const scene = (id: string): Scene => ({ id, projectId: "project", title: id, discipline: "stage", revision: 1,
  bounds: { width: 24, height: 12, depth: 18 }, settings: {}, objects: [] });
class Socket {
  static instances: Socket[] = [];
  onopen?: () => void; onclose?: () => void; onerror?: () => void;
  onmessage?: (event: { data: string }) => void;
  constructor() { Socket.instances.push(this); }
  close() {}
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); Socket.instances = []; });
function setup() {
  vi.stubGlobal("WebSocket", Socket);
  const client = new QueryClient({ defaultOptions: { queries: { queryFn: getQueryFn({ on401: "throw" }), retry: false, staleTime: Infinity } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  return { client, wrapper };
}

it("cancels an in-flight snapshot before applying an optimistic edit", async () => {
  const { client, wrapper } = setup();
  const initial = scene("a");
  client.setQueryData(["/api/scenes", "a"], initial);
  let signal: AbortSignal | undefined;
  let accept!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn((_url: string, init?: RequestInit) => {
    if (init?.method === "POST") return new Promise<Response>((resolve) => { accept = resolve; });
    signal = init?.signal ?? undefined;
    if (!signal?.aborted && !accept) return new Promise<Response>((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    });
    return Promise.resolve(Response.json({ ...initial, revision: 2 }));
  }));
  const { result } = renderHook(() => useScene("a"), { wrapper });
  act(() => { void client.invalidateQueries({ queryKey: ["/api/scenes", "a"] }); });
  await waitFor(() => expect(signal).toBeTruthy());
  const inflight = signal!;
  let edit!: Promise<void>;
  act(() => { edit = result.current.edit([{ type: "set scene setting", key: "blockout", value: { structureLocked: false, centreLine: 1, settingLine: 0, northAngle: 0 } }]); });
  await waitFor(() => expect(accept).toBeTruthy());
  expect(inflight.aborted).toBe(true);
  await act(async () => { accept(Response.json({ ...initial, revision: 2 })); await edit; });
  expect(result.current.pending).toBe(false);
  client.clear();
});

it("does not block the next scene or leak an old edit failure into its console", async () => {
  const { client, wrapper } = setup();
  client.setQueryData(["/api/scenes", "a"], scene("a"));
  client.setQueryData(["/api/scenes", "b"], scene("b"));
  let finishA!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn((url: string, init?: RequestInit) => {
    if (init?.method === "POST" && url.includes("/a/")) return new Promise<Response>((resolve) => { finishA = resolve; });
    return Promise.resolve(Response.json(scene(url.includes("/a") ? "a" : "b")));
  }));
  const { result, rerender } = renderHook(({ id }) => useScene(id), { initialProps: { id: "a" }, wrapper });
  let task!: Promise<void>;
  act(() => { task = result.current.edit([{ type: "set scene setting", key: "blockout", value: { structureLocked: false, centreLine: 0, settingLine: 0, northAngle: 0 } }]); });
  await waitFor(() => expect(result.current.pending).toBe(true));
  rerender({ id: "b" });
  expect(result.current.pending).toBe(false);
  await act(async () => { finishA(Response.json({ error: "Old edit refused" }, { status: 409 })); await task; });
  expect(result.current.entries).toEqual([]);
  expect(result.current.data?.id).toBe("b");
  client.clear();
});

it("refetches on reconnect and reconciles skipped revisions", async () => {
  const { client, wrapper } = setup();
  client.setQueryData(["/api/scenes", "a"], scene("a"));
  const fetcher = vi.fn(async () => Response.json({ ...scene("a"), revision: 4 }));
  vi.stubGlobal("fetch", fetcher);
  const { result } = renderHook(() => useScene("a"), { wrapper });
  act(() => Socket.instances[0].onopen?.());
  await waitFor(() => expect(result.current.data?.revision).toBe(4));
  act(() => Socket.instances[0].onclose?.());
  expect(result.current.connection).toBe("reconnecting");
  await waitFor(() => expect(Socket.instances).toHaveLength(2), { timeout: 2500 });
  fetcher.mockResolvedValue(Response.json({ ...scene("a"), revision: 6 }));
  act(() => Socket.instances[1].onopen?.());
  await waitFor(() => expect(result.current.data?.revision).toBe(6));
  fetcher.mockResolvedValue(Response.json({ ...scene("a"), revision: 9 }));
  act(() => Socket.instances[1].onmessage?.({ data: JSON.stringify({ revision: 9, ops: [], provenance: {} }) }));
  await waitFor(() => expect(result.current.data?.revision).toBe(9));
  client.clear();
});

it("recovers the committed snapshot when the HTTP acknowledgement is lost", async () => {
  const { client, wrapper } = setup();
  client.setQueryData(["/api/scenes", "a"], scene("a"));
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "POST") throw new TypeError("Connection interrupted");
    return Response.json({ ...scene("a"), revision: 2, title: "Saved remotely" });
  }));
  const { result } = renderHook(() => useScene("a"), { wrapper });
  await act(async () => { await result.current.edit([{ type: "set scene setting", key: "blockout", value: { structureLocked: false, centreLine: 0, settingLine: 0, northAngle: 0 } }]); });
  expect(result.current.data?.revision).toBe(2);
  expect(result.current.data?.title).toBe("Saved remotely");
  expect(result.current.entries[0]).toMatchObject({ failed: true, message: "Connection interrupted" });
  expect(result.current.pending).toBe(false);
  client.clear();
});

it("keeps a newer socket revision when an older reconnect snapshot finishes later", async () => {
  const { client, wrapper } = setup();
  const initial = scene("a");
  client.setQueryData(["/api/scenes", "a"], initial);
  let finish!: (response: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>((resolve) => { finish = resolve; })));
  const { result } = renderHook(() => useScene("a"), { wrapper });
  act(() => Socket.instances[0].onopen?.());
  await waitFor(() => expect(finish).toBeTruthy());
  act(() => Socket.instances[0].onmessage?.({ data: JSON.stringify({ revision: 2, ops: [{ type: "set scene setting", key: "blockout", value: { structureLocked: false, centreLine: 1, settingLine: 0, northAngle: 0 } }], provenance: {} }) }));
  await waitFor(() => expect(result.current.data?.revision).toBe(2));
  await act(async () => { finish(Response.json(initial)); });
  await waitFor(() => expect(result.current.isFetching).toBe(false));
  expect(result.current.data?.revision).toBe(2);
  expect(result.current.data?.settings.blockout).toMatchObject({ centreLine: 1 });
  client.clear();
});

const historyBox:import('@shared/scene').SceneObject={id:'box',parentId:null,name:'Box',group:'set',role:'platform',kind:'box',params:{},position:{x:0,y:.5,z:0},size:{width:1,depth:1,height:1},rotation:{x:0,y:0,z:0},status:'blockout',asset:null,material:null,notes:null,visible:true,locked:false,provenance:'exact'};
it('undo and redo send validated inverse object operations, retain IDs/settings and clear redo after a new edit',async()=>{
 const {applyOps}=await import('@shared/scene');const {client,wrapper}=setup();let stored=scene('history');const calls:unknown[]=[];
 client.setQueryData(['/api/scenes','history'],stored);
 vi.stubGlobal('fetch',vi.fn(async(_url:string,init?:RequestInit)=>{
  if(init?.method==='POST'){const body=JSON.parse(String(init.body));calls.push(body);expect(body.baseRevision).toBe(stored.revision);stored={...applyOps(stored,body.ops),revision:stored.revision+1};}
  return Response.json(stored);
 }));
 const {result}=renderHook(()=>useScene('history'),{wrapper});
 const {provenance,...input}=historyBox;
 await act(async()=>{await result.current.edit([{type:'add',object:input}]);});
 expect(result.current.canUndo).toBe(true);
 await act(async()=>{await result.current.undo();});expect(stored.objects).toHaveLength(0);expect(result.current.canRedo).toBe(true);
 await act(async()=>{await result.current.redo();});expect(stored.objects[0].id).toBe('box');expect(stored.settings).toEqual({});
 await act(async()=>{await result.current.edit([{type:'resize',id:'box',size:{width:2,depth:1,height:1}}]);});
 await act(async()=>{await result.current.undo();});expect(stored.objects[0].size.width).toBe(1);
 await act(async()=>{await result.current.edit([{type:'rename',id:'box',name:'New name'}]);});expect(result.current.canRedo).toBe(false);
 expect(calls).toContainEqual({baseRevision:2,ops:[{type:'remove',id:'box'}]});
 client.clear();
});
it('accepting an assumed size keeps the steps before it, and any other setting still ends them',async()=>{
 const {applyOps}=await import('@shared/scene');const {client,wrapper}=setup();let stored:Scene={...scene('marks'),objects:[historyBox]};
 const assumed=(accepted:boolean)=>({type:'set scene setting' as const,key:'assumed-sizes',value:{version:1,parts:[{ids:['box'],assumed:{width:1},...(accepted?{accepted:['width']}:{})}]}});
 client.setQueryData(['/api/scenes','marks'],stored);
 vi.stubGlobal('fetch',vi.fn(async(_url:string,init?:RequestInit)=>{
  if(init?.method==='POST')stored={...applyOps(stored,JSON.parse(String(init.body)).ops),revision:stored.revision+1};
  return Response.json(stored);
 }));
 const {result}=renderHook(()=>useScene('marks'),{wrapper});
 await act(async()=>{await result.current.edit([assumed(true)]);});
 // Ours, with nothing to undo in it.
 expect([result.current.canUndo,result.current.own]).toEqual([false,true]);
 await act(async()=>{await result.current.edit([{type:'resize',id:'box',size:{width:2,depth:1,height:1}},assumed(false)]);});
 await act(async()=>{await result.current.edit([assumed(true)]);});
 expect(result.current.canUndo).toBe(true);
 await act(async()=>{await result.current.undo();});
 expect(stored.objects[0].size.width).toBe(1);expect(stored.settings['assumed-sizes']).toMatchObject({parts:[{accepted:['width']}]});
 await act(async()=>{await result.current.edit([{type:'set scene setting',key:'blockout',value:{structureLocked:false,centreLine:1,settingLine:0,northAngle:0}}]);});
 expect([result.current.canUndo,result.current.canRedo,result.current.own]).toEqual([false,false,false]);
 client.clear();
});
it('a refused undo preserves its history, and a foreign revision or scene switch cannot overwrite newer work',async()=>{
 const {applyOps}=await import('@shared/scene');const {client,wrapper}=setup();let stored={...scene('a'),objects:[historyBox]},refuse=false,posts=0;
 client.setQueryData(['/api/scenes','a'],stored);client.setQueryData(['/api/scenes','b'],scene('b'));
 vi.stubGlobal('fetch',vi.fn(async(url:string,init?:RequestInit)=>{
  if(init?.method==='POST'){posts++;if(refuse)return Response.json({error:'Synthetic refusal'},{status:422});const body=JSON.parse(String(init.body));stored={...applyOps(stored,body.ops),revision:stored.revision+1};}
  return Response.json(url.includes('/b')?scene('b'):stored);
 }));
 const {result,rerender}=renderHook(({id})=>useScene(id),{initialProps:{id:'a'},wrapper});
 await act(async()=>{await result.current.edit([{type:'resize',id:'box',size:{width:2,depth:1,height:1}}]);});
 refuse=true;await act(async()=>{await result.current.undo();});expect(result.current.canUndo).toBe(true);expect(stored.objects[0].size.width).toBe(2);
 stored={...stored,revision:stored.revision+1,objects:[{...stored.objects[0],name:'Remote name'}]};
 act(()=>{client.setQueryData(['/api/scenes','a'],stored);});await waitFor(()=>expect(result.current.canUndo).toBe(false));
 const before=posts;await act(async()=>{await result.current.undo();});expect(posts).toBe(before);expect(stored.objects[0].name).toBe('Remote name');
 rerender({id:'b'});expect(result.current.canUndo).toBe(false);expect(result.current.canRedo).toBe(false);client.clear();
});

it('a late accepted edit acknowledgement cannot replace a newer scene or leave stale undo enabled',async()=>{
 const {client,wrapper}=setup();let stored={...scene('ack'),objects:[historyBox]};let accept!:(response:Response)=>void;
 client.setQueryData(['/api/scenes','ack'],stored);
 vi.stubGlobal('fetch',vi.fn(async(_url:string,init?:RequestInit)=>init?.method==='POST'?new Promise<Response>(resolve=>accept=resolve):Response.json(stored)));
 const {result}=renderHook(()=>useScene('ack'),{wrapper});let pending!:Promise<void>;
 act(()=>{pending=result.current.edit([{type:'resize',id:'box',size:{width:2,depth:1,height:1}}]);});
 await waitFor(()=>expect(accept).toBeTruthy());
 stored={...stored,revision:3,objects:[{...historyBox,name:'Newer remote object',size:{width:3,depth:1,height:1}}]};
 act(()=>{client.setQueryData(['/api/scenes','ack'],stored);});
 await act(async()=>{accept(Response.json({...stored,revision:2,objects:[{...historyBox,size:{width:2,depth:1,height:1}}]}));await pending;});
 expect(result.current.data?.revision).toBe(3);expect(result.current.data?.objects[0].size.width).toBe(3);expect(result.current.canUndo).toBe(false);client.clear();
});

it("reads the review, the takes and the proposals again when the socket says they changed (#1094)", async () => {
  const { client, wrapper } = setup();
  client.setQueryData(["/api/scenes", "a"], scene("a"));
  const keys = ["/api/scenes/a/review", "/api/scenes/a/takes", "/api/notifications", "/api/live-links/proposals?sceneId=a", "/api/scenes/b/review"];
  const fresh = () => { for (const key of keys) client.setQueryData([key], {}); };
  const stale = () => keys.filter((key) => client.getQueryState([key])?.isInvalidated);
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(scene("a"))));
  const { unmount } = renderHook(() => useScene("a"), { wrapper });
  const socket = Socket.instances[0], say = (event: object) => act(() => socket.onmessage?.({ data: JSON.stringify(event) }));
  fresh();
  say({ type: "review", change: "comments" });
  expect(stale()).toEqual(keys.slice(0, 3));
  fresh();
  say({ type: "proposal" });
  expect(stale()).toEqual([keys[3]]);
  // The page has just read these, so its first connection does not ask for them again.
  fresh();
  act(() => socket.onopen?.());
  expect(stale()).toEqual([]);
  // Coming back: whatever was sent while the socket was closed is read from the store.
  act(() => { socket.onclose?.(); socket.onopen?.(); });
  expect(stale()).toEqual(keys.slice(0, 4));
  say({ type: "review-presence", reviewers: [{ sid: "x", linkId: "l", name: "Ada" }] });
  expect(client.getQueryData(sceneReviewersKey("a"))).toHaveLength(1);
  act(() => socket.onclose?.());
  expect(client.getQueryData(sceneReviewersKey("a"))).toEqual([]);
  unmount();
  client.clear();
});
