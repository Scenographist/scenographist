import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest, getQueryFn } from "@/lib/queryClient";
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
  const activeId = useRef(id);
  activeId.current = id;
  useEffect(() => {
    setEntries([]);
    setRefused(null);
  }, [id]);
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
  const edit = useCallback(
    async (ops: SceneOp[]) => {
      const key = ["/api/scenes", id];
      const previous = client.getQueryData<Scene>(key);
      if (!id || !previous || editing.current.has(id)) return;
      editing.current.add(id);
      setPendingIds((ids) => new Set(ids).add(id));
      try {
        await client.cancelQueries({ queryKey: key });
        client.setQueryData(key, applyOps(previous, ops));
        const res = await apiRequest("POST", `/api/scenes/${id}/ops`, {
          baseRevision: previous.revision,
          ops,
        });
        client.setQueryData(key, await res.json());
        report(ops.map((op) => op.type).join(", "));
        if (activeId.current === id) setRefused(null);
      } catch (error) {
        client.setQueryData(key, previous);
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
    [id, client, report],
  );
  return {
    ...query,
    edit,
    pending: !!id && pendingIds.has(id),
    entries,
    connection,
    refused,
    dismissRefused,
  };
}
