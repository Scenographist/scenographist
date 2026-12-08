import { useEffect, useMemo, useRef, useState } from "react";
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
import { StatusLabel } from "@/components/ui/status-label";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { apiRequest } from "@/lib/queryClient";
import { registerShortcut } from "@/lib/shortcuts";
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

/** Pack keys carry Shift: plain P/S/E/B are Studio and app keys while the dialog is open. */
const PACK_KEYS: Record<PackKind, string> = { previs: "shift+p", stage: "shift+s", engine: "shift+e", bim: "shift+b" };
const PACK_KEY_HINT: Record<PackKind, string> = { previs: "⇧P", stage: "⇧S", engine: "⇧E", bim: "⇧B" };

/** "Writing N of M files" (N already written) while running; "M of M files written" once done. */
export function progressLine(status: PackageStatus) {
  const total = status.files.length;
  const written = status.files.filter((f) => f.status === "succeeded").length;
  if (status.status === "succeeded") return `${written} of ${total} files written`;
  if (status.status === "failed") return `${written} of ${total} files written · package failed`;
  return `Writing ${written} of ${total} files`;
}

const STATUS_INTENT = { "Built in": "neutral", "Add-on": "neutral", Soon: "warning", "Desktop only": "neutral" } as const;

/**
 * Export dialog (#20). Step 1 asks what is being handed off; step 2 shows the
 * exact file tree the server plans, with sizes, an exact / visual only column,
 * inline warnings and every target's badge; step 3 runs the package and lists
 * the files as they are written. No credit cost: exports call no provider.
 */
