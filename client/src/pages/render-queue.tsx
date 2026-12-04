// #14: jobs grouped by scene, with per-object children, retries and cost.
import { useMemo, useState } from "react";
import { Link, useSearch } from "wouter";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Progress } from "@/components/ui/progress";
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetDescription } from "@/components/ui/sheet";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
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
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import type { JobChild, JobDetail, JobSceneGroup, JobTree } from "@shared/schema";

const statuses = ["queued", "running", "succeeded", "failed"] as const;
const statusColour: Record<JobChild["status"], string> = {
  queued: "bg-gray-400",
  running: "bg-sky-400 animate-pulse",
  succeeded: "bg-emerald-300",
  failed: "bg-red-400",
};
function JobStatus({ status }: { status: JobChild["status"] }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span className={cn("inline-block h-1.5 w-1.5 rounded-full", statusColour[status])} aria-hidden />
      {status}
    </span>
  );
}
export function formatDuration(ms: number | null) {
  if (ms === null) return "—";
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}
const credits = (v: number | null) => (v === null ? "—" : `${v}`);
interface FlatRow {
  id: string;
  mode: string | null;
  status: string;
  createdAt: string;
  sceneId: string | null;
  sceneTitle: string | null;
}
type Confirm = { title: string; cost: number | null; run: () => Promise<void> } | null;

