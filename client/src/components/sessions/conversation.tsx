/** The conversation of the session on screen (#1368): what was asked, what came of it, and Undo on what was applied. */
import { forwardRef, useLayoutEffect, useRef, useSyncExternalStore, type ReactNode } from "react";
import { X } from "lucide-react";
import { Link } from "wouter";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { ReturnNotice } from "@/components/studio/return-notice";
import { viewportBridge } from "@/components/studio/viewport-bridge";
import { apiRequest } from "@/lib/queryClient";
import { viewFrom } from "@/lib/seat-view";
import { deskOf, messagesKey, SHOW_WORST, type DeskState, type SessionDesk } from "@/lib/session-desk";
import { sessionReason } from "@/lib/sessions";
import { cn } from "@/lib/utils";
import type { MessageList } from "@shared/session-api";
import type { SessionMessage } from "@shared/sessions";

const OUTCOME = { applied: "applied", rejected: "rejected", "set-aside": "set aside" };
const who = ({ role, event }: SessionMessage) => role === "user" ? "You asked"
  : event?.kind === "question" ? "Asked back" : event?.kind === "proposal" ? "Proposed change" : event && event.kind !== "answer" ? "The scene" : "Answer";

const NEVER = () => () => {};
/** What an answer was read from, whether that still stands, and the seat it is about. */
function ReadFrom({ message: { id, event }, desk }: { message: SessionMessage; desk: SessionDesk | undefined }) {
  const seated = useSyncExternalStore(desk?.subscribe ?? NEVER, () => desk?.state.seated ?? null) === id;
  if (event?.kind !== "answer") return null;
  const { revision, seat } = event, scene = desk?.scene;
  return (<>
    <p className="text-muted-foreground">Read from revision {revision}.{scene && scene.revision > revision && ` The scene is at revision ${scene.revision} now, so this may be out of date.`}</p>
    {seat && desk && (viewFrom(desk.scene, seat)
      ? <Button size="sm" type="button" variant="outline" className="mt-1 min-h-11" onClick={() => seated ? viewportBridge.get().view?.leave?.() : desk.sit(seat, id)}>{seated ? "Back to your view" : SHOW_WORST}</Button>
      : <p className="text-muted-foreground">Its seat is not in the scene any more.</p>)}
  </>);
}

/** The messages, the newest page first and older ones on request. */
export function Conversation({ desk, sessionId, undone, undoing, onUndo }: {
  /** What was read is one account's, and not for the next one in this browser. */
  desk?: string;
  sessionId: string | null;
  /** Commands undone from this page: the conversation says so a moment later. */
  undone: ReadonlySet<string>;
  undoing: boolean;
  onUndo: (commandId: string) => void;
}) {
  const client = useQueryClient(), open = deskOf(client, desk);
  const box = useRef<HTMLDivElement>(null), list = useRef<HTMLOListElement>(null), before = useRef({ first: 0, last: 0, height: 0 });
  const read = useInfiniteQuery({
    queryKey: [...messagesKey(sessionId ?? ""), desk],
    queryFn: async ({ pageParam }) => (await (await apiRequest("GET", `${messagesKey(sessionId!)[0]}?limit=30${pageParam && `&cursor=${pageParam}`}`)).json()) as MessageList,
    initialPageParam: "", getNextPageParam: (page) => page.next, enabled: !!sessionId, staleTime: 0,
  });
  // A message that came between two readings can be on both pages.
  const messages = Array.from(new Map((read.data?.pages ?? []).flatMap((page) => page.items).map((m) => [m.seq, m])).values()).sort((a, b) => a.seq - b.seq);
  const taken = new Set([...Array.from(undone), ...messages.flatMap((m) => (m.event?.kind === "undone" ? [m.event.commandId] : []))]);
  const first = messages[0]?.seq ?? 0, last = messages.at(-1)?.seq ?? 0;
  // The newest is in view when it comes; older ones appear above what was being read.
  useLayoutEffect(() => {
    const scroller = box.current?.closest<HTMLElement>("[data-conversation-scroll]"), was = before.current;
    if (!scroller) return;
    if (last !== was.last) scroller.scrollTop = scroller.scrollHeight;
    else if (first !== was.first) scroller.scrollTop += scroller.scrollHeight - was.height;
    before.current = { first, last, height: scroller.scrollHeight };
  }, [first, last]);
  return (
    <div ref={box} className="space-y-3 text-xs leading-relaxed" data-testid="conversation">
      {!sessionId ? (
        <p>Nothing was asked here yet. Your first question starts a session on this scene, named after it, and its answer is kept there.</p>
      ) : (<>
        {read.hasNextPage && (
          <Button size="sm" type="button" variant="outline" className="min-h-11" aria-disabled={read.isFetchingNextPage || undefined}
            onClick={() => { if (!read.isFetching) void read.fetchNextPage().then(({ hasNextPage }) => { if (!hasNextPage) list.current?.focus({ preventScroll: true }); }); }}>
            {read.isFetchingNextPage ? "Reading…" : "Show earlier messages"}
          </Button>
        )}
        <ol ref={list} tabIndex={-1} aria-label="What was said" className="space-y-3 outline-none">
          {messages.map((m) => {
            const { event } = m, applied = event?.kind === "applied" ? event.commandId : null;
            return (
              <li key={m.seq} className={cn("border-l-2 pl-2.5", m.role === "user" ? "border-primary" : "border-border")}>
                <p className="text-[11px] text-muted-foreground">{who(m)} · <time dateTime={m.createdAt}>{new Date(m.createdAt).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })}</time></p>
                <p className="whitespace-pre-line [overflow-wrap:anywhere]">{m.text}</p>
                <ReadFrom message={m} desk={open} />
                {event?.kind === "proposal" && <p className={event.outcome ? "text-muted-foreground" : "text-primary"}>{event.outcome ? OUTCOME[event.outcome] : "waiting for you"}</p>}
                {applied && (taken.has(applied) ? <p className="text-muted-foreground">undone</p>
                  : <Button size="sm" type="button" variant="outline" className="mt-1 min-h-11" aria-label={`Undo ${m.text}`} aria-disabled={undoing || undefined}
                      onClick={() => { if (undoing) return; onUndo(applied); list.current?.focus({ preventScroll: true }); }}>Undo</Button>)}
              </li>
            );
          })}
        </ol>
        {read.isPending && <p role="status">Reading the conversation…</p>}
        {read.data && !messages.length && <p>Nothing was asked in this session yet.</p>}
        {read.isError && (
          <div role="alert" className="flex flex-wrap items-center gap-2">
            <p>{messages.length ? "The newest messages" : "The conversation"} could not be read. {sessionReason(read.error)}</p>
            <Button size="sm" type="button" variant="outline" className="min-h-11" disabled={read.isFetching} onClick={() => void read.refetch()}>Try again</Button>
          </div>
        )}
      </>)}
      <p className="border-t pt-2 text-muted-foreground">Only you see your sessions. An edit you apply changes the scene, for all of them. Fixed rules read what you ask here.</p>
    </div>
  );
}

