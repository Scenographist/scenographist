/**
 * The focused shell's workspaces (#149): one list for the breadcrumb chooser,
 * the rail's active workspace and the palette, derived from existing routes.
 * No workspace adds a route of its own.
 */
export type WorkspaceId = "first-project" | "studio" | "review" | "connect" | "operations";

export interface Workspace {
  id: WorkspaceId;
  /** Name in the chooser and the breadcrumb. */
  label: string;
  /** Shorter name in the rail. */
  railLabel: string;
  /** Registry key shown next to the row; empty when palette-only. */
  key: string;
}

export const WORKSPACES: readonly Workspace[] = [
  { id: "first-project", label: "First project", railLabel: "First project", key: "g f" },
  // "s" is the existing Open Studio shortcut; it stays the expert path.
  { id: "studio", label: "Experience Studio", railLabel: "Studio", key: "s" },
  { id: "review", label: "Review and installation", railLabel: "Review", key: "g r" },
  { id: "connect", label: "Connect", railLabel: "Connect", key: "g c" },
  { id: "operations", label: "Operations", railLabel: "Operations", key: "" },
];

export function workspace(id: WorkspaceId): Workspace {
  return WORKSPACES.find((w) => w.id === id)!;
}

/** The scene open in Studio, if any: `/studio/:id`. */
export function sceneIdOf(location: string): string | undefined {
  const match = /^\/studio\/([^/?#]+)/.exec(location);
  return match ? decodeURIComponent(match[1]) : undefined;
}

/** Which workspace the current route is, or null for Scenes and other pages. */
export function currentWorkspace(location: string, search = ""): WorkspaceId | null {
  if (sceneIdOf(location)) {
    return new URLSearchParams(search).get("review") === "1" ? "review" : "studio";
  }
  if (location === "/apps") return "connect";
  if (location === "/admin" || location.startsWith("/admin/")) return "operations";
  return null;
}

/**
 * Where a workspace opens. Review and installation needs a scene: without one
 * it has no destination and the chooser says why instead of opening an empty page.
 */
export function workspaceHref(id: WorkspaceId, sceneId?: string): string | null {
  switch (id) {
    case "first-project":
      return "/projects/new";
    case "studio":
      return sceneId ? `/studio/${encodeURIComponent(sceneId)}` : "/dashboard";
    case "review":
      return sceneId ? `/studio/${encodeURIComponent(sceneId)}?review=1` : null;
    case "connect":
      return "/apps";
    case "operations":
      return "/admin";
  }
}

/** Breadcrumb names for routes that are not workspaces. */
const ROUTE_LABELS: Record<string, string> = {
  dashboard: "Scenes",
  projects: "Projects",
  "recently-deleted": "Recently deleted",
  queue: "Renders",
  files: "Files",
  references: "Knowledge",
  sessions: "Sessions",
  tasks: "Tasks",
  draw: "Draw",
  settings: "Settings",
  help: "Help",
};

/** The breadcrumb's last item: the workspace, or the page's own name. */
export function locationLabel(location: string, search = ""): string {
  const id = currentWorkspace(location, search);
  if (id) return workspace(id).label;
  const parts = location.split("/");
  return ROUTE_LABELS[parts[3] === "references" ? parts[3] : parts[1]] ?? "Workspace";
}

/** The Studio home on all projects, or on all scenes. */
export const PROJECTS_HREF = "/dashboard?show=projects", SCENES_HREF = "/dashboard?show=scenes";

export function onScenes(location: string): boolean {
  return location === "/dashboard";
}

const OPEN_SCENE_KEY = "scenographist.shell.open-scene";

/**
 * The scene last open in this tab, for the account it was opened with. The
 * shell keeps offering it on Connect, which has no scene in its address (#149).
 */
export function readOpenScene(account: string | undefined): string | undefined {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(OPEN_SCENE_KEY) ?? "null") as { account?: unknown; id?: unknown } | null;
    return account && value?.account === account && typeof value.id === "string" ? value.id : undefined;
  } catch {
    return undefined;
  }
}

export function writeOpenScene(account: string, id: string) {
  try {
    window.sessionStorage.setItem(OPEN_SCENE_KEY, JSON.stringify({ account, id }));
  } catch {
    // Blocked storage: Connect opens without a scene, and the rail still returns to it.
  }
}

/** The returning user's last workspace and where it was (this browser, for the account that was there). */
export interface LastWorkspace {
  id: WorkspaceId;
  href: string;
}

const STORAGE_KEY = "scenographist.shell.workspace";

export function readLastWorkspace(account: string | undefined): LastWorkspace | null {
  try {
    const value = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "null") as (Partial<LastWorkspace> & { account?: unknown }) | null;
    if (!account || value?.account !== account) return null;
    if (typeof value.href !== "string" || !value.href.startsWith("/")) return null;
    if (!WORKSPACES.some((w) => w.id === value.id)) return null;
    return { id: value.id as WorkspaceId, href: value.href };
  } catch {
    return null;
  }
}

export function writeLastWorkspace(account: string, value: LastWorkspace) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ account, ...value }));
  } catch {
    // Storage can be unavailable (private window); the rail falls back to Studio.
  }
}

/** Studio could not find this scene: nothing remembered for the account leads back to it. */
export function forgetScene(account: string, id: string) {
  try {
    if (readOpenScene(account) === id) window.sessionStorage.removeItem(OPEN_SCENE_KEY);
    const last = readLastWorkspace(account);
    if (last && sceneIdOf(last.href) === id) window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Blocked storage: nothing was remembered.
  }
}
