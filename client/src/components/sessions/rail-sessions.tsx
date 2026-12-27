import { Link } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "@/components/ui/sidebar";
import { useShellLocation } from "@/components/app-shell-nav";
import { newSessionHref, sessionHref, sessionsKey } from "@/lib/sessions";
import { cn } from "@/lib/utils";
import type { SessionList } from "@shared/session-api";

const RECENT = sessionsKey({ limit: "3" });

/** The rail's sessions (#1368): the three newest, a new one and all of them. */
export function RailSessions() {
  const { location, search, sceneId } = useShellLocation(), { open } = useSidebar();
  const current = location.startsWith("/studio/") ? new URLSearchParams(search).get("session") : null;
  // A folded rail reads nothing. Another tab or device may have changed the list meanwhile.
  const list = useQuery<SessionList>({ queryKey: RECENT, enabled: open, staleTime: 30_000, refetchOnWindowFocus: true });
  const link = (href: string, page: string, label: string, className?: string) => (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={location === page} className={className}>
        <Link href={href} aria-current={location === page ? "page" : undefined}><span>{label}</span></Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
  return (
    <SidebarGroup>
      <SidebarGroupLabel id="rail-sessions">Sessions</SidebarGroupLabel>
      <SidebarGroupContent>
        <SidebarMenu aria-labelledby="rail-sessions">
          {link(newSessionHref(sceneId), "/sessions/new", "+ New session", "text-primary")}
          {(list.data?.items ?? []).map((s) => (
            <SidebarMenuItem key={s.id}>
              <SidebarMenuButton asChild size="lg" isActive={s.id === current}>
                <Link href={sessionHref(s)} title={s.title} aria-current={s.id === current ? "true" : undefined} data-testid={`rail-session-${s.id}`}>
                  <span className="grid min-w-0 leading-tight">
                    <span className="truncate">{s.title}</span>
                    <span className={cn("truncate text-[11px]", s.waiting ? "text-primary" : "text-muted-foreground")}>
                      {s.sceneDeleted ? "Scene deleted" : s.waiting ? "1 proposal waiting" : s.sceneTitle ?? "No scene"}
                    </span>
                  </span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          ))}
          {list.isError && !list.data && <li className="px-2 py-1 text-[11px] text-muted-foreground">Recent sessions could not be read</li>}
          {link("/sessions", "/sessions", "All sessions", "text-xs")}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  );
}