/** Its place beside the scene on a wide screen, where Precision is too: one of them at a time. */
export const ConversationPanel = forwardRef<HTMLElement, { id: string; name: string | null; onClose: () => void; children: ReactNode }>(function ConversationPanel({ id, name, onClose, children }, ref) {
  return (
    <aside ref={ref} id={id} aria-label="Conversation" className="flex w-[340px] shrink-0 flex-col border-l bg-card font-mono text-xs [@container_(max-width:819px)]:max-h-[50dvh] [@container_(max-width:819px)]:w-full [@container_(max-width:819px)]:border-l-0 [@container_(max-width:819px)]:border-t">
      <div className="flex shrink-0 items-center gap-2 px-3 py-2">
        <div className="min-w-0 flex-1">
          <h2 tabIndex={-1} className="font-serif text-lg outline-none">Conversation</h2>
          {name && <p className="mt-1 truncate text-muted-foreground" title={name}>{name}</p>}
        </div>
        <Button size="sm" type="button" variant="outline" className="min-h-11 min-w-11 px-0" aria-label="Close the conversation" onClick={onClose}><X aria-hidden /></Button>
      </div>
      <div data-conversation-scroll tabIndex={0} role="group" aria-label="Messages" className="min-h-0 flex-1 overflow-y-auto px-3 pb-3 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring">{children}</div>
    </aside>
  );
});

const PROBLEM = {
  missing: "This session is not available.",
  archived: "This session is archived, so nothing can be asked in it.",
  elsewhere: "This session is not available on this scene.",
};
/** Why the session in the address is not open. The scene is, as always. */
export function SessionNotice({ desk, problem }: { desk: SessionDesk; problem: NonNullable<DeskState["problem"]> }) {
  return (
    <ReturnNotice testId="session-notice" onDismiss={desk.dismiss}>
      {problem === "unread" ? (
        <span className="flex flex-wrap items-center gap-2">This session could not be read just now, so what waits in it is not shown.
          <Button size="sm" type="button" variant="outline" className="min-h-9 touch:min-h-11" onClick={() => void desk.sync()}>Try again</Button>
        </span>
      ) : <>{PROBLEM[problem]} The scene opened as usual{desk.memory.current?.text ? ", and your text is kept" : ""}. Your next question starts a new session.{" "}
        <Link href="/sessions" className="inline-flex items-center text-primary underline touch:min-h-11">{problem === "archived" ? "Bring it back in All sessions" : "All sessions"}</Link></>}
    </ReturnNotice>
  );
}
