/** The scene changed after a change was proposed: what changed, and what the proposal means now (#1389). */
import { useEffect, useId, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Asked } from "@/components/studio/command-rail";
import { describeOp } from "@/components/studio/studio-states";
import { apiRequest } from "@/lib/queryClient";
import type { SessionDesk } from "@/lib/session-desk";
import { sessionsKey } from "@/lib/sessions";
import { cn } from "@/lib/utils";
import type { Scene, SceneLog, SceneObject } from "@shared/scene";
import type { SessionList } from "@shared/session-api";

const NONE: SceneObject[] = [];
const read = async <T,>(url: string) => (await apiRequest("GET", url)).json() as Promise<T>;
const place = (o: SceneObject) => JSON.stringify([o.position, o.size, o.rotation]);

/** The objects as the edits up to a revision left them. One that was added before the list begins is not known, and none is guessed. */
export function replayed(log: SceneLog[], until: number): SceneObject[] {
  const objects = new Map<string, SceneObject>();
  for (const { ops } of log.filter((entry) => entry.revision <= until)) for (const op of ops) {
    if (op.type === "add") objects.set(op.object.id, { ...op.object, provenance: "exact" });
    if (!("id" in op)) continue;
    const o = objects.get(op.id);
    if (op.type === "remove") objects.delete(op.id);
    else if (!o) continue;
    else if (op.type === "move") objects.set(op.id, { ...o, position: op.position });
    else if (op.type === "resize") objects.set(op.id, { ...o, size: op.size });
    else if (op.type === "rotate") objects.set(op.id, { ...o, rotation: op.rotation });
    else if (op.type === "rename") objects.set(op.id, { ...o, name: op.name });
    else if (op.type === "set visible") objects.set(op.id, { ...o, visible: op.visible });
  }
  return Array.from(objects.values());
}

/** What the page knows from the time of the proposal: the objects as they were, and those it can still name. */
interface Then { since: number; then?: SceneObject[]; known: SceneObject[] }
/** The edits saved since, read again as more come. With `session` also which of the person's sessions made them, and where the changed objects were. */
export function useWhatChanged(scene: Scene, { since, then, known }: Then, on: boolean, session?: SessionDesk) {
  const list = useQuery<SceneLog[]>({ queryKey: [`/api/scenes/${scene.id}/ops?since=${since}`], enabled: on, staleTime: 0 });
  const { data: log, refetch } = list, behind = on && !!log && (log.at(-1)?.revision ?? since) < scene.revision;
  useEffect(() => { if (behind) void refetch(); }, [behind, scene.revision, refetch]);
  const commands = (log ?? []).flatMap((entry) => entry.commandId ?? []);
  const titles = useQuery({
    queryKey: ["edit-sessions", session?.key, commands.join()],
    enabled: on && !!session && commands.length > 0,
    queryFn: async () => {
      const lists = (["active", "archived"] as const).map((state) => read<SessionList>(sessionsKey({ sceneId: scene.id, state, limit: "100" })[0]));
      const [{ commands: made }, ...own] = await Promise.all([read<{ commands: { id: string; sessionId: string | null }[] }>(`/api/scenes/${scene.id}/commands`), ...lists]);
      const names = new Map(own.flatMap(({ items }) => items.map((s) => [s.id, s.title])));
      return Object.fromEntries(made.flatMap(({ id, sessionId }) => !sessionId || !names.has(sessionId) ? [] : [[id, sessionId === session!.state.sessionId ? "this session" : `“${names.get(sessionId)}”`]]));
    },
    // An edit is there a moment before the record of who made it.
    refetchInterval: ({ state }) => state.dataUpdateCount < 3 && commands.some((id) => !state.data?.[id]) ? 1_000 : false,
  });
  // Only when the page did not see the scene as it was, as after a reload.
  const before = useQuery({ queryKey: ["edits-before", scene.id, since], enabled: on && !!session && !then, queryFn: () => read<SceneLog[]>(`/api/scenes/${scene.id}/ops?since=0`) });
  const past = useMemo(() => then ?? (before.data ? replayed(before.data, since) : NONE), [then, before.data, since]);
  const was = useMemo(() => !on || !session ? NONE : past.filter((o) => {
    const now = scene.objects.find((other) => other.id === o.id);
    return o.visible && (!now || place(now) !== place(o));
  }), [on, session, past, scene.objects]);
  return { log, failed: !!list.error, titles: titles.data, was, known: past === NONE ? known : [...known, ...past] };
}

