import { useEffect, useMemo, useRef, useState } from "react";
import { useDialogReturnFocus } from "@/hooks/use-dialog-return-focus";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
import { LiveLinkTab } from "./live-link-tab";
import { PackageReadinessPanel, isReadiness, sourceLabel } from "./package-readiness";
import {
  ENGINES,
  PACKS,
  curlFor,
  formatBytes,
  optionKeysFor,
  optionsFor,
  type PackOptions,
  type PackKind,
  type PackagePlan,
  type PackageReadiness,
  type PackageStatus,
} from "./types";

/** A ZIP that cannot be whole because written files are no longer stored; retrying cannot help. */
class ExpiredFilesError extends Error {}
/** The ZIP's package is no longer the one on screen (Back, a new package, the dialog closed). */
class StaleZipError extends Error {}
/** What the dialog can say about a ZIP once the browser has it: started, never finished. */
type ZipStarted = { packageId: string; source: string };

/** "Writing N of M files" (N already written) while running; "M of M files written" once done. */
export function progressLine(status: PackageStatus) {
  const total = status.files.length;
  const written = status.files.filter((f) => f.status === "succeeded").length;
  if (status.status === "succeeded") return `${written} of ${total} files written`;
  if (status.status === "failed") return `${written} of ${total} files written · package failed`;
  if (status.status === "cancelled") return `${written} of ${total} files written · cancelled`;
  return `Writing ${written} of ${total} files`;
}

/** The server's `{ error }` message, else the response text. */
async function errorText(res: Response) {
  const text = await res.text().catch(() => "");
  try {
    const body = JSON.parse(text) as { error?: string };
    if (body.error) return body.error;
  } catch {
    /* not JSON */
  }
  return text.trim() || `HTTP ${res.status}`;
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
  const returnFocus = useDialogReturnFocus();
  // Closing or changing scenes starts a new handoff. Old requests may finish on
  // the server, but their callbacks cannot attach a package to the new dialog.
  return <ExportSession key={JSON.stringify([props.scene.id, props.open])} {...props} returnFocus={returnFocus} />;
}

