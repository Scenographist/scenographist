// #13: scenes moving through five stages. The brief box opens the New scene
// flow (#6) at its Breakdown step; this page creates no scene itself.
import { useCallback, useMemo, useRef, useState, type MutableRefObject, type ReactNode, type RefObject } from "react";
import { Link } from "wouter";
import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import { Check, Paperclip, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { StatusLabel } from "@/components/ui/status-label";
import { Skeleton } from "@/components/ui/skeleton";
import { CostLine } from "@/components/ui/cost-line";
import { SceneCard } from "@/components/dashboard/scene-card";
import { openNewScene, type BreakdownPrice } from "@/components/new-scene/new-scene-sheet";
import { useToast } from "@/hooks/use-toast";
import { useAssistanceAvailability } from "@/hooks/use-assistance-availability";
import { useShortcut } from "@/lib/shortcuts";
import { relativeTime } from "@/lib/relative-time";
import { briefDestination, destinationKnown, destinationReason, type BriefDestination } from "@/lib/brief-destination";
import { disciplineSchema, type Discipline } from "@shared/scene";
import {
  sceneStages,
  stageLabels,
  type DashboardScene,
  type NeedsYou,
  type NeedsYouItem,
  type Project,
  type SceneStage,
  type UsageResponse,
} from "@shared/schema";

const examples = [
  "A bare black-box stage for a two-hander: one table, two chairs, a doorway upstage centre.",
  "Night market alley for a chase: six stalls, hanging lanterns, a camera on a dolly at eye height.",
  "Derelict freighter cargo bay, two levels joined by a ramp, crates for cover.",
  "Skyline terrace lounge: bar counter, eight lounge chairs, planters along the glass edge.",
];
const categoryFor: Record<Discipline, string> = {
  stage: "stage-design",
  film: "film-scenography",
  game: "set-design",
  architecture: "architecture-concept",
  interior: "interior-design",
};
const MAX_REFERENCES = 6;
/** One line per stage for the first-run list, in sceneStages order. */
const stageDescriptions: Record<SceneStage, string> = {
  brief: "Describe the scene; it is broken down into elements you can edit.",
  blockout: "Grey, dimension-true boxes to agree scale and layout.",
  dressed: "Generated or catalogue looks on each object; geometry stays tagged.",
  lit: "Lights, cameras or sightlines for the discipline.",
  handed_off: "Files written for the next tool your department opens.",
};
/** Letter shortcuts stay off while a dialog or sheet is open over the page. */
const noDialogOpen = () => !document.querySelector('[role="dialog"]');

function BriefBox({ projects, briefRef }: { projects: UseQueryResult<Project[], Error>; briefRef: RefObject<HTMLTextAreaElement> }) {
  const { toast } = useToast();
  const [brief, setBrief] = useState(""),
    [discipline, setDiscipline] = useState<Discipline>("stage"),
    [references, setReferences] = useState<{ key: string; name: string }[]>([]),
    [uploading, setUploading] = useState(false),
    [projectId, setProjectId] = useState(""),
    [newName, setNewName] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const projectControl = useRef<HTMLSelectElement | HTMLInputElement | HTMLButtonElement | null>(null);
  const destination = briefDestination(
    { data: projects.data, error: projects.error, fetching: projects.isFetching },
    projectId,
    newName,
    brief,
  );
  const reason = destinationReason(destination);
  async function upload(files: File[]) {
    const room = MAX_REFERENCES - references.length;
    if (files.length > room) toast({ title: `Up to ${MAX_REFERENCES} references`, variant: "destructive" });
    setUploading(true);
    try {
      for (const f of files.slice(0, room)) {
        const res = await fetch("/api/assets", {
          method: "POST",
          headers: { "Content-Type": f.type || "application/octet-stream", "X-Filename": f.name },
          body: f,
          credentials: "include",
        });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? `Upload failed (${res.status})`);
        const { key } = (await res.json()) as { key: string };
        setReferences((r) => [...r, { key, name: f.name }]);
      }
    } catch (e) {
      toast({ title: "Upload failed", description: e instanceof Error ? e.message : String(e), variant: "destructive" });
    } finally {
      setUploading(false);
    }
  }
  const canStart = !!brief.trim() && !uploading && destinationKnown(destination);
  // One start per press: while the New scene sheet is open over the page, or
  // in the moment before it renders, a second click or ⌘↵ is ignored, so a
  // rapid double submit opens one flow.
  const starting = useRef(false);
  function start() {
    if (!canStart || starting.current || !noDialogOpen()) return;
    if (destination.state !== "chosen" && destination.state !== "new") return;
    starting.current = true;
    setTimeout(() => (starting.current = false), 300);
    // A new project is named here and created by the New scene sheet only
    // when it first sends something (the breakdown or an empty scene), so a
    // brief that fails its check, or a closed sheet, leaves no project.
    openNewScene({
      ...(destination.state === "chosen"
        ? { projectId: destination.projectId }
        : { newProject: { title: destination.name.trim(), category: categoryFor[discipline] } }),
      brief,
      discipline,
      referenceKeys: references.map((r) => r.key),
      startBreakdown: true,
    });
  }
  const startRef = useRef(start);
  startRef.current = start;
  const canStartRef = useRef(canStart);
  canStartRef.current = canStart;
  // ⌘↵ is handled in the brief field: the New scene sheet owns the
  // registry's mod+enter while it is open, and a key can be registered once.
  // The field, the button and this command all run start(), one guard.
  useShortcut({
    id: "dashboard-start-breakdown",
    label: "Dashboard: start breakdown from the brief (⌘ / Ctrl+Enter in the brief)",
    key: "",
    run: useCallback(() => void startRef.current(), []),
    enabled: useCallback(() => canStartRef.current, []),
  });
  useShortcut({
    id: "dashboard-brief-project",
    label: "Dashboard: choose the brief's project",
    key: "p",
    run: useCallback(() => projectControl.current?.focus(), []),
    enabled: noDialogOpen,
  });
  const touch = "h-11 sm:h-9";
  return (
    <section className="border rounded-md p-4 space-y-3" aria-label="Brief">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-xs uppercase tracking-wider text-muted-foreground">New scene from a brief</h2>
        <span className="text-xs font-mono text-muted-foreground" data-testid="brief-keys">
          <kbd>N</kbd> to focus · <kbd>⌘⏎</kbd> to start
        </span>
      </div>
      <Textarea
        ref={briefRef}
        value={brief}
        onChange={(e) => setBrief(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void start();
          }
        }}
        placeholder="Paste a design brief or a script page"
        className="min-h-24"
        aria-label="Brief"
        aria-keyshortcuts="Control+Enter Meta+Enter"
        aria-describedby={reason ? "brief-start-reason" : undefined}
        data-testid="input-brief"
      />
      <div className="flex flex-wrap gap-2">
        {examples.map((ex) => (
          <button key={ex} type="button" onClick={() => setBrief(ex)} className="text-xs border rounded-md px-3 py-1 hover:border-primary text-left min-h-11 sm:min-h-0" data-testid="example-chip">
            {ex.split(":")[0]}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {references.length > 0 && (
          <ul className="flex flex-wrap gap-2 text-xs font-mono" aria-label="References">
            {references.map((r) => (
              <li key={r.key} className="border rounded px-2 py-0.5 flex items-center gap-1">
                {r.name}
                <button aria-label={`Remove ${r.name}`} className="min-h-11 min-w-11 sm:min-h-0 sm:min-w-0 inline-flex items-center justify-center" onClick={() => setReferences((x) => x.filter((y) => y.key !== r.key))}>
                  <X className="h-3 w-3" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <input ref={file} type="file" multiple accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" data-testid="input-reference" onChange={(e) => void upload(Array.from(e.target.files ?? []))} />
        <Button variant="outline" size="sm" className={touch} disabled={uploading || references.length >= MAX_REFERENCES} onClick={() => file.current?.click()}>
          <Paperclip className="h-4 w-4 mr-1" /> {uploading ? "Uploading…" : `Attach · ${references.length}/${MAX_REFERENCES}`}
        </Button>
      </div>
      <BriefProjectLine
        destination={destination}
        projects={projects.data ?? []}
        controlRef={projectControl}
        onChoose={setProjectId}
        onName={setNewName}
        onRetry={() => void projects.refetch()}
        touch={touch}
      />
      <div className="flex flex-wrap items-center gap-2">
        <details className="text-sm" data-testid="brief-options">
          <summary className={`cursor-pointer text-xs font-mono text-muted-foreground inline-flex items-center ${touch}`}>
            Brief options · <span className="capitalize ml-1">{discipline}</span>
          </summary>
          <div className="pt-2">
            <select aria-label="Discipline" className={`border bg-background rounded p-2 text-sm capitalize ${touch}`} value={discipline} onChange={(e) => setDiscipline(e.target.value as Discipline)}>
              {disciplineSchema.options.map((d) => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
          </div>
        </details>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-3">
          {destinationKnown(destination) && <BriefPrice references={references.length} />}
          <Button
            disabled={!canStart}
            className={touch}
            onClick={() => void start()}
            aria-describedby={reason ? "brief-start-reason" : undefined}
            data-testid="button-start-breakdown"
          >
            {destination.state === "new" ? "Create project and start" : "Start breakdown"} <kbd aria-hidden className="ml-2 text-xs">⌘⏎</kbd>
          </Button>
        </div>
      </div>
      {reason && (
        <p id="brief-start-reason" className="text-xs font-mono text-muted-foreground" data-testid="brief-start-reason">
          {reason}
          {brief.trim() || references.length
            ? ` Your text${references.length ? ` and ${references.length} ${references.length === 1 ? "reference" : "references"}` : ""} ${references.length ? "are" : "is"} kept.`
            : ""}
        </p>
      )}
    </section>
  );
}

/** The Brief's project line: loading, chosen, confirmed empty, failed, or choose again (#514). */
function BriefProjectLine({
  destination,
  projects,
  controlRef,
  onChoose,
  onName,
  onRetry,
  touch,
}: {
  destination: BriefDestination;
  projects: Project[];
  controlRef: MutableRefObject<HTMLSelectElement | HTMLInputElement | HTMLButtonElement | null>;
  onChoose: (id: string) => void;
  onName: (name: string) => void;
  onRetry: () => void;
  touch: string;
}) {
  const ref = (el: HTMLSelectElement | HTMLInputElement | HTMLButtonElement | null) => {
    controlRef.current = el;
  };
  let body: ReactNode;
  switch (destination.state) {
    case "loading":
      body = (
        <StatusLabel intent="working" role="status">
          <span aria-hidden>…</span> Loading projects · no project assumed
        </StatusLabel>
      );
      break;
    case "failed":
      body = (
        <>
          <StatusLabel intent="error" role="alert">
            <X className="h-3 w-3" aria-hidden /> Couldn't load projects
          </StatusLabel>
          <Button ref={ref} variant="outline" size="sm" className={touch} onClick={onRetry} aria-keyshortcuts="R">
            Retry <kbd aria-hidden className="ml-2 text-xs">R</kbd>
          </Button>
          <span className="text-xs text-muted-foreground basis-full">No project is picked for you after an error. Retry reloads in place.</span>
        </>
      );
      break;
    case "new":
      body = (
        <>
          <StatusLabel intent="neutral">No projects yet · confirmed</StatusLabel>
          <label className="flex items-center gap-2 text-xs font-mono">
            New project name
            <Input
              ref={ref}
              value={destination.name}
              maxLength={200}
              onChange={(e) => onName(e.target.value)}
              className={`max-w-64 ${touch}`}
              data-testid="input-new-project-name"
            />
          </label>
          <span className="text-xs text-muted-foreground basis-full">
            The brief starts in this new project. Nothing is created or charged until the New scene flow sends it; closing it leaves nothing.
          </span>
        </>
      );
      break;
    case "chosen":
    case "reselect":
      body = (
        <>
          <select
            ref={ref}
            aria-label="Project"
            className={`border bg-background rounded p-2 text-sm max-w-64 ${touch}`}
            value={destination.state === "chosen" ? destination.projectId : ""}
            onChange={(e) => onChoose(e.target.value)}
            aria-invalid={destination.state === "reselect" || undefined}
          >
            {destination.state === "reselect" && <option value="" disabled>Choose again</option>}
            {projects.map((p) => (
              <option key={p.id} value={p.id}>{p.title}</option>
            ))}
          </select>
          {destination.state === "chosen" ? (
            <span className="inline-flex items-center gap-1 text-xs font-mono text-muted-foreground">
              <Check className="h-3 w-3" aria-hidden /> {destination.explicit ? "chosen" : "most recent"}
            </span>
          ) : (
            <StatusLabel intent="warning">
              <X className="h-3 w-3" aria-hidden /> Removed or unavailable · choose again
            </StatusLabel>
          )}
        </>
      );
      break;
  }
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="brief-destination" data-state={destination.state}>
      <span className="text-xs uppercase tracking-wider text-muted-foreground">
        Project <kbd aria-hidden className="ml-1 normal-case">P</kbd>
      </span>
      {body}
    </div>
  );
}

export function NeedsYouStrip({ data, error }: { data?: NeedsYou; error: Error | null }) {
  type Scenes = { sceneId: string | null; title: string | null; count: number }[];
  // Each entry is a link: one scene opens it; several list each scene.
  const entry = (label: string, count: number | null | undefined, scenes: Scenes | undefined, allHref: string | null) => {
    const linked = (scenes ?? []).filter((s): s is Scenes[number] & { sceneId: string } => !!s.sceneId);
    const href = allHref ?? (linked.length === 1 ? `/studio/${linked[0].sceneId}` : null);
    return (
      <div className="border rounded-md p-3 flex-1 min-w-40" data-testid={`needs-${label.split(" ")[0].toLowerCase()}`}>
        <p className="text-xs text-muted-foreground">{label}</p>
        {count === null ? (
          <p className="text-sm font-mono text-muted-foreground" title="Arrives with review links (#19)">Not available yet</p>
        ) : count && href ? (
          <Link href={href} className="text-2xl font-mono underline-offset-4 hover:underline">{count}</Link>
        ) : (
          <span className="text-2xl font-mono">{count ?? "–"}</span>
        )}
        {count ? (
          <ul className="mt-1 space-y-0.5 text-xs">
            {linked.slice(0, 4).map((s) => (
              <li key={s.sceneId}>
                <Link href={`/studio/${s.sceneId}`} className="hover:underline">{s.title ?? s.sceneId.slice(0, 8)} · {s.count}</Link>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  };
  if (error) return <p role="alert" className="text-sm text-destructive">Needs you: {error.message}</p>;
  return (
    <section aria-label="Needs you" className="space-y-2">
      <h2 className="text-xs uppercase tracking-wider text-muted-foreground">Needs you</h2>
      <div className="flex flex-wrap gap-3">
        {entry("Review links awaiting a decision", data ? data.reviews?.count ?? null : undefined, data?.reviews?.scenes, null)}
        {entry("Comments unresolved", data ? data.comments?.count ?? null : undefined, data?.comments?.scenes, null)}
        {entry("Jobs failed", data?.failedJobs.count, data?.failedJobs.scenes, data && data.failedJobs.scenes.length > 1 ? "/queue?status=failed" : null)}
        {data && data.decisions !== undefined &&
          entry("Decisions to act on", data.decisions?.count ?? null, data.decisions?.scenes, null)}
      </div>
      {data?.items && <NeedsYouList items={data.items} truncated={truncatedKinds(data)} />}
    </section>
  );
}

const actionLabel: Record<NeedsYouItem["target"], string> = {
  review: "Open review",
  studio: "Open in Studio",
  queue: "Open queue",
};
const kindLabel: Record<NeedsYouItem["kind"], string> = {
  failed_job: "Failed job",
  review: "Awaiting decision",
  comment: "Comment",
  decision: "Decision",
};
const truncatedLabel: Record<NeedsYouItem["kind"], string> = {
  failed_job: "failed jobs",
  review: "review links awaiting a decision",
  comment: "unresolved comments",
  decision: "decisions",
};
/** A kind whose items the server capped: how many came back of how many. */
export interface TruncatedKind {
  kind: NeedsYouItem["kind"];
  shown: number;
  count: number;
}
/** The kinds the server capped (each kind's count is exact; its items stop at the newest itemLimit). */
export function truncatedKinds(data: NeedsYou): TruncatedKind[] {
  const items = data.items ?? [];
  const kinds: [NeedsYouItem["kind"], { count: number; truncated?: boolean } | null | undefined][] = [
    ["failed_job", data.failedJobs],
    ["review", data.reviews],
    ["comment", data.comments],
    ["decision", data.decisions],
  ];
  return kinds
    .filter(([, c]) => c?.truncated)
    .map(([kind, c]) => ({ kind, shown: items.filter((i) => i.kind === kind).length, count: c!.count }));
}
const LIST_LIMIT = 8;
/** The itemised Needs you list (#163), newest first. */
export function NeedsYouList({ items, now, truncated = [] }: { items: NeedsYouItem[]; now?: number; truncated?: TruncatedKind[] }) {
  const [all, setAll] = useState(false);
  if (!items.length) return <p className="text-sm text-muted-foreground" data-testid="needs-empty">Nothing waiting on you.</p>;
  const shown = all ? items : items.slice(0, LIST_LIMIT);
  return (
    <div className="space-y-2">
      {truncated.map((t) => (
        <p key={t.kind} className="text-xs text-muted-foreground" data-testid="needs-truncated">
          Only the newest {t.shown} of {t.count} {truncatedLabel[t.kind]} are listed.
        </p>
      ))}
      <ul className="divide-y border rounded-md" aria-label="Waiting on you">
        {shown.map((item) => (
          <li key={item.id} className="p-3 flex flex-wrap items-start justify-between gap-2 text-sm" data-testid="needs-item">
            <div className="min-w-0 space-y-0.5">
              <p className="break-words">{item.text}</p>
              <p className="text-xs font-mono text-muted-foreground">
                {kindLabel[item.kind]}
                {item.sceneTitle ? ` · ${item.sceneTitle}` : ""} ·{" "}
                <time dateTime={item.at} title={new Date(item.at).toLocaleString()}>
                  {relativeTime(item.at, now)}
                </time>
              </p>
            </div>
            <Link href={item.href} className="text-xs underline underline-offset-4 shrink-0">
              {actionLabel[item.target]}
            </Link>
          </li>
        ))}
      </ul>
      {items.length > LIST_LIMIT && (
        <Button variant="outline" size="sm" onClick={() => setAll((v) => !v)}>
          {all ? "Show fewer" : `Show all ${items.length}`}
        </Button>
      )}
    </div>
  );
}

function UsagePanel({ data, error }: { data?: UsageResponse; error: Error | null }) {
  return (
    <section aria-label="Usage" className="border rounded-md p-4 space-y-2">
      <h2 className="text-xs uppercase tracking-wider text-muted-foreground">Cost per scene</h2>
      {error ? (
        <p role="alert" className="text-sm text-destructive">{error.message}</p>
      ) : !data ? (
        <Skeleton className="h-16 w-full" />
      ) : (
        <>
          {!data.available && <p className="text-xs text-muted-foreground">Per-object job costs arrive with Dress mode (#9).</p>}
          <table className="w-full text-sm font-mono">
            <thead className="text-xs text-muted-foreground text-left">
              <tr><th className="font-normal">Scene</th><th className="font-normal text-right">Credits spent</th><th className="font-normal text-right">Objects</th><th className="font-normal text-right">Worlds</th></tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.sceneId} className="border-t">
                  <td className="py-1">{r.title}</td>
                  <td className="text-right">{r.credits === null ? "—" : `${r.credits} ${data.unit ?? ""}`.trim()}</td>
                  <td className="text-right">{r.objects}</td>
                  <td className="text-right">{r.worlds}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}

export default function Dashboard() {
  const scenes = useQuery<DashboardScene[]>({ queryKey: ["/api/dashboard/scenes"], staleTime: 0 });
  const needs = useQuery<NeedsYou>({ queryKey: ["/api/dashboard/needs-you"], staleTime: 0 });
  const usage = useQuery<UsageResponse>({ queryKey: ["/api/usage/scenes"], staleTime: 0 });
  const projects = useQuery<Project[]>({ queryKey: ["/api/projects"] });
  const [discipline, setDiscipline] = useState<Discipline | "all">("all"),
    [stage, setStage] = useState<SceneStage | "all">("all"),
    [format, setFormat] = useState("all");
  const formats = useMemo(() => Array.from(new Set((scenes.data ?? []).flatMap((s) => s.handoffFormats))).sort(), [scenes.data]);
  const visible = (scenes.data ?? []).filter(
    (s) =>
      (discipline === "all" || s.discipline === discipline) &&
      (stage === "all" || s.stage === stage) &&
      (format === "all" || s.handoffFormats.includes(format)),
  );
  const firstRun = scenes.isSuccess && scenes.data.length === 0;
  const filtersOn = discipline !== "all" || stage !== "all" || format !== "all";
  const clearFilters = useCallback(() => {
    setDiscipline("all");
    setStage("all");
    setFormat("all");
  }, []);
  const briefRef = useRef<HTMLTextAreaElement>(null);
  const filtersOnRef = useRef(filtersOn);
  filtersOnRef.current = filtersOn;
  const failedRef = useRef({ scenes: false, projects: false });
  failedRef.current = { scenes: !!scenes.error, projects: !!projects.error && !projects.data };
  const refetchScenes = scenes.refetch,
    refetchProjects = projects.refetch;
  useShortcut({
    id: "dashboard-focus-brief",
    label: "Dashboard: write a brief",
    key: "n",
    run: useCallback(() => briefRef.current?.focus(), []),
    enabled: noDialogOpen,
  });
  useShortcut({
    id: "dashboard-clear-filters",
    label: "Dashboard: clear filters",
    key: "x",
    run: clearFilters,
    enabled: useCallback(() => filtersOnRef.current && noDialogOpen(), []),
  });
  useShortcut({
    id: "dashboard-retry-scenes",
    label: "Dashboard: retry loading scenes or projects",
    key: "r",
    run: useCallback(() => {
      if (failedRef.current.scenes) void refetchScenes();
      if (failedRef.current.projects) void refetchProjects();
    }, [refetchScenes, refetchProjects]),
    enabled: useCallback(() => (failedRef.current.scenes || failedRef.current.projects) && noDialogOpen(), []),
  });
  return (
    <div className="flex-1 overflow-auto">
      <div className="max-w-6xl mx-auto p-4 md:p-8 space-y-6">
        <header>
          <h1 className="font-serif text-3xl">Scenes</h1>
        </header>
        <BriefBox projects={projects} briefRef={briefRef} />
        {firstRun ? (
          <section className="border rounded-md p-6 md:p-10 space-y-4" data-testid="first-run" aria-labelledby="first-run-title">
            <h2 id="first-run-title" className="font-serif text-xl">Every scene moves through five stages</h2>
            <ol className="space-y-2" aria-label="Scene stages">
              {sceneStages.map((s, i) => (
                <li key={s} className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-2 text-sm">
                  <span className="font-mono text-muted-foreground">{i + 1}</span>
                  <span>
                    <span className="font-mono">{stageLabels[s]}</span>
                    <span className="block text-muted-foreground break-words">{stageDescriptions[s]}</span>
                  </span>
                </li>
              ))}
            </ol>
            <p className="text-sm text-muted-foreground">No scenes yet. Write a brief above to start the first one.</p>
            <Button onClick={() => openNewScene({ projectId: projects.data?.[0]?.id })}>New scene</Button>
          </section>
        ) : (
          <>
            <NeedsYouStrip data={needs.data} error={needs.error} />
            <div className="flex flex-wrap gap-2 items-center text-sm">
              <select aria-label="Filter by discipline" className="border bg-background rounded p-2 capitalize" value={discipline} onChange={(e) => setDiscipline(e.target.value as Discipline | "all")}>
                <option value="all">All disciplines</option>
                {disciplineSchema.options.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
              <select aria-label="Filter by stage" className="border bg-background rounded p-2" value={stage} onChange={(e) => setStage(e.target.value as SceneStage | "all")}>
                <option value="all">All stages</option>
                {sceneStages.map((s) => <option key={s} value={s}>{stageLabels[s]}</option>)}
              </select>
              <select aria-label="Handoff formats" className="border bg-background rounded p-2" value={format} onChange={(e) => setFormat(e.target.value)} disabled={!formats.length}>
                <option value="all">{formats.length ? "All handoff formats" : "Handoff formats · none written yet"}</option>
                {formats.map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
              {scenes.data && (
                <span className="ml-auto text-xs font-mono text-muted-foreground" data-testid="scene-count" aria-live="polite">
                  {visible.length} of {scenes.data.length} {scenes.data.length === 1 ? "scene" : "scenes"}
                </span>
              )}
              {filtersOn && (
                <Button variant="outline" size="sm" onClick={clearFilters} aria-keyshortcuts="X">
                  Clear <kbd aria-hidden className="ml-2 text-xs">X</kbd>
                </Button>
              )}
            </div>
            {scenes.isLoading ? (
              <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3" role="status" aria-label="Loading scenes">
                {[0, 1, 2].map((i) => <Skeleton key={i} className="h-36 w-full" />)}
              </div>
            ) : scenes.error ? (
              <div role="alert" className="border rounded-md p-6 space-y-3">
                <p>Scenes could not be loaded: {scenes.error.message}</p>
                <Button variant="outline" onClick={() => void scenes.refetch()} aria-keyshortcuts="R">
                  Retry <kbd aria-hidden className="ml-2 text-xs">R</kbd>
                </Button>
              </div>
            ) : visible.length ? (
              <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
                {visible.map((s) => <SceneCard key={s.id} scene={s} />)}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground flex flex-wrap items-center gap-2">
                No scenes match these filters.
                <Button variant="outline" size="sm" onClick={clearFilters}>Clear filters</Button>
              </p>
            )}
            <UsagePanel data={usage.data} error={usage.error} />
          </>
        )}
      </div>
    </div>
  );
}

/** The breakdown price from the price table, shown before Start breakdown. */
function BriefPrice({ references }: { references: number }) {
  const assistance=useAssistanceAvailability();
  const { data } = useQuery<BreakdownPrice>({ queryKey: [`/api/breakdowns/price?references=${references}`] });
  if (!assistance.available) return <span className="text-xs text-muted-foreground">Manual authoring is free · assistance unavailable</span>;
  if (!data) return <CostLine state="estimating" />;
  return (
    <span title={data.imagesNote ?? undefined} data-testid="brief-price">
      <CostLine state="known" amount={data.credits} unit={data.unit} />
    </span>
  );
}