function SceneRow({ group, onOpen, onConfirm }: { group: JobSceneGroup; onOpen: (id: string) => void; onConfirm: (c: Confirm) => void }) {
  const failed = group.jobs.filter((j) => j.status === "failed" && !j.superseded);
  const retryCosts = failed.map((j) => j.retryCost);
  const total = retryCosts.every((c) => c !== null) ? retryCosts.reduce<number>((s, c) => s + (c ?? 0), 0) : null;
  const client = useQueryClient();
  return (
    <Collapsible defaultOpen={failed.length > 0} className="border rounded-md">
      <div className="flex items-center gap-3 p-3">
        <CollapsibleTrigger className="flex items-center gap-2 text-left flex-1 group" aria-label={`Toggle ${group.title}`}>
          <ChevronRight className="h-4 w-4 transition-transform group-data-[state=open]:rotate-90" />
          <span className="font-serif text-lg">{group.title}</span>
        </CollapsibleTrigger>
        <span className="text-xs font-mono text-muted-foreground" data-testid="scene-summary">
          {group.summary.objectsDone}/{group.summary.objectsTotal} objects · {credits(group.summary.credits)} credits · {formatDuration(group.summary.elapsedMs)}
        </span>
        {group.sceneId && failed.length > 0 && (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              onConfirm({
                title: `Retry ${failed.length} failed ${failed.length === 1 ? "job" : "jobs"} in ${group.title}`,
                cost: total,
                run: async () => {
                  const res = await apiRequest("POST", `/api/scenes/${group.sceneId}/jobs/retry-failed`);
                  const body = (await res.json()) as { retried: string[]; skipped?: { id: string; reason: string }[] };
                  await client.invalidateQueries({ queryKey: ["/api/jobs/tree"] });
                  if (body.skipped?.length)
                    throw new Error(
                      `Retried ${body.retried.length}; skipped ${body.skipped.length}: ${body.skipped.map((s) => s.reason).join("; ")}`,
                    );
                },
              })
            }
          >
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
              <TableHead>Cost</TableHead>
              <TableHead>Triangles</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {group.jobs.map((j) =>
              j.superseded ? (
                <TableRow key={j.id} className="text-muted-foreground line-through text-xs cursor-pointer" onClick={() => onOpen(j.id)} data-testid="superseded-row">
                  <TableCell colSpan={10} className="py-1 font-mono">
                    {j.id.slice(0, 8)} · {j.objectName ?? j.kind} · replaced by {j.supersededBy?.slice(0, 8)}
                  </TableCell>
                </TableRow>
              ) : (
                <TableRow key={j.id} className="font-mono text-xs cursor-pointer" onClick={() => onOpen(j.id)}>
                  <TableCell>{j.id.slice(0, 8)}</TableCell>
                  <TableCell>{j.kind}</TableCell>
                  <TableCell>{j.objectName ?? j.objectId ?? "—"}</TableCell>
                  <TableCell>{j.provider ?? "—"}</TableCell>
                  <TableCell>{j.quality ?? "—"}</TableCell>
                  <TableCell>
                    <JobStatus status={j.status} />
                    {j.status === "failed" && <p className="text-destructive whitespace-normal font-sans">{j.error ?? "The provider gave no reason."}</p>}
                  </TableCell>
                  <TableCell>{formatDuration(j.durationMs)}</TableCell>
                  <TableCell>{credits(j.cost)}</TableCell>
                  <TableCell>{j.triangleCount !== null ? j.triangleCount.toLocaleString() : j.status === "succeeded" ? "not yet measured" : "—"}</TableCell>
                  <TableCell onClick={(e) => e.stopPropagation()}>
                    {j.status === "failed" && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() =>
                          onConfirm({
                            title: `Retry ${j.objectName ?? j.id.slice(0, 8)}`,
                            cost: j.retryCost,
                            run: async () => {
                              // #9's single-job retry route.
                              await apiRequest("POST", `/api/jobs/${j.id}/retry`, {});
                              await client.invalidateQueries({ queryKey: ["/api/jobs/tree"] });
                            },
                          })
                        }
                      >
                        Retry
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ),
            )}
          </TableBody>
        </Table>
      </CollapsibleContent>
    </Collapsible>
  );
}

function JobPanel({ id, onClose }: { id: string | null; onClose: () => void }) {
  const detail = useQuery<JobDetail>({ queryKey: [`/api/generate/jobs/${id}/detail`], enabled: !!id, staleTime: 0 });
  const d = detail.data;
  return (
    <Sheet open={!!id} onOpenChange={(open) => !open && onClose()}>
      <SheetContent className="w-full sm:max-w-xl overflow-y-auto font-mono">
        <SheetHeader>
          <SheetTitle>Job {id?.slice(0, 8)}</SheetTitle>
          <SheetDescription>Request, timeline and output files.</SheetDescription>
        </SheetHeader>
        {detail.isLoading ? (
          <Skeleton className="h-40 w-full mt-4" />
        ) : detail.error ? (
          <p role="alert" className="mt-4">{detail.error.message}</p>
        ) : d ? (
          <div className="space-y-4 mt-4 text-xs">
            <section>
              <h3 className="uppercase tracking-wider text-muted-foreground mb-1">Request</h3>
              <pre className="border rounded p-2 overflow-auto max-h-48">{JSON.stringify(d.request, null, 2) ?? "null"}</pre>
            </section>
            <section>
              <h3 className="uppercase tracking-wider text-muted-foreground mb-1">Timeline</h3>
              <StudioConsole
                rows={d.timeline
                  .filter((t) => t.at)
                  .map((t) => ({ time: t.at!, message: `${t.label}${t.detail ? ` · ${t.detail}` : ""}`, failed: t.label === "Failed" }))}
              />
            </section>
            <section>
              <h3 className="uppercase tracking-wider text-muted-foreground mb-1">Outputs</h3>
              <StudioOutputs rows={d.outputs.map((o) => ({ id: o.key, status: o.key.split("/").pop() ?? o.key, mode: o.key.split(".").pop()?.toUpperCase() ?? "", url: o.url }))} />
              <ul className="px-3 space-y-1">
                {d.outputs.map((o) => (
                  <li key={o.key} className="flex items-center gap-2">
                    <ProvenanceTag value={o.provenance} /> {o.key.split("/").pop()}
                  </li>
                ))}
              </ul>
              <p className="px-3 mt-2">Triangles · {d.triangles ?? "not yet measured"}</p>
              <p className="px-3">
                Bounding box ·{" "}
                {d.boundingBox ? `${d.boundingBox.width.toFixed(2)} × ${d.boundingBox.depth.toFixed(2)} × ${d.boundingBox.height.toFixed(2)} m` : "not yet measured"}
              </p>
            </section>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

export default function RenderQueue() {
  const search = new URLSearchParams(useSearch());
  const { toast } = useToast();
  const [view, setView] = useState<"tree" | "flat">("tree");
  const [filters, setFilters] = useState({ scene: "", status: search.get("status") ?? "", provider: "", kind: "" });
  const [cursor, setCursor] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const query = new URLSearchParams(Object.entries({ ...filters, ...(cursor ? { cursor } : {}) }).filter(([, v]) => v)).toString();
  const tree = useQuery<JobTree>({
    queryKey: [`/api/jobs/tree${query ? `?${query}` : ""}`],
    staleTime: 0,
    // The default client never refetches; poll only while something is live.
    refetchInterval: (q) => (q.state.data?.active ? 3000 : false),
    enabled: view === "tree",
  });
  const flat = useQuery<FlatRow[]>({ queryKey: ["/api/generate/jobs"], enabled: view === "flat", staleTime: 0 });
  const options = useMemo(() => {
    const jobs = tree.data?.scenes.flatMap((s) => s.jobs) ?? [];
    return {
      scenes: tree.data?.scenes.filter((s) => s.sceneId).map((s) => ({ id: s.sceneId!, title: s.title })) ?? [],
      providers: Array.from(new Set(jobs.map((j) => j.provider).filter((p): p is string => !!p))),
      kinds: Array.from(new Set(jobs.map((j) => j.kind))),
    };
  }, [tree.data]);
  const select = (key: keyof typeof filters, label: string, values: { value: string; label: string }[]) => (
    <select
      aria-label={`Filter by ${label}`}
      className="border bg-background rounded p-2 text-sm"
      value={filters[key]}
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
  return (
    <div className="flex-1 overflow-auto">
      <div className="max-w-6xl mx-auto p-4 md:p-8 space-y-4">
        <header className="flex items-center justify-between">
          <h1 className="font-serif text-3xl">Render queue</h1>
          <div className="flex gap-1" role="group" aria-label="View">
            <Button size="sm" variant={view === "tree" ? "secondary" : "ghost"} onClick={() => setView("tree")}>Tree</Button>
            <Button size="sm" variant={view === "flat" ? "secondary" : "ghost"} onClick={() => setView("flat")}>Flat table</Button>
          </div>
        </header>
        {view === "tree" && (
          <div className="flex flex-wrap gap-2">
            {select("scene", "scene", options.scenes.map((s) => ({ value: s.id, label: s.title })))}
            {select("status", "status", statuses.map((s) => ({ value: s, label: s })))}
            {select("provider", "provider", options.providers.map((p) => ({ value: p, label: p })))}
            {select("kind", "kind", options.kinds.map((k) => ({ value: k, label: k })))}
          </div>
        )}
        {view === "tree" ? (
          tree.isLoading ? (
            <div className="space-y-3" role="status" aria-label="Loading jobs">{[0, 1].map((i) => <Skeleton key={i} className="h-20 w-full" />)}</div>
          ) : tree.error ? (
            <div role="alert" className="border rounded-md p-6 space-y-2">
              <p>The queue could not be loaded: {tree.error.message}</p>
              <Button variant="outline" onClick={() => void tree.refetch()}>Retry</Button>
            </div>
          ) : !tree.data?.available ? (
            <p className="border rounded-md p-6 text-sm text-muted-foreground">Jobs group by scene once per-object generation (Dress mode, #9) is deployed. The flat table lists every job meanwhile.</p>
          ) : tree.data.scenes.length === 0 ? (
            <p className="border rounded-md p-6 text-sm text-muted-foreground">No jobs yet. Dress a blockout in the Studio to queue one job per object.</p>
          ) : (
            <div className="space-y-3">
              {tree.data.scenes.map((g) => <SceneRow key={g.sceneId ?? "none"} group={g} onOpen={setOpen} onConfirm={setConfirm} />)}
              <div className="flex gap-2">
                {cursor && <Button variant="outline" size="sm" onClick={() => setCursor(null)}>First page</Button>}
                {tree.data.nextCursor && <Button variant="outline" size="sm" onClick={() => setCursor(tree.data!.nextCursor)}>More scenes</Button>}
              </div>
            </div>
          )
        ) : flat.isLoading ? (
          <Skeleton className="h-40 w-full" />
        ) : flat.error ? (
          <p role="alert">{flat.error.message}</p>
        ) : !flat.data?.length ? (
          <p className="border rounded-md p-6 text-sm text-muted-foreground">No jobs yet. Dress a blockout in the Studio to queue one job per object.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow><TableHead>ID</TableHead><TableHead>Scene</TableHead><TableHead>Mode</TableHead><TableHead>Status</TableHead><TableHead>Created</TableHead></TableRow>
            </TableHeader>
            <TableBody>
              {(flat.data ?? []).map((r) => (
                <TableRow key={r.id} className="font-mono text-xs cursor-pointer" onClick={() => setOpen(r.id)}>
                  <TableCell>{r.id.slice(0, 8)}</TableCell>
                  <TableCell>{r.sceneId ? <Link href={`/studio/${r.sceneId}`}>{r.sceneTitle ?? r.sceneId.slice(0, 8)}</Link> : "—"}</TableCell>
                  <TableCell>{r.mode ?? "—"}</TableCell>
                  <TableCell>{r.status}</TableCell>
                  <TableCell>{new Date(r.createdAt).toLocaleString()}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
      <JobPanel id={open} onClose={() => setOpen(null)} />
      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.title}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div>
                {confirm?.cost === null || confirm?.cost === undefined ? <CostLine /> : <CostLine state="known" amount={confirm.cost} unit="credits" />}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const c = confirm;
                setConfirm(null);
                c?.run().catch((e) => toast({ title: "Retry refused", description: e instanceof Error ? e.message : String(e), variant: "destructive" }));
              }}
            >
              Retry
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
