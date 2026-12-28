import { useCallback, useEffect, useState, type MutableRefObject } from "react";
import { Link } from "wouter";
import { Grid3X3, List } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ItemMenu } from "@/components/lists/item-menu";
import { MatchState, ShowMore } from "@/components/lists/show-more";
import { openNewScene } from "@/components/new-scene/new-scene-sheet";
import { Floor, PartState, partCard, partTitle } from "@/components/project/project-scenes";
import { useAsked, usePagedList } from "@/hooks/use-paged-list";
import { relativeTime } from "@/lib/relative-time";
import { useShortcut } from "@/lib/shortcuts";
import { formatLength } from "@/lib/units";
import { cn } from "@/lib/utils";
import { PROJECTS_HREF, SCENES_HREF } from "@/lib/workspaces";
import { categoryInfo, chatTypeInfo, type ProjectCategory, type ProjectListItem, type ProjectStatus } from "@shared/schema";
import type { Page } from "@shared/paging";

export const PROJECTS = "/api/projects";
/** The projects used last; the link beside them opens all, with search, filters and both layouts. */
const SHOWN = 6;
const statusLabels: Record<ProjectStatus, string> = { draft: "Draft", active: "Active", completed: "Completed" };
const link = "inline-flex min-h-11 items-center text-sm underline underline-offset-4";
const field = "min-h-11 max-w-full rounded border bg-background p-2 text-sm sm:min-h-9";
const count = (n: number, what: string) => `${n} ${n === 1 ? what : `${what}s`}`;
const openNewProject = () => openNewScene({ newProject: { title: "New project", category: "stage-design" } });

