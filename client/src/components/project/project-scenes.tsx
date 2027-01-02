/** The scenes of one project, or why there are none to show. */
import { Link } from "wouter";
import type { UseQueryResult } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { decisionLabel, takeLabel } from "@/components/dashboard/scene-card";
import { ItemMenu } from "@/components/lists/item-menu";
import { openNewScene } from "@/components/new-scene/new-scene-sheet";
import { formatLength } from "@/lib/units";
import { relativeTime } from "@/lib/relative-time";
import { serverReason } from "@/lib/request-reason";
import { newSessionHref } from "@/lib/sessions";
import { PROJECTS_HREF } from "@/lib/workspaces";
import { stageLabels, type DashboardScene, type SceneReviewStatus } from "@shared/schema";

export const partTitle = "text-xs uppercase tracking-wider text-muted-foreground focus:outline-none";
export const partCard = "rounded-md border bg-card";

/** One part of the project page that is not read yet, or `again`, when an earlier answer is not shown. */
export function PartState({ query, what, again = false }: { query: UseQueryResult<unknown>; what: string; again?: boolean }) {
  if (query.isError)
    return (
      <div role="alert" className={`${partCard} flex flex-wrap items-center justify-between gap-3 p-4`}>
        <p>Your {what} could not be read. {serverReason((query.error as Error).message)}{query.data !== undefined && !again && " What is shown may be out of date."}</p>
        <Button
          variant="outline"
          className="min-h-11"
          aria-label={`Retry reading ${what}`}
          aria-disabled={query.isFetching || undefined}
          onClick={(event) => {
            if (query.isFetching) return;
            // This button goes while the list is read again; its heading stays.
            event.currentTarget.closest<HTMLElement>("section, header, details")?.querySelector<HTMLElement>("h1, h2, summary")?.focus();
            void query.refetch();
          }}
        >
          Retry
        </Button>
      </div>
    );
  if (query.data !== undefined && !again) return null;
  return <p role="status" className="text-muted-foreground">{query.fetchStatus === "paused" ? `Your ${what} are read when there is a connection.` : `Reading ${what}…`}</p>;
}

/** The floor to scale. The list gives objects for one scene only, so no card draws them. */
export function Floor({ scene }: { scene: Pick<DashboardScene, "title" | "footprint"> }) {
  const { width, depth } = scene.footprint;
  const scale = Math.min(230 / Math.max(width, 0.001), 76 / Math.max(depth, 0.001));
  const w = Math.max(width * scale, 4), d = Math.max(depth * scale, 4);
  return (
    <svg viewBox="0 0 340 130" className="block h-[130px] w-full border-b bg-muted/40 text-muted-foreground" role="img" aria-label={`Floor of ${scene.title}: ${formatLength(width)} by ${formatLength(depth)}`}>
      <rect x={170 - w / 2} y={72 - d / 2} width={w} height={d} fill="currentColor" fillOpacity={0.12} stroke="currentColor" strokeWidth={1.5} />
      <text x={170} y={72 - d / 2 - 8} textAnchor="middle" fontSize={11} fill="currentColor">{formatLength(width)}</text>
      <text x={170 - w / 2 - 8} y={76} textAnchor="end" fontSize={11} fill="currentColor">{formatLength(depth)}</text>
    </svg>
  );
}

/** The list does not say which take was answered, so neither does this. */
const lastAnswer = (review: SceneReviewStatus) =>
  review.decision
    ? `${decisionLabel[review.decision]}${review.decidedBy ? ` by ${review.decidedBy}` : ""}${review.decidedAt ? `, ${relativeTime(review.decidedAt)}` : ""}${review.state === "in_review" ? ". A review link is open" : ""}`
    : review.state === "in_review" ? "None yet. A review link is open" : "None. No review link is open";

const cardLink = "flex min-h-11 items-center text-primary underline-offset-4 hover:underline [overflow-wrap:anywhere]";

