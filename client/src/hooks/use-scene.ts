import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest, getQueryFn } from "@/lib/queryClient";
import { boundHistory, historyOps, objectSnapshot, type SceneHistory } from "@/lib/scene-history";
import {
  applyOps,
  type Scene,
  type SceneOp,
  type SceneLog,
} from "@shared/scene";
export function applyBroadcast(scene: Scene, event: SceneLog): Scene | null {
  if (event.revision <= scene.revision) return scene;
  if (event.snapshotRequired) return null;
  if (event.revision !== scene.revision + 1) return null;
  const next = applyOps(scene, event.ops);
  next.revision = event.revision;
  for (const object of next.objects)
    if (event.provenance?.[object.id])
      object.provenance = event.provenance[object.id];
  return next;
}
const readSnapshot = getQueryFn({ on401: "throw" });

export interface RefusedEdit {
  ops: SceneOp[];
  /** The server's reason, without the status prefix. */
  message: string;
  time: string;
}
/** apiRequest errors read "422: {json}"; keep the server's own sentence. */
export function serverReason(message: string): string {
  const body = message.replace(/^\d{3}:\s*/, "");
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    if (typeof parsed.error === "string" && parsed.error) return parsed.error;
  } catch {
    /* plain text */
  }
  return body || message;
}

