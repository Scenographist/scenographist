import { useEffect, useRef } from "react";
import { Activity, Box, Clapperboard, FileCheck2, Plug, PenLine } from "lucide-react";
import { Link } from "wouter";
import logoImage from "@assets/logo-light@2x_1768752514901.webp";
import {
  Sidebar,
  SidebarContent,
  SidebarGroup,
  SidebarGroupContent,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarHeader,
  SidebarFooter,
  useSidebar,
} from "@/components/ui/sidebar";
import { useAuth } from "@/hooks/use-auth";
import { isSuperAdmin } from "@/components/admin/api";
import { onScenes, workspace, workspaceHref, type WorkspaceId } from "@/lib/workspaces";
import { useLastWorkspace, useShellLocation } from "@/components/app-shell-nav";

const icons: Record<WorkspaceId, React.ComponentType<{ className?: string }>> = {
  "first-project": PenLine,
  studio: Box,
  review: FileCheck2,
  connect: Plug,
  operations: Activity,
};

const SHORT_LANDSCAPE = "(max-height: 500px) and (orientation: landscape)";

/** #156: Field on a phone on its side needs the rail's width for the scene. The
 * rail closes on entry and comes back on rotation or on leaving Field; its
 * button and shortcut still open it meanwhile. */
function useFieldRail(field: boolean) {
  const { open, setOpen } = useSidebar();
  const now = useRef({ open, setOpen });
  now.current = { open, setOpen };
  const closed = useRef(false);
  useEffect(() => {
    const query = window.matchMedia(SHORT_LANDSCAPE);
    const apply = () => {
      if (field && query.matches) {
        if (now.current.open) { closed.current = true; now.current.setOpen(false); }
      } else if (closed.current) { closed.current = false; now.current.setOpen(true); }
    };
    apply();
    query.addEventListener("change", apply);
    return () => query.removeEventListener("change", apply);
  }, [field]);
}

/**
 * The rail (#149) keeps only Scenes and the active workspace: the open one, or
 * the returning user's last one. Apps, Draw, Voice, Jobs and Account are in
 * More; other workspaces are in the breadcrumb chooser and Commands.
 */
export function AppSidebar() {
  const { location, search, current, sceneId } = useShellLocation();
  useFieldRail(current === "studio" && new URLSearchParams(search).get("field") === "1");
  const last = useLastWorkspace();
  const { user } = useAuth();
  const operator = isSuperAdmin(user);
  // Operations is never offered in the rail to someone without the role, even
  // when it was their last workspace or the open (denied) route.
  const usable = (id: WorkspaceId | undefined | null) => !!id && (id !== "operations" || operator);
  // On Connect the rail stays the way back to the open scene: the breadcrumb
  // already names Connect.
  const id: WorkspaceId = current !== "connect" && usable(current) ? current! : usable(last?.id) ? last!.id : "studio";
  const active = id === current;
  const href = active ? location : last?.id === id ? last.href : workspaceHref(id, sceneId) ?? "/studio";
  const ws = workspace(id);
  const Icon = icons[id];

  return (
    <Sidebar role="navigation" aria-label="Primary">
      <SidebarHeader className="p-4">
        <Link href="/dashboard" data-testid="link-logo" aria-label="Scenographist, Scenes">
          <img src={logoImage} alt="" className="w-8 h-8 object-contain" />
        </Link>
      </SidebarHeader>

      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={onScenes(location)}>
                  <Link href="/dashboard" data-testid="link-scenes" aria-current={onScenes(location) ? "page" : undefined}>
                    <Clapperboard className="h-4 w-4" />
                    <span>Scenes</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={active}>
                  <Link
                    href={href}
                    data-testid={id === "operations" ? "link-operations" : "link-active-workspace"}
                    aria-current={active ? "page" : undefined}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{ws.railLabel}</span>
                    {id === "studio" && <kbd className="ml-auto text-xs">S</kbd>}
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="p-3">
        <p className="text-[11px] leading-relaxed text-muted-foreground">Apps, Draw, Voice, Jobs and Account are in More</p>
      </SidebarFooter>
    </Sidebar>
  );
}
