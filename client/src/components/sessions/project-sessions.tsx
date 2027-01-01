import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { partTitle } from "@/components/project/project-scenes";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { sessionHref, sessionNote, sessionsKey } from "@/lib/sessions";
import type { SessionList } from "@shared/session-api";

/** One project's open sessions: the five newest, and the way to all of them. Under its chats, or as a part of the project's page. */
export function ProjectSessions({ projectId, part }: { projectId: string; part?: boolean }) {
  const { data, isError, isFetching, refetch } = useQuery<SessionList>({ queryKey: sessionsKey({ projectId, limit: "5" }), staleTime: 0 });
  const Title = part ? "h2" : "h4";
  return (
    <section aria-labelledby="project-sessions" className={cn("space-y-1 text-sm", part ? "-mx-3" : "border-t p-2")}>
      <Title id="project-sessions" className={part ? `px-3 ${partTitle}` : "px-3 py-1 text-xs font-semibold uppercase tracking-wider text-muted-foreground"}>Sessions{data && ` · ${data.counts.active}`}</Title>
      {data?.items.map((s) => {
        const words = (note: string) => (
          <>
            <span className="[overflow-wrap:anywhere]">{s.title}</span>
            <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{note}</span>
          </>
        );
        // Without a scene it would open its project, which is this page.
        return !s.sceneTitle ? <p key={s.id} className="flex min-h-11 flex-col justify-center px-3 py-1">{words("It has no scene any more")}</p> : (
          <Link key={s.id} href={sessionHref(s)} className="flex min-h-11 flex-col justify-center rounded-md px-3 py-1 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
            {words(`${s.sceneTitle} · ${sessionNote(s)}`)}
          </Link>
        );
      })}
      {data && !data.items.length && <p className="px-3 text-muted-foreground">No open sessions on this project’s scenes.</p>}
      {isError && !data && (
        <p role="alert" className="flex flex-wrap items-center gap-2 px-3">
          The sessions could not be read.
          <Button variant="outline" size="sm" className="touch:min-h-11" disabled={isFetching} onClick={() => void refetch()}>Try again</Button>
        </p>
      )}
      <Link href="/sessions" className="flex min-h-11 items-center rounded-md px-3 text-primary hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">All sessions</Link>
    </section>
  );
}