/** `facts`: all projects are listed, so each says all that the list knows. */
function ProjectItem({ project, facts, row }: { project: ProjectListItem; facts: boolean; row: boolean }) {
  const { id, title, sceneCount, lastScene } = project;
  const size = lastScene && `${formatLength(lastScene.footprint.width)} × ${formatLength(lastScene.footprint.depth)}`;
  return (
    <li className={cn(partCard, "relative flex min-w-0 flex-col overflow-hidden hover:bg-accent")} data-testid={`home-project-${id}`}>
      {row ? null : lastScene
        ? <Floor scene={lastScene} />
        : (
          <svg viewBox="0 0 340 130" className="block h-[130px] w-full border-b bg-muted/40 text-muted-foreground" aria-hidden>
            <rect x={110} y={30} width={120} height={70} fill="none" stroke="currentColor" strokeWidth={1.5} strokeDasharray="6 6" />
          </svg>
        )}
      <div className="flex items-start justify-between gap-2 px-4 pb-3 pt-2">
        <div className={cn("min-w-0 pt-2", row ? "flex flex-1 flex-wrap items-baseline gap-x-6 gap-y-1" : "space-y-1")}>
          {/* The whole card is the link; the menu lies over it. */}
          <h3 className={cn("text-[15px] font-medium leading-snug [overflow-wrap:anywhere]", row && "basis-full")}>
            <Link href={`/projects/${id}`} className="after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring">{title}</Link>
          </h3>
          <p className="text-xs text-muted-foreground" title={new Date(project.updatedAt).toLocaleString()}>
            {sceneCount ? count(sceneCount, "scene") : "No scenes yet"} · changed {relativeTime(project.updatedAt)}
          </p>
          <p className="text-xs text-muted-foreground">
            {categoryInfo[project.category]?.name}
            {facts && ` · ${statusLabels[project.status]} · ${chatTypeInfo[project.chatType].name}`}
          </p>
          {lastScene && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">Last scene: {lastScene.title}{facts && `, ${size}`}</p>}
        </div>
        <div className="relative z-10 -mr-3"><ItemMenu item={{ kind: "project", id, title, scenes: sceneCount, status: project.status, empty: !sceneCount && !project.lastMessage }} /></div>
      </div>
    </li>
  );
}

/**
 * Projects on the Studio home: the few used last, or `all` of them (?show=projects), a page at a
 * time, the newest change first. The server searches and filters, so a page never hides a match.
 */
export function ProjectGallery({ projects: { query, ...unfiltered }, read, all, scenes, clearFilters }: {
  /** All projects, without a filter. */
  projects: ReturnType<typeof usePagedList<ProjectListItem>>;
  /** Its answer; undefined until one can be believed. */
  read?: Page<ProjectListItem>;
  all: boolean;
  /** Whether there is a list of all scenes to change to. */
  scenes: boolean;
  /** Clears these filters while any is on: X is one key for the whole page. */
  clearFilters: MutableRefObject<(() => void) | null>;
}) {
  // An empty list whose next read failed shows nothing, so it counts as not read.
  const list = query.isError && !read?.total ? undefined : read;
  const [search, setSearch] = useState(""),
    [category, setCategory] = useState<ProjectCategory | "all">("all"),
    [status, setStatus] = useState<ProjectStatus | "all">("all"),
    [rows, setRows] = useState(false);
  const needle = search.trim(), asked = useAsked(search);
  const filtered = all && (!!needle || category !== "all" || status !== "all");
  const matches = usePagedList<ProjectListItem>(PROJECTS, filtered ? { q: asked, category: category === "all" ? "" : category, status: status === "all" ? "" : status } : {});
  const settled = asked === needle && !matches.query.isPlaceholderData;
  const found = filtered ? matches.query.data : list;
  const clear = useCallback(() => { setSearch(""); setCategory("all"); setStatus("all"); }, []);
  useEffect(() => {
    clearFilters.current = filtered ? clear : null;
    return () => { clearFilters.current = null; };
  }, [clearFilters, filtered, clear]);
  useShortcut({
    id: "projects-new-project",
    label: "Projects: new project with its first scene (free)",
    key: "",
    run: openNewProject,
    enabled: useCallback(() => !document.querySelector('[role="dialog"]'), []),
  });
  /** Before what was pressed goes away with the change. */
  const focusHeading = () => document.getElementById("home-projects")?.focus();
  // The floor stops a short result from pulling the page down with it, as in All scenes.
  return (
    <section aria-labelledby="home-projects" className={cn("space-y-3", filtered && "min-h-[60vh]")} data-testid="home-projects">
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <h2 id="home-projects" tabIndex={-1} className={cn(partTitle, "scroll-mt-4")}>Projects{list?.total ? ` · ${list.total}` : ""}</h2>
        {all ? (
          <div className="flex flex-wrap items-center gap-x-4">
            {scenes && <Link href={SCENES_HREF} className={link}>All scenes</Link>}
            {/* With no more than the short form shows, only the tools below go away. */}
            {!!list?.total && <Link href="/dashboard" className={link} onClick={focusHeading}>{list.total > SHOWN ? "Show fewer projects" : "Hide search and filters"}</Link>}
          </div>
        ) : (!list || list.total > 0) && <Link href={PROJECTS_HREF} className={link}>All projects</Link>}
      </div>
      <PartState query={query} what="projects" again={!list} />
      {list?.total === 0 && (
        <div className="space-y-3 rounded-md border border-dashed p-5 text-sm">
          <p>No projects yet. Your first scene makes one, and you can name it then.</p>
          {all && <Button className="min-h-11" onClick={() => openNewScene()}>New scene · free</Button>}
        </div>
      )}
      {all && !!list?.total && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <input type="search" aria-label="Search projects" placeholder="Search by name" maxLength={200} className={cn(field, "w-full sm:w-56")} value={search} onChange={(e) => setSearch(e.target.value)} />
          <select aria-label="Filter by category" className={field} value={category} onChange={(e) => setCategory(e.target.value as ProjectCategory | "all")}>
            <option value="all">All categories</option>
            {Object.entries(categoryInfo).map(([key, { name }]) => <option key={key} value={key}>{name}</option>)}
          </select>
          <select aria-label="Filter by status" className={field} value={status} onChange={(e) => setStatus(e.target.value as ProjectStatus | "all")}>
            <option value="all">All statuses</option>
            {Object.entries(statusLabels).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </select>
          <div role="group" aria-label="Project layout" className="flex rounded-md border">
            {([["Grid view", Grid3X3, false], ["List view", List, true]] as const).map(([name, Icon, value]) => (
              <Button key={name} variant={rows === value ? "secondary" : "ghost"} size="icon" className="h-11 w-11 sm:h-9 sm:w-9" aria-label={name} aria-pressed={rows === value} onClick={() => setRows(value)}>
                <Icon className="h-4 w-4" aria-hidden />
              </Button>
            ))}
          </div>
          <Button variant="outline" className="min-h-11 sm:min-h-9" onClick={openNewProject}>New project · free</Button>
          {filtered && (
            <Button variant="outline" className="min-h-11 sm:min-h-9" aria-keyshortcuts="X" onClick={() => { clear(); focusHeading(); }}>
              Clear <kbd aria-hidden className="ml-2 text-xs">X</kbd>
            </Button>
          )}
          <p className="ml-auto text-xs text-muted-foreground" data-testid="projects-total" aria-live="polite">
            {filtered && found && `${found.total} of `}{count(list.total, "project")}
            {/* Added up from the rows, so only once all of them are here. */}
            {found && !found.next && ` · ${count(found.items.reduce((n, project) => n + project.sceneCount, 0), "scene")}`}
          </p>
        </div>
      )}
      {filtered && !!list?.total && (
        <MatchState query={matches.query} what="projects" settled={settled}>
          <p className="text-sm">{needle ? <>No projects match “{needle}”{category !== "all" || status !== "all" ? " and these filters" : ""}.</> : "No projects match these filters."}</p>
        </MatchState>
      )}
      {!!found?.items.length && (
        <ul className={cn("grid", all && rows ? "gap-2" : "gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(260px,100%),1fr))]")}>
          {(all ? found.items : found.items.slice(0, SHOWN)).map((project) => <ProjectItem key={project.id} project={project} facts={all} row={all && rows} />)}
        </ul>
      )}
      {all && !!list?.total && <ShowMore list={filtered ? matches : { query, ...unfiltered }} what="projects" matching={filtered && settled} />}
    </section>
  );
}