interface ExportDialogProps {
  scene: Scene;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ExportDialog(props: ExportDialogProps) {
  // Closing or changing scenes starts a new handoff. Old requests may finish on
  // the server, but their callbacks cannot attach a package to the new dialog.
  return <ExportSession key={JSON.stringify([props.scene.id, props.open])} {...props} />;
}

function ExportSession({ scene, open, onOpenChange }: ExportDialogProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [kind, setKind] = useState<PackKind | null>(null);
  const [target, setTarget] = useState<(typeof ENGINES)[number]["value"]>("godot4");
  const [packageId, setPackageId] = useState<string | null>(null);
  const [copiedCommand, setCopiedCommand] = useState<string | null>(null);
  const [failedCommand, setFailedCommand] = useState<string | null>(null);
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
    enabled: open && !!packageId,
    refetchInterval: (q) => {
      const s = q.state.data?.status;
      return s === "succeeded" || s === "failed" ? false : 1500;
    },
  });
  const curl = body ? curlFor(location.origin, scene.id, body) : "";
  const copied = copiedCommand === curl;
  const copyError = failedCommand === curl;
  const [curlOpen, setCurlOpen] = useState(false);
  const copyCurl = async () => {
    setCopiedCommand(null);
    setFailedCommand(null);
    try {
      if (!navigator.clipboard) throw new Error("Clipboard unavailable");
      await navigator.clipboard.writeText(curl);
      setCopiedCommand(curl);
    } catch {
      setFailedCommand(curl);
    }
  };
  const choosePack = (next: PackKind) => {
    setKind(next);
    setStep(2);
  };
  // Shortcuts read the latest handlers without re-registering on every render.
  const latest = useRef({ choosePack, copyCurl });
  latest.current = { choosePack, copyCurl };
  useEffect(() => {
    if (!open || step !== 1) return;
    const off = PACKS.map((p) =>
      registerShortcut({ id: `export-pack-${p.kind}`, label: `Export: ${p.title}`, key: PACK_KEYS[p.kind], run: () => latest.current.choosePack(p.kind) }),
    );
    return () => off.forEach((fn) => fn());
  }, [open, step]);
  useEffect(() => {
    if (!open || step !== 2 || !curl) return;
    return registerShortcut({
      id: "export-copy-curl",
      label: "Export: copy as curl",
      key: "shift+c",
      run: () => {
        setCurlOpen(true);
        void latest.current.copyCurl();
      },
    });
  }, [open, step, curl]);
  const failed = status.data?.status === "failed";
  const failedFiles = status.data?.files.filter((f) => f.status === "failed") ?? [];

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
                    aria-keyshortcuts={`Shift+${PACK_KEYS[p.kind].slice(-1).toUpperCase()}`}
                    onClick={() => choosePack(p.kind)}
                    className={`rounded-md border p-3 text-left hover:bg-accent ${kind === p.kind ? "border-primary" : ""}`}
                  >
                    <div className="flex justify-between gap-2 font-medium">
                      {p.title}
                      <kbd className="font-mono text-[10px] text-muted-foreground" aria-hidden>{PACK_KEY_HINT[p.kind]}</kbd>
                    </div>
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
                      disabled={create.isPending}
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
                  <p className="text-sm text-destructive" role="alert">
                    Could not plan this package: {(plan.error as Error).message}
                    <Button variant="outline" disabled={plan.isFetching} onClick={() => void plan.refetch()}>Retry planning</Button>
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
                            <td className="text-right">
                              <ProvenanceTag value={f.fidelity === "exact" ? "exact" : "visual only"} />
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
                          <StatusLabel intent={STATUS_INTENT[t.status]}>
                            {t.status}
                          </StatusLabel>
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
                <details className="text-xs" open={curlOpen} onToggle={(e) => setCurlOpen(e.currentTarget.open)}>
                  <summary className="cursor-pointer text-muted-foreground" title="Copy as curl (⇧C)" aria-keyshortcuts="Shift+C">Copy as curl</summary>
                  <textarea aria-label="Export curl command" readOnly value={curl} rows={5} className="mt-2 w-full rounded border bg-muted p-2 font-mono" />
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-1"
                    onClick={() => void copyCurl()}
                  >
                    {copied ? "Copied" : "Copy"}
                  </Button>
                  {copyError && <p role="alert" className="mt-1 text-destructive">Clipboard unavailable. Select and copy the command above.</p>}
                </details>
                <div className="flex justify-between">
                  <Button variant="ghost" disabled={create.isPending} onClick={() => setStep(1)}>
                    Back
                  </Button>
                  <Button
                    disabled={!plan.data?.files.length || plan.isError || create.isPending}
                    onClick={() => create.mutate()}
                  >
                    {create.isPending ? "Starting…" : "Export"}
                  </Button>
                </div>
              </div>
            )}

            {step === 3 && (
              <div className="space-y-2" data-testid="export-status">
                <p className="text-sm">
                  Package {packageId}:{" "}
                  <span className="font-mono">{status.data?.status ?? (status.isError ? "unavailable" : "loading…")}</span>
                </p>
                {status.isError && (
                  <p role="alert" className="text-sm text-destructive">
                    Could not read export progress. {status.data ? "Showing the last known result. " : ""}
                    <Button variant="outline" disabled={status.isFetching} onClick={() => void status.refetch()}>Retry progress</Button>
                  </p>
                )}
                {status.data && status.data.files.length > 0 && (
                  <p role="status" className="font-mono text-xs text-muted-foreground" data-testid="export-progress">
                    {progressLine(status.data)}
                  </p>
                )}
                {(status.data?.error || (failed && failedFiles.length > 0)) && (
                  <div className="text-sm text-destructive" role="alert">
                    {status.data?.error && <p>{status.data.error}</p>}
                    {failed && failedFiles.map((f) => (
                      <p key={f.path}>
                        Failed file: <span className="font-mono">{f.path}</span>
                        {f.error ? ` — ${f.error}` : ""}
                      </p>
                    ))}
                  </div>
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
                      <span className={`inline-flex flex-wrap items-center justify-end gap-1 ${f.status === "failed" ? "text-destructive" : "text-muted-foreground"}`}>
                        {f.status === "failed" ? f.error : f.status}
                        {f.sizeBytes && f.status === "succeeded" ? ` · ${formatBytes(f.sizeBytes)}` : ""}
                        <ProvenanceTag value={f.fidelity === "exact" ? "exact" : "visual only"} />
                      </span>
                    </li>
                  ))}
                </ul>
                <div className="flex gap-2">
                  <Button variant="ghost" disabled={create.isPending} onClick={() => setStep(2)}>Back</Button>
                  {status.data?.status === "failed" && (
                    <Button disabled={create.isPending} onClick={() => create.mutate()}>
                      {create.isPending ? "Starting…" : "Retry export"}
                    </Button>
                  )}
                </div>
              </div>
            )}
            {create.isError && (
              <p className="text-sm text-destructive" role="alert">{(create.error as Error).message}</p>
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
