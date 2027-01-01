import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { onlineManager, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useSearch } from "wouter";
import {
  ArrowLeft,
  Bell,
  BookOpen,
  Command,
  Check,
  CircleHelp,
  ChevronDown,
  FileText,
  FolderOpen,
  LayoutGrid,
  ListTodo,
  ListTree,
  Lock,
  LogOut,
  MoreHorizontal,
  PenLine,
  Settings,
} from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb";
import { accountDisplayName, accountInitials } from "@/lib/account-identity";
import { useUnread } from "@/components/notices";
import { Button } from "@/components/ui/button";
import { openNewScene } from "@/components/new-scene/new-scene-sheet";
import { AppClock } from "@/components/app-chrome";
import { openCommands } from "@/components/command-palette";
import { useLargeText } from "@/hooks/use-large-text";
import { connectionState, type TokenConnection } from "@/components/connect/directory";
import { useAuth } from "@/hooks/use-auth";
import { useIsMobile } from "@/hooks/use-mobile";
import { useCreditAccount } from "@/hooks/use-credit-account";
import { creditSummary } from "@/lib/credits";
import { isSuperAdmin } from "@/components/admin/api";
import { registerCommandSource } from "@/lib/command-sources";
import { errorStatus } from "@/lib/request-reason";
import { SCENE_BRIEF_COMMAND, registerShortcut, useShortcut, useShortcuts } from "@/lib/shortcuts";
import type { DashboardScene } from "@shared/schema";
import {
  WORKSPACES,
  currentWorkspace,
  forgetScene,
  locationLabel,
  onScenes,
  readLastWorkspace,
  readOpenScene,
  sceneIdOf,
  workspace,
  workspaceHref,
  writeLastWorkspace,
  writeOpenScene,
  type LastWorkspace,
  type WorkspaceId,
} from "@/lib/workspaces";

/** The route as the shell reads it: one source for the rail, breadcrumb and chooser. */
export function useShellLocation() {
  const [location] = useLocation();
  const search = useSearch();
  const { user } = useAuth();
  const current = currentWorkspace(location, search);
  // Connect keeps the scene that was open: its address does not name one.
  const sceneId = sceneIdOf(location) ?? (current === "connect" ? readOpenScene(user?.id) : undefined);
  return { location, search, current, sceneId, label: locationLabel(location, search) };
}

/** What reading a scene here came to. "gone" is what Studio shows as not found. */
function useSceneRead(id: string | undefined): "loaded" | "gone" | undefined {
  const client = useQueryClient();
  return useSyncExternalStore(
    useCallback((changed) => client.getQueryCache().subscribe(changed), [client]),
    () => {
      const read = id ? client.getQueryState(["/api/scenes", id]) : undefined;
      if ([403, 404].includes(errorStatus(read?.error) ?? 0)) return "gone";
      return read?.data !== undefined ? "loaded" : undefined;
    },
  );
}

/**
 * The returning user's last workspace (#149). Written whenever a workspace
 * route is open; read by the rail when the route is Scenes or a More page.
 * Connect is not written: its rail link is the way back to the scene. Nor is a
 * scene that has not loaded, and one that is gone is forgotten.
 */
export function useLastWorkspace(): LastWorkspace | null {
  const { location, search, current } = useShellLocation();
  const account = useAuth().user?.id;
  const open = sceneIdOf(location);
  const read = useSceneRead(open);
  const [last, setLast] = useState(() => ({ account, value: readLastWorkspace(account) }));
  useEffect(() => {
    if (!account || !open || !read) return;
    if (read === "loaded") return writeOpenScene(account, open);
    forgetScene(account, open);
    setLast({ account, value: readLastWorkspace(account) });
  }, [account, open, read]);
  useEffect(() => {
    if (!account || !current || current === "connect" || (open && read !== "loaded")) return;
    const value = { id: current, href: `${location}${search ? `?${search}` : ""}` };
    writeLastWorkspace(account, value);
    setLast({ account, value });
  }, [account, current, location, search, open, read]);
  // Another account signed in here: what this one remembers, not the last one's.
  return last.account === account ? last.value : readLastWorkspace(account);
}

