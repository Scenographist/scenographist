import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { Scene } from "@shared/scene";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { displayUnitsFor, formatLengthIn, formatVolume } from "@shared/units";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { apiRequest } from "@/lib/queryClient";
import { LiveLinkTab } from "./live-link-tab";
import {
  ENGINES,
  PACKS,
  curlFor,
  formatBytes,
  type PackKind,
  type PackagePlan,
  type PackageStatus,
} from "./types";

const STATUS_STYLE: Record<string, string> = {
  "Built in": "border-emerald-500/40 text-emerald-300",
  "Add-on": "border-sky-500/40 text-sky-300",
  Soon: "border-amber-500/40 text-amber-400",
  "Desktop only": "border-muted-foreground/40 text-muted-foreground",
};

/**
 * Export dialog (#20). Step 1 asks what is being handed off; step 2 shows the
 * exact file tree the server plans, with sizes, an exact / visual only column,
 * inline warnings and every target's badge; step 3 runs the package and lists
 * the files as they are written. No credit cost: exports call no provider.
 */
export function ExportDialog({
  scene,
  open,
  onOpenChange,
}: {
  scene: Scene;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [kind, setKind] = useState<PackKind | null>(null);
  const [target, setTarget] = useState<(typeof ENGINES)[number]["value"]>("godot4");
  const [packageId, setPackageId] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!open) {
      setStep(1);
      setKind(null);
      setPackageId(null);
    }
  }, [open]);
  const body = useMemo(
    () => (kind ? { kind, options: kind === "engine" ? { target } : {} } : null),
    [kind, target],
  );
  const plan = useQuery<PackagePlan>({
    queryKey: ["export-plan", scene.id, scene.revision, body],
    enabled: open && step >= 2 && !!body,
    queryFn: async () =>
      (await apiRequest("POST", `/api/scenes/${scene.id}/exports/plan`, body)).json(),
  });
  const create = useMutation({
    mutationFn: async () =>
      (await apiRequest("POST", `/api/scenes/${scene.id}/exports`, body)).json() as Promise<{ id: string }>,
    onSuccess: (r) => {
      setPackageId(r.id);
      setStep(3);
    },
  });
  const status = useQuery<PackageStatus>({
    queryKey: ["/api/exports", packageId],
    enabled: !!packageId,
    refetchInterval: (q) => {
      const s = q.state.data?.status;
      return s === "succeeded" || s === "failed" ? false : 1500;
    },
  });
  const curl = body ? curlFor(location.origin, scene.id, body) : "";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Export</DialogTitle>
          <DialogDescription>
            {scene.title} · revision {scene.revision} · {formatLengthIn(scene.bounds.width, displayUnitsFor(scene))} × {formatLengthIn(scene.bounds.depth, displayUnitsFor(scene))} × {formatLengthIn(scene.bounds.height, displayUnitsFor(scene))} · box volume {formatVolume(scene.bounds.width * scene.bounds.depth * scene.bounds.height, displayUnitsFor(scene))}
          </DialogDescription>
        </DialogHeader>
        <p className="text-xs text-muted-foreground">Drawing labels follow display units. Exchange geometry keeps its declared units: MVR/STEP mm, USD cm, GLB/IFC/DXF metres; CSV column headers state their units.</p>
        <Tabs defaultValue="packages">
          <TabsList>
            <TabsTrigger value="packages">Packages</TabsTrigger>
            <TabsTrigger value="live">Live link</TabsTrigger>
          </TabsList>
          <TabsContent value="packages" className="space-y-4">
            <ol className="flex gap-4 text-xs text-muted-foreground font-mono">
              {["What are you handing off?", "Files", "Export"].map((label, i) => (
                <li key={label} className={step === i + 1 ? "text-foreground" : ""}>
                  {i + 1}. {label}
                </li>
              ))}
            </ol>

            {step === 1 && (
              <div className="grid grid-cols-2 gap-3" role="radiogroup" aria-label="What are you handing off?">
                {PACKS.map((p) => (
                  <button
                    key={p.kind}
                    type="button"
                    role="radio"
                    aria-checked={kind === p.kind}
                    data-testid={`pack-${p.kind}`}
                    onClick={() => {
                      setKind(p.kind);
                      setStep(2);
                    }}
                    className={`rounded-md border p-3 text-left hover:bg-accent ${kind === p.kind ? "border-primary" : ""}`}
                  >
                    <div className="font-medium">{p.title}</div>
                    <p className="text-xs text-muted-foreground mt-1">{p.description}</p>
                  </button>
                ))}
              </div>
            )}

            {step === 2 && kind && (
              <div className="space-y-3">
                {kind === "engine" && (
                  <label className="flex items-center gap-2 text-sm">
                    Engine
                    <select
                      className="rounded border bg-background px-2 py-1"
                      value={target}
                      onChange={(e) => setTarget(e.target.value as typeof target)}
                    >
                      {ENGINES.map((e) => (
                        <option key={e.value} value={e.value}>
                          {e.label}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {plan.isLoading && <p className="text-sm text-muted-foreground">Planning files…</p>}
                {plan.isError && (
                  <p className="text-sm text-red-400" role="alert">
                    Could not plan this package: {(plan.error as Error).message}
                  </p>
                )}
                {plan.data && (
                  <>
                    {plan.data.warnings.map((w) => (
                      <p key={w} className="text-xs text-amber-400" role="alert">
                        {w}
                      </p>
                    ))}
                    <table className="w-full text-sm" data-testid="export-file-tree">
                      <thead className="text-xs text-muted-foreground">
                        <tr>
                          <th className="text-left font-normal">File</th>
                          <th className="text-right font-normal">Size</th>
                          <th className="text-right font-normal">Geometry</th>
                        </tr>
                      </thead>
                      <tbody className="font-mono text-xs">
                        {plan.data.files.length === 0 && (
                          <tr>
                            <td colSpan={3} className="py-2 text-muted-foreground">
                              Nothing to write for this pack yet.
                            </td>
                          </tr>
                        )}
                        {plan.data.files.map((f) => (
                          <tr key={f.path}>
                            <td className="py-0.5">{f.path}</td>
                            <td className="text-right">{formatBytes(f.estimatedBytes)}</td>
                            <td className={`text-right ${f.fidelity === "exact" ? "" : "text-amber-500"}`}>
                              {f.fidelity === "exact" ? "exact" : "visual only"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p className="text-xs text-muted-foreground">
                      {plan.data.files.length} files · {formatBytes(plan.data.totalBytes)} · no credits are spent
                    </p>
                    <ul className="space-y-1 text-xs" aria-label="Targets">
                      {plan.data.targets.map((t) => (
                        <li key={t.id} className="flex gap-2 items-start">
                          <Badge variant="outline" className={STATUS_STYLE[t.status]}>
                            {t.status}
                          </Badge>
                          <span>
                            {t.label}
                            {t.status !== "Built in" && t.reason && (
                              <span className="text-muted-foreground"> — {t.reason}</span>
                            )}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                <details className="text-xs">
                  <summary className="cursor-pointer text-muted-foreground">Copy as curl</summary>
                  <pre className="mt-2 whitespace-pre-wrap rounded bg-muted p-2 font-mono">{curl}</pre>
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-1"
                    onClick={async () => {
                      await navigator.clipboard.writeText(curl);
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1500);
                    }}
                  >
                    {copied ? "Copied" : "Copy"}
                  </Button>
                </details>
                <div className="flex justify-between">
                  <Button variant="ghost" onClick={() => setStep(1)}>
                    Back
                  </Button>
                  <Button
                    disabled={!plan.data?.files.length || create.isPending}
                    onClick={() => create.mutate()}
                  >
                    {create.isPending ? "Starting…" : "Export"}
                  </Button>
                </div>
                {create.isError && (
                  <p className="text-sm text-red-400" role="alert">
                    {(create.error as Error).message}
                  </p>
                )}
              </div>
            )}

            {step === 3 && (
              <div className="space-y-2" data-testid="export-status">
                <p className="text-sm">
                  Package {packageId}:{" "}
                  <span className="font-mono">{status.data?.status ?? "queued"}</span>
                </p>
                {status.data?.error && (
                  <p className="text-sm text-red-400" role="alert">
                    {status.data.error}
                  </p>
                )}
                <ul className="font-mono text-xs space-y-0.5">
                  {status.data?.files.map((f) => (
                    <li key={f.path} className="flex justify-between gap-2">
                      {f.url ? (
                        <a className="underline" href={f.url}>
                          {f.path}
                        </a>
                      ) : (
                        <span>{f.path}</span>
                      )}
                      <span className={f.status === "failed" ? "text-red-400" : "text-muted-foreground"}>
                        {f.status === "failed" ? f.error : f.status}
                        {f.sizeBytes && f.status === "succeeded" ? ` · ${formatBytes(f.sizeBytes)}` : ""}
                        {` · ${f.fidelity === "exact" ? "exact" : "visual only"}`}
                      </span>
                    </li>
                  ))}
                </ul>
                <Button variant="ghost" onClick={() => setStep(2)}>
                  Back
                </Button>
              </div>
            )}
          </TabsContent>
          <TabsContent value="live">
            <LiveLinkTab sceneId={scene.id} />
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
}
