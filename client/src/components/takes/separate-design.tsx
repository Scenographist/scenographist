/**
 * Start another scene from a take (POST /api/takes/:id/scene). The scene on
 * screen does not change. The request keeps one id until the server answers it,
 * also when this closes or the page reloads, so sending it again after a lost
 * reply returns the same scene and never makes a second one.
 */
import { useEffect, useId, useRef } from "react";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import type { Scene } from "@shared/scene";
import type { SceneFromTake } from "@shared/scene-creation";
import type { Take } from "@shared/takes";
import { apiRequest } from "@/lib/queryClient";
import { errorStatus, outcomeUnknown, serverReason } from "@/lib/request-reason";
import { uuid } from "@/lib/uuid";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/** A request that was sent, and the scene it made once the server has said so. */
type Sent = SceneFromTake & { sceneId?: string };
/** A separate design that was asked for from a take, kept so that asking again never makes two scenes. */
const sentKey = (takeId: string) => `separate-design:${takeId}`;
function read(takeId: string): Sent | null {
  try {
    const sent = JSON.parse(sessionStorage.getItem(sentKey(takeId)) ?? "null") as Sent | null;
    return sent?.requestId && sent.title ? sent : null;
  } catch {
    return null;
  }
}
function keep(takeId: string, sent: Sent | null) {
  try {
    if (sent) sessionStorage.setItem(sentKey(takeId), JSON.stringify(sent));
    else sessionStorage.removeItem(sentKey(takeId));
  } catch { /* It is still kept while the page is open. */ }
}
/**
 * Nothing more will come of this request: a new one may follow. Any refusal settles a first
 * try. After a try without an answer, a pause or an ended session says nothing about that one.
 */
const settled = (error: Error, again: boolean) => again ? [400, 409, 422].includes(errorStatus(error) ?? 0) : !outcomeUnknown(error);

export function SeparateDesign({ take, scene, name, onName, onClose, onOpenScene }: {
  take: Take; scene: Scene;
  /** The name typed so far; none until something is typed. */
  name: string | undefined;
  onName: (name: string | undefined) => void;
  onClose: () => void;
  /** The new scene is being opened. */
  onOpenScene: () => void;
}) {
  const client = useQueryClient(), ids = useId();
  // In the query cache, so an answer that comes after this has closed is not lost.
  const key = ["separate-design", take.id];
  const { data: sent } = useQuery<Sent | null>({ queryKey: key, queryFn: () => read(take.id), initialData: () => read(take.id), enabled: false, gcTime: Infinity });
  const store = (next: Sent | null) => {
    keep(take.id, next);
    client.setQueryData<Sent | null>(key, next);
  };
  const typed = name ?? `${scene.title.slice(0, 180)}, option B`;
  const start = useMutation({
    mutationKey: key,
    // Without a connection, say so instead of sending it later unasked.
    networkMode: "always",
    mutationFn: async ({ requestId, title }: Sent & { again: boolean }) => (await (await apiRequest("POST", `/api/takes/${take.id}/scene`, { requestId, title })).json()) as Scene,
    onSuccess: (made, { requestId }) => {
      store({ requestId, title: made.title, sceneId: made.id });
      onName(undefined);
      for (const queryKey of [["/api/projects"], ["/api/dashboard/scenes"], [`/api/projects/${made.projectId}/scenes`]])
        void client.invalidateQueries({ queryKey });
    },
    onError: (error: Error, { title, again }) => {
      if (!settled(error, again)) return;
      store(null);
      onName(title);
    },
  });
  const sending = useIsMutating({ mutationKey: key }) > 0;
  const send = () => {
    const title = typed.trim();
    if (client.isMutating({ mutationKey: key }) || (!sent && !title)) return;
    const next = sent ?? { requestId: uuid(), title };
    store(next);
    start.mutate({ ...next, again: !!sent });
  };
  const box = useRef<HTMLElement>(null), made = sent?.sceneId;
  // On opening, and whenever the button that held focus is off or gone.
  useEffect(() => { box.current?.focus(); }, [made, sending]);
  const unanswered = !!sent && !made && !sending;
  const reason = start.error && !sending ? serverReason(start.error.message) : "";
  return (
    <section ref={box} tabIndex={-1} aria-labelledby={`${ids}-title`} aria-describedby={`${ids}-text`}
      className="mt-2 space-y-2 border border-dashed p-3 text-xs focus-visible:outline focus-visible:outline-1 focus-visible:outline-ring">
      <h3 id={`${ids}-title`} className="font-bold">A separate design from Take {take.number}</h3>
      {made ? (
        <>
          <p id={`${ids}-text`} role="status">Started “{sent!.title}” in the same project, a copy of Take {take.number}. “{scene.title}” has not changed.</p>
          <div className="flex flex-wrap gap-1">
            <Button size="sm" className="min-h-11 sm:min-h-9" asChild>
              <Link href={`/studio/${made}`} onClick={() => { store(null); onOpenScene(); }}>Open “{sent!.title}”</Link>
            </Button>
            <Button size="sm" variant="ghost" className="min-h-11 sm:min-h-9" onClick={() => { store(null); onClose(); }}>Stay here</Button>
          </div>
        </>
      ) : (
        <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); send(); }}>
          <div id={`${ids}-text`} className="space-y-1">
            <p>“{scene.title}” does not change. A new scene starts in the same project as a copy of Take {take.number} as it was saved, with its own takes and history.</p>
            <p className="text-muted-foreground">Not carried over: review links, comments, the approval, sessions, saved viewpoints, jobs, export and CAD history, and the brief. Changes made after Take {take.number} are not in it.</p>
          </div>
          <label className="block space-y-1">
            <span>Name of the new scene</span>
            <Input value={sent?.title ?? typed} maxLength={200} disabled={!!sent} onChange={(e) => onName(e.target.value)} className="min-h-11 text-xs sm:min-h-9" />
          </label>
          {unanswered && (
            <p role="alert">
              {reason && `${reason.replace(/\.$/, "")}. `}{start.error && !outcomeUnknown(start.error)
                ? <>It is still not known whether the earlier try started “{sent.title}”.</>
                : <>It is not known whether “{sent.title}” was started.</>} Trying again is safe: it finds that scene or starts it, and never makes two.
            </p>
          )}
          {/* A 409 can mean that an earlier try did make the scene, so only the server's sentence is said. */}
          {!sent && reason && <p role="alert">{errorStatus(start.error) !== 409 && "Nothing was started: "}{reason}</p>}
          {sending && <p role="status">Starting “{sent?.title}”…</p>}
          <div className="flex flex-wrap gap-1">
            <Button type="submit" size="sm" className="min-h-11 sm:min-h-9" disabled={sending || (!sent && !typed.trim())}>{unanswered ? "Try again" : "Start separate design"}</Button>
            <Button type="button" size="sm" variant="ghost" className="min-h-11 sm:min-h-9" onClick={onClose}>{sent ? "Close" : "Leave it as it is"}</Button>
          </div>
        </form>
      )}
    </section>
  );
}
