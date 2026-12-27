import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { Link } from "wouter";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarHeader,
  useSidebar,
} from "@/components/ui/sidebar";
import { useAuth } from "@/hooks/use-auth";
import { useMedia } from "@/hooks/use-media";
import { useWindowUnder } from "@/hooks/use-mobile";
import { RailSessions } from "@/components/sessions/rail-sessions";
import { isSuperAdmin } from "@/components/admin/api";
import { openCommands } from "@/components/command-palette";
import { FOOT_ITEMS, MORE_ITEMS, RunningNote, useRailScene, useShellLocation } from "@/components/app-shell-nav";
import { recentSessions } from "@/lib/sessions";
import { onScenes } from "@/lib/workspaces";

const SHORT_LANDSCAPE = "(max-height: 500px) and (orientation: landscape)";

/** Closes the rail while a screen needs its width, and brings it back afterwards, only if this
 * closed it; its button and shortcut still open it meanwhile. True while it is closed by this. */
export function useRailFold(active: boolean) {
  const { open, setOpen } = useSidebar();
  const now = useRef({ open, setOpen });
  now.current = { open, setOpen };
  const [folded, setFolded] = useState(false), closed = useRef(false);
  const mark = (value: boolean) => { closed.current = value; setFolded(value); };
  // The person opened it meanwhile: from here on it is theirs.
  useEffect(() => { if (open && closed.current) mark(false); }, [open]);
  useEffect(() => {
    if (!active || !now.current.open) return;
    now.current.setOpen(false);
    mark(true);
    return () => { if (closed.current) { mark(false); now.current.setOpen(true); } };
  }, [active]);
  return folded;
}

/** One row: its name, and a note that goes to a second line when the rail is narrow. */
function RailLink({ href, testId, label, note, current = false }: { href: string; testId: string; label: string; note?: ReactNode; current?: boolean }) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton asChild isActive={current} className="h-auto min-h-11 flex-wrap content-center gap-y-0">
        <Link href={href} data-testid={testId} aria-current={current ? "page" : undefined}>
          <span className="grow">{label}</span>
          {note && <span className="text-[11px] text-muted-foreground">{note}</span>}
        </Link>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

/** What another account read must not stay on show when the account changes without a reload. */
function useOwnReads(account: string | undefined) {
  const client = useQueryClient(), seen = useRef(account);
  useEffect(() => {
    if (seen.current && account && seen.current !== account)
      for (const queryKey of [["/api/generate/jobs"], ["/api/dashboard/scenes"], recentSessions.queryKey]) void client.resetQueries({ queryKey });
    seen.current = account ?? seen.current;
  }, [account, client]);
}

/**
 * The rail: Search, the pages a person moves between, the scene to go on with,
 * the newest sessions (#1368), and Help and Settings at the foot. Phones have
 * no rail; More holds the same rows in the same order (#149).
 */
export function AppSidebar() {
  const { location, search, current } = useShellLocation();
  // #156: Field on a phone on its side needs the rail's width for the scene.
  const short = useMedia(SHORT_LANDSCAPE);
  useRailFold(short && current === "studio" && new URLSearchParams(search).get("field") === "1");
  // Known at the first render, unlike the sidebar's own: a phone asks for nothing the rail would show.
  const phone = useWindowUnder("width", 768);
  const on = useSidebar().open && !phone;
  const { user } = useAuth();
  useOwnReads(user?.id);
  const scene = useRailScene(on);
  const page = ({ id, href, label }: (typeof MORE_ITEMS | typeof FOOT_ITEMS)[number], note?: ReactNode) =>
    <RailLink key={id} href={href} testId={`rail-${id}`} label={label} note={note} current={location === href} />;
  const [renders, files] = MORE_ITEMS;

  return (
    <Sidebar role="navigation" aria-label="Primary">
      <SidebarHeader className="px-4 pb-1 pt-3">
        <Link href="/dashboard" data-testid="link-logo" aria-label="Scenographist, Scenes" className="flex min-h-11 items-center rounded-sm font-serif text-2xl text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring">
          Scenographist
        </Link>
      </SidebarHeader>

      {/* The foot scrolls with the rest, so a short window still shows every row. */}
      <SidebarContent className="dark:[&_[data-active=true]]:bg-primary/10 dark:[&_[data-active=true]]:text-primary">
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton type="button" aria-haspopup="dialog" data-testid="rail-search" className="mb-1 h-11 border border-sidebar-border bg-background text-muted-foreground" onClick={openCommands}>
                  <Search aria-hidden />
                  <span>Search</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              {/* The page it opens is still headed Scenes, so the row says so too. */}
              <RailLink href="/dashboard" testId="link-scenes" label="Studio" note="Scenes" current={onScenes(location)} />
              <RailLink href="/projects/new" testId="rail-new-scene" label="New scene" />
              {page(renders, <RunningNote key={location} on={on} />)}
              {scene && (
                <SidebarMenuItem>
                  <SidebarMenuButton asChild size="lg" isActive={scene.current}>
                    <Link href={scene.href} title={scene.name} data-testid="link-active-workspace" aria-current={scene.current ? "page" : undefined}>
                      <span className="grid min-w-0 leading-tight">
                        <span className="truncate">{scene.name}</span>
                        {scene.note && <span className="truncate text-[11px] text-muted-foreground">{scene.note}</span>}
                      </span>
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              )}
              {page(files)}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
        <RailSessions />
        <SidebarGroup className="mt-auto border-t border-sidebar-border">
          <SidebarGroupContent>
            <SidebarMenu>
              {FOOT_ITEMS.map((item) => page(item))}
              {/* Never offered to someone without the role, even on the open (denied) route. */}
              {isSuperAdmin(user) && <RailLink href="/admin" testId="link-operations" label="Operations" current={current === "operations"} />}
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
    </Sidebar>
  );
}