function ExportSession({ scene, open, onOpenChange, returnFocus }: ExportDialogProps & { returnFocus: ReturnType<typeof useDialogReturnFocus> }) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [kind, setKind] = useState<PackKind | null>(null);
  const [target, setTarget] = useState<(typeof ENGINES)[number]["value"]>("godot4");
  const [packOptions, setPackOptions] = useState<PackOptions>({});
  const [packageId, setPackageId] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const [copiedCommand, setCopiedCommand] = useState<string | null>(null);
  const [failedCommand, setFailedCommand] = useState<string | null>(null);
  const body = useMemo(
    // Options join the plan's query key, so changing one re-plans (#160).
    () => (kind ? { kind, options: { ...(kind === "engine" ? { target } : {}), ...optionsFor(kind, packOptions) } } : null),
    [kind, target, packOptions],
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
      return s === "succeeded" || s === "failed" || s === "cancelled" ? false : 1500;
    },
  });
  // The readiness panel fetches this report; the file list only reads it, so a
  // file the report found expired stops being a link to a bare 404 (#140).
  const readiness = useQuery<PackageReadiness>({
    queryKey: ["/api/exports", packageId, "readiness"],
    enabled: false,
  });
  const expiredPaths = new Set(
    isReadiness(readiness.data) ? readiness.data.files.filter((f) => f.state === "expired").map((f) => f.path) : [],
  );
  const cancel = useMutation({
    mutationFn: async () => (await apiRequest("POST", `/api/exports/${packageId}/cancel`, {})).json(),
    onSettled: () => queryClient.invalidateQueries({ queryKey: ["/api/exports", packageId] }),
  });
  const running = !!packageId && (!status.data || status.data.status === "queued" || status.data.status === "running");
  const setOption = <K extends keyof PackOptions>(key: K, value: PackOptions[K] | undefined) =>
    setPackOptions((o) => {
      const next = { ...o };
      if (value === undefined) delete next[key];
      else next[key] = value;
      return next;
    });
  const curl = body ? curlFor(location.origin, scene.id, body) : "";
  const copied = copiedCommand === curl;
  const copyError = failedCommand === curl;
  const failed = status.data?.status === "failed";
  const cancelled = status.data?.status === "cancelled";
  const failedFiles = status.data?.files.filter((f) => f.status === "failed") ?? [];
  // A cancelled package carries a stored error too; the cancel note below says it, not an alert.
  const packageError = cancelled ? null : status.data?.error;
  // The only package whose ZIP may start: the one shown at step 3 of an open
  // dialog. Back, a new package or closing clears it, and a check still in
  // flight for the old package then starts nothing and reports nothing.
  const zipTarget = useRef<string | null>(null);
  // One activation, one check: set before the button can re-render as disabled.
  const zipBusy = useRef<string | null>(null);
  const zip = useMutation({
    // Check owner/status/manifest limits without starting a discarded download.
    // The native download streams and validates R2 files on its single GET;
    // later storage or connection failures belong to the browser download.
    // Once metadata is accepted, the browser streams the
    // download itself rather than holding a package of up to 4 GiB in memory.
    mutationFn: async (id: string): Promise<ZipStarted> => {
      const live = () => {
        if (zipTarget.current !== id) throw new StaleZipError();
      };
      const url = `/api/exports/${id}/archive`;
      const res = await fetch(url, { method: "HEAD", credentials: "include" });
      live();
      if (!res.ok) throw new Error(await errorText(res));
      // HEAD checks metadata only. Readiness checks that every written file is
      // still stored, so an expired file is named here instead of surfacing as
      // a truncated browser download. Without that check nothing starts.
      let readiness: unknown;
      try {
        readiness = await queryClient.fetchQuery({ queryKey: ["/api/exports", id, "readiness"], staleTime: 0 });
      } catch (error) {
        live();
        throw new Error(`Could not confirm that every file of package ${id} is still stored (${(error as Error).message}). Nothing was downloaded; Retry ZIP checks again.`);
      }
      live();
      if (!isReadiness(readiness))
        throw new Error(`Could not confirm that every file of package ${id} is still stored (the server did not return a readiness report). Nothing was downloaded; Retry ZIP checks again.`);
      const expired = readiness.files.filter((f) => f.state === "expired").map((f) => f.path);
      if (expired.length)
        throw new ExpiredFilesError(
          `${expired.length === 1 ? "1 written file is" : `${expired.length} written files are`} no longer stored (link expired) in package ${id}: ${expired.join(", ")}. This package cannot be downloaded whole; use Back, then Export, to write a new package from the current scene.`,
        );
      const a = document.createElement("a");
      a.href = url;
      a.download = "";
      document.body.appendChild(a);
      a.click();
      a.remove();
      return { packageId: id, source: sourceLabel(readiness) };
    },
    onSettled: (_data, _error, id) => {
      if (zipBusy.current === id) zipBusy.current = null;
    },
  });
  const { reset: resetZip } = zip;
  useEffect(() => {
    zipTarget.current = open && step === 3 ? packageId : null;
    zipBusy.current = null;
    resetZip();
    return () => {
      zipTarget.current = null;
    };
  }, [open, step, packageId, resetZip]);
  const startZip = () => {
    if (!packageId || zipBusy.current === packageId) return;
    zipBusy.current = packageId;
    zip.mutate(packageId);
  };
  const zipError = zip.error instanceof StaleZipError ? null : zip.error;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent {...returnFocus} className="max-w-3xl max-h-[85vh] overflow-y-auto">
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
                <PackOptionsFields
                  keys={optionKeysFor(kind)}
                  kind={kind}
                  value={packOptions}
                  disabled={create.isPending}
                  onChange={setOption}
                />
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
                <details className="text-xs">
                  <summary className="cursor-pointer text-muted-foreground">Copy as curl</summary>
                  <textarea aria-label="Export curl command" readOnly value={curl} rows={5} className="mt-2 w-full rounded border bg-muted p-2 font-mono" />
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-1"
                    onClick={async () => {
                      setCopiedCommand(null);
                      setFailedCommand(null);
                      try {
                        if (!navigator.clipboard) throw new Error("Clipboard unavailable");
                        await navigator.clipboard.writeText(curl);
                        setCopiedCommand(curl);
                      } catch {
                        setFailedCommand(curl);
                      }
                    }}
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
                {(packageError || (failed && failedFiles.length > 0)) && (
                  <div className="text-sm text-destructive" role="alert">
                    {packageError && <p>{packageError}</p>}
                    {failed && failedFiles.map((f) => (
                      <p key={f.path}>
                        Failed file: <span className="font-mono">{f.path}</span>
                        {f.error ? ` — ${f.error}` : ""}
                      </p>
                    ))}
                  </div>
                )}
                <ul className="font-mono text-xs space-y-0.5">
                  {status.data?.files.map((f) => {
                    const expired = expiredPaths.has(f.path);
                    return (
                    <li key={f.path} className="flex justify-between gap-2" data-state={expired ? "expired" : f.status}>
                      {f.url && !expired ? (
                        <a className="underline" href={f.url}>
                          {f.path}
                        </a>
                      ) : (
                        <span>{f.path}</span>
                      )}
                      <span className={`inline-flex flex-wrap items-center justify-end gap-1 ${f.status === "failed" || expired ? "text-destructive" : "text-muted-foreground"}`}>
                        {f.status === "failed" ? f.error : expired ? "link expired" : f.status}
                        {f.sizeBytes && f.status === "succeeded" && !expired ? ` · ${formatBytes(f.sizeBytes)}` : ""}
                        <ProvenanceTag value={f.fidelity === "exact" ? "exact" : "visual only"} />
                      </span>
                    </li>
                    );
                  })}
                </ul>
                {packageId && status.data && !running && <PackageReadinessPanel packageId={packageId} />}
                {cancelled && (
                  <p role="status" className="text-sm text-muted-foreground" data-testid="export-cancelled">
                    Cancelled. No further files are written; files written before cancelling stay available. Back keeps
                    this pack and its options.
                  </p>
                )}
                {zip.isSuccess && (
                  <p role="status" className="text-sm" data-testid="export-zip-started">
                    Started the ZIP download of package {zip.data.packageId} ({zip.data.source}). Your browser shows
                    whether it finishes; if it stops early, use Download ZIP again.
                  </p>
                )}
                {zipError && (
                  <p role="alert" className="text-sm text-destructive" data-testid="export-zip-error">
                    Could not download the ZIP: {zipError.message}
                  </p>
                )}
                {cancel.isError && (
                  <p role="alert" className="text-sm text-destructive">Could not cancel: {(cancel.error as Error).message}</p>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button variant="ghost" disabled={create.isPending} onClick={() => setStep(2)}>Back</Button>
                  {running && (
                    <Button variant="outline" disabled={cancel.isPending || !packageId} onClick={() => cancel.mutate()}>
                      {cancel.isPending ? "Cancelling…" : "Cancel export"}
                    </Button>
                  )}
                  {status.data?.status === "succeeded" && status.data.files.length > 0 && (
                    <Button disabled={zip.isPending || zipError instanceof ExpiredFilesError} onClick={startZip} data-testid="export-zip">
                      {zip.isPending ? "Preparing ZIP…" : zipError && !(zipError instanceof ExpiredFilesError) ? "Retry ZIP" : "Download ZIP"}
                    </Button>
                  )}
                  {cancelled && (
                    <Button disabled={create.isPending} onClick={() => create.mutate()}>
                      {create.isPending ? "Starting…" : "Export again"}
                    </Button>
                  )}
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

const OPTION_LABELS = {
  blockout: { label: "Blockout objects", choices: [["", "Grey boxes"], ["omit", "Leave out"]] },
  visualOnly: { label: "Visual-only objects", choices: [["", "Measured proxies"], ["omit", "Leave out"]] },
  textureSize: { label: "Texture limit", choices: [["", "Source size"], ["512", "512 px"], ["1024", "1024 px"], ["2048", "2048 px"], ["4096", "4096 px"]] },
  lods: { label: "LODs", choices: [["", "Every saved LOD"], ["lod0", "LOD0 only"], ["lod0-2", "LOD0 to LOD2"]] },
  planScale: { label: "Plan scale", choices: [["", "Pack default"], ["20", "1:20"], ["25", "1:25"], ["50", "1:50"], ["100", "1:100"], ["200", "1:200"]] },
  paper: { label: "Paper", choices: [["", "Smallest that fits"], ["A4", "A4"], ["A3", "A3"], ["A2", "A2"], ["A1", "A1"], ["A0", "A0"]] },
  mvrHierarchy: { label: "Rig MVR", choices: [["", "Nested groups"], ["flat", "Flat (for BlenderDMX)"]] },
} as const;
const NUMERIC = new Set(["textureSize", "planScale"]);

/** Per-pack options (#160). Every default is the package as it was before. */
function PackOptionsFields({
  keys,
  kind,
  value,
  disabled,
  onChange,
}: {
  keys: (keyof PackOptions)[];
  kind: PackKind;
  value: PackOptions;
  disabled: boolean;
  onChange: <K extends keyof PackOptions>(key: K, value: PackOptions[K] | undefined) => void;
}) {
  return (
    <fieldset className="flex flex-wrap gap-x-4 gap-y-2 text-sm" aria-label="Package options" data-testid="export-options">
      {keys.map((key) =>
        key === "collision" ? (
          <label key={key} className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={value.collision !== false}
              disabled={disabled}
              onChange={(e) => onChange("collision", e.target.checked ? undefined : false)}
            />
            Collision meshes
          </label>
        ) : (
          <label key={key} className="flex items-center gap-2">
            {OPTION_LABELS[key].label}
            <select
              className="rounded border bg-background px-2 py-1"
              value={value[key] === undefined ? "" : String(value[key])}
              disabled={disabled}
              onChange={(e) => {
                const v = e.target.value;
                onChange(key, (v === "" ? undefined : NUMERIC.has(key) ? Number(v) : v) as never);
              }}
            >
              {OPTION_LABELS[key].choices.map(([v, label]) => (
                <option key={v} value={v}>
                  {key === "planScale" && v === "" ? `Pack default (${kind === "previs" ? "1:100" : "1:50"})` : label}
                </option>
              ))}
            </select>
          </label>
        ),
      )}
    </fieldset>
  );
}