function SceneRow({ scene }: { scene: DashboardScene }) {
  const facts: [string, string][] = [
    // An older server sends neither the revision nor the takes the scene points at.
    ...(scene.revision === undefined ? [] : [["Editing", `Revision ${scene.revision}${scene.currentTake ? `, based on ${takeLabel(scene.currentTake.name)}` : ""}`] as [string, string]]),
    ["Saved", relativeTime(scene.updatedAt)],
    ["Stage", stageLabels[scene.stage]],
    ["Newest take", scene.latestTake ?? "No take saved yet"],
    // The owner's own mark. A reviewer's answer is the next row.
    ...(scene.approvedTake === undefined ? [] : [["Approved take", scene.approvedTake ? `${scene.approvedTake.name}, marked by you` : "None marked by you"] as [string, string]]),
    ...(scene.review ? [["Last answer", lastAnswer(scene.review)] as [string, string]] : []),
    ["Objects", String(scene.objectCount)],
    ["Exported", scene.handoffFormats.join(" · ") || "Nothing yet"],
  ];
  return (
    <li className={`${partCard} flex min-w-0 flex-col overflow-hidden`} data-testid={`project-scene-${scene.id}`}>
      <Floor scene={scene} />
      <div className="flex flex-1 flex-col gap-3 px-4 pb-1.5 pt-2">
        <div className="flex items-start justify-between gap-2">
          <h3 className="min-w-0 pt-2.5 text-[15px] font-medium leading-snug [overflow-wrap:anywhere]">{scene.title}</h3>
          <div className="-mr-3"><ItemMenu item={{ kind: "scene", id: scene.id, title: scene.title }} /></div>
        </div>
        <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-xs">
          {facts.map(([name, value]) => (
            <div key={name} className="contents">
              <dt className="text-muted-foreground">{name}</dt>
              <dd className="[overflow-wrap:anywhere]">{value}</dd>
            </div>
          ))}
        </dl>
        <div className="mt-auto flex flex-wrap gap-x-5">
          <Link href={`/studio/${scene.id}`} className={cardLink}>Open {scene.title}</Link>
          <Link href={newSessionHref(scene.id)} className={cardLink}>New session{" "}<span className="sr-only">in {scene.title}</span></Link>
        </div>
      </div>
    </li>
  );
}

export const NewSceneHere = ({ projectId, first = false }: { projectId: string; first?: boolean }) => (
  <Button variant={first ? "default" : "outline"} className="min-h-11" onClick={() => openNewScene({ projectId })}>+ New scene here</Button>
);
/** A long scene name is cut; its whole name stays the link's name. */
export const ResumeScene = ({ scene, first = false }: { scene: DashboardScene; first?: boolean }) => (
  <Button asChild variant={first ? "default" : "outline"} className="min-h-11 min-w-0 max-w-[min(20rem,100%)]">
    <Link href={`/studio/${scene.id}`} title={scene.title}><span className="truncate">Resume {scene.title}</span></Link>
  </Button>
);

/** `scenes` are this project's, once read; `elsewhere` are the account's others, newest first. */
export function ProjectScenes({ projectId, query, scenes, elsewhere }: {
  projectId: string;
  query: UseQueryResult<DashboardScene[]>;
  scenes?: DashboardScene[];
  elsewhere: DashboardScene[];
}) {
  const none = scenes?.length === 0 && !query.isError;
  // An earlier empty list may miss a scene just made, so it is read again before it is believed.
  if (none && query.fetchStatus === "idle")
    return (
      <section aria-labelledby="project-scenes" className="flex flex-wrap items-center gap-x-10 gap-y-6 rounded-lg border border-dashed p-6 sm:p-8" data-testid="project-empty">
        <svg viewBox="0 0 260 150" className="h-auto w-full max-w-[260px] flex-initial text-muted-foreground" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden>
          <path d="M20 118L92 74H240L186 128Z" className="fill-muted" />
          <path d="M92 74V20H240V74M20 118V58L92 20" strokeDasharray="6 6" strokeOpacity={0.6} />
        </svg>
        <div className="min-w-0 flex-1 basis-72 space-y-4">
          <h2 id="project-scenes" tabIndex={-1} className="font-serif text-[1.75rem] leading-tight focus:outline-none">No scenes in this project</h2>
          <p>{elsewhere.length === 0 ? "You have no scenes in other projects either." : `Your ${elsewhere.length === 1 ? "one scene is in another project" : `${elsewhere.length} scenes are in other projects`}.`}</p>
          <div className="flex flex-wrap gap-2.5">
            <NewSceneHere projectId={projectId} first />
            <Button asChild variant="outline" className="min-h-11"><Link href={PROJECTS_HREF}>All projects</Link></Button>
            {elsewhere[0] && <ResumeScene scene={elsewhere[0]} />}
          </div>
        </div>
      </section>
    );
  return (
    <section aria-labelledby="project-scenes" className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
        <h2 id="project-scenes" tabIndex={-1} className={partTitle}>Scenes{scenes?.length ? ` · ${scenes.length}` : ""}</h2>
        {!!scenes?.length && <p className="text-xs text-muted-foreground">Every edit you apply in a scene makes a revision. A take is a saved version of a scene.</p>}
      </div>
      <PartState query={query} what="scenes" again={none} />
      {!!scenes?.length && (
        <ul className="grid gap-5 [grid-template-columns:repeat(auto-fill,minmax(min(290px,100%),1fr))]">
          {scenes.map((scene) => <SceneRow key={scene.id} scene={scene} />)}
        </ul>
      )}
    </section>
  );
}