export function useScene(id: string | undefined) {
  const client = useQueryClient(),
    key = ["/api/scenes", id];
  const [connection, setConnection] = useState<"connecting" | "live" | "reconnecting">("connecting");
  const query = useQuery<Scene>({
    queryKey: key,
    enabled: !!id,
    queryFn: async (context) => {
      const incoming = await readSnapshot(context) as Scene;
      // A reconnect read can start before a socket edit and finish after it.
      // Revision order, not network completion order, decides which document wins.
      const current = client.getQueryData<Scene>(context.queryKey);
      return current && current.revision > incoming.revision ? current : incoming;
    },
    // Reconcile changes while a socket is unavailable; ordinary live editing
    // remains event-driven. Reconnect also refetches before accepting deltas.
    refetchInterval: connection === "live" ? false : 5000,
  });
  const [pendingIds, setPendingIds] = useState<Set<string>>(new Set()),
    [entries, setEntries] = useState<
      { time: string; message: string; failed: boolean }[]
    >([]);
  // The last edit the server refused, shown over the viewport until the next
  // accepted edit, a scene switch or Dismiss.
  const [refused, setRefused] = useState<RefusedEdit | null>(null);
  const editing = useRef(new Set<string>());
  const [history,setHistory]=useState<SceneHistory|null>(null);
  const historyRef=useRef(history);
  const recordHistory=useCallback((value:SceneHistory|null)=>{historyRef.current=value;setHistory(value);},[]);
  const activeId = useRef(id);
  activeId.current = id;
  useEffect(() => {
    setEntries([]);
    setRefused(null);
    recordHistory(null);
  }, [id]);
  useEffect(()=>{
    const current=historyRef.current;
    if(current && !editing.current.has(current.sceneId) && (current.sceneId!==id || query.data?.revision!==current.revision)) recordHistory(null);
  },[id,query.data?.revision,pendingIds,recordHistory]);
  const dismissRefused = useCallback(() => setRefused(null), []);
  const report = useCallback(
    (message: string, failed = false) => {
      if (activeId.current !== id) return;
      setEntries((rows) => [
        ...rows.slice(-99),
        { time: new Date().toISOString(), message, failed },
      ]);
    },
    [id],
  );
  useEffect(() => {
    if (!id) return;
    setConnection("connecting");
    let retries = 0;
    let closed = false,
      ws: WebSocket | undefined,
      timer: ReturnType<typeof setTimeout>;
    const connect = () => {
      ws = new WebSocket(
        `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/scenes/${id}/live`,
      );
      ws.onopen = () => {
        if (closed) return;
        retries = 0;
        setConnection("live");
        void client.invalidateQueries({ queryKey: ["/api/scenes", id] });
      };
      ws.onmessage = (e) => {
        try {
          const event = JSON.parse(e.data) as SceneLog & { type?: string };
          if (event.type === "job") {
            // Job progress from the GenerationJob DO (#9): refetch job lists.
            void client.invalidateQueries({
              predicate: (q) =>
                typeof q.queryKey[0] === "string" &&
                q.queryKey[0].startsWith(`/api/scenes/${id}/`) &&
                !q.queryKey[0].includes("/ops"),
            });
            return;
          }
          if (!event.revision) return;
          if (editing.current.has(id)) return;
          client.setQueryData<Scene>(["/api/scenes", id], (current) => {
            if (!current) return current;
            const next = applyBroadcast(current, event);
            if (!next) {
              void client.invalidateQueries({ queryKey: ["/api/scenes", id] });
              return current;
            }
            return next;
          });
        } catch {
          void client.invalidateQueries({ queryKey: ["/api/scenes", id] });
        }
      };
      ws.onclose = () => {
        if (closed) return;
        setConnection("reconnecting");
        timer = setTimeout(connect, Math.min(1500 * 2 ** retries++, 15000));
      };
      ws.onerror = () => ws?.close();
    };
    connect();
    return () => {
      closed = true;
      clearTimeout(timer);
      ws?.close();
    };
  }, [id, client]);
  const commit = useCallback(
    async (ops: SceneOp[], direction:'edit'|'undo'|'redo'='edit') => {
      const key = ["/api/scenes", id];
      const previous = client.getQueryData<Scene>(key);
      if (!id || !previous || editing.current.has(id)) return;
      const recorded=historyRef.current;
      const validHistory=recorded?.sceneId===id && recorded.revision===previous.revision;
      if(direction!=='edit' && !validHistory) {report('Undo history changed; review the current scene before editing',true);return;}
      editing.current.add(id);
      setPendingIds((ids) => new Set(ids).add(id));
      try {
        await client.cancelQueries({ queryKey: key });
        client.setQueryData(key, applyOps(previous, ops));
        const res = await apiRequest("POST", `/api/scenes/${id}/ops`, {
          baseRevision: previous.revision,
          ops,
        });
        const accepted=await res.json() as Scene;
        const current=client.getQueryData<Scene>(key);
        client.setQueryData(key,current && current.revision>accepted.revision?current:accepted);
        if(activeId.current===id){
          if(ops.some(op=>op.type==='set scene setting')) recordHistory(null);
          else {
            const before=objectSnapshot(previous.objects),past=validHistory?[...recorded.past]:[],future=validHistory?[...recorded.future]:[];
            if(direction==='undo'){past.pop();future.push(before);}
            else if(direction==='redo'){future.pop();past.push(before);}
            else if(JSON.stringify(previous.objects)!==JSON.stringify(accepted.objects)){past.push(before);future.length=0;}
            recordHistory(boundHistory({sceneId:id,revision:accepted.revision,past,future}));
          }
        }
        report(ops.map((op) => op.type).join(", "));
        if (activeId.current === id) setRefused(null);
      } catch (error) {
        const current=client.getQueryData<Scene>(key);
        if(!current || current.revision<=previous.revision)client.setQueryData(key, previous);
        const message = error instanceof Error ? error.message : "Edit refused";
        report(message, true);
        if (activeId.current === id)
          setRefused({ ops, message: serverReason(message), time: new Date().toISOString() });
        await client.invalidateQueries({ queryKey: key });
      } finally {
        editing.current.delete(id);
        setPendingIds((ids) => {
          const next = new Set(ids);
          next.delete(id);
          return next;
        });
        await client.invalidateQueries({ queryKey: key });
      }
    },
    [id, client, report, recordHistory],
  );
  const edit=useCallback((ops:SceneOp[])=>commit(ops),[commit]);
  const travel=useCallback(async(direction:'undo'|'redo')=>{
    const scene=client.getQueryData<Scene>(['/api/scenes',id]),recorded=historyRef.current;
    if(!scene || !recorded || recorded.sceneId!==id || scene.revision!==recorded.revision || editing.current.has(scene.id))return;
    const target=(direction==='undo'?recorded.past:recorded.future).at(-1);
    if(!target)return;
    const ops=historyOps(scene.objects,target);
    if(ops.length)await commit(ops,direction);
  },[id,client,commit]);
  const undo=useCallback(()=>travel('undo'),[travel]),redo=useCallback(()=>travel('redo'),[travel]);
  const validHistory=!!history && history.sceneId===id && history.revision===query.data?.revision;
  return {
    ...query,
    edit,
    undo,redo,
    canUndo:!!validHistory && !!history?.past.length,
    canRedo:!!validHistory && !!history?.future.length,
    pending: !!id && pendingIds.has(id),
    entries,
    connection,
    refused,
    dismissRefused,
  };
}
