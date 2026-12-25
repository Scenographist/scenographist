/**
 * When the scene on screen was last saved, and which take it came from
 * (#5, #156, #543). The time is the server's own, from its edit log.
 */
import { useEffect, useRef } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Scene, SceneLog } from "@shared/scene";
import { takesSettings, type Take } from "@shared/takes";

export interface SavedEdit { revision: number; time: string }
export const savedKey = (sceneId: string | undefined) => ["scene-saved", sceneId];
/** A live edit usually brings its time; only what it did not bring is asked for. */
export const ASK_AFTER = 1500;

/** The time of this revision's save; undefined while it is not known, or for a scene never edited. */
export function useSavedAt(scene: Pick<Scene, "id" | "revision"> | undefined, settled: boolean) {
  const client = useQueryClient(), key = savedKey(scene?.id);
  const { data } = useQuery<SavedEdit | null>({ queryKey: key, queryFn: () => null, enabled: false, initialData: null });
  const known = data?.revision === scene?.revision;
  useEffect(() => {
    if (!scene || !settled || known || scene.revision < 1) return;
    const { id, revision } = scene, aborted = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/scenes/${id}/ops?since=${revision - 1}`, { credentials: "include", signal: aborted.signal });
        if (!res.ok) return;
        const entry = ((await res.json()) as SceneLog[]).find((e) => e.revision === revision);
        if (entry) client.setQueryData<SavedEdit>(savedKey(id), { revision, time: entry.time });
      } catch { /* Without the time it says Saved, as before. */ }
    }, data ? ASK_AFTER : 0);
    return () => { clearTimeout(timer); aborted.abort(); };
  }, [scene?.id, scene?.revision, settled, known]);
  return known ? data?.time : undefined;
}

/** The number of the take the scene was last kept as, or brought back from. */
export function useSourceTake(scene: Pick<Scene, "id" | "settings" | "bounds"> | undefined) {
  const client = useQueryClient(), id = scene ? takesSettings(scene).currentTakeId : null, queryKey = [`/api/scenes/${scene?.id}/takes`];
  // Asking for the list makes a first take when there is none, so it is asked only when the scene names one.
  const { data } = useQuery<{ takes: Take[] }>({ queryKey, staleTime: 60_000, enabled: !!id });
  const take = data?.takes.find((t) => t.id === id), asked = useRef<string | null>(null);
  useEffect(() => {
    // Made just now or in another tab: read the list again, once for each.
    if (!data || !id || take || asked.current === id) return;
    asked.current = id;
    void client.invalidateQueries({ queryKey });
  }, [data, id, take]);
  return take?.number;
}

/** "14:02", with the day when it was not today. */
export function savedClock(time: string, now = new Date()) {
  const at = new Date(time);
  if (Number.isNaN(at.getTime())) return "";
  const clock = at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return at.toDateString() === now.toDateString() ? clock : `${at.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) })}, ${clock}`;
}
/** What follows "Saved": " 14:02 · from take 3". */
export function savedDetail(savedAt: string | undefined, take: number | undefined) {
  const clock = savedAt ? savedClock(savedAt) : "";
  // A phone's line has room for one of the two: the day when it was not today.
  return { clock, brief: clock.includes(", ") ? clock.slice(0, clock.lastIndexOf(", ")) : clock, take: take ? `from take ${take}` : "" };
}
