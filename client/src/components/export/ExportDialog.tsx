import { useLive } from "@/hooks/use-live-feed";
import { pollEvery } from "@/lib/live-feed";
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { Scene } from "@shared/scene";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { AfterClose } from "@/components/ui/after-close";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { displayUnitsFor, formatLengthIn, formatVolume } from "@shared/units";
import { Button } from "@/components/ui/button";
import { StatusLabel } from "@/components/ui/status-label";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { fileUnits } from "@shared/export/file-units";
import { omittedObjects } from "@shared/export/omitted";
import { SupportSummary } from "@/components/support-summary";
import { TakeMaybeSavedError, saveWorkingTake, useWorkingTake } from "@/components/takes/working-take";
import { ApiResponseError, apiRequest } from "@/lib/queryClient";
import { serverReason } from "@/lib/request-reason";
import { LiveLinkTab } from "./live-link-tab";
import { SourcePicker, TakeSourceRows, frozenLabel, useExportSource } from "./export-source";
import { EarlierPackageNote, ExportHistoryList, alreadyExported, historyKey, useExportHistory, type PastPackage } from "./export-history";
import { keepSettings, keptSettings } from "./kept-settings";
import { ReceivingFiles } from "./receiving-files";
import { PackageReceipts } from "./package-receipts";
import { recordedStates, usePackageReceipts, type ReceiptsRead } from "./receipt-data";
import { PackageLinks } from "./package-links";
import { PackageValidation, validatedState } from "./package-validation";
import { DeletePackage, expiryText } from "./package-lifetime";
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
const ENGINE_COLLISION_PATH = "engine/collision.glb";
const NO_ENGINE_COLLISION = "No collision meshes. Add level colliders in the receiver before testing walking, ramps or walls.";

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

const IN_PACKAGE = {
  included: { label: "Included", intent: "working" },
  omitted: { label: "Omitted", intent: "warning" },
  optional: { label: "Not needed", intent: "neutral" },
  unavailable: { label: "Unavailable", intent: "neutral" },
} as const;

/** Says "complete" only when nothing in the scene that the pack can carry is left out (#842). */
export function contentsLine(title: string, plan: Pick<PackagePlan, "targets" | "complete">): string {
  if (plan.complete) return `Complete ${title}: everything in this scene that it can carry is included`;
  const short = plan.targets.filter((t) => t.inPackage?.state === "omitted" || (t.inPackage?.state === "included" && t.inPackage.reason));
  if (!short.length) return `Not a complete ${title}: some objects are left out by the package options`;
  return `Not a complete ${title}: ${short.map((t) => `${t.label} ${t.inPackage!.state === "omitted" ? "omitted" : "partly included"}`).join("; ")}. Reasons are under Check files`;
}

/** The plan's own line on objects without a finished model (blockoutWarning in worker/services/export/manifest.ts). */
const unfinishedLine = (warnings: string[]) => warnings.find((w) => w.includes("still blockout"))?.replace(/\.?$/, ".");

/** What no package says about itself. Stage and BIM files go to people who build. */
const notChecked = (kind: PackKind) =>
  `Whether the receiver’s program opens it${kind === "stage" || kind === "bim" ? ". Also loads, fixings, exits and local rules" : ""}`;

/** Destination order in the sheet; ← → moves through it. */
const DESTINATIONS: PackKind[] = ["stage", "engine", "previs", "bim"];

/** The destination the scene's discipline points to (#140): recommended, never forced. */
export function recommendedPack(discipline: Scene["discipline"] | undefined): PackKind {
  if (discipline === "film") return "previs";
  if (discipline === "game") return "engine";
  if (discipline === "architecture" || discipline === "interior") return "bim";
  return "stage";
}

const DISCIPLINE_LABEL: Record<Scene["discipline"], string> = {
  stage: "stage",
  film: "film",
  game: "game",
  architecture: "architecture",
  interior: "interior",
};

/**
 * The one reason Export is held, or null (#140). The sheet shows only this
 * reason by default; notes and per-file detail wait under Check files.
 */
export function blockingReason(input: {
  planError: string | null;
  files: number | null;
  excluded: number;
  exclusionConfirmed: boolean;
}): string | null {
  if (input.planError) return `Could not plan this package: ${input.planError}`;
  if (input.files === 0) return "Nothing to write for this pack yet";
  if (input.excluded > 0 && !input.exclusionConfirmed)
    return `${input.excluded} excluded ${input.excluded === 1 ? "object needs" : "objects need"} confirming: include ${input.excluded === 1 ? "it" : "them"} or keep ${input.excluded === 1 ? "it" : "them"} excluded`;
  return null;
}

/** Names for an exclusion notice: the first few, then how many more. */
export function namedList(names: string[], max = 6) {
  if (names.length <= max) return names.join(", ");
  return `${names.slice(0, max).join(", ")} and ${names.length - max} more`;
}

/**
 * Export sheet (#20, #140). Destination first: Stage, Engine, Previs or BIM,
 * with the one the scene's discipline points to recommended. The default view
 * shows the recipient, source, counts and one blocking reason; units, per-file
 * readiness, visual-only substitutions and notes wait under Check files, and
 * every secondary control under Options. An exclusion names its objects and
 * consequence before Export can run. After Export the package reports
 * produced, independently validated and opened in a named receiver as three
 * separate states. No credit cost: exports call no provider.
 */
