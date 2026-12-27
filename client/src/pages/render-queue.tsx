// #14: jobs grouped by scene, with per-object children, retries and cost.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearch } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Progress } from "@/components/ui/progress";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { CostLine } from "@/components/ui/cost-line";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { StudioConsole } from "@/components/studio/console";
import { StudioOutputs } from "@/components/studio/outputs";
import { Finished } from "@/components/renders/finished";
import { NotFinished } from "@/components/renders/not-finished";
import type { ListedJob } from "@/components/renders/job-words";
import { useToast } from "@/hooks/use-toast";
import { ApiResponseError, apiRequest } from "@/lib/queryClient";
import { serverReason } from "@/lib/request-reason";
import { nothingFocused } from "@/lib/return-focus";
import { useShortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { StatusLabel } from "@/components/ui/status-label";
import type { JobCharge, JobChild, JobDetail, JobSceneGroup, JobTree } from "@shared/schema";
import { RECONCILIATION_REQUIRED } from "@shared/dress";
import type { Confirmation } from "@shared/confirmation";

const statuses = ["queued", "running", "succeeded", "failed", "blocked", "interrupted", "cancelled"] as const;
/** #159: statuses that stop a job with a reason rather than an error. */
const stopped = new Set(["blocked", "interrupted", "cancelled"]);
const intent = (status: string) =>
  status === "failed" ? "error" : status === "running" ? "working" : status === "blocked" || status === "interrupted" ? "warning" : "neutral";
function JobStatus({ status }: { status: string }) {
  return <StatusLabel intent={intent(status)}>{status}</StatusLabel>;
}
/** The API cancels a queued or running job only. */
const cancellable = (status: string | null) => status === "queued" || status === "running";
export function formatDuration(ms: number | null) {
  if (ms === null) return "—";
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}
const credits = (v: number | null) => (v === null ? "—" : `${v}`);
/** What the account was charged, from its reservation. A job that never had one says so. */
const charged = (charge: JobCharge | undefined) =>
  !charge ? "unavailable" : charge.state === "none" ? "—" : charge.state === "reserved" ? `${charge.credits} reserved` : `${charge.credits}`;
type Confirm =
  | { action: "retry"; title: string; cost: number | null; note?: string; run: () => Promise<void> }
  | { action: "cancel"; title: string; run: () => Promise<void> }
  | null;
type Filters = { scene: string; status: string; provider: string; kind: string };
const noFilters: Filters = { scene: "", status: "", provider: "", kind: "" };
/** Layouts and splits store their owner's cancel as this failure. */
const cancelledAsFailed = (j: JobChild) => j.status === "failed" && j.error === "Cancelled";
/** Pictures and old prompt jobs are asked for again in their project; the API never retries them. */
const askedInProject = (j: JobChild) => j.kind === "image" || j.kind === "prompt";
/** What the API retries: a failed or interrupted job that no newer job has replaced; never blocked or cancelled (#159). */
const retryable = (j: JobChild) => !askedInProject(j) && (j.status === "failed" || j.status === "interrupted") && !cancelledAsFailed(j) && !j.superseded && !j.reconciliationRequired;
const sceneKey = (g: JobSceneGroup) => g.sceneId ?? "none";
/** Sum of retry estimates, or null when any job has no estimate. */
const sumCosts = (jobs: JobChild[]) =>
  jobs.every((j) => j.retryCost !== null) ? jobs.reduce<number>((s, j) => s + (j.retryCost ?? 0), 0) : null;
type RetryFailedBody = { retried: string[]; skipped?: { id: string; reason: string }[] };
/** The new price, when the server refused because the confirmed one no longer holds (docs/credit-lifecycle.md). */
function changedPrice(error: unknown): number | null {
  if (!(error instanceof ApiResponseError) || error.status !== 409) return null;
  try {
    const { details } = JSON.parse(error.message.replace(/^409:\s*/, "")) as { details?: { reason?: string; credits?: number } };
    return (details?.reason === "price_changed" || details?.reason === "confirmation_required") && details.credits ? details.credits : null;
  } catch {
    return null;
  }
}
type Tab = "request" | "logs" | "outputs";
const selectedRow = "bg-primary/10 outline outline-1 outline-primary";
/** Roving focus: the selected row is the one tab stop among queue rows. aria-current, not aria-selected, which buttons do not support. */
const rowProps = (key: string, selected: string | null) => ({
  "data-queue-item": key,
  "aria-current": selected === key ? ("true" as const) : undefined,
  tabIndex: selected === key ? 0 : -1,
});

function SceneRow({
  group,
  open,
  onOpenChange,
  supersededOpen,
  onSupersededChange,
  selected,
  onSelect,
  onOpen,
  onRetry,
  onRetryScene,
}: {
  group: JobSceneGroup;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  supersededOpen: boolean;
  onSupersededChange: (open: boolean) => void;
  selected: string | null;
  onSelect: (key: string) => void;
  onOpen: (id: string) => void;
  onRetry: (job: JobChild) => void;
  onRetryScene: (group: JobSceneGroup) => void;
}) {
  const key = sceneKey(group);
  const failed = group.jobs.filter(retryable);
  const current = group.jobs.filter((j) => !j.superseded);
  const superseded = group.jobs.filter((j) => j.superseded);
  const openJob = (id: string) => {
    onSelect(`job:${id}`);
    onOpen(id);
  };
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="border rounded-md">
      <div className="flex items-center gap-3 p-3">
        <CollapsibleTrigger
          className={cn("flex items-center gap-2 text-left flex-1 group rounded-sm", selected === `scene:${key}` && "ring-1 ring-primary")}
          aria-label={`Toggle ${group.title}`}
          {...rowProps(`scene:${key}`, selected)}
          onFocus={() => onSelect(`scene:${key}`)}
        >
          <ChevronRight className="h-4 w-4 transition-transform group-data-[state=open]:rotate-90" />
          <span className="font-serif text-lg">{group.title}</span>
        </CollapsibleTrigger>
        <span className="text-xs font-mono text-muted-foreground" data-testid="scene-summary">
          {group.summary.objectsDone}/{group.summary.objectsTotal} objects · {credits(group.summary.credits)} credits est. · {formatDuration(group.summary.elapsedMs)}
        </span>
        {group.sceneId && failed.length > 0 && (
          <Button size="sm" variant="outline" onClick={() => onRetryScene(group)}>
            Retry all failed
          </Button>
        )}
      </div>
      <Progress value={group.summary.progress * 100} className="h-1 rounded-none" aria-label="Combined progress" />
      <CollapsibleContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Job</TableHead>
              <TableHead>Kind</TableHead>
              <TableHead>Target</TableHead>
              <TableHead>Provider</TableHead>
              <TableHead>Quality</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Duration</TableHead>
              <TableHead>Credits est.</TableHead>
              <TableHead>Settled</TableHead>
              <TableHead>Triangles</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {current.map((j) => (
              <TableRow
                key={j.id}
                className={cn("font-mono text-xs cursor-pointer", selected === `job:${j.id}` && selectedRow)}
                onClick={() => openJob(j.id)}
                {...rowProps(`job:${j.id}`, selected)}
              >
                <TableCell>{j.id.slice(0, 8)}</TableCell>
                <TableCell>{j.kind}</TableCell>
                <TableCell>{j.objectName ?? j.objectId ?? "—"}</TableCell>
                <TableCell>{j.provider ?? "—"}</TableCell>
                <TableCell>{j.quality ?? "—"}</TableCell>
                <TableCell>
                  <JobStatus status={j.status} />
                  {j.status === "failed" && <p className="text-destructive whitespace-normal font-sans">{j.error ?? "The provider gave no reason."}</p>}
                  {stopped.has(j.status) && <p className="text-muted-foreground whitespace-normal font-sans">{j.reason ?? "No reason recorded."}</p>}
                </TableCell>
                <TableCell>{formatDuration(j.durationMs)}</TableCell>
                <TableCell>{credits(j.cost)}</TableCell>
                <TableCell className="text-muted-foreground" title={j.charge?.reason ?? undefined}>{charged(j.charge)}</TableCell>
                <TableCell>{j.triangleCount !== null ? j.triangleCount.toLocaleString() : j.status === "succeeded" ? "not yet measured" : "—"}</TableCell>
                <TableCell onClick={(e) => e.stopPropagation()}>
                  {retryable(j) && (
                    <Button size="sm" variant="outline" onClick={() => onRetry(j)}>
                      Retry
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
            {superseded.length > 0 && (
              <TableRow className="text-muted-foreground text-xs">
                <TableCell colSpan={11} className="py-1 font-mono">
                  <button
                    type="button"
                    aria-expanded={supersededOpen}
                    className={cn("flex items-center gap-1 rounded-sm", selected === `sup:${key}` && "ring-1 ring-primary")}
                    onClick={() => onSupersededChange(!supersededOpen)}
                    onFocus={() => onSelect(`sup:${key}`)}
                    {...rowProps(`sup:${key}`, selected)}
                  >
                    <ChevronRight className={cn("h-3 w-3 transition-transform", supersededOpen && "rotate-90")} aria-hidden />
                    {superseded.length} superseded {superseded.length === 1 ? "job" : "jobs"} · replaced by a newer job
                  </button>
                </TableCell>
              </TableRow>
            )}
            {supersededOpen &&
              superseded.map((j) => (
                <TableRow
                  key={j.id}
                  className={cn("text-muted-foreground line-through text-xs cursor-pointer", selected === `job:${j.id}` && selectedRow)}
                  onClick={() => openJob(j.id)}
                  data-testid="superseded-row"
                  {...rowProps(`job:${j.id}`, selected)}
                >
                  <TableCell colSpan={11} className="py-1 font-mono">
                    {j.id.slice(0, 8)} · {j.objectName ?? j.kind} · replaced by {j.supersededBy?.slice(0, 8)}
                  </TableCell>
                </TableRow>
              ))}
          </TableBody>
        </Table>
      </CollapsibleContent>
    </Collapsible>
  );
}

/** What the queue already knows about a job before its detail loads. */
interface JobSummary {
  status: string;
  error: string | null;
  reason?: string | null;
  job: JobChild | null;
  createdAt: string | null;
}

function JobPanel({
  id,
  known,
  onClose,
  onRetry,
  onCancel,
}: {
  id: string | null;
  known: JobSummary | null;
  onClose: () => void;
  onRetry: (job: JobChild) => void;
  onCancel: (id: string, label: string) => void;
}) {
  const detail = useQuery<JobDetail>({ queryKey: [`/api/generate/jobs/${id}/detail`], enabled: !!id, staleTime: 0 });
  const d = detail.data;
  const [tab, setTab] = useState<Tab>("request");
  const [copy, setCopy] = useState<"idle" | "copied" | "denied">("idle");
  useEffect(() => {
    setTab("request");
    setCopy("idle");
  }, [id]);
  const isOpen = useRef(false);
  isOpen.current = !!id;
  const enabled = useCallback(() => isOpen.current, []);
  const showRequest = useCallback(() => setTab("request"), []);
  const showLogs = useCallback(() => setTab("logs"), []);
  const showOutputs = useCallback(() => setTab("outputs"), []);
  useShortcut({ id: "queue-tab-request", label: "Queue: job request JSON", key: "1", run: showRequest, enabled });
  useShortcut({ id: "queue-tab-logs", label: "Queue: job logs", key: "2", run: showLogs, enabled });
  useShortcut({ id: "queue-tab-outputs", label: "Queue: job outputs", key: "3", run: showOutputs, enabled });
  const job = known?.job ?? null;
  const reconciliationRequired = job?.reconciliationRequired || d?.reconciliationRequired;
  const status = job?.status ?? (known?.status || null);
  const reason = job ? job.error : (known?.error ?? null);
  const stopReason = job ? (job.reason ?? null) : (known?.reason ?? null);
  const json = d ? (JSON.stringify(d.request, null, 2) ?? "null") : "";
  const copyJson = async () => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error("No clipboard");
      await navigator.clipboard.writeText(json);
      setCopy("copied");
    } catch {
      setCopy("denied");
    }
  };
  // The tree may not hold this job; its detail carries the same record.
  const charge = job?.charge ?? d?.charge;
  const facts: [string, string][] = [
    ["Provider", job ? (job.provider ?? "—") : "unavailable"],
    ["Quality", job ? (job.quality ?? "—") : "unavailable"],
    ["Created", known?.createdAt ? new Date(known.createdAt).toLocaleString() : "unavailable"],
    ["Duration", job ? formatDuration(job.durationMs) : "unavailable"],
    ["Credits est.", job && job.cost !== null ? `${job.cost}` : "unavailable"],
    ["Retry est.", job && retryable(job) ? (job.retryCost !== null ? `${job.retryCost} credits` : "price unavailable") : "—"],
    ["Provider USD", "unavailable"],
    ["Settled", [charged(charge), charge?.reason].filter(Boolean).join(" · ")],
  ];
  return (
    <Sheet open={!!id} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full sm:max-w-xl overflow-y-auto font-mono">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            Job {id?.slice(0, 8)} {status && <JobStatus status={status} />}
          </SheetTitle>
          <SheetDescription>Request JSON, logs and output files.</SheetDescription>
        </SheetHeader>
        {status === "failed" && (
          <p className="mt-2 text-xs text-destructive" data-testid="job-reason">
            {reason ?? "The provider gave no reason."}
          </p>
        )}
        {status && stopped.has(status) && (
          <p className="mt-2 text-xs text-muted-foreground" data-testid="job-reason">
            {stopReason ?? "No reason recorded."}
          </p>
        )}
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs" aria-label="Job facts">
          {facts.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-muted-foreground">{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-1 text-[11px] text-muted-foreground">Provider USD cost is unavailable.</p>
        <div className="mt-3 flex items-center gap-2">
          {reconciliationRequired ? (
            <p className="text-xs text-muted-foreground">{RECONCILIATION_REQUIRED}</p>
          ) : job && retryable(job) ? (
            <Button size="sm" variant="outline" onClick={() => onRetry(job)} aria-keyshortcuts="R">
              Retry <kbd className="ml-2 text-[10px] text-muted-foreground">R</kbd>
            </Button>
          ) : job && cancelledAsFailed(job) ? (
            <p className="text-xs text-muted-foreground">A cancelled job cannot be retried.</p>
          ) : job && askedInProject(job) && status === "failed" ? (
            <p className="text-xs text-muted-foreground">This cannot be retried here. Ask for it again in its project.</p>
          ) : status === "failed" || status === "interrupted" ? (
            <p className="text-xs text-muted-foreground">
              {job?.superseded ? "Already replaced by a newer job." : "Retry from the tree view, where the queue knows whether this job is retryable."}
            </p>
          ) : status === "blocked" || status === "cancelled" ? (
            <p className="text-xs text-muted-foreground">A {status} job cannot be retried.</p>
          ) : null}
          {id && cancellable(status) && (
            <Button size="sm" variant="outline" onClick={() => onCancel(id, job?.objectName ?? id.slice(0, 8))}>
              Cancel job
            </Button>
          )}
        </div>
        {detail.isLoading ? (
          <Skeleton className="h-40 w-full mt-4" />
        ) : detail.error ? (
          <p role="alert" className="mt-4">{detail.error.message}</p>
        ) : d ? (
          <Tabs value={tab} onValueChange={(v) => setTab(v as Tab)} className="mt-4 text-xs">
            <TabsList>
              <TabsTrigger value="request" aria-keyshortcuts="1">Request JSON</TabsTrigger>
              <TabsTrigger value="logs" aria-keyshortcuts="2">Logs</TabsTrigger>
              <TabsTrigger value="outputs" aria-keyshortcuts="3">Outputs</TabsTrigger>
            </TabsList>
            <TabsContent value="request" className="space-y-2">
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" onClick={() => void copyJson()}>Copy JSON</Button>
                <span role="status" className="text-muted-foreground">
                  {copy === "copied" ? "Copied" : copy === "denied" ? "Clipboard denied · the JSON is selectable" : ""}
                </span>
              </div>
              <pre className="border rounded p-2 overflow-auto max-h-72 select-text" data-testid="job-json">{json}</pre>
            </TabsContent>
            <TabsContent value="logs">
              <StudioConsole
                rows={d.timeline
                  .filter((t) => t.at)
                  .map((t) => ({ time: t.at!, message: `${t.label}${t.detail ? ` · ${t.detail}` : ""}`, failed: t.label === "Failed" }))}
              />
            </TabsContent>
            <TabsContent value="outputs">
              {d.outputs.length === 0 ? (
                <p className="px-3 text-muted-foreground">No outputs for this job.</p>
              ) : (
                <>
                  <StudioOutputs rows={d.outputs.map((o) => ({ id: o.key, status: o.key.split("/").pop() ?? o.key, mode: o.key.split(".").pop()?.toUpperCase() ?? "", url: o.url }))} />
                  <ul className="px-3 space-y-1">
                    {d.outputs.map((o) => (
                      <li key={o.key} className="flex items-center gap-2">
                        <ProvenanceTag value={o.provenance} /> {o.key.split("/").pop()}
                      </li>
                    ))}
                  </ul>
                </>
              )}
              <p className="px-3 mt-2">Triangles · {d.triangles ?? "not yet measured"}</p>
              <p className="px-3">
                Bounding box ·{" "}
                {d.boundingBox ? `${d.boundingBox.width.toFixed(2)} × ${d.boundingBox.depth.toFixed(2)} × ${d.boundingBox.height.toFixed(2)} m` : "not yet measured"}
              </p>
            </TabsContent>
          </Tabs>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function focusItem(key: string) {
  requestAnimationFrame(() => {
    const el = Array.from(document.querySelectorAll<HTMLElement>("[data-queue-item]")).find((e) => e.dataset.queueItem === key);
    el?.focus();
    el?.scrollIntoView?.({ block: "nearest" });
  });
}

/** One of the simple lists could not be read. The rest of the page still works. */
function Unread({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg border p-4 text-sm">
      <p>{what} could not be loaded.</p>
      <Button variant="outline" className="min-h-11" onClick={onRetry}>Load again</Button>
    </div>
  );
}

export default function RenderQueue() {
  const search = new URLSearchParams(useSearch());
  const { toast } = useToast();
  const client = useQueryClient();
  const [view, setView] = useState<"tree" | "flat">("tree");
  const [filters, setFilters] = useState<Filters>({ ...noFilters, status: search.get("status") ?? "" });
  const [detailsOpen, setDetailsOpen] = useState(search.has("status"));
  const [cursor, setCursor] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [sceneOpen, setSceneOpen] = useState<Record<string, boolean>>({});
  const [supersededOpen, setSupersededOpen] = useState<Record<string, boolean>>({});
  const filtersOn = Object.values(filters).some(Boolean);
  const query = new URLSearchParams(Object.entries({ ...filters, ...(cursor ? { cursor } : {}) }).filter(([, v]) => v)).toString();
  const tree = useQuery<JobTree>({
    queryKey: [`/api/jobs/tree${query ? `?${query}` : ""}`],
    staleTime: 0,
    // The default client never refetches; poll only while something is live.
    refetchInterval: (q) => (q.state.data?.active ? 3000 : false),
    enabled: view === "tree",
  });
  // The unfiltered first page: what is not finished, and the "of <total>" count while filters are set.
  const all = useQuery<JobTree>({
    queryKey: ["/api/jobs/tree"],
    staleTime: 0,
    // Not finished is always on the page, so it follows live work whatever the filters or the view below.
    refetchInterval: (q) => (q.state.data?.active ? 3000 : false),
  });
  const flat = useQuery<ListedJob[]>({ queryKey: ["/api/generate/jobs"], staleTime: 0 });
  /** Every view of the jobs, whatever its filters. */
  const refresh = useCallback(
    () => client.invalidateQueries({ predicate: ({ queryKey: [key] }) => typeof key === "string" && (key.startsWith("/api/jobs/tree") || key === "/api/generate/jobs") }),
    [client],
  );
  // A job that starts or ends changes the finished list and any filtered tree, which may not poll.
  const live = all.data?.scenes.flatMap((s) => s.jobs.filter((j) => cancellable(j.status)).map((j) => `${j.id}:${j.status}`)).join();
  const wasLive = useRef(live);
  useEffect(() => {
    if (wasLive.current !== undefined && wasLive.current !== live) void refresh();
    wasLive.current = live;
  }, [refresh, live]);
  const options = useMemo(() => {
    const jobs = tree.data?.scenes.flatMap((s) => s.jobs) ?? [];
    const scenes = new Map<string, string>();
    for (const s of tree.data?.scenes ?? []) if (s.sceneId) scenes.set(s.sceneId, s.title);
    for (const r of flat.data ?? []) if (r.sceneId && !scenes.has(r.sceneId)) scenes.set(r.sceneId, r.sceneTitle ?? r.sceneId.slice(0, 8));
    return {
      scenes: Array.from(scenes, ([id, title]) => ({ id, title })),
      providers: Array.from(new Set(jobs.map((j) => j.provider).filter((p): p is string => !!p))),
      kinds: Array.from(new Set(jobs.map((j) => j.kind))),
    };
  }, [tree.data, flat.data]);
  // Flat rows carry scene and status only; provider and kind stay tree filters.
  const flatRows = useMemo(
    () => (flat.data ?? []).filter((r) => (!filters.scene || r.sceneId === filters.scene) && (!filters.status || r.status === filters.status)),
    [flat.data, filters.scene, filters.status],
  );
  const scenes = useMemo(() => tree.data?.scenes ?? [], [tree.data]);
  const jobsById = useMemo(() => {
    const map = new Map<string, JobChild>();
    for (const t of [all.data, tree.data]) for (const s of t?.scenes ?? []) for (const j of s.jobs) map.set(j.id, j);
    return map;
  }, [all.data, tree.data]);
  const eligibleScenes = view === "tree" ? scenes.filter((g) => g.sceneId && g.jobs.some(retryable)) : [];
  const eligible = eligibleScenes.flatMap((g) => g.jobs.filter(retryable));
  const isSceneOpen = useCallback((g: JobSceneGroup) => sceneOpen[sceneKey(g)] ?? g.jobs.some(retryable), [sceneOpen]);

  let countLine: string | null = null;
  if (view === "tree" && tree.data?.available) {
    const shown = scenes.reduce((n, s) => n + s.jobs.length, 0);
    const total = filtersOn ? all.data?.scenes.reduce((n, s) => n + s.jobs.length, 0) : shown;
    const more = tree.data.nextCursor || (filtersOn && all.data?.nextCursor) ? " · more scenes on later pages" : "";
    countLine = `${shown} of ${total ?? "unavailable"} jobs${more}`;
  } else if (view === "flat" && flat.data) countLine = `${flatRows.length} of ${flat.data.length} jobs`;

  /** Ids of presses that got no reply. The same press keeps its id, so sending it again cannot pay twice (#1196). */
  const unanswered = useRef(new Map<string, string>());
  /** Sends the price shown for each job, with one id per job and press. A job without a price has none to agree to. */
  const confirmed = useCallback(async <T,>(jobs: { id: string; credits: number | null }[], send: (confirm: Record<string, Confirmation>) => Promise<T>) => {
    const keys: string[] = [];
    const confirm: Record<string, Confirmation> = {};
    for (const { id, credits } of jobs) {
      if (credits === null) continue;
      const key = `${id}:${credits}`;
      const operationId = unanswered.current.get(key) ?? crypto.randomUUID();
      unanswered.current.set(key, operationId);
      keys.push(key);
      confirm[id] = { credits, operationId };
    }
    const answered = () => keys.forEach((key) => unanswered.current.delete(key));
    try {
      const result = await send(confirm);
      answered();
      return result;
    } catch (e) {
      // A failed fetch is a TypeError: nobody knows whether the server had it.
      if (!(e instanceof TypeError)) answered();
      throw e;
    }
  }, []);
  /** #9's single-job retry route. */
  const sendRetry = useCallback(
    (id: string, credits: number | null) =>
      confirmed([{ id, credits }], (confirm) => apiRequest("POST", `/api/jobs/${id}/retry`, confirm[id] ? { confirm: confirm[id] } : {})),
    [confirmed],
  );
  const retryJob = useCallback(
    (j: JobChild) => {
      const ask = (cost: number | null, note?: string) =>
        setConfirm({
          action: "retry",
          title: `Retry ${j.objectName ?? j.id.slice(0, 8)}`,
          cost,
          note,
          run: async () => {
            try {
              await sendRetry(j.id, cost);
            } catch (e) {
              const price = changedPrice(e);
              if (price === null) throw e;
              ask(price, "The price is now the one below. Nothing was sent or charged.");
            } finally {
              await refresh();
            }
          },
        });
      ask(j.retryCost);
    },
    [refresh, sendRetry],
  );
  // The scene route retries every failed job in the scene, including jobs a
  // provider or kind filter hides; then retry exactly the jobs shown, so the
  // confirmed estimate covers everything that is sent.
  const partial = !!(filters.provider || filters.kind);
  const retryScenes = useCallback(
    (groups: JobSceneGroup[], title: string) => {
      const jobs = groups.flatMap((g) => g.jobs.filter(retryable));
      setConfirm({
        action: "retry",
        title,
        cost: sumCosts(jobs),
        run: async () => {
          let retried = 0;
          const skipped: string[] = [];
          try {
            if (partial) {
              for (const j of jobs) {
                try {
                  await sendRetry(j.id, j.retryCost);
                  retried++;
                } catch (e) {
                  skipped.push(serverReason(e instanceof Error ? e.message : String(e)));
                }
              }
            } else {
              for (const g of groups) {
                const priced = g.jobs.filter(retryable).map((j) => ({ id: j.id, credits: j.retryCost }));
                const res = await confirmed(priced, (confirm) => apiRequest("POST", `/api/scenes/${g.sceneId}/jobs/retry-failed`, { confirm }));
                const body = (await res.json()) as RetryFailedBody;
                retried += body.retried.length;
                skipped.push(...(body.skipped ?? []).map((s) => s.reason));
              }
            }
          } finally {
            await refresh();
          }
          if (skipped.length) throw new Error(`Retried ${retried}; skipped ${skipped.length}: ${skipped.join("; ")}`);
        },
      });
    },
    [confirmed, partial, refresh, sendRetry],
  );
  const cancelJob = useCallback(
    (id: string, label: string) =>
      setConfirm({
        action: "cancel",
        title: `Cancel ${label}?`,
        run: async () => {
          try {
            await apiRequest("POST", `/api/jobs/${id}/cancel`, {});
          } finally {
            await refresh();
            await client.invalidateQueries({ queryKey: [`/api/generate/jobs/${id}/detail`] });
          }
        },
      }),
    [client, refresh],
  );
  const retryScene = useCallback(
    (g: JobSceneGroup) => {
      const n = g.jobs.filter(retryable).length;
      retryScenes([g], `Retry ${n} failed ${n === 1 ? "job" : "jobs"} in ${g.title}`);
    },
    [retryScenes],
  );
  const retryAll = () => {
    if (!eligible.length) return;
    const n = eligible.length,
      m = eligibleScenes.length;
    retryScenes(eligibleScenes, `Retry all eligible · ${n} ${n === 1 ? "job" : "jobs"} in ${m} ${m === 1 ? "scene" : "scenes"}`);
  };
  const clearFilters = () => {
    setCursor(null);
    setFilters(noFilters);
  };
  const reload = () => void (view === "tree" ? tree.refetch() : flat.refetch());
  const loadError = view === "tree" ? tree.error : flat.error;

  // Keyboard navigation over what is visible: scenes, superseded toggles, jobs.
  const items = useMemo(() => {
    if (view === "flat") return flatRows.map((r) => `job:${r.id}`);
    const list: string[] = [];
    for (const g of scenes) {
      const k = sceneKey(g);
      list.push(`scene:${k}`);
      if (!isSceneOpen(g)) continue;
      for (const j of g.jobs) if (!j.superseded) list.push(`job:${j.id}`);
      if (g.jobs.some((j) => j.superseded)) {
        list.push(`sup:${k}`);
        if (supersededOpen[k]) for (const j of g.jobs) if (j.superseded) list.push(`job:${j.id}`);
      }
    }
    return list;
  }, [view, flatRows, scenes, isSceneOpen, supersededOpen]);

  // Shortcuts read the latest render through one ref, so they register once.
  const state = { items, detailsOpen, selected, open, confirm, filtersOn, eligible, loadError, retryAll, clearFilters, reload, retryJob, jobsById, scenes, isSceneOpen };
  const latest = useRef(state);
  latest.current = state;
  const select = useCallback((key: string) => {
    setSelected(key);
    focusItem(key);
  }, []);
  // The queue's keys act on what is under All job details, so only while that is open.
  const free = useCallback(() => !latest.current.confirm && latest.current.detailsOpen, []);
  // Arrow keys and Enter belong to the queue only while focus is on the page or
  // on a row itself, never on a control inside a row (Retry, the scene link).
  const onRows = useCallback(() => {
    const s = latest.current;
    if (s.confirm || s.open || !s.detailsOpen) return false;
    return nothingFocused() || !!document.activeElement?.hasAttribute("data-queue-item");
  }, []);
  const toggleView = useCallback(() => {
    setSelected(null);
    setView((v) => (v === "tree" ? "flat" : "tree"));
  }, []);
  const clearShortcut = useCallback(() => latest.current.clearFilters(), []);
  const clearEnabled = useCallback(() => free() && latest.current.filtersOn, [free]);
  /** R retries the open or selected job when the API would, or reloads after a load error. */
  const retryTarget = useCallback(() => {
    const s = latest.current;
    if (s.confirm || !(s.open || s.detailsOpen)) return null;
    const id = s.open ?? (s.selected?.startsWith("job:") ? s.selected.slice(4) : null);
    const job = id ? s.jobsById.get(id) : undefined;
    if (job && retryable(job)) return () => s.retryJob(job);
    return !s.open && s.loadError ? s.reload : null;
  }, []);
  const retryOne = useCallback(() => retryTarget()?.(), [retryTarget]);
  const retryOneEnabled = useCallback(() => !!retryTarget(), [retryTarget]);
  const retryAllShortcut = useCallback(() => latest.current.retryAll(), []);
  const retryAllEnabled = useCallback(() => free() && latest.current.eligible.length > 0, [free]);
  const step = useCallback(
    (by: 1 | -1) => {
      const { items, selected } = latest.current;
      if (!items.length) return;
      const i = selected ? items.indexOf(selected) : -1;
      select(items[i < 0 ? (by === 1 ? 0 : items.length - 1) : Math.min(items.length - 1, Math.max(0, i + by))]);
    },
    [select],
  );
  const down = useCallback(() => step(1), [step]);
  const up = useCallback(() => step(-1), [step]);
  const setExpanded = useCallback(
    (value: boolean) => {
      const s = latest.current;
      if (!s.selected) return;
      const [kind, id] = [s.selected.slice(0, s.selected.indexOf(":")), s.selected.slice(s.selected.indexOf(":") + 1)];
      if (kind === "scene") setSceneOpen((o) => ({ ...o, [id]: value }));
      else if (kind === "sup") setSupersededOpen((o) => ({ ...o, [id]: value }));
      else if (!value) {
        const g = s.scenes.find((x) => x.jobs.some((j) => j.id === id));
        if (g) {
          setSceneOpen((o) => ({ ...o, [sceneKey(g)]: false }));
          select(`scene:${sceneKey(g)}`);
        }
      }
    },
    [select],
  );
  const right = useCallback(() => setExpanded(true), [setExpanded]);
  const left = useCallback(() => setExpanded(false), [setExpanded]);
  const enter = useCallback(() => {
    const s = latest.current;
    if (!s.selected) return;
    const id = s.selected.slice(s.selected.indexOf(":") + 1);
    if (s.selected.startsWith("job:")) setOpen(id);
    else if (s.selected.startsWith("sup:")) setSupersededOpen((o) => ({ ...o, [id]: !o[id] }));
    else {
      const g = s.scenes.find((x) => sceneKey(x) === id);
      if (g) setSceneOpen((o) => ({ ...o, [id]: !s.isSceneOpen(g) }));
    }
  }, []);
  const enterEnabled = useCallback(() => onRows() && !!latest.current.selected, [onRows]);
  useShortcut({ id: "queue-view", label: "Queue: tree / flat", key: "t", run: toggleView, enabled: free });
  useShortcut({ id: "queue-clear-filters", label: "Queue: clear filters", key: "x", run: clearShortcut, enabled: clearEnabled });
  useShortcut({ id: "queue-retry", label: "Queue: retry selected job, or reload after a load error", key: "r", run: retryOne, enabled: retryOneEnabled });
  useShortcut({ id: "queue-retry-all", label: "Queue: retry all eligible", key: "shift+r", run: retryAllShortcut, enabled: retryAllEnabled });
  useShortcut({ id: "queue-next", label: "Queue: next row", key: "arrowdown", run: down, enabled: onRows });
  useShortcut({ id: "queue-prev", label: "Queue: previous row", key: "arrowup", run: up, enabled: onRows });
  useShortcut({ id: "queue-expand", label: "Queue: expand scene or superseded jobs", key: "arrowright", run: right, enabled: onRows });
  useShortcut({ id: "queue-collapse", label: "Queue: collapse scene or superseded jobs", key: "arrowleft", run: left, enabled: onRows });
  useShortcut({ id: "queue-open", label: "Queue: open job or toggle group", key: "enter", run: enter, enabled: enterEnabled });

  const known: JobSummary | null = useMemo(() => {
    if (!open) return null;
    const job = jobsById.get(open) ?? null;
    const row = flat.data?.find((r) => r.id === open);
    return {
      job,
      status: job?.status ?? row?.status ?? "",
      error: job?.error ?? row?.error ?? null,
      reason: job?.reason ?? row?.reason ?? null,
      createdAt: job?.createdAt ?? row?.createdAt ?? null,
    };
  }, [open, jobsById, flat.data]);

  const flatView = view === "flat";
  const selectFilter = (key: keyof Filters, label: string, values: { value: string; label: string }[], disabled = false) => (
    <select
      aria-label={`Filter by ${label}`}
      className="border bg-background rounded p-2 text-sm disabled:opacity-50"
      value={filters[key]}
      disabled={disabled}
      title={disabled ? `The flat table has no ${label}; switch to Tree to filter by ${label}.` : undefined}
      onChange={(e) => {
        setCursor(null);
        setFilters((f) => ({ ...f, [key]: e.target.value }));
      }}
    >
      <option value="">{label === "status" ? "Any status" : `All ${label}s`}</option>
      {values.map((v) => <option key={v.value} value={v.value}>{v.label}</option>)}
      {filters[key] && !values.some((v) => v.value === filters[key]) && <option value={filters[key]}>{filters[key]}</option>}
    </select>
  );
  const emptyState = (
    <div className="border rounded-md p-6 text-sm text-muted-foreground space-y-2">
      <p>No jobs yet. Dress a blockout in the Studio to queue one job per object.</p>
      <Link href="/dashboard" className="inline-block py-1 underline">Go to the dashboard</Link>
    </div>
  );
  const filteredEmpty = (
    <div className="border rounded-md p-6 text-sm text-muted-foreground space-y-2" data-testid="filtered-empty">
      <p>No jobs match these filters.</p>
      <Button variant="outline" size="sm" onClick={clearFilters}>Clear filters</Button>
    </div>
  );
  const loading = (
    <div className="space-y-3" role="status" aria-label="Loading jobs">
      <p className="text-xs font-mono text-muted-foreground">Loading queue · filters kept</p>
      {[0, 1].map((i) => <Skeleton key={i} className="h-20 w-full" />)}
    </div>
  );
  const failure = (message: string) => (
    <div role="alert" className="border rounded-md p-6 space-y-2">
      <p>The queue could not be loaded: {message}</p>
      {filtersOn && <p className="text-xs text-muted-foreground">Your filters are kept.</p>}
      <Button variant="outline" onClick={reload} aria-keyshortcuts="R">
        Retry <kbd className="ml-2 text-[10px] text-muted-foreground">R</kbd>
      </Button>
    </div>
  );
  return (
    <div className="flex-1 overflow-auto">
      <div className="max-w-6xl mx-auto p-4 md:p-8 space-y-4">
        <h1 className="font-serif text-4xl md:text-5xl">Renders</h1>
        {all.data?.scenes.length === 0 && flat.data?.length === 0 ? (
          <section aria-labelledby="renders-none" className="space-y-3.5 rounded-lg border border-dashed p-6 md:p-8">
            <h2 id="renders-none" className="font-serif text-3xl">No renders yet</h2>
            <p className="max-w-2xl leading-relaxed text-muted-foreground">Pictures and 3D objects you ask for arrive here, with their scene, what was charged and when you asked. You can leave this page while one is running.</p>
            <Button asChild className="min-h-11"><Link href="/dashboard">Open your scenes</Link></Button>
          </section>
        ) : (
          <div className="space-y-8 pb-4 pt-2">
            {all.data ? (
              <NotFinished tree={all.data} left={cancelledAsFailed} retryable={retryable} cancellable={cancellable} onRetry={retryJob} onCancel={cancelJob} onOpen={setOpen} />
            ) : all.isLoading && <p role="status" className="text-sm text-muted-foreground">Loading your renders</p>}
            {all.error && <Unread what="What is not finished" onRetry={() => void all.refetch()} />}
            {flat.data && <Finished jobs={flat.data} nameOf={(id) => jobsById.get(id)?.objectName} onOpen={setOpen} />}
            {flat.error && <Unread what="The finished list" onRetry={() => void flat.refetch()} />}
          </div>
        )}
        <Collapsible open={detailsOpen} onOpenChange={setDetailsOpen} className="border-t pt-2">
          <CollapsibleTrigger className="group flex min-h-11 w-full items-center gap-2 rounded-sm text-left text-sm">
            <ChevronRight className="h-4 w-4 shrink-0 transition-transform group-data-[state=open]:rotate-90" aria-hidden />
            All job details
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-4 pt-2">
            <header className="flex items-center justify-between large-text:flex-wrap">
              <h2 className="font-serif text-2xl">Every job</h2>
              <div className="flex gap-1 items-center" role="group" aria-label="View">
                <Button size="sm" variant={view === "tree" ? "secondary" : "ghost"} aria-pressed={view === "tree"} onClick={() => setView("tree")}>Tree</Button>
                <Button size="sm" variant={view === "flat" ? "secondary" : "ghost"} aria-pressed={view === "flat"} onClick={() => setView("flat")}>Flat table</Button>
                <kbd className="text-[10px] text-muted-foreground ml-1" aria-hidden>T</kbd>
              </div>
            </header>
            <div className="flex flex-wrap items-center gap-2">
              {selectFilter("scene", "scene", options.scenes.map((s) => ({ value: s.id, label: s.title })))}
              {selectFilter("status", "status", statuses.map((s) => ({ value: s, label: s })))}
              {selectFilter("provider", "provider", options.providers.map((p) => ({ value: p, label: p })), flatView)}
              {selectFilter("kind", "kind", options.kinds.map((k) => ({ value: k, label: k })), flatView)}
              {countLine && <span className="text-xs font-mono text-muted-foreground" data-testid="count-line">{countLine}</span>}
              {filtersOn && (
                <Button variant="ghost" size="sm" onClick={clearFilters} aria-keyshortcuts="X">
                  Clear filters <kbd className="ml-2 text-[10px] text-muted-foreground">X</kbd>
                </Button>
              )}
              {view === "tree" && (
                <span className="ml-auto flex items-center gap-2 large-text:flex-wrap">
                  <Button variant="outline" size="sm" disabled={!eligible.length} onClick={retryAll} aria-keyshortcuts="Shift+R" aria-describedby="retry-all-why">
                    Retry all eligible · {eligible.length} <kbd className="ml-2 text-[10px] text-muted-foreground">⇧R</kbd>
                  </Button>
                  <span id="retry-all-why" className="text-[11px] text-muted-foreground">
                    {eligible.length ? "Failed or interrupted jobs not yet replaced by a newer job" : "No failed jobs to retry"}
                  </span>
                </span>
              )}
            </div>
            {flatView && (
              <p className="text-[11px] text-muted-foreground">The flat table filters by scene and status; provider and kind filter the tree.</p>
            )}
            <p className="text-[11px] font-mono text-muted-foreground" data-testid="provider-gates">
              Provider gates · unavailable · the API reports no verified provider quotes. Credits est. is the price before a job runs; Settled is what was charged. Provider USD cost is unavailable.
            </p>
            {view === "tree" ? (
              tree.isLoading ? (
                loading
              ) : tree.error ? (
                failure(tree.error.message)
              ) : !tree.data?.available ? (
                <p className="border rounded-md p-6 text-sm text-muted-foreground">Jobs group by scene once per-object generation (Dress mode, #9) is deployed. The flat table lists every job meanwhile.</p>
              ) : scenes.length === 0 ? (
                filtersOn ? filteredEmpty : emptyState
              ) : (
                <div className="space-y-3">
                  {scenes.map((g) => (
                    <SceneRow
                      key={sceneKey(g)}
                      group={g}
                      open={isSceneOpen(g)}
                      onOpenChange={(o) => setSceneOpen((s) => ({ ...s, [sceneKey(g)]: o }))}
                      supersededOpen={!!supersededOpen[sceneKey(g)]}
                      onSupersededChange={(o) => setSupersededOpen((s) => ({ ...s, [sceneKey(g)]: o }))}
                      selected={selected}
                      onSelect={setSelected}
                      onOpen={setOpen}
                      onRetry={retryJob}
                      onRetryScene={retryScene}
                    />
                  ))}
                  <div className="flex gap-2">
                    {cursor && <Button variant="outline" size="sm" onClick={() => setCursor(null)}>First page</Button>}
                    {tree.data.nextCursor && <Button variant="outline" size="sm" onClick={() => setCursor(tree.data!.nextCursor)}>More scenes</Button>}
                  </div>
                </div>
              )
            ) : flat.isLoading ? (
              loading
            ) : flat.error ? (
              failure(flat.error.message)
            ) : !flat.data?.length ? (
              emptyState
            ) : !flatRows.length ? (
              filteredEmpty
            ) : (
              <Table>
                <TableHeader>
                  <TableRow><TableHead>ID</TableHead><TableHead>Scene</TableHead><TableHead>Mode</TableHead><TableHead>Status</TableHead><TableHead>Created</TableHead></TableRow>
                </TableHeader>
                <TableBody>
                  {flatRows.map((r) => (
                    <TableRow
                      key={r.id}
                      className={cn("font-mono text-xs cursor-pointer", selected === `job:${r.id}` && selectedRow)}
                      onClick={() => {
                        setSelected(`job:${r.id}`);
                        setOpen(r.id);
                      }}
                      {...rowProps(`job:${r.id}`, selected)}
                    >
                      <TableCell>{r.id.slice(0, 8)}</TableCell>
                      <TableCell>{r.sceneId ? <Link href={`/studio/${r.sceneId}`}>{r.sceneTitle ?? r.sceneId.slice(0, 8)}</Link> : "—"}</TableCell>
                      <TableCell>{r.mode ?? "—"}</TableCell>
                      <TableCell>
                        <JobStatus status={r.status} />
                        {r.status === "failed" && <p className="text-destructive whitespace-normal font-sans">{r.error ?? "The provider gave no reason."}</p>}
                        {stopped.has(r.status) && <p className="text-muted-foreground whitespace-normal font-sans">{r.reason ?? "No reason recorded."}</p>}
                      </TableCell>
                      <TableCell>{new Date(r.createdAt).toLocaleString()}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CollapsibleContent>
        </Collapsible>
      </div>
      <JobPanel id={open} known={known} onClose={() => setOpen(null)} onRetry={retryJob} onCancel={cancelJob} />
      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.title}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              {confirm?.action === "cancel" ? (
                <div>
                  The job stops and cannot be retried. A queued job records no credits; a running job keeps its recorded quote, and its provider task is stopped where the provider allows it.
                </div>
              ) : (
                <div>
                  {confirm?.note && <p className="mb-2">{confirm.note}</p>}
                  {confirm?.cost === null || confirm?.cost === undefined ? <CostLine /> : <CostLine state="known" amount={confirm.cost} unit="credits" />}
                </div>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{confirm?.action === "cancel" ? "Keep job" : "Cancel"}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const c = confirm;
                setConfirm(null);
                const refused = c?.action === "cancel" ? "Cancel refused" : "Retry refused";
                c?.run().catch((e) => toast({ title: refused, description: serverReason(e instanceof Error ? e.message : String(e)), variant: "destructive" }));
              }}
            >
              {confirm?.action === "cancel" ? "Cancel job" : "Retry"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
