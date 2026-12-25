/**
 * When the scene on screen was last saved, and which take it came from
 * (#5, #156, #543). The time is the server's own, from its edit log.
 */
import { useEffect, useState } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import type { Scene, SceneLog } from "@shared/scene";
import { takesSettings, type Take } from "@shared/takes";

export interface SavedEdit { revision: number; time: string }
export const savedKey = (sceneId: string | undefined) => ["scene-saved", sceneId];
/** A live edit usually brings its time; only what it did not bring is asked for. */
export const ASK_AFTER = 1500;

/**
 * What a panel on the page has read, or is reading, of the same list: an account
 * has a limited number of requests a minute, and this is not worth a second one.
 */
async function alreadyRead<T>(client: QueryClient, url: string): Promise<T | undefined> {
  if (!client.getQueryCache().find({ queryKey: [url] })?.isActive()) return undefined;
  return client.fetchQuery<T>({ queryKey: [url], staleTime: Infinity }).catch(() => undefined);
}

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
        // Advanced shows the history.
        let entry = (await alreadyRead<SceneLog[]>(client, `/api/scenes/${id}/ops?since=0`))?.find((e) => e.revision === revision);
        if (aborted.signal.aborted) return;
        if (!entry) {
          const res = await fetch(`/api/scenes/${id}/ops?since=${revision - 1}`, { credentials: "include", signal: aborted.signal });
          if (!res.ok) return;
          entry = ((await res.json()) as SceneLog[]).find((e) => e.revision === revision);
        }
        if (entry) client.setQueryData<SavedEdit>(savedKey(id), { revision, time: entry.time });
      } catch { /* Without the time it says Saved, as before. */ }
    }, data ? ASK_AFTER : 0);
    return () => { clearTimeout(timer); aborted.abort(); };
  }, [scene?.id, scene?.revision, settled, known]);
  return known ? data?.time : undefined;
}

/** The number of the take the scene was last kept as, or brought back from. With `ask` false, only when the page has read it already. */
export function useSourceTake(scene: Pick<Scene, "id" | "settings" | "bounds"> | undefined, ask = true) {
  const client = useQueryClient(), id = scene ? takesSettings(scene).currentTakeId : null;
  const { data: list } = useQuery<{ takes: Take[] }>({ queryKey: [`/api/scenes/${scene?.id}/takes`], enabled: false });
  // Its own small answer, read once for each take: the takes list is read again on
  // every job event. Asking for that list makes a first take when there is none, so
  // it is asked only when the scene names one.
  const { data } = useQuery<number | null>({
    queryKey: ["scene-source-take", scene?.id, id], enabled: !!id && ask, staleTime: Infinity, retry: false,
    queryFn: async ({ signal }) => {
      const read = (await alreadyRead<{ takes: Take[] }>(client, `/api/scenes/${scene!.id}/takes`))?.takes.find((t) => t.id === id);
      if (read) return read.number;
      const res = await fetch(`/api/scenes/${scene!.id}/takes`, { credentials: "include", signal });
      if (!res.ok) throw new Error(String(res.status));
      return ((await res.json()) as { takes: Take[] }).takes.find((t) => t.id === id)?.number ?? null;
    },
  });
  return (id && list?.takes?.find((t) => t.id === id)?.number) || (data ?? undefined);
}

/** Today, drawn again when the day changes, also in a tab that slept through midnight. */
export function useToday() {
  const [day, setDay] = useState(() => new Date().toDateString());
  useEffect(() => {
    const look = () => setDay(new Date().toDateString()), now = new Date();
    const timer = setTimeout(look, new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1).getTime() - now.getTime());
    document.addEventListener("visibilitychange", look);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", look); };
  }, [day]);
  return day;
}
/** "14:02", with the day when it was not today. */
export function savedClock(time: string, now = new Date()) {
  const at = new Date(time);
  if (Number.isNaN(at.getTime())) return "";
  const clock = at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  return at.toDateString() === now.toDateString() ? clock : `${at.toLocaleDateString(undefined, { day: "numeric", month: "short", ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }) })}, ${clock}`;
}
/** What follows "Saved": all of it, and what a phone's line has room for: the time, or the day when it was not today. */
export function savedDetail(savedAt: string | undefined, take: number | undefined) {
  const clock = savedAt ? savedClock(savedAt) : "", day = clock.lastIndexOf(", ");
  return { full: [clock, take && `from take ${take}`].filter(Boolean).join(" · "), brief: day < 0 ? clock : clock.slice(0, day) };
}
