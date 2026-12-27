import { Link } from "wouter";
import type { UseQueryResult } from "@tanstack/react-query";
import { ItemMenu } from "@/components/lists/item-menu";
import { Floor, PartState, partCard, partTitle } from "@/components/project/project-scenes";
import { relativeTime } from "@/lib/relative-time";
import { categoryInfo, type ProjectListItem } from "@shared/schema";

/** The projects used last; the link beside them leads to all, with search, filters and both layouts. */
const SHOWN = 6;

function ProjectCard({ project }: { project: ProjectListItem }) {
  const { id, title, sceneCount, lastScene } = project;
  return (
    <li className={`${partCard} relative flex min-w-0 flex-col overflow-hidden hover:bg-accent`} data-testid={`home-project-${id}`}>
      {lastScene
        ? <Floor scene={lastScene} />
        : (
          <svg viewBox="0 0 340 130" className="block h-[130px] w-full border-b bg-muted/40 text-muted-foreground" aria-hidden>
            <rect x={110} y={30} width={120} height={70} fill="none" stroke="currentColor" strokeWidth={1.5} strokeDasharray="6 6" />
          </svg>
        )}
      <div className="flex items-start justify-between gap-2 px-4 pb-3 pt-2">
        <div className="min-w-0 space-y-1 pt-2">
          {/* The whole card is the link; the menu lies over it. */}
          <h3 className="text-[15px] font-medium leading-snug [overflow-wrap:anywhere]">
            <Link href={`/projects/${id}`} className="after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-inset focus-visible:after:ring-ring">{title}</Link>
          </h3>
          <p className="text-xs text-muted-foreground">
            {sceneCount ? `${sceneCount} ${sceneCount === 1 ? "scene" : "scenes"}` : "No scenes yet"} · changed {relativeTime(project.updatedAt)}
          </p>
          <p className="text-xs text-muted-foreground">{categoryInfo[project.category]?.name}</p>
          {lastScene && <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">Last scene: {lastScene.title}</p>}
        </div>
        <div className="relative z-10 -mr-3"><ItemMenu item={{ kind: "project", id, title, scenes: sceneCount }} /></div>
      </div>
    </li>
  );
}

/** Projects on the Studio home. `list` is undefined until an answer can be believed. */
export function ProjectCards({ query, list: read }: { query: UseQueryResult<ProjectListItem[]>; list?: ProjectListItem[] }) {
  // An empty list whose next read failed shows nothing, so it counts as not read.
  const list = query.isError && !read?.length ? undefined : read;
  return (
    <section aria-labelledby="home-projects" className="space-y-3" data-testid="home-projects">
      <div className="flex flex-wrap items-center justify-between gap-x-4">
        <h2 id="home-projects" tabIndex={-1} className={partTitle}>Projects{list?.length ? ` · ${list.length}` : ""}</h2>
        {(!list || list.length > 0) && <Link href="/projects" className="inline-flex min-h-11 items-center text-sm underline underline-offset-4">All projects</Link>}
      </div>
      <PartState query={query} what="projects" again={!list} />
      {list?.length === 0 && (
        <p className="rounded-md border border-dashed p-5 text-sm">No projects yet. Your first scene makes one, and you can name it then.</p>
      )}
      {!!list?.length && (
        <ul className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(min(260px,100%),1fr))]">
          {list.slice(0, SHOWN).map((project) => <ProjectCard key={project.id} project={project} />)}
        </ul>
      )}
    </section>
  );
}
