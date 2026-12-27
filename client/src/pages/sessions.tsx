/** All sessions (#1368): a person's own sessions and project chats, open or archived, and a search by name. */
import { useRef, useState } from "react";
import { Link } from "wouter";
import { keepPreviousData, useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SessionSearch } from "@/components/sessions/session-search";
import { SessionToday } from "@/components/sessions/session-today";
import { useDebounce } from "@/hooks/use-debounce";
import { apiRequest } from "@/lib/queryClient";
import { relativeTime } from "@/lib/relative-time";
import { errorStatus } from "@/lib/request-reason";
import { newSessionHref, refreshSessions, sessionHref, sessionNote, sessionPlace, sessionReason, sessionsKey } from "@/lib/sessions";
import { cn } from "@/lib/utils";
import type { ListedSession, SessionList } from "@shared/session-api";

type State = ListedSession["state"];
const touch = "h-11 sm:h-9";

export default function Sessions() {
  const client = useQueryClient();
  const [text, setText] = useState(""), query = useDebounce(text.trim(), 250);
  const [state, setState] = useState<State>("active");
  const [said, setSaid] = useState<{ text: string; failed?: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const status = useRef<HTMLParagraphElement>(null);
  const key = sessionsKey({ state, chats: "1", limit: "30" });
  const list = useInfiniteQuery({
    queryKey: [...key, "pages"],
    queryFn: async ({ pageParam }) =>
      (await (await apiRequest("GET", `${key[0]}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ""}`)).json()) as SessionList,
    initialPageParam: "",
    getNextPageParam: (page) => page.next,
    staleTime: 0,
    // The other list's counts stay in the buttons while this one is read; its rows do not.
    placeholderData: keepPreviousData,
  });
  const counts = list.data?.pages[0].counts;
  // A session that changed between two pages can be on both.
  const rows = list.isPlaceholderData ? undefined
    : list.data && Array.from(new Map(list.data.pages.flatMap((page) => page.items).map((s) => [s.id, s])).values());

  // The control that was pressed goes with its row, so what was said takes focus.
  const say = (text: string, failed = false) => { setSaid({ text, failed }); status.current?.focus(); };
  const move = async (s: ListedSession) => {
    if (busy) return;
    const archive = s.state === "active";
    setBusy(s.id);
    try {
      await apiRequest("PATCH", `/api/sessions/${encodeURIComponent(s.id)}`, { state: archive ? "archived" : "active" });
      say(archive ? `“${s.title}” is archived. The scene has not changed.` : `“${s.title}” is back in your list.`);
    } catch (error) {
      say(errorStatus(error) === 404 ? `“${s.title}” is not in your sessions any more. It or its project was deleted.`
        : `“${s.title}” was not ${archive ? "archived" : "brought back"}. ${sessionReason(error)}`, true);
    }
    await refreshSessions(client);
    setBusy(null);
  };
  const more = async () => {
    const read = await list.fetchNextPage();
    if (!read.isError && !read.hasNextPage) say("All of them are shown now.");
  };

  return (
    <div className="flex-1 overflow-auto">
      <div className="max-w-5xl space-y-5 p-4 sm:p-6 lg:p-9">
        <h1 className="font-serif text-3xl sm:text-4xl">{query ? "Search" : "All sessions"}</h1>
        <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">
          Search the names of projects, scenes and sessions
          <Input type="search" autoComplete="off" className="h-12 text-base text-foreground" value={text} data-testid="input-search-names"
            onChange={(e) => { setText(e.target.value); setSaid(null); }} />
        </label>
        <p ref={status} role="status" tabIndex={-1} data-testid="sessions-said"
          className={cn("text-sm [overflow-wrap:anywhere] focus:outline-none focus-visible:ring-1 focus-visible:ring-ring", !said && "sr-only", said?.failed && "text-destructive")}>{said?.text}</p>
        {query ? <SessionSearch query={query} /> : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div role="group" aria-label="Which sessions" className="flex rounded-md border">
                {([["active", "Open"], ["archived", "Archived"]] as const).map(([id, name]) => (
                  <Button key={id} type="button" variant="ghost" className={cn(touch, state === id && "bg-primary/10 text-primary")} aria-pressed={state === id}
                    onClick={() => { setState(id); setSaid(null); }}>{name}{counts && ` · ${counts[id]}`}</Button>
                ))}
              </div>
              <Button asChild className={touch}><Link href={newSessionHref()}>+ New session</Link></Button>
            </div>
            {list.isError && (
              <section role="alert" className="flex flex-wrap items-center gap-3 text-sm">
                <p>{rows ? "The newest state of your sessions" : "Your sessions"} could not be read. {sessionReason(list.error)}</p>
                <Button variant="outline" className={touch} disabled={list.isFetching} onClick={() => void list.refetch()}>Try again</Button>
              </section>
            )}
            {rows ? rows.length ? (
              <ul className="space-y-2.5" aria-label={state === "active" ? "Open sessions" : "Archived sessions"}>
                {rows.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-md border bg-card py-1.5 pl-4 pr-2 sm:grid sm:grid-cols-[minmax(0,1fr)_16rem_7.5rem]" data-testid={`session-${s.id}`}>
                    <Link href={sessionHref(s)} className="flex min-h-11 min-w-0 flex-1 basis-56 flex-col justify-center rounded-sm hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
                      <span className="text-[15px] [overflow-wrap:anywhere]">{s.title}</span>
                      <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                        {sessionPlace(s)} · <time dateTime={s.lastActiveAt} title={new Date(s.lastActiveAt).toLocaleString()}>{relativeTime(s.lastActiveAt)}</time>
                      </span>
                    </Link>
                    <span className={cn("min-w-0 flex-1 basis-44 text-xs", s.waiting && !s.sceneDeleted && s.sceneTitle ? "text-primary" : "text-muted-foreground")}>{sessionNote(s)}</span>
                    {s.origin !== "chat" && (
                      <Button variant="ghost" className={cn(touch, "text-primary")} aria-label={`${s.state === "active" ? "Archive" : "Bring back"}: ${s.title}`}
                        aria-disabled={busy !== null || undefined} onClick={() => void move(s)}>
                        {busy === s.id ? "Saving…" : s.state === "active" ? "Archive" : "Bring back"}
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="rounded-md border border-dashed p-5 text-sm">
                {state === "archived" ? "Nothing is archived." : "No open sessions. Start one about any of your scenes."}
              </p>
            ) : !list.isError && <p role="status" className="text-sm">Reading your sessions…</p>}
            {rows && list.hasNextPage && (
              <Button variant="outline" className={touch} aria-disabled={list.isFetchingNextPage || undefined} onClick={() => { if (!list.isFetchingNextPage) void more(); }}>
                {list.isFetchingNextPage ? "Reading more…" : "Show more"}
              </Button>
            )}
            <SessionToday />
            <p className="text-xs leading-relaxed text-muted-foreground">
              Archiving a session only takes it off your list. The scene and every edit you made stay. Only you see your
              sessions. Project chats are listed here too; you rename and delete them on their project’s page.
            </p>
          </>
        )}
      </div>
    </div>
  );
}