interface ExportDialogProps {
  scene: Scene;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Opens the Share sheet on the chosen take, or the live scene (null), once this one has closed and returned focus. */
  onShare?: (takeId: string | null) => void;
}

export function ExportDialog(props: ExportDialogProps) {
  // Closing or changing scenes starts a new handoff. Old requests may finish on
  // the server, but their callbacks cannot attach a package to the new dialog.
  return <ExportSession key={JSON.stringify([props.scene.id, props.open])} {...props} />;
}

const postExport = async (sceneId: string, request: unknown) =>
  (await apiRequest("POST", `/api/scenes/${sceneId}/exports`, request)).json() as Promise<{ id: string }>;

/** Exports of a just-saved take in flight. A take never changes, so the same request is the same package. */
const exporting = new Map<string, Promise<{ id: string }>>();

/** Closing and reopening the sheet starts a new session; pressing again there joins the first request. */
function exportOnce(sceneId: string, request: unknown) {
  const key = JSON.stringify([sceneId, request]);
  const running = exporting.get(key) ?? postExport(sceneId, request).finally(() => exporting.delete(key));
  exporting.set(key, running);
  return running;
}

type LastValid = { id: string; kind: PackKind };

function ExportSession({ scene, open, onOpenChange, onShare }: ExportDialogProps) {
  const sharing = useRef<{ takeId: string | null } | null>(null);
  const recommended = recommendedPack(scene.discipline);
  const queryClient = useQueryClient();
  const [view, setView] = useState<"setup" | "package">("setup");
  // Settings outlive the sheet; its packages and its source do not (#140).
  const [{ settings: kept, nextTake }] = useState(() => ({ ...keptSettings(queryClient, scene.id) }));
  const [kind, setKind] = useState<PackKind>(kept?.kind ?? recommended);
  const [target, setTarget] = useState<(typeof ENGINES)[number]["value"]>(kept?.target ?? "godot4");
  const [packOptions, setPackOptions] = useState<PackOptions>(kept?.packOptions ?? {});
  const [takeId, setTakeId] = useState<string | null>(open ? nextTake : null);
  const source = useExportSource(scene, takeId, open);
  const working = useWorkingTake(scene, source.takes, open);
  const history = useExportHistory(scene.id, open);
  // The package on screen when it was opened from the scene's history.
  const [past, setPast] = useState<PastPackage | null>(null);
  const [packageId, setPackageId] = useState<string | null>(null);
  const [packageKind, setPackageKind] = useState<PackKind>(recommended);
  // The last package of this sheet that was written whole. A later failed,
  // cancelled or interrupted package never replaces it (#140).
  const [lastValid, setLastValid] = useState<LastValid | null>(null);
  const [confirmedExclusion, setConfirmedExclusion] = useState<string | null>(kept?.confirmedExclusion ?? null);
  useEffect(() => {
    if (open) keepSettings(queryClient, scene.id, { kind, target, packOptions, confirmedExclusion });
  }, [open, queryClient, scene.id, kind, target, packOptions, confirmedExclusion]);
  const [copiedCommand, setCopiedCommand] = useState<string | null>(null);
  const [failedCommand, setFailedCommand] = useState<string | null>(null);
  const destinationRefs = useRef<Partial<Record<PackKind, HTMLButtonElement | null>>>({});
  const retryRef = useRef<HTMLButtonElement>(null);
  const units = displayUnitsFor(source.scene ?? scene);
  const body = useMemo(
    // Options join the plan's query key, so changing one re-plans (#160).
    () => ({ kind, options: { ...(kind === "engine" ? { target } : {}), ...optionsFor(kind, packOptions), ...(takeId ? { takeId } : {}) } }),
    [kind, target, packOptions, takeId],
  );
  // Worked out from the objects of the scene that is exported: a take's own, not the live ones.
  const omitted = useMemo(
    () => (source.scene ? omittedObjects(source.scene, optionsFor(kind, packOptions)) : []),
    [source.scene, kind, packOptions],
  );
  // A confirmation covers exactly these objects of this source; a different set or source asks again.
  const exclusionKeyFor = (from: string | null) => (omitted.length ? [from ?? "live", ...omitted.map((o) => o.id)].join("\n") : null);
  const exclusionKey = exclusionKeyFor(takeId);
  const exclusionConfirmed = !!exclusionKey && confirmedExclusion === exclusionKey;
  const plan = useQuery<PackagePlan>({
    queryKey: ["export-plan", scene.id, takeId ? "frozen take" : scene.revision, body],
    enabled: open,
    queryFn: async () =>
      (await apiRequest("POST", `/api/scenes/${scene.id}/exports/plan`, body)).json(),
  });
  const create = useMutation({
    // "as a take" saves the open scene first and exports that take, so the package can have a receipt.
    mutationFn: async (from: "as a take" | void) => {
      if (from) {
        const take = await saveWorkingTake(queryClient, scene).catch((failure: Error) => {
          const unknown = failure instanceof TakeMaybeSavedError;
          const error = unknown ? failure.cause : failure;
          const reason = `Nothing was exported. ${serverReason(error.message)}${unknown ? " If the take was saved, trying again exports that one." : ""}`;
          throw error instanceof ApiResponseError ? new ApiResponseError(reason, error.status, error.correlationId) : new Error(reason);
        });
        const request = { ...body, options: { ...body.options, takeId: take.id } };
        // From here the sheet is on that take: if the export fails, trying again exports it, not a new one.
        setTakeId(take.id);
        // The same objects, so an exclusion already confirmed still covers them.
        if (exclusionConfirmed) setConfirmedExclusion(exclusionKeyFor(take.id));
        return exportOnce(scene.id, request);
      }
      return postExport(scene.id, body);
    },
    onSuccess: (r) => {
      setPackageId(r.id);
      setPackageKind(body.kind);
      setPast(null);
      setView("package");
    },
  });
  useLive();
  const status = useQuery<PackageStatus>({
    queryKey: ["/api/exports", packageId],
    enabled: open && !!packageId,
    refetchInterval: (q) => {
      const s = q.state.data?.status;
      return s === "succeeded" || s === "failed" || s === "cancelled" ? false : pollEvery(1500);
    },
  });
  // Receipts exist only for whole packages of a saved take, so nothing else asks for them.
  const receipts = usePackageReceipts(packageId, open && status.data?.status === "succeeded" && !!status.data.source?.take);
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
  const curl = curlFor(location.origin, scene.id, body);
  const copied = copiedCommand === curl;
  const copyError = failedCommand === curl;
  const failed = status.data?.status === "failed";
  // Read the list again unless it already shows how this package ended.
  const listed = past && past.status !== "queued" && past.status !== "running";
  const settled = status.data && !running && !listed ? packageId : null;
  useEffect(() => {
    if (settled) void queryClient.invalidateQueries({ queryKey: historyKey(scene.id) });
  }, [settled, queryClient, scene.id]);
  const cancelled = status.data?.status === "cancelled";
  const failedFiles = status.data?.files.filter((f) => f.status === "failed") ?? [];
  // A cancelled package carries a stored error too; the cancel note below says it, not an alert.
  const packageError = cancelled ? null : status.data?.error;
  useEffect(() => {
    // Opening an older package does not make it the last one.
    if (packageId && !past && status.data?.status === "succeeded" && status.data.files.length > 0)
      setLastValid((v) => (v?.id === packageId ? v : { id: packageId, kind: packageKind }));
  }, [packageId, packageKind, past, status.data]);
  // After an interruption, focus lands on Retry export; settings are kept.
  useEffect(() => {
    if (failed) retryRef.current?.focus({ preventScroll: true });
  }, [failed]);
  // The only package whose ZIP may start: the one shown in the package view of
  // an open dialog. Back, a new package or closing clears it, and a check still
  // in flight for the old package then starts nothing and reports nothing.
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
          `${expired.length === 1 ? "1 written file is" : `${expired.length} written files are`} no longer stored (link expired) in package ${id}: ${expired.join(", ")}. This package cannot be downloaded whole; use ${past ? "Export again with these settings" : "Back"}, then Export, to write a new package.`,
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
    zipTarget.current = open && view === "package" ? packageId : null;
    zipBusy.current = null;
    resetZip();
    return () => {
      zipTarget.current = null;
    };
  }, [open, view, packageId, resetZip]);
  const startZip = () => {
    if (!packageId || zipBusy.current === packageId) return;
    zipBusy.current = packageId;
    zip.mutate(packageId);
  };
  const zipError = zip.error instanceof StaleZipError ? null : zip.error;

  const pack = PACKS.find((p) => p.kind === kind)!;
  // A take's plan counts only once its own objects are read, so an exclusion is never missed.
  const planFiles = source.scene ? (plan.data?.files ?? null) : null;
  const planFailure = plan.isError ? (plan.error as Error).message : source.error;
  const collisionPlanned = planFiles?.some((file) => file.path === ENGINE_COLLISION_PATH);
  const engineName = ENGINES.find((engine) => engine.value === target)!.label;
  const blocking = blockingReason({
    planError: planFailure,
    files: planFailure ? null : planFiles ? planFiles.length : null,
    excluded: omitted.length,
    exclusionConfirmed,
  });
  const held = !planFiles?.length || !!planFailure || create.isPending || !!blocking;
  const exactFiles = planFiles?.filter((f) => f.fidelity === "exact").length ?? 0;
  const objectCount = (source.scene ?? scene).objects.length - omitted.length;
  const showLastValid = (v: LastValid) => {
    setPackageId(v.id);
    setPackageKind(v.kind);
    setPast(null);
    setView("package");
  };
  const openPast = (p: PastPackage) => {
    showLastValid(p);
    setPast(p);
  };
  // An earlier package is exported again through the same checks as a new one.
  const reuse = ({ kind: k, options, source: from }: PastPackage) => {
    const { target: engine, takeId: _take, ...rest } = options;
    setKind(k);
    // The writer's own default when the package names no engine.
    if (k === "engine") setTarget((engine as typeof target | undefined) ?? "godot4");
    setPackOptions(rest as PackOptions);
    setConfirmedExclusion(null);
    setTakeId(from.take?.id ?? null);
    setView("setup");
  };
  const exported = alreadyExported(history.packages, { takeId, revision: scene.revision });
  const moveDestination = (event: KeyboardEvent, from: PackKind) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    const index = DESTINATIONS.indexOf(from);
    const nextIndex =
      event.key === "Home" ? 0 : event.key === "End" ? DESTINATIONS.length - 1 : step === undefined ? null : (index + step + DESTINATIONS.length) % DESTINATIONS.length;
    if (nextIndex === null) return;
    event.preventDefault();
    const next = DESTINATIONS[nextIndex];
    setKind(next);
    destinationRefs.current[next]?.focus();
  };
  const lastValidPack = lastValid ? PACKS.find((p) => p.kind === lastValid.kind)!.title : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl max-h-[85vh] overflow-y-auto large-text:[&>*]:min-w-0">
        <AfterClose run={() => sharing.current && onShare?.(sharing.current.takeId)} />
        <DialogHeader>
          <DialogTitle>Export</DialogTitle>
          <DialogDescription>
            {scene.title} · {view === "setup" ? source.label : status.data?.source ? frozenLabel(status.data.source) : `package ${packageId}`}
          </DialogDescription>
        </DialogHeader>
        <Tabs defaultValue="packages">
          <TabsList className="h-auto sm:h-10 large-text:h-auto large-text:max-w-full large-text:flex-wrap">
            <TabsTrigger value="packages" className="min-h-11 sm:min-h-0">Packages</TabsTrigger>
            <TabsTrigger value="live" className="min-h-11 sm:min-h-0">Live link</TabsTrigger>
          </TabsList>
          <TabsContent value="packages" className="space-y-4">
            {view === "setup" && (
              <div className="space-y-3" data-testid="export-setup">
                <fieldset className="space-y-1.5">
                  <legend className="text-xs text-muted-foreground">Destination</legend>
                  <div className="grid grid-cols-2 gap-2 large-text:max-sm:grid-cols-1 sm:grid-cols-4" role="radiogroup" aria-label="Destination">
                    {DESTINATIONS.map((k) => {
                      const p = PACKS.find((x) => x.kind === k)!;
                      const selected = kind === k;
                      return (
                        <button
                          key={k}
                          ref={(el) => {
                            destinationRefs.current[k] = el;
                          }}
                          type="button"
                          role="radio"
                          aria-checked={selected}
                          aria-label={k === recommended ? `${p.short}, recommended` : p.short}
                          tabIndex={selected ? 0 : -1}
                          disabled={create.isPending}
                          data-testid={`pack-${k}`}
                          onClick={() => setKind(k)}
                          onKeyDown={(e) => moveDestination(e, k)}
                          className={`flex min-h-11 items-center justify-between gap-2 rounded-sm border px-3 text-left font-mono text-xs sm:min-h-9 large-text:flex-wrap ${
                            selected ? "border-primary bg-primary/10 text-primary" : "hover:bg-accent"
                          }`}
                        >
                          <span>{p.short}</span>
                          {k === recommended && (
                            <span className="text-[10px] uppercase tracking-wider text-muted-foreground">Recommended</span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-xs text-muted-foreground" data-testid="export-context">
                    From context: {DISCIPLINE_LABEL[scene.discipline] ?? scene.discipline} scene
                    {kind !== recommended ? ` · ${PACKS.find((p) => p.kind === recommended)!.short} is recommended` : ""}
                  </p>
                </fieldset>

                <SourcePicker source={source} live={scene} value={takeId} disabled={create.isPending} onChange={setTakeId} />
                {exported.length > 0 && (
                  <p className="text-xs text-muted-foreground" data-testid="export-already">
                    <span aria-hidden>✓ </span>Already exported from this {takeId ? "take" : "revision"}: {exported.join(", ")} · options may differ
                  </p>
                )}

                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs" data-testid="export-summary">
                  <dt className="text-muted-foreground">Recipient</dt>
                  <dd data-testid="export-recipient">Not named · the package downloads to you; nothing is sent</dd>
                  {takeId ? <TakeSourceRows source={source} /> : <>
                  <dt className="text-muted-foreground">Take</dt>
                  <dd data-testid="export-take">Live scene · revision {scene.revision} · frozen when you export</dd>
                  <dt className="text-muted-foreground">{scene.discipline === "stage" ? "Playing area" : "Box"}</dt>
                  <dd data-testid="export-box">
                    {formatLengthIn(scene.bounds.width, units)} × {formatLengthIn(scene.bounds.depth, units)} × {formatLengthIn(scene.bounds.height, units)} · box volume {formatVolume(scene.bounds.width * scene.bounds.depth * scene.bounds.height, units)} · exchange files keep their declared units
                  </dd>
                  </>}
                  <dt className="text-muted-foreground">Count</dt>
                  <dd data-testid="export-count">
                    {planFiles
                      ? `${planFiles.length} ${planFiles.length === 1 ? "file" : "files"} · ${exactFiles} exact · ${planFiles.length - exactFiles} visual only · ${objectCount} ${objectCount === 1 ? "object" : "objects"}`
                      : planFailure
                        ? "Not counted"
                        : "Counting files…"}
                    {omitted.length > 0 ? ` · ${omitted.length} excluded` : ""}
                  </dd>
                  {plan.data?.complete !== undefined && planFiles && (
                    <>
                      <dt className="text-muted-foreground">Contents</dt>
                      <dd data-testid="export-contents">{contentsLine(pack.title, plan.data)}</dd>
                    </>
                  )}
                  {planFiles && unfinishedLine(plan.data!.warnings) && (
                    <>
                      <dt className="text-muted-foreground">Blockout</dt>
                      <dd data-testid="export-blockout">{unfinishedLine(plan.data!.warnings)}</dd>
                    </>
                  )}
                  <dt className="text-muted-foreground">Not checked</dt>
                  <dd data-testid="export-not-checked">{notChecked(kind)}</dd>
                  <dt className="text-muted-foreground">Blocking</dt>
                  <dd data-testid="export-blocking" className={blocking ? "text-destructive" : ""}>
                    {blocking ? (
                      <>
                        <span aria-hidden>! </span>1 · {blocking}
                        {planFailure && (
                          <div className="mt-2 space-y-2">
                            <Button variant="outline" size="sm" className="min-h-11 sm:min-h-8" disabled={plan.isFetching || source.busy}
                              onClick={() => { if (source.error) source.retry(); if (plan.isError) void plan.refetch(); }}>
                              Retry planning
                            </Button>
                            {plan.isError && <SupportSummary step="export-plan" error={plan.error} />}
                          </div>
                        )}
                      </>
                    ) : planFiles ? (
                      <>
                        <span aria-hidden>✓ </span>None
                        {plan.data!.warnings.length > 0 && (
                          <span className="text-muted-foreground">
                            {" "}· {plan.data!.warnings.length} {plan.data!.warnings.length === 1 ? "note" : "notes"} under Check files
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="text-muted-foreground">Checking files…</span>
                    )}
                  </dd>
                </dl>

                {kind === "engine" && (
                  <section aria-label="Engine collision" className="space-y-1 rounded-sm border px-3 py-2 text-xs">
                    <p className="font-medium">{engineName} · Collision</p>
                    <p role="status" data-testid="export-collision-plan">
                      {packOptions.collision === false || collisionPlanned === false
                        ? NO_ENGINE_COLLISION
                        : collisionPlanned
                          ? "Collision meshes planned. After import, check spawn, ramp travel and wall blocking."
                          : plan.isError ? "Collision plan unavailable." : "Checking whether the package includes collision meshes…"}
                    </p>
                  </section>
                )}

                <details className="group rounded-sm border text-xs" data-testid="export-check-files">
                  <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 px-3 font-mono sm:min-h-9">
                    <span>Check files</span>
                    <span className="text-muted-foreground">
                      {planFiles ? `${planFiles.length} ${planFiles.length === 1 ? "file" : "files"}` : "not planned yet"} · {blocking ? 1 : 0} blocking
                    </span>
                  </summary>
                  <div className="space-y-3 border-t px-3 py-2">
                    <p className="text-muted-foreground" data-testid="export-units">
                      Drawing labels follow display units ({units === "imperial" ? "feet and inches" : "metres"}). Exchange geometry keeps its declared units: MVR/STEP mm, USD cm, GLB/IFC/DXF metres; CSV column headers state their units.
                    </p>
                    <p className="text-muted-foreground">{pack.title}: {pack.description}</p>
                    {kind === "engine" && target === "godot4" && collisionPlanned && (
                      <p className="text-muted-foreground">
                        In Godot, place scene.glb and collision.glb together at the same origin. Keep Nodes › Use Name Suffixes enabled. With suffixes disabled, the collision file imports as meshes without physics bodies.
                      </p>
                    )}
                    {plan.isLoading && <p className="text-muted-foreground">Planning files…</p>}
                    {plan.data && (
                      <>
                        {plan.data.warnings.length > 0 && (
                          <ul className="space-y-0.5 text-amber-400" aria-label="Notes" data-testid="export-notes">
                            {plan.data.warnings.map((w) => (
                              <li key={w}>
                                <span aria-hidden>! </span>
                                {w}
                              </li>
                            ))}
                          </ul>
                        )}
                        <div className="overflow-x-auto">
                          <table className="w-full text-xs" data-testid="export-file-tree">
                            <thead className="text-muted-foreground">
                              <tr>
                                <th className="text-left font-normal">File</th>
                                <th className="text-left font-normal">Units</th>
                                <th className="text-right font-normal">Size</th>
                                <th className="text-right font-normal">Geometry</th>
                              </tr>
                            </thead>
                            <tbody className="font-mono">
                              {plan.data.files.length === 0 && (
                                <tr>
                                  <td colSpan={4} className="py-2 text-muted-foreground">
                                    Nothing to write for this pack yet.
                                  </td>
                                </tr>
                              )}
                              {plan.data.files.map((f) => (
                                <tr key={f.path}>
                                  <td className="py-0.5 pr-2 break-all">{f.path}</td>
                                  <td className="pr-2 text-muted-foreground">{fileUnits(f.writer, f.path, units)}</td>
                                  <td className="text-right whitespace-nowrap">{formatBytes(f.estimatedBytes)}</td>
                                  <td className="text-right">
                                    <ProvenanceTag value={f.fidelity === "exact" ? "exact" : "visual only"} />
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                        <p className="text-muted-foreground">
                          {plan.data.files.length} files · {formatBytes(plan.data.totalBytes)} · no credits are spent. Visual-only files carry measured
                          proxies, never exact geometry.
                        </p>
                        <ul className="space-y-1" aria-label="Targets">
                          {plan.data.targets.map((t) => (
                            <li key={t.id} className="flex gap-2 items-start">
                              {t.inPackage ? (
                                <StatusLabel intent={IN_PACKAGE[t.inPackage.state].intent}>{IN_PACKAGE[t.inPackage.state].label}</StatusLabel>
                              ) : (
                                <StatusLabel intent={STATUS_INTENT[t.status]}>{t.status}</StatusLabel>
                              )}
                              <span className="min-w-0 break-words">
                                {t.label}
                                {t.inPackage && t.inPackage.paths.length > 0 && <span className="font-mono"> · {t.inPackage.paths.join(", ")}</span>}
                                {t.inPackage
                                  ? t.inPackage.reason && <span className="text-muted-foreground"> — {t.inPackage.reason}</span>
                                  : t.status !== "Built in" && t.reason && <span className="text-muted-foreground"> — {t.reason}</span>}
                              </span>
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                    <ReceivingFiles kind={kind} />
                  </div>
                </details>

                {omitted.length > 0 && (
                  <div className="space-y-2 rounded-sm border border-amber-400/40 p-3 text-xs" data-testid="export-exclusion">
                    <p>
                      <span aria-hidden>– </span>
                      Excluded by the package options: {namedList(omitted.map((o) => o.name))}. Consequence: every file of the {pack.title} ships without{" "}
                      {omitted.length === 1 ? "this object" : `these ${omitted.length} objects`}; the receiver cannot see or place{" "}
                      {omitted.length === 1 ? "it" : "them"}.
                    </p>
                    {exclusionConfirmed ? (
                      <p role="status" data-testid="export-exclusion-confirmed">
                        <span aria-hidden>✓ </span>Kept excluded.
                      </p>
                    ) : null}
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        className="min-h-11 sm:min-h-8"
                        disabled={create.isPending}
                        onClick={() => {
                          setOption("blockout", undefined);
                          setOption("visualOnly", undefined);
                        }}
                      >
                        {omitted.length === 1 ? "Include it" : "Include them"}
                      </Button>
                      {!exclusionConfirmed && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="min-h-11 sm:min-h-8"
                          disabled={create.isPending}
                          onClick={() => setConfirmedExclusion(exclusionKey)}
                        >
                          Keep excluded
                        </Button>
                      )}
                    </div>
                  </div>
                )}

                <details className="rounded-sm border text-xs" data-testid="export-options-disclosure">
                  <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 px-3 font-mono sm:min-h-9">
                    <span>Options</span>
                    <span className="text-muted-foreground">{kind === "engine" ? "engine, " : ""}objects, drawings, curl</span>
                  </summary>
                  <div className="space-y-3 border-t px-3 py-2">
                    {kind === "engine" && (
                      <label className="flex items-center gap-2 text-sm">
                        Engine
                        <select
                          className="min-h-11 rounded border bg-background px-2 py-1 sm:min-h-0"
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
                    <PackOptionsFields keys={optionKeysFor(kind)} kind={kind} value={packOptions} disabled={create.isPending} onChange={setOption} />
                    <details>
                      <summary className="flex min-h-11 cursor-pointer items-center text-muted-foreground sm:min-h-0">Copy as curl</summary>
                      <textarea aria-label="Export curl command" readOnly value={curl} rows={5} className="mt-2 w-full rounded border bg-muted p-2 font-mono" />
                      <Button
                        size="sm"
                        variant="outline"
                        className="mt-1 min-h-11 sm:min-h-8"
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
                  </div>
                </details>

                <div className="flex flex-wrap items-center gap-2">
                  <Button className="min-h-11 sm:min-h-9" disabled={held} onClick={() => create.mutate()}>
                    {create.isPending ? "Starting…" : "Export"}
                  </Button>
                  {!takeId && source.takes.length > 0 && (
                    <Button
                      variant="outline"
                      className="h-auto min-h-11 whitespace-normal sm:min-h-9"
                      disabled={held || working.state === "comparing"}
                      onClick={() => create.mutate("as a take")}
                      data-testid="export-as-take"
                    >
                      {working.state === "same" && working.current
                        ? `Export as Take ${working.current.number}`
                        : working.state === "changed"
                          ? `Save as Take ${working.next} and export it`
                          : "Save as a take and export it"}
                    </Button>
                  )}
                  {lastValid && (
                    <Button variant="outline" className="min-h-11 sm:min-h-9" onClick={() => showLastValid(lastValid)}>
                      Show package {lastValid.id}
                    </Button>
                  )}
                </div>
                {blocking && (
                  <p className="text-xs text-muted-foreground" data-testid="export-held">
                    Export is held at 1 blocking.{lastValid ? ` Package ${lastValid.id} (${lastValidPack}) stays the last valid package.` : ""}
                  </p>
                )}
                {onShare && (
                  <Button variant="ghost" className="min-h-11 px-2 text-primary" disabled={create.isPending} data-testid="export-to-share"
                    onClick={() => { sharing.current = { takeId }; onOpenChange(false); }}>
                    Share a link instead
                  </Button>
                )}
                <ExportHistoryList history={history} onOpen={openPast} />
              </div>
            )}

            {view === "package" && (
              <div className="space-y-2" data-testid="export-status">
                <p className="text-sm">
                  Package {packageId}:{" "}
                  <span className="font-mono">{status.data?.status ?? (status.isError ? "unavailable" : "loading…")}</span>
                </p>
                {status.data?.source && (
                  <p className="text-xs" data-testid="export-frozen-source">Source: {frozenLabel(status.data.source)}</p>
                )}
                {expiryText(status.data?.expiry) && <p className="text-xs" data-testid="export-expiry">{expiryText(status.data?.expiry)}</p>}
                {past && <EarlierPackageNote past={past} liveRevision={scene.revision} disabled={create.isPending} onReuse={() => reuse(past)} />}
                {status.isError && (
                  <p role="alert" className="text-sm text-destructive">
                    Could not read export progress. {status.data ? "Showing the last known result. " : ""}
                    <Button variant="outline" className="min-h-11 sm:min-h-9" disabled={status.isFetching} onClick={() => void status.refetch()}>Retry progress</Button>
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
                {(failed || cancelled) && lastValid && lastValid.id !== packageId && (
                  <p className="text-xs" data-testid="export-last-valid">
                    Package {lastValid.id} ({lastValidPack}) stays the last valid package. This one is not offered as a complete download.{" "}
                    <Button variant="outline" size="sm" className="min-h-11 sm:min-h-8" onClick={() => showLastValid(lastValid)}>
                      Show package {lastValid.id}
                    </Button>
                  </p>
                )}
                {status.data && <DeliveryStates status={status.data} scene={scene} receipts={receipts} />}
                {packageId && status.data?.status === "succeeded" && <PackageValidation packageId={packageId} />}
                {packageId && status.data?.status === "succeeded" && status.data.source && (
                  <PackageReceipts key={packageId} packageId={packageId} take={status.data.source.take} receipts={receipts} />
                )}
                {packageId && status.data?.status === "succeeded" && !status.data.expiry?.expired && (
                  <PackageLinks key={`links-${packageId}`} packageId={packageId} receipt={receipts.issued?.receipts.filter((r) => !r.revoked).at(-1)?.sequence ?? null} />
                )}
                {packageKind === "engine" && status.data?.status === "succeeded" && status.data.files.length > 0 && (
                  <p className="rounded-sm border px-3 py-2 text-xs" data-testid="export-collision-delivery">
                    {status.data.files.some((file) => file.path === ENGINE_COLLISION_PATH)
                      ? "Collision meshes included. Verify gameplay in the receiving engine."
                      : NO_ENGINE_COLLISION}
                  </p>
                )}
                <ul className="font-mono text-xs space-y-0.5">
                  {status.data?.files.map((f) => {
                    const expired = expiredPaths.has(f.path) || !!status.data?.expiry?.expired;
                    return (
                    <li key={f.path} className="flex justify-between gap-2" data-state={expired ? "expired" : f.status}>
                      {f.url && !expired ? (
                        <a className="inline-flex min-h-11 min-w-0 items-center break-all underline sm:min-h-0" href={f.url}>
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
                    Cancelled. No further files are written; files written before cancelling stay available.
                    {past ? "" : " Back keeps this pack and its options."}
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
                  <Button variant="ghost" className="min-h-11 sm:min-h-9" disabled={create.isPending} onClick={() => setView("setup")}>Back</Button>
                  {running && (
                    <Button variant="outline" className="min-h-11 sm:min-h-9" disabled={cancel.isPending || !packageId} onClick={() => cancel.mutate()}>
                      {cancel.isPending ? "Cancelling…" : "Cancel export"}
                    </Button>
                  )}
                  {status.data?.status === "succeeded" && status.data.files.length > 0 && !status.data.expiry?.expired && (
                    <Button className="min-h-11 sm:min-h-9" disabled={zip.isPending || zipError instanceof ExpiredFilesError} onClick={startZip} data-testid="export-zip">
                      {zip.isPending ? "Preparing ZIP…" : zipError && !(zipError instanceof ExpiredFilesError) ? "Retry ZIP" : "Download ZIP"}
                    </Button>
                  )}
                  {cancelled && !past && (
                    <Button className="min-h-11 sm:min-h-9" disabled={create.isPending} onClick={() => create.mutate()}>
                      {create.isPending ? "Starting…" : "Export again"}
                    </Button>
                  )}
                  {status.data?.status === "failed" && !past && (
                    <Button ref={retryRef} className="min-h-11 sm:min-h-9" disabled={create.isPending} onClick={() => create.mutate()}>
                      {create.isPending ? "Starting…" : "Retry export"}
                    </Button>
                  )}
                  {packageId && status.data && !running && (
                    <DeletePackage key={packageId} packageId={packageId} onDeleted={() => {
                      setLastValid((v) => (v?.id === packageId ? null : v));
                      setPackageId(null);
                      setPast(null);
                      setView("setup");
                    }} />
                  )}
                </div>
              </div>
            )}
            {create.isError && (
              <div className="space-y-2"><p className="text-sm text-destructive" role="alert">{(create.error as Error).message}</p><SupportSummary step="export-create" error={create.error} /></div>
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

/**
 * Produced, independently validated and opened in a named receiver are three
 * states, never merged (#140). Only results from a registered checker (#1099)
 * make a package independently validated. Without one, the last two stay "not
 * yet" or quote a check somebody typed into the package's receipt.
 */
export function DeliveryStates({ status, scene, receipts }: { status: PackageStatus; scene: Scene; receipts: ReceiptsRead }) {
  const recorded = recordedStates(receipts), tool = validatedState(status.validation);
  const total = status.files.length;
  const written = status.files.filter((f) => f.status === "succeeded").length;
  // The box that was exported, not the live scene's as it is now.
  const units = status.source?.units ?? displayUnitsFor(scene);
  const bounds = status.source?.bounds ?? scene.bounds;
  const produced =
    status.status === "succeeded"
      ? { mark: "✓", state: "produced", text: `Produced · ${written} of ${total} files written` }
      : status.status === "failed"
        ? { mark: "✕", state: "failed", text: `Not produced · ${written} of ${total} files written; partial, not offered as a complete download` }
        : status.status === "cancelled"
          ? { mark: "–", state: "cancelled", text: `Not produced · cancelled at ${written} of ${total} files; partial, not offered as a complete download` }
          : { mark: "○", state: "pending", text: `Not produced yet · writing ${written} of ${total} files` };
  return (
    <section aria-label="Delivery" className="space-y-1 rounded-sm border p-3 text-xs" data-testid="delivery">
      <p className="text-muted-foreground">Delivery</p>
      <ul className="space-y-1">
        <li data-testid="delivery-produced" data-state={produced.state}>
          <span aria-hidden>{produced.mark} </span>
          {produced.text}
        </li>
        <li data-testid="delivery-validated" data-state={tool?.state ?? recorded?.checked.state ?? "not-yet"} data-source={tool ? "tool" : recorded ? "person" : undefined}>
          {tool ? <><span aria-hidden>{tool.mark} </span>{tool.text}</> : recorded ? <><span aria-hidden>{recorded.checked.mark} </span>{recorded.checked.text}{recorded.checked.state !== "not-yet" && <span className="block text-muted-foreground">Typed in by a person. Not independently validated.</span>}</> : <>
          <span aria-hidden>○ </span>Not independently validated · no separate checker has run on this package; the readiness check below is
          this app's own</>}
        </li>
        <li data-testid="delivery-opened" data-state={recorded?.opened.state ?? "not-yet"}>
          {recorded ? <><span aria-hidden>{recorded.opened.mark} </span>{recorded.opened.text}</> : <>
          <span aria-hidden>○ </span>Not opened in a named receiver · no receiving application has reported opening it; a download is not an
          open</>}
        </li>
      </ul>
      <p className="text-muted-foreground" data-testid="delivery-box">
        Scene box {formatLengthIn(bounds.width, units)} × {formatLengthIn(bounds.depth, units)} × {formatLengthIn(bounds.height, units)}, box volume {formatVolume(bounds.width * bounds.depth * bounds.height, units)}: a measurable box, not verified fabrication
        geometry. No state here claims it.
      </p>
    </section>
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
    <fieldset className="flex min-w-0 flex-wrap gap-x-4 gap-y-2 text-sm" aria-label="Package options" data-testid="export-options">
      {keys.map((key) =>
        key === "ifcSite" || key === "usdProfile" ? (
          // Set only through the API: shown when an earlier package brings one, so it is neither lost nor hidden.
          value[key] !== undefined && <label key={key} className="flex min-h-11 items-center gap-2 sm:min-h-8">
            <input type="checkbox" checked disabled={disabled} onChange={() => onChange(key, undefined)} />
            {key === "ifcSite" ? "Map position from the earlier package" : "USD look profile from the earlier package"}
          </label>
        ) : key === "collision" ? (
          <label key={key} className="flex min-h-11 items-center gap-2 sm:min-h-8">
            <input
              type="checkbox"
              checked={value.collision !== false}
              disabled={disabled}
              onChange={(e) => onChange("collision", e.target.checked ? undefined : false)}
            />
            Collision meshes
          </label>
        ) : (
          <label key={key} className="flex max-w-full items-center gap-2 large-text:flex-wrap">
            {OPTION_LABELS[key].label}
            <select
              className="min-h-11 max-w-full rounded border bg-background px-2 py-1 sm:min-h-0"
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
