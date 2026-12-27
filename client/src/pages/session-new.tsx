/** New session (#1368): one scene, a name if wanted, Start. It opens the scene in the Studio. */
import { useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { openNewScene } from "@/components/new-scene/new-scene-sheet";
import { SessionToday } from "@/components/sessions/session-today";
import { apiRequest } from "@/lib/queryClient";
import { relativeTime } from "@/lib/relative-time";
import { errorStatus } from "@/lib/request-reason";
import { refreshSessions, sessionReason, sessionsKey } from "@/lib/sessions";
import { cn } from "@/lib/utils";
import { uuid } from "@/lib/uuid";
import type { DashboardScene, ProjectListItem } from "@shared/schema";
import type { SessionList } from "@shared/session-api";
import type { Session } from "@shared/sessions";
import type { Take } from "@shared/takes";

const touch = "h-11 sm:h-9";
/** Scenes offered before "Another scene": the ones changed last. */
const FIRST = 4;
const TITLE = 200;

export default function NewSession() {
  const client = useQueryClient(), [, navigate] = useLocation();
  const linked = new URLSearchParams(useSearch()).get("scene");
  const scenes = useQuery<DashboardScene[]>({ queryKey: ["/api/dashboard/scenes"], staleTime: 0 });
  const projects = useQuery<ProjectListItem[]>({ queryKey: ["/api/projects"], staleTime: 30_000 });
  const [picked, setPicked] = useState<string | null>(null), [name, setName] = useState("");
  const [all, setAll] = useState(false), [find, setFind] = useState("");
  const [busy, setBusy] = useState(false), [failed, setFailed] = useState("");
  const finder = useRef<HTMLInputElement>(null);
  /** What was last sent. Trying again for the same scene and typed name sends it unchanged, so a lost answer starts one session. */
  const operation = useRef<{ asked: string; input: { operationId: string; projectId: string; sceneId: string; title: string } }>();

  const items = scenes.data ?? [];
  const byId = (id: string | null) => items.find((s) => s.id === id);
  const linkedMissing = !!linked && !byId(linked);
  // An earlier list may lack a scene made since. Only a list read for this page can say that it is gone, or that there is none.
  const unsure = !picked && (linkedMissing || !items.length) && (!scenes.isFetchedAfterMount || scenes.isError);
  // Kept once shown, so that a newer list cannot move the session to another scene.
  const preset = unsure ? undefined : byId(linked) ?? items[0];
  if (!picked && preset) setPicked(preset.id);
  const chosen = byId(picked);
  const already = useQuery<SessionList>({ queryKey: sessionsKey({ sceneId: chosen?.id ?? "", limit: "1" }), enabled: !!chosen });
  const open = already.data?.counts?.active ?? 0, earlier = open + (already.data?.counts?.archived ?? 0);
  // Branching is done in Takes. A scene without a take has nothing to branch from.
  const takes = useQuery<{ takes: Take[] }>({ queryKey: [`/api/scenes/${chosen?.id}/takes`], enabled: !!chosen?.latestTake, staleTime: 0 });
  const newest = takes.data?.takes.reduce<Take | undefined>((a, b) => (a && a.number > b.number ? a : b), undefined);
  const asked = JSON.stringify([picked, name.trim()]), again = operation.current?.asked === asked ? operation.current.input : undefined;
  const usual = again ? again.title : chosen ? `Session on ${chosen.title.slice(0, TITLE - 30)}${earlier ? `, ${earlier + 1}` : ""}` : "";
  const shown = all ? items.filter((s) => s === chosen || s.title.toLowerCase().includes(find.trim().toLowerCase()))
    : items.filter((s, n) => n < FIRST || s === chosen);

  const start = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (!chosen) { setFailed("Choose a scene first."); return; }
    const input = again ?? { operationId: uuid(), projectId: chosen.projectId, sceneId: chosen.id, title: name.trim() || usual };
    operation.current = { asked, input };
    setBusy(true);
    setFailed("");
    try {
      const { session } = (await (await apiRequest("POST", "/api/sessions", input)).json()) as { session: Session };
      void refreshSessions(client);
      navigate(`/studio/${encodeURIComponent(chosen.id)}?session=${encodeURIComponent(session.id)}`);
    } catch (error) {
      setBusy(false);
      if (errorStatus(error) === 404) {
        setFailed(`“${chosen.title}” is not in your scenes any more. It was deleted, or its project was. Choose another scene.`);
        void scenes.refetch();
      } else setFailed(`The session was not confirmed. ${sessionReason(error)} Start it again: it is made once only.`);
    }
  };

  return (
    <div className="flex-1 overflow-auto">
      <form onSubmit={start} className="max-w-3xl space-y-5 p-4 sm:p-6 lg:p-9">
        <div className="space-y-2">
          <h1 className="font-serif text-3xl sm:text-4xl">New session</h1>
          <p className="text-sm text-muted-foreground">Your own piece of work on one scene. A scene can have several.</p>
        </div>
        {scenes.isPending || (unsure && !scenes.isError) ? <p role="status" className="text-sm">Reading your scenes…</p> : scenes.isError && (!scenes.data || unsure) ? (
          <section role="alert" className="flex flex-wrap items-center gap-3 text-sm">
            <p>Your scenes could not be read. {sessionReason(scenes.error)}</p>
            <Button type="button" variant="outline" className={touch} disabled={scenes.isFetching} onClick={() => void scenes.refetch()}>Try again</Button>
          </section>
        ) : !items.length ? (
          <div className="space-y-3 rounded-md border border-dashed p-5 text-sm">
            <p>A session is about a scene, and you have none yet. Make one first, then come back here.</p>
            <Button type="button" className={touch} onClick={() => openNewScene()}>New scene · free</Button>
          </div>
        ) : (
          <>
            {linkedMissing ? (
              <p role="status" className="text-sm">The scene you came from is not in your scenes. It was deleted, or it is not yours. Choose another one.</p>
            ) : !chosen && !failed && (
              <p role="status" className="text-sm">The scene you chose is not in your scenes any more. It was deleted, or its project was. Choose another one.</p>
            )}
            <fieldset className="space-y-2">
              <legend className="mb-2 text-xs text-muted-foreground">Which scene</legend>
              {all && (
                <Input ref={finder} type="search" autoComplete="off" aria-label="Find a scene by name" placeholder="Find a scene by name" className="h-11"
                  value={find} onChange={(e) => setFind(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }} />
              )}
              {shown.map((s) => (
                <label key={s.id} className={cn("flex cursor-pointer flex-wrap items-center gap-x-3.5 gap-y-1 rounded-md border bg-card px-4 py-2.5 text-sm focus-within:ring-1 focus-within:ring-ring", s === chosen && "border-primary")}>
                  <input type="radio" name="scene" className="h-[18px] w-[18px] shrink-0 accent-primary" checked={s === chosen} onChange={() => { setPicked(s.id); setFailed(""); }} />
                  <span className="min-w-0 flex-1 basis-48 [overflow-wrap:anywhere]">
                    {s.title}
                    <span className="block text-xs text-muted-foreground">
                      {[projects.data?.find((p) => p.id === s.projectId)?.title, `changed ${relativeTime(s.updatedAt)}`].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                  {s === chosen && open > 0 && <span className="text-xs text-muted-foreground">{open} open {open === 1 ? "session" : "sessions"} already</span>}
                </label>
              ))}
              {all && find.trim() && shown.every((s) => s === chosen) && <p role="status" className="text-xs">No other scene has “{find.trim()}” in its name.</p>}
              <div className="flex flex-wrap gap-x-4">
                {!all && items.length > shown.length && (
                  <Button type="button" variant="ghost" className={cn(touch, "px-2 text-primary")} onClick={() => { setAll(true); requestAnimationFrame(() => finder.current?.focus()); }}>
                    Another scene ({items.length} in all)
                  </Button>
                )}
                <Button type="button" variant="ghost" className={cn(touch, "px-2 text-primary")} onClick={() => openNewScene()}>A new scene</Button>
              </div>
            </fieldset>
            <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
              Name, if you want one
              <Input autoComplete="off" maxLength={TITLE} className="h-11 text-sm text-foreground" value={name} placeholder={chosen && `Otherwise “${usual}”`} onChange={(e) => { setName(e.target.value); setFailed(""); }} />
            </label>
            <div className="grid gap-3 text-xs leading-relaxed sm:grid-cols-2">
              <p className="rounded-md border bg-card p-3"><span className="block text-primary">Stays private</span>The session and its name. Only you see your sessions.</p>
              <p className="rounded-md border bg-card p-3"><span className="block text-amber-700 dark:text-amber-400">Changes the scene itself</span>Every edit you make in the Studio. All your sessions on {chosen?.title ?? "that scene"} show it.</p>
            </div>
            <SessionToday />
            {failed && <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">{failed}</p>}
            <div className="flex flex-wrap items-center justify-end gap-3 border-t pt-4">
              {chosen && newest && (
                <Button asChild variant="ghost" className={cn(touch, "mr-auto px-2 text-primary")}>
                  <Link href={`/studio/${encodeURIComponent(chosen.id)}?take=${encodeURIComponent(newest.id)}`}>Branch from Take {newest.number} instead</Link>
                </Button>
              )}
              <Button asChild variant="outline" className={touch}><Link href="/sessions">Cancel</Link></Button>
              <Button type="submit" className={touch} aria-disabled={busy || undefined}>{busy ? "Starting…" : "Start session"}</Button>
            </div>
          </>
        )}
      </form>
    </div>
  );
}
