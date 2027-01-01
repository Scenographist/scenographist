import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { sessionHref, sessionPlace, sessionReason, sessionsKey } from "@/lib/sessions";
import type { DashboardScene, ProjectListItem } from "@shared/schema";
import type { SessionList } from "@shared/session-api";

/** Projects, scenes and sessions whose name holds `query`. Nothing inside them is searched, and the page says so. */
export function SessionSearch({ query }: { query: string }) {
  const projects = useQuery<ProjectListItem[]>({ queryKey: ["/api/projects"], staleTime: 30_000 });
  const scenes = useQuery<DashboardScene[]>({ queryKey: ["/api/dashboard/scenes"], staleTime: 30_000 });
  const named = { q: query.slice(0, 200), chats: "1", limit: "50" };
  const open = useQuery<SessionList>({ queryKey: sessionsKey({ ...named, state: "active" }), staleTime: 0 });
  const archived = useQuery<SessionList>({ queryKey: sessionsKey({ ...named, state: "archived" }), staleTime: 0 });

  const holds = (name: string) => name.toLowerCase().includes(query.toLowerCase());
  const projectTitle = (id: string) => projects.data?.find((p) => p.id === id)?.title;
  const groups = [
    { name: "Projects", reads: [projects], items: (projects.data ?? []).filter((p) => holds(p.title))
      .map((p) => ({ id: p.id, name: p.title, note: `Project · ${p.sceneCount} ${p.sceneCount === 1 ? "scene" : "scenes"}`, href: `/projects/${encodeURIComponent(p.id)}` })) },
    { name: "Scenes", reads: [scenes], items: (scenes.data ?? []).filter((s) => holds(s.title))
      .map((s) => ({ id: s.id, name: s.title, note: `Scene${projectTitle(s.projectId) ? ` in ${projectTitle(s.projectId)}` : ""}`, href: `/studio/${encodeURIComponent(s.id)}` })) },
    { name: "Sessions", reads: [open, archived], items: [...(open.data?.items ?? []), ...(archived.data?.items ?? [])]
      .map((s) => ({ id: s.id, name: s.title, href: sessionHref(s),
        note: `${s.origin === "chat" ? "Project chat" : s.state === "archived" ? "Archived session" : "Session"} · ${sessionPlace(s)}${s.sceneDeleted ? " · scene in Recently deleted" : ""}` })) },
  ];
  const failed = groups.filter((g) => g.reads.some((r) => r.isError)), reading = groups.some((g) => g.reads.some((r) => r.isPending));
  const cut = !!open.data?.next || !!archived.data?.next;
  const hits = groups.reduce((n, g) => n + g.items.length, 0);
  return (
    <>
      <p role="status" className="text-sm [overflow-wrap:anywhere]" data-testid="search-count">
        {reading ? "Searching…"
          : hits ? `${hits}${cut ? " or more" : ""} ${hits === 1 ? "result" : "results"} for “${query}”.`
          : failed.length ? `Nothing found for “${query}” in what could be read.`
          : `Nothing found for “${query}”. Search looks only at the names of your projects, scenes and sessions, not inside them.`}
        {cut && " Only the newest matching sessions are listed."}
      </p>
      {failed.map((g) => (
        <section key={g.name} role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          <p>{g.name} could not be searched. {sessionReason(g.reads.find((r) => r.isError)!.error)}</p>
          <Button variant="outline" className="h-11 sm:h-9" onClick={() => g.reads.forEach((r) => { if (r.isError) void r.refetch(); })}>Try again</Button>
        </section>
      ))}
      {groups.filter((g) => g.items.length).map((g) => (
        <section key={g.name} aria-label={g.name} className="space-y-2">
          <h2 className="text-xs uppercase tracking-wide text-muted-foreground">{g.name}</h2>
          <ul className="space-y-2">
            {g.items.map((item) => (
              <li key={item.id}>
                <Link href={item.href} className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-0.5 rounded-md border bg-card px-4 py-2 hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
                  <span className="min-w-0 flex-1 basis-56 [overflow-wrap:anywhere]">{item.name}</span>
                  <span className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">{item.note}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}