/** Moves focus to an element on the page that is about to render. */
function focusWhenReady(selector: string) {
  let tries = 0;
  const tick = () => {
    const el = document.querySelector<HTMLElement>(selector);
    if (el) {
      el.scrollIntoView?.({ block: "start" });
      el.focus({ preventScroll: true });
    } else if (++tries < 60) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function useOpenWorkspace() {
  const [, navigate] = useLocation();
  const { sceneId } = useShellLocation();
  return useCallback(
    (id: WorkspaceId) => {
      const href = workspaceHref(id, sceneId);
      if (!href) return false;
      navigate(href);
      if (id === "connect") focusWhenReady("#connect-heading");
      return true;
    },
    [navigate, sceneId],
  );
}

/** Phone only: the rail's Scenes link becomes Back in the top bar. */
export function BackToScenes() {
  const { location } = useShellLocation();
  if (onScenes(location)) return null;
  return (
    <Link
      href="/dashboard"
      aria-label="Back to Scenes"
      data-testid="link-back-to-scenes"
      className="md:hidden inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-border text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
    >
      <ArrowLeft className="h-4 w-4" aria-hidden />
    </Link>
  );
}

const rowClass =
  "flex w-full min-h-11 md:min-h-9 items-center justify-between gap-3 rounded-sm px-2.5 text-left text-xs hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring";

/**
 * Workspace chooser (#149): the breadcrumb's last item. Switching keeps the
 * scene; Operations stays listed for everyone and explains the role it needs.
 */
export function WorkspaceChooser() {
  const { location, current, sceneId, label: routeLabel } = useShellLocation();
  // On Scenes the breadcrumb already names the page; the chooser names its job.
  const label = onScenes(location) ? "Workspace" : routeLabel, large = useLargeText();
  // Below lg the bar has no room for the longer names; the rail's shorter
  // ones are read whole, and the button's name keeps the full one.
  const narrow = useIsMobile(1024);
  const shown = narrow && current ? workspace(current).railLabel : label;
  const { user } = useAuth();
  const operator = isSuperAdmin(user);
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState(false);
  const openWorkspace = useOpenWorkspace();
  const keepFocus = useRef(false);
  useShortcut({ id: "shell-workspace", label: "Switch workspace", key: "", run: useCallback(() => setOpen(true), []), group: "Shell" });
  useEffect(() => {
    if (!open) setWhy(false);
  }, [open]);

  const choose = (id: WorkspaceId) => {
    keepFocus.current = id === "connect";
    setOpen(false);
    openWorkspace(id);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={`Workspace: ${label}. Switch workspace`}
          // Only name the panel while it exists (Radix would point at a missing id).
          aria-controls={open ? "workspace-chooser-panel" : undefined}
          data-testid="button-workspace-chooser"
          className="inline-flex min-w-0 h-11 md:h-8 items-center gap-1.5 rounded-sm border border-border bg-card px-2 text-xs text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <span className="truncate">{large ? shown.replace(/^Experience /, "") : shown}</span>
          <ChevronDown className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Workspace"
        id="workspace-chooser-panel"
        className="w-[min(20rem,calc(100vw-2rem))] p-1.5"
        onCloseAutoFocus={(e) => {
          if (keepFocus.current) e.preventDefault();
          keepFocus.current = false;
        }}
      >
        <p className="px-2.5 pb-1.5 pt-1 text-[11px] text-muted-foreground">Scene and selection stay when you switch</p>
        <nav aria-label="Workspaces">
          <ul className="flex flex-col gap-0.5">
            {WORKSPACES.map((w) => {
              const isCurrent = current === w.id;
              if (w.id === "operations" && !operator) {
                return (
                  <li key={w.id} className="mt-1 border-t border-border pt-1">
                    <button
                      type="button"
                      className={`${rowClass} text-muted-foreground`}
                      aria-expanded={why}
                      aria-controls="workspace-operations-why"
                      data-testid="workspace-operations-locked"
                      onClick={() => setWhy((v) => !v)}
                    >
                      <span className="flex items-center gap-1.5">
                        <Lock className="h-3 w-3" aria-hidden />
                        Operations
                      </span>
                      <span className="text-[11px]">Admin role</span>
                    </button>
                    {why && (
                      <p id="workspace-operations-why" className="px-2.5 pb-1.5 text-[11px] leading-relaxed text-muted-foreground">
                        Operations needs the Admin role. An owner of this studio can grant it; this page stays open.
                      </p>
                    )}
                  </li>
                );
              }
              const href = workspaceHref(w.id, sceneId);
              const kbd = w.key ? <kbd className="font-mono text-[11px] text-muted-foreground">{w.key.toUpperCase()}</kbd> : null;
              if (!href) {
                return (
                  <li key={w.id}>
                    <button type="button" aria-disabled="true" className={`${rowClass} text-muted-foreground cursor-not-allowed`} aria-describedby={`workspace-${w.id}-why`}>
                      {w.label}
                      <span id={`workspace-${w.id}-why`} className="text-[11px]">
                        Open a scene first
                      </span>
                    </button>
                  </li>
                );
              }
              return (
                <li key={w.id} className={w.id === "operations" ? "mt-1 border-t border-border pt-1" : undefined}>
                  <Link
                    href={href}
                    aria-current={isCurrent ? "page" : undefined}
                    data-testid={`link-workspace-${w.id}`}
                    className={`${rowClass} ${isCurrent ? "bg-primary/10 text-primary" : "text-foreground"}`}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                      e.preventDefault();
                      choose(w.id);
                    }}
                  >
                    {w.label}
                    {isCurrent ? (
                      <span className="flex items-center gap-1 text-[11px]">
                        <Check className="h-3 w-3" aria-hidden />
                        Current
                      </span>
                    ) : (
                      kbd
                    )}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <p className="px-2.5 pt-1.5 text-[11px] text-muted-foreground">G then F, R or C · S for Studio · Esc closes</p>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Compact breadcrumb (#149): Scenes / scene / workspace. The last item is the
 * workspace chooser. On phones Back replaces Scenes (see BackToScenes).
 */
export function AppBreadcrumb({ scene }: { scene?: ReactNode }) {
  const { location } = useShellLocation();
  const home = onScenes(location);
  return (
    <Breadcrumb className="min-w-0">
      <BreadcrumbList className="flex-nowrap min-w-0 gap-1.5 sm:gap-2">
        <BreadcrumbItem className="hidden md:inline-flex">
          {home ? (
            <BreadcrumbPage>Scenes</BreadcrumbPage>
          ) : (
            <BreadcrumbLink asChild>
              <Link href="/dashboard">Scenes</Link>
            </BreadcrumbLink>
          )}
        </BreadcrumbItem>
        <BreadcrumbSeparator className="hidden md:block">/</BreadcrumbSeparator>
        {scene && (
          <>
            <BreadcrumbItem className="hidden sm:inline-flex min-w-0">{scene}</BreadcrumbItem>
            <BreadcrumbSeparator className="hidden sm:block">/</BreadcrumbSeparator>
          </>
        )}
        {/* A long scene name gives way first; the workspace name stays whole. */}
        <BreadcrumbItem className={scene ? "min-w-0 sm:shrink-0" : "min-w-0"}>
          <WorkspaceChooser />
        </BreadcrumbItem>
      </BreadcrumbList>
    </Breadcrumb>
  );
}

export function displayNameFor(user: { firstName?: string | null; lastName?: string | null; email?: string | null }): string {
  return accountDisplayName(user);
}

/** No dialog or sheet is open over the page. The command list is one itself and does not count, so its own rows
 * stay available; nor does a popover beside its button, such as More, which opens that list at large text. */
const noDialogOpen = () => !Array.from(document.querySelectorAll('[role="dialog"]'))
  .some((dialog) => !dialog.querySelector("[cmdk-root]") && !dialog.closest("[data-radix-popper-content-wrapper]"));

/** Destinations that left the rail for More (#149), in the order More lists them. */
export const MORE_ITEMS = [
  { id: "apps", label: "Apps", note: "Integrations", href: "/apps", testId: "link-apps", icon: LayoutGrid },
  { id: "jobs", label: "Jobs", note: "Render queue", href: "/queue", testId: "link-render-queue", icon: ListTree },
  { id: "files", label: "Files", note: "Project uploads", href: "/files", testId: "link-files", icon: FolderOpen },
  { id: "knowledge", label: "Knowledge", note: "Project references", href: "/references", testId: "menu-knowledge", icon: BookOpen },
  { id: "tasks", label: "Tasks", note: "Kanban", href: "/tasks", testId: "menu-tasks", icon: ListTodo },
  { id: "notices", label: "Notices", note: "Reviews and jobs", href: "/dashboard?notices=1", testId: "link-notices", icon: Bell },
] as const;

function MoreLink({ href, testId, children, onPick, current }: { href: string; testId: string; children: ReactNode; onPick: () => void; current?: boolean }) {
  return (
    <Link
      href={href}
      data-testid={testId}
      aria-current={current ? "page" : undefined}
      className={`${rowClass} ${current ? "bg-primary/10 text-primary" : "text-foreground"}`}
      onClick={onPick}
    >
      {children}
    </Link>
  );
}

/** The jobs list holds the newest 50; older ones may be active too. */
const JOBS_LISTED = 50;

/**
 * Live notes load when More opens: these mount with its panel and nowhere else.
 * Offline, a read waits for the connection without an error (isPaused).
 */
function JobsNote() {
  const jobs = useQuery<{ status: string }[]>({ queryKey: ["/api/generate/jobs"], staleTime: 0 });
  if (jobs.isError || (jobs.isPaused && !jobs.data)) return <>Count unavailable</>;
  const count = (status: string) => (jobs.data ?? []).filter((job) => job.status === status).length;
  const least = (jobs.data?.length ?? 0) >= JOBS_LISTED ? "+" : "";
  const active = ["running", "queued"].filter(count).map((status) => `${count(status)}${least} ${status}`);
  return <>{active.join(" · ") || "Render queue"}</>;
}
function AppsNote() {
  const tokens = useQuery<TokenConnection[]>({ queryKey: ["/api/tokens"], staleTime: 0 });
  if (tokens.isError || (tokens.isPaused && !tokens.data)) return <>Count unavailable</>;
  if (!tokens.data) return <>Integrations</>;
  const n = tokens.data.filter((token) => !["revoked", "expired"].includes(connectionState(token))).length;
  return <>{n ? `${n} ${n === 1 ? "connection" : "connections"}` : "No connections"}</>;
}
function NoticesNote() {
  const unread = useUnread();
  return <>{unread ? `${unread} unread` : "Reviews and jobs"}</>;
}
function CreditsNote() {
  const { data, isError, failed } = useCreditAccount();
  if (isError || failed) return <>Credit balance unavailable</>;
  if (!data) return <>Loading credits…</>;
  return <>{data.status === "funded" ? creditSummary(data) : "No credit balance in this workspace"}</>;
}
const LIVE_NOTES: Partial<Record<(typeof MORE_ITEMS)[number]["id"], () => JSX.Element>> = { apps: AppsNote, jobs: JobsNote, notices: NoticesNote };

/**
 * More (#149): the one disclosure for Apps, Jobs, Files, Knowledge, Tasks,
 * Notices and the account (settings, local clock, sign out). On phones it also starts
 * with New scene, because a page's own actions take its place in the top bar.
 * Below 900 px it also has the open scene's brief, when there is one.
 */
export function MoreMenu() {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const toSheet = useRef(false);
  const sceneBrief = useShortcuts().find((c) => c.id === SCENE_BRIEF_COMMAND && c.enabled?.() !== false);
  const large = useLargeText();
  const [location, navigate] = useLocation();
  const { user } = useAuth();
  const unread = useUnread(!!user);
  useShortcut({ id: "shell-more", label: "Open More: apps, jobs, files, account", key: "", run: useCallback(() => setOpen(true), []), group: "Shell" });
  // Every destination in More is also a palette command. New scene already has
  // one: Workspace: First project (G F) opens the same /projects/new flow.
  useEffect(() => {
    const offs = [
      ...MORE_ITEMS.map((item) =>
        registerShortcut({
          id: `shell-open-${item.id}`,
          label: item.id === "jobs" ? "Open Jobs (render queue)" : `Open ${item.label}`,
          key: "",
          run: () => navigate(item.href),
          group: "Shell",
        }),
      ),
      // Speaking and sketching a brief are part of New scene (they were Voice and Draw).
      // Named so that typing "new scene" still finds plain New scene first. Off while a
      // dialog is open: over New scene itself they would start it again and empty its brief.
      registerShortcut({ id: "shell-new-scene-speak", label: "Voice: speak a brief (New scene)", key: "", run: () => openNewScene({ brief: "", speak: true }), enabled: noDialogOpen, group: "Shell" }),
      registerShortcut({ id: "shell-new-scene-sketch", label: "Draw: sketch a reference (New scene)", key: "", run: () => openNewScene({ brief: "", sketch: true }), enabled: noDialogOpen, group: "Shell" }),
      registerShortcut({ id: "shell-open-settings", label: "Open Settings", key: "", run: () => navigate("/settings"), group: "Shell" }),
    ];
    return () => offs.forEach((off) => off());
  }, [navigate]);
  const close = () => setOpen(false);
  // A sheet returns focus to whatever had it when it opened. Its row is
  // gone by then, so hand focus to More first, and do not let the closing
  // panel take it back from the sheet.
  const pickSheet = () => {
    toSheet.current = true;
    trigger.current?.focus();
    close();
  };
  const pickCommands = () => { pickSheet(); openCommands(); };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          ref={trigger}
          type="button"
          variant="outline"
          aria-controls={open ? "more-panel" : undefined}
          data-testid="button-more"
          className="relative h-11 w-11 md:h-8 md:w-8 shrink-0 p-0"
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden />
          {unread > 0 && <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-primary" aria-hidden data-testid="unread-notices" />}
          {/* The name lists what the panel holds at this width. */}
          <span className="sr-only">
            More: {large && <span className="lg:hidden">commands, </span>}<span className="md:hidden">new scene, </span>{sceneBrief && <span className="min-[900px]:hidden">scene brief, </span>}apps, jobs, files, account{unread > 0 && `, ${unread} unread ${unread === 1 ? "notice" : "notices"}`}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label="More"
        id="more-panel"
        // Short phones: the panel stops at the screen edge and scrolls.
        collisionPadding={8}
        className="max-h-[var(--radix-popover-content-available-height)] w-[min(20rem,calc(100vw-2rem))] overflow-y-auto overscroll-contain p-1.5"
        data-testid="more-menu"
        // Radix skips links when it picks the first focus, which would land on
        // Sign out. Start on the first row shown at this width instead.
        onOpenAutoFocus={(e) => {
          const rows = (e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>("nav a, nav button");
          for (const row of Array.from(rows)) {
            row.focus();
            if (document.activeElement === row) return e.preventDefault();
          }
        }}
        onCloseAutoFocus={(e) => {
          if (toSheet.current) e.preventDefault();
          toSheet.current = false;
        }}
      >
        <nav aria-label="More">
          <ul className="flex flex-col gap-0.5">
            {/* At large text on a phone its button leaves the bar (#137). */}
            {large && <li className="lg:hidden">
              <button type="button" className={rowClass} aria-haspopup="dialog" data-testid="menu-commands" onClick={pickCommands}>
                <span className="flex items-center gap-2">
                  <Command className="h-4 w-4 text-muted-foreground" aria-hidden />
                  Commands
                </span>
              </button>
            </li>}
            {/* Phones only: from md up New scene is always in the top bar. */}
            <li className="md:hidden">
              <MoreLink href="/projects/new" testId="menu-new-scene" onPick={pickSheet}>
                <span className="flex items-center gap-2">
                  <PenLine className="h-4 w-4 text-muted-foreground" aria-hidden />
                  New scene
                </span>
                <span className="text-[11px] text-muted-foreground">Blank, sample or brief</span>
              </MoreLink>
            </li>
            {sceneBrief && (
              <li className="min-[900px]:hidden">
                <button type="button" className={`${rowClass} text-foreground`} data-testid="menu-scene-brief" onClick={() => { pickSheet(); sceneBrief.run(); }}>
                  <span className="flex items-center gap-2">
                    <FileText className="h-4 w-4 text-muted-foreground" aria-hidden />
                    Scene brief
                  </span>
                  <span className="text-[11px] text-muted-foreground">What this scene started from</span>
                </button>
              </li>
            )}
            {MORE_ITEMS.map((item) => {
              const Live = LIVE_NOTES[item.id];
              return <li key={item.id}>
                <MoreLink href={item.href} testId={item.testId} onPick={close} current={location === item.href}>
                  <span className="flex items-center gap-2">
                    <item.icon className="h-4 w-4 text-muted-foreground" aria-hidden />
                    {item.label}
                  </span>
                  <span className="text-[11px] text-muted-foreground" data-testid={`more-note-${item.id}`}>{Live ? <Live /> : item.note}</span>
                </MoreLink>
              </li>;
            })}
          </ul>
        </nav>
        <section aria-label="Account" data-testid="more-account" className="mt-1.5 border-t border-border pt-1.5">
          <div className="flex items-center gap-2.5 px-2.5 py-1.5">
            <span aria-hidden className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted text-[11px]">
              {user ? accountInitials(user) : "?"}
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-xs" data-testid="more-account-name">{user ? displayNameFor(user) : "Loading…"}</span>
              {user?.email && <span className="truncate text-[11px] text-muted-foreground">{user.email}</span>}
            </span>
          </div>
          <div className="px-2.5 pb-1 text-[11px] text-muted-foreground">
            <AppClock />
            <p data-testid="more-credits"><CreditsNote /></p>
          </div>
          <ul className="flex flex-col gap-0.5">
            <li>
              <MoreLink href="/settings" testId="menu-settings" onPick={close} current={location === "/settings"}>
                <span className="flex items-center gap-2">
                  <Settings className="h-4 w-4 text-muted-foreground" aria-hidden />
                  Settings
                </span>
                <span className="text-[11px] text-muted-foreground">Account, units, data</span>
              </MoreLink>
            </li>
            <li>
              <MoreLink href="/help" testId="menu-help" onPick={close} current={location === "/help"}>
                <span className="flex items-center gap-2">
                  <CircleHelp className="h-4 w-4 text-muted-foreground" aria-hidden />
                  Help
                </span>
                <span className="text-[11px] text-muted-foreground">Tools and guides</span>
              </MoreLink>
            </li>
            <li>
              <button
                type="button"
                className={`${rowClass} text-destructive`}
                data-testid="menu-signout"
                onClick={async () => {
                  await fetch("/api/logout", { method: "POST", credentials: "include" });
                  window.location.href = "/";
                }}
              >
                <span className="flex items-center gap-2">
                  <LogOut className="h-4 w-4" aria-hidden />
                  Sign out
                </span>
              </button>
            </li>
          </ul>
        </section>
        <p className="px-2.5 pt-1.5 text-[11px] text-muted-foreground">Esc closes and returns to More</p>
      </PopoverContent>
    </Popover>
  );
}

/**
 * Workspace commands (#149): G then F, R or C, Go to Scenes and Projects. Studio keeps
 * its existing S; Operations keeps its operator-only palette command.
 */
export function ShellCommands() {
  const [, navigate] = useLocation();
  const { sceneId } = useShellLocation();
  const openWorkspace = useOpenWorkspace();
  const client = useQueryClient();
  // Scenes by name in Commands (#362), from the list Scenes itself shows.
  useEffect(() => {
    const queryKey = ["/api/dashboard/scenes"];
    return registerCommandSource({
      id: "scene",
      heading: "Scenes",
      // Offline the read would wait without a word; refuse it, so Commands says so.
      load: () => onlineManager.isOnline() ? client.fetchQuery({ queryKey, staleTime: 30_000 }) : Promise.reject(new Error("Offline")),
      items: () => (client.getQueryData<DashboardScene[]>(queryKey) ?? []).map((s) => ({
        id: s.id, name: s.title, detail: "Open in Studio", run: () => navigate(`/studio/${encodeURIComponent(s.id)}`),
      })),
    });
  }, [client, navigate]);
  useEffect(() => {
    const offs = [
      registerShortcut({ id: "shell-scenes", label: "Go to Scenes", key: "", run: () => navigate("/dashboard"), group: "Shell" }),
      registerShortcut({ id: "shell-projects", label: "Go to Projects", key: "", run: () => navigate("/projects"), group: "Shell" }),
      registerShortcut({ id: "shell-deleted", label: "Go to Recently deleted", key: "", run: () => navigate("/recently-deleted"), group: "Shell" }),
      ...(["first-project", "review", "connect"] as const).map((id) =>
        registerShortcut({
          id: `shell-workspace-${id}`,
          label: `Workspace: ${workspace(id).label}`,
          key: workspace(id).key,
          run: () => void openWorkspace(id),
          enabled: () => workspaceHref(id, sceneId) !== null,
          group: "Shell",
        }),
      ),
    ];
    return () => offs.forEach((off) => off());
  }, [navigate, openWorkspace, sceneId]);
  return null;
}
