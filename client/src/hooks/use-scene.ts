import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getQueryFn } from "@/lib/queryClient";
import { errorStatus } from "@/lib/request-reason";
import { savedKey, type SavedEdit } from "@/components/studio/saved-time";
import { sceneOutboxes } from "@/lib/scene-outbox";
import { SCENE_HAS_BRIEF_HEADER } from "@shared/scene-creation";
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
/** Whether the scene has a brief to read, as its last snapshot said (#362). Not under
 * "/api/scenes": it is never fetched, and refreshing a scene's lists must not try. */
export const sceneHasBriefKey = (id: string) => ["scene-has-brief", id];
/** Reviewers with a review page open now (#1094). Told by the socket, never fetched. */
export interface SceneReviewer { sid: string; linkId: string; name: string }
export const sceneReviewersKey = (id: string) => ["scene-reviewers", id];
export { serverReason } from "@/lib/request-reason";
export type { RefusedEdit } from "@/lib/scene-outbox";

export function useScene(id: string | undefined) {
  const client = useQueryClient(),
    key = ["/api/scenes", id],
    outbox = sceneOutboxes(client).for(id ?? "");
  const [connection, setConnection] = useState<"connecting" | "live" | "reconnecting">("connecting");
  const query = useQuery<Scene>({
    queryKey: key,
    enabled: !!id,
    queryFn: async (context) => {
      try {
        // A reconnect read can start before a socket edit and finish after it.
        // Revision order, not network completion order, decides which document
        // wins, and an edit that is not saved yet stays on top.
        return outbox.read(await getQueryFn<Scene>({
          on401: "throw",
          onResponse: (res) => client.setQueryData<boolean>(sceneHasBriefKey(id!), res.headers.get(SCENE_HAS_BRIEF_HEADER) === "1"),
        })(context));
      } catch (error) {
        // The status bar offers sign-in once the account check says so too.
        if (errorStatus(error) === 401 && !client.getQueryState(["/api/auth/user"])?.error)
          void client.invalidateQueries({ queryKey: ["/api/auth/user"] });
        throw error;
      }
    },
    // Reconcile changes while a socket is unavailable; ordinary live editing
    // remains event-driven. Reconnect also refetches before accepting deltas.
    refetchInterval: connection === "live" ? false : 5000,
  });
  const [entries, setEntries] = useState<
      { time: string; message: string; failed: boolean }[]
    >([]);
  const edits = useSyncExternalStore(outbox.subscribe, outbox.snapshot);
  useEffect(() => {
    setEntries([]);
    return outbox.watch((message, failed = false) =>
      setEntries((rows) => [
        ...rows.slice(-99),
        { time: new Date().toISOString(), message, failed },
      ]));
  }, [outbox]);
  useEffect(() => outbox.prune(), [outbox, edits, query.data?.revision]);
  useEffect(() => {
    if (!id) return;
    setConnection("connecting");
    let retries = 0, lost = false;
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
        void outbox.retry();
        void client.invalidateQueries({ queryKey: ["/api/scenes", id] });
        // Events sent while this was closed are gone; what they were about is stored. A first
        // connection has just read it all, and asking twice spends the account's request limit.
        if (lost) void client.invalidateQueries({ predicate: (q) => /^\/api\/(notifications$|live-links\/proposals)/.test(String(q.queryKey[0])) || q.queryKey[0] === `/api/scenes/${id}/review` || q.queryKey[0] === `/api/scenes/${id}/takes` });
      };
      ws.onmessage = (e) => {
        try {
          const event = JSON.parse(e.data) as SceneLog & { type?: string };
          if (event.type === "job") {
            // Job progress from the GenerationJob DO (#9): refetch job lists.
            void client.invalidateQueries({
              predicate: (q) =>
                typeof q.queryKey[0] === "string" &&
                (q.queryKey[0] === "/api/notifications" || q.queryKey[0].startsWith(`/api/scenes/${id}/`)) &&
                !q.queryKey[0].includes("/ops"),
            });
            return;
          }
          // #1094: what reviewers and connected apps did, for the owner alone.
          if (event.type === "review" || event.type === "proposal") {
            const paths = event.type === "review" ? [`/api/scenes/${id}/review`, `/api/scenes/${id}/takes`, "/api/notifications"] : ["/api/live-links/proposals"];
            void client.invalidateQueries({ predicate: (q) => paths.some((path) => String(q.queryKey[0]).split("?")[0] === path) });
            void client.invalidateQueries({ queryKey: ["/api/dashboard/needs-you"] });
            return;
          }
          if (event.type === "review-presence") {
            client.setQueryData(sceneReviewersKey(id), (event as unknown as { reviewers: SceneReviewer[] }).reviewers);
            return;
          }
          // Renamed in another tab: the document and its revision are as they were.
          if (event.type === "title") {
            void client.invalidateQueries({ queryKey: ["/api/scenes", id], exact: true });
            return;
          }
          if (!event.revision) return;
          // Also for an edit made here: the server says when it was saved.
          if (typeof event.time === "string") client.setQueryData<SavedEdit | null>(savedKey(id), (was) => (was && was.revision > event.revision ? was : { revision: event.revision, time: event.time }));
          if (outbox.busy) return;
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
      ws.onclose = (event) => {
        client.setQueryData(sceneReviewersKey(id), []);
        if (closed) return;
        // Deleted in another tab: read it, so this one says so instead of reconnecting for ever.
        if (event?.reason === "Scene deleted") void client.invalidateQueries({ queryKey: ["/api/scenes", id], exact: true });
        lost = true;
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
  }, [id, client, outbox]);
  const edit = useCallback(async (ops: SceneOp[], saved?: (revision: number) => void) => { if (id) await outbox.edit(ops, saved); }, [id, outbox]);
  const undo = useCallback(() => outbox.travel("undo"), [outbox]),
    redo = useCallback(() => outbox.travel("redo"), [outbox]);
  // The cache, not this render's data: the two update a moment apart.
  const history = edits.history?.revision === client.getQueryData<Scene>(key)?.revision ? edits.history : null;
  return {
    ...query,
    edit,
    undo,
    redo,
    canUndo: !!history?.past.length,
    canRedo: !!history?.future.length,
    /** This page made the shown revision, also when that left no step to undo, as an accepted size does. */
    own: !!history,
    /** Saving now, or held for another account: controls wait. */
    pending: edits.saving || edits.held === "account",
    /** Why edits on screen are not saved yet; null when they are. */
    unsaved: edits.held,
    /** The sentence that explains a held edit, when the server or connection gave one. */
    unsavedReason: edits.holdMessage,
    entries,
    connection,
    // The last edit the server refused, shown over the viewport until the next
    // accepted edit, a scene switch or Dismiss.
    refused: edits.refused,
    dismissRefused: outbox.dismissRefused,
    conflict: edits.conflict,
    resolveConflict: outbox.resolveConflict,
    dismissConflict: outbox.dismissConflict,
  };
}
