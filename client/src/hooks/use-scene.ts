import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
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
export function useScene(id: string | undefined) {
  const client = useQueryClient(),
    key = ["/api/scenes", id];
  const query = useQuery<Scene>({ queryKey: key, enabled: !!id });
  const [pending, setPending] = useState(false),
    [entries, setEntries] = useState<
      { time: string; message: string; failed: boolean }[]
    >([]);
  const editing = useRef(false);
  useEffect(() => setEntries([]), [id]);
  const report = useCallback(
    (message: string, failed = false) =>
      setEntries((rows) => [
        ...rows.slice(-99),
        { time: new Date().toISOString(), message, failed },
      ]),
    [],
  );
  useEffect(() => {
    if (!id) return;
    let closed = false,
      ws: WebSocket | undefined,
      timer: ReturnType<typeof setTimeout>;
    const connect = () => {
      ws = new WebSocket(
        `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/scenes/${id}/live`,
      );
      ws.onopen = () => {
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
          if (editing.current) return;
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
        if (!closed) timer = setTimeout(connect, 1500);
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
      if (!previous || editing.current) return;
      editing.current = true;
      setPending(true);
      try {
        await client.cancelQueries({ queryKey: key });
        client.setQueryData(key, applyOps(previous, ops));
        const res = await apiRequest("POST", `/api/scenes/${id}/ops`, {
          baseRevision: previous.revision,
          ops,
        });
        client.setQueryData(key, await res.json());
        report(ops.map((op) => op.type).join(", "));
      } catch (error) {
        client.setQueryData(key, previous);
        report(error instanceof Error ? error.message : "Edit refused", true);
        await client.invalidateQueries({ queryKey: key });
      } finally {
        editing.current = false;
        setPending(false);
        await client.invalidateQueries({ queryKey: key });
      }
    },
    [id, client, report],
  );
  return { ...query, edit, pending, entries };
}