/** Newest first, from the scene's own list of edits. */
export function WhatChanged({ scene, since, past: { log, failed, titles, known }, sheet, beside = false }: {
  scene: Scene; since: number; past: ReturnType<typeof useWhatChanged>; sheet: boolean;
  /** Next to what the proposal means now. */
  beside?: boolean;
}) {
  const id = useId(), all = (log ?? []).filter((entry) => entry.revision > since), complete = all[0]?.revision === since + 1;
  // Each applied request also notes its new take, which changes nothing in the scene.
  const newer = all.filter(({ ops }) => !ops.length || !ops.every((op) => op.type === "set scene setting" && op.key === "takes"));
  // An object that came and went since is in neither: its name is in the edit that added it.
  const added = newer.flatMap((entry) => entry.ops.flatMap((op) => op.type === "add" ? [op.object] : []));
  const gone = newer.flatMap((entry) => entry.ops.flatMap((op) => "id" in op ? [{ id: op.id, name: "an object that is gone" }] : []));
  const then = { ...scene, objects: [...scene.objects, ...known, ...added, ...gone] } as Scene;
  const when = (time: string) => {
    const at = new Date(time), clock = { hour: "2-digit", minute: "2-digit" } as const;
    return at.toDateString() === new Date().toDateString() ? at.toLocaleTimeString([], clock) : at.toLocaleString([], { day: "numeric", month: "short", ...clock });
  };
  return (
    <section aria-labelledby={id} data-testid="what-changed" className={beside ? "min-w-0 flex-1 basis-72" : sheet ? "pt-1" : "flex gap-3"}>
      <h3 id={id} className="shrink-0 text-amber-700 dark:text-amber-400">What changed since revision {since}{newer.length > 1 && ` · ${newer.length} edits`}</h3>
      {/* Two lines, or it would take the scene's height: the older edits are a scroll away. */}
      <div tabIndex={0} role="group" aria-labelledby={id} className={cn("min-w-0 flex-1 overflow-y-auto", sheet ? "max-h-24" : "max-h-8")}>
        <ol>
          {[...newer].reverse().map((entry) => (
            <li key={entry.revision}>
              Revision {entry.revision}, {when(entry.time)}{entry.commandId && titles?.[entry.commandId] && `, from ${titles[entry.commandId]}`}
              {" · "}{entry.ops.map((op) => describeOp(then, op)).join("; ") || "No object was changed"}
              {entry.snapshotRequired && " · the settings of the scene may have changed too"}
            </li>
          ))}
        </ol>
        {complete && !newer.length && <p>Only the takes: a take was saved or marked. Nothing in the scene changed.</p>}
        {!complete && <p className="text-muted-foreground">{failed && !log ? "The list of edits could not be read." : !log ? "Reading the list of edits…" : all.length ? "Older edits are not in the list any more." : "The list of edits does not say."}</p>}
      </div>
    </section>
  );
}

/** What the proposal means on the scene as it is now. `change`: what it would do there. */
export function whatItMeans({ verdict, message, rows }: Asked, change: string, known: SceneObject[]): { title: string; words: string; said: string } {
  // The scene names a missing object by its id, which says nothing to a person.
  const missing = /^Object not found: (.+)$/.exec(message ?? "")?.[1];
  if (verdict === "lost" || verdict === "ask-again") return {
    title: verdict === "lost" ? "Your proposal no longer fits" : "Your proposal has to be asked again",
    words: missing ? `${known.find((o) => o.id === missing)?.name ?? "The object it is about"} is not in the scene any more.` : message ?? "",
    said: "it cannot be applied. Your conversation is kept",
  };
  if (!rows.length) return { title: "Your proposal, checked again", words: message ?? "", said: "nothing is left to apply" };
  return verdict === "new" ? { title: "A new proposal", words: `Your words now give another change. ${change}`, said: "it is a new proposal. Nothing is applied until you choose" }
    : { title: "Your proposal, checked again", words: `It still fits. ${change}`, said: "it still fits. Nothing is applied until you choose" };
}
