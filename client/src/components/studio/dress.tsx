/**
 * Dress mode (#9): per-object generation with prices shown before any run,
 * a candidates strip, a fit row, the Dress all sheet and the budget bar.
 */
import { useContext, useId, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import * as THREE from "three";
import {
  dressSettings,
  dressableObjects,
  fitRatio,
  objectsToDress,
  type Estimate,
  RECONCILIATION_REQUIRED,
  type GenerationJob,
  type Quality,
} from "@shared/dress";
import type { Scene, SceneObject, SceneOp } from "@shared/scene";
import { objectBox } from "@shared/scene";
import { uploadFailure } from "@/lib/upload-failure";
import { apiRequest } from "@/lib/queryClient";
import { outcomeUnknown, serverReason } from "@/lib/request-reason";
import { runOutcome, type NotStarted } from "@/lib/run-outcome";
import { formatLength } from "@/lib/units";
import { postAsset } from "@/lib/post-asset";
import { useDraft } from "@/lib/drafts";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { StatusDot } from "@/components/ui/status-dot";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { CompareButton, type PutIn } from "./finish-compare";
import { NoCredits, NoCreditsNote } from "./no-credits";
import type { ViewportExtras } from "./viewport";

interface Options {
  qualityProvider: Record<Quality, string>;
  unit: string;
  usdPerCredit: number;
  providers: { id: string; available: boolean; reason: string | null; termsStatus: string }[];
}
interface SceneJobs {
  jobs: GenerationJob[];
  creditsSpent: number;
}

export function useSceneJobs(sceneId: string | undefined) {
  return useQuery<SceneJobs>({
    queryKey: [`/api/scenes/${sceneId}/dress/jobs`],
    enabled: !!sceneId,
    refetchInterval: (q) =>
      q.state.data?.jobs.some((j) => j.status === "queued" || j.status === "running")
        ? 5000
        : false,
  });
}
export function useDressOptions() {
  return useQuery<Options>({ queryKey: ["/api/dress/options"], staleTime: 60_000 });
}
export function useEstimate(
  sceneId: string,
  objects: { objectId: string; quality: Quality; provider?: string; reference?: boolean }[],
  /** Changes when the same objects need a new answer. */
  version = "",
) {
  return useQuery<Estimate & { unit: string }>({
    queryKey: [`/api/scenes/${sceneId}/estimate`, JSON.stringify(objects), version],
    enabled: objects.length > 0,
    queryFn: async () =>
      (await apiRequest("POST", `/api/scenes/${sceneId}/estimate`, { objects })).json(),
  });
}

/** The job whose stored model an object currently shows, if any. */
export function chosenJob(object: SceneObject, jobs: GenerationJob[]) {
  return object.asset ? jobs.find((j) => j.assetKey === object.asset) : undefined;
}
export function activeJob(objectId: string, jobs: GenerationJob[]) {
  return jobs.find(
    (j) => j.objectId === objectId && (j.status === "queued" || j.status === "running"),
  );
}

/** The newest object generation for an object that has not been replaced by a retry. */
export function latestJob(objectId: string, jobs: GenerationJob[]) {
  // The scene jobs route lists newest first.
  return jobs.find((j) => j.objectId === objectId && j.kind === "object" && !j.supersededBy);
}

export type DressState =
  | { kind: "generating"; progress: number }
  | { kind: "failed"; error: string | null; jobId: string }
  /** Nobody knows whether the provider made it. */
  | { kind: "unknown" }
  | { kind: "candidates" }
  | { kind: SceneObject["status"] };

/** An object's Dress state for the outliner, from real job data only. */
export function objectDressState(object: SceneObject, jobs: GenerationJob[]): DressState {
  const active = activeJob(object.id, jobs);
  if (active) return { kind: "generating", progress: active.progress };
  const latest = latestJob(object.id, jobs);
  if (latest?.reconciliationRequired) return { kind: "unknown" };
  if (latest?.status === "failed") return { kind: "failed", error: latest.error, jobId: latest.id };
  if (latest?.status === "succeeded" && latest.assetKey && latest.assetKey !== object.asset)
    return { kind: "candidates" };
  return { kind: object.status };
}

/** "Dress this blockout": count plus estimated credits and minutes at Draft. */
export function DressEstimateLine({ scene }: { scene: Scene }) {
  const objects = objectsToDress(scene).map((o) => ({
    objectId: o.id,
    quality: "draft" as const,
  }));
  const estimate = useEstimate(scene.id, objects);
  if (!objects.length) return null;
  if (estimate.isLoading) return <> · estimating…</>;
  if (estimate.error) return <> · estimate unavailable</>;
  return (
    <>
      {" "}
      · about {estimate.data!.totalCredits} {estimate.data!.unit}, ~
      {estimate.data!.totalMinutes} min at Draft
    </>
  );
}

export function DressedHeader({ scene }: { scene: Scene }) {
  const all = dressableObjects(scene);
  const dressed = all.filter((o) => o.status !== "blockout").length;
  return (
    <p className="px-3 pt-3 text-xs font-mono" role="status">
      {dressed} of {all.length} dressed
    </p>
  );
}

/** Triangles against the scene target, and credits spent on this scene. */
export function BudgetBar({
  scene,
  onEdit,
  disabled,
}: {
  scene: Scene;
  onEdit: (ops: SceneOp[]) => void;
  disabled: boolean;
}) {
  const jobs = useSceneJobs(scene.id);
  const settings = dressSettings(scene);
  const shown = scene.objects.filter((o) => o.asset);
  let triangles = 0,
    unmeasured = 0;
  for (const o of shown) {
    const job = chosenJob(o, jobs.data?.jobs ?? []);
    if (job?.triangleCount) triangles += job.triangleCount;
    else unmeasured++;
  }
  const ratio = Math.min(1, triangles / settings.triangleTarget);
  return (
    <div
      className="flex flex-wrap items-center gap-3 border-b px-3 py-1.5 text-[11px] font-mono"
      aria-label="Scene budget"
    >
      <span>Triangles</span>
      <div className="h-1.5 w-40 bg-muted" aria-hidden>
        <div
          className={`h-full ${triangles > settings.triangleTarget ? "bg-destructive" : "bg-emerald-300"}`}
          style={{ width: `${ratio * 100}%` }}
        />
      </div>
      <span>
        {triangles.toLocaleString()} of{" "}
        <input
          aria-label="Triangle target"
          type="number"
          className="h-6 w-24 bg-transparent border px-1"
          defaultValue={settings.triangleTarget}
          key={settings.triangleTarget}
          disabled={disabled}
          onBlur={(e) => {
            const v = Math.round(e.target.valueAsNumber);
            if (Number.isFinite(v) && v > 0 && v !== settings.triangleTarget)
              onEdit([
                {
                  type: "set scene setting",
                  key: "dress",
                  value: { ...settings, triangleTarget: v },
                },
              ]);
          }}
        />
      </span>
      {unmeasured > 0 && (
        <span className="text-muted-foreground">{unmeasured} not yet measured</span>
      )}
      <span className="ml-auto">
        Credits spent on this scene{" "}
        <strong>{jobs.data?.creditsSpent ?? "…"}</strong>
      </span>
    </div>
  );
}

/** Progress rings on the boxes of objects whose job is running. */
export function progressExtras(scene: Scene, jobs: GenerationJob[]): ViewportExtras {
  return ({ world }) => {
    const added: THREE.Object3D[] = [];
    for (const object of scene.objects) {
      const job = activeJob(object.id, jobs);
      if (!job) continue;
      const box = objectBox(object);
      const radius =
        Math.max(box.max.x - box.min.x, box.max.z - box.min.z) / 2 + 0.15;
      const track = new THREE.Mesh(
        new THREE.RingGeometry(radius, radius + 0.06, 64).rotateX(-Math.PI / 2),
        new THREE.MeshBasicMaterial({ color: 0x2b3430, side: THREE.DoubleSide }),
      );
      const fraction = Math.max(0.02, job.progress / 100);
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(radius, radius + 0.06, 64, 1, Math.PI / 2, -fraction * Math.PI * 2).rotateX(
          -Math.PI / 2,
        ),
        new THREE.MeshBasicMaterial({ color: 0x88e9bd, side: THREE.DoubleSide }),
      );
      for (const mesh of [track, ring]) {
        mesh.position.set(object.position.x, box.max.y + 0.02, object.position.z);
        mesh.userData.progress = job.progress;
        world.add(mesh);
        added.push(mesh);
      }
    }
    return () => added.forEach((m) => world.remove(m));
  };
}

function useJobAction(sceneId: string) {
  const client = useQueryClient();
  // Sending the same thing again without an answer repeats the operation, so it is paid once.
  const attempt = useRef<{ key: string; operationId: string }>();
  return useMutation({
    mutationFn: async ({ path, body, once }: { path: string; body?: object; once?: boolean }) => {
      if (once) {
        const key = JSON.stringify([path, body]);
        if (attempt.current?.key !== key) attempt.current = { key, operationId: crypto.randomUUID() };
        body = { ...body, operationId: attempt.current.operationId };
      }
      return (await apiRequest("POST", path, body ?? {})).json();
    },
    onSuccess: () => { attempt.current = undefined; },
    onError: (e) => { if (!outcomeUnknown(e)) attempt.current = undefined; },
    onSettled: () =>
      client.invalidateQueries({
        predicate: (q) =>
          typeof q.queryKey[0] === "string" &&
          q.queryKey[0].startsWith(`/api/scenes/${sceneId}`),
      }),
  });
}

/** Inspector Generate section for the selected object (#9). */
export function DressControls({
  scene,
  object,
  measured,
  putIn = {},
  onCompare,
}: {
  scene: Scene;
  object: SceneObject;
  measured?: { width: number; depth: number; height: number } | null;
  putIn?: PutIn;
  /** Opens a finished candidate beside what is there now. */
  onCompare?: (jobId: string) => void;
}) {
  const style = dressSettings(scene).style;
  const defaultPrompt = [object.role || object.name, style ? `${style} style` : ""]
    .filter(Boolean)
    .join(", ");
  // Each object has its own, also after another one was selected.
  const draft = `dress:${scene.id}:${object.id}`;
  const [prompt, setPrompt] = useDraft<string>(`${draft}:prompt`),
    [reference, setReference] = useDraft<string>(`${draft}:reference`),
    [uploading, setUploading] = useState(false),
    [chosen, setProvider] = useDraft<string>(`${draft}:provider`),
    provider = chosen ?? "",
    [compare, setCompare] = useState<string[]>([]),
    [error, setError] = useState("");
  const options = useDressOptions();
  const qualities: Quality[] = ["draft", "final"];
  const priced = useEstimate(
    scene.id,
    qualities.map((quality) => ({
      objectId: object.id,
      quality,
      ...(provider ? { provider } : {}),
      ...(reference ? { reference: true } : {}),
    })),
  );
  const candidates = useQuery<GenerationJob[]>({
    queryKey: [`/api/scenes/${scene.id}/objects/${object.id}/candidates`],
    refetchInterval: (q) =>
      q.state.data?.some((j) => j.status === "queued" || j.status === "running") ? 5000 : false,
  });
  const action = useJobAction(scene.id);
  const run = (quality: Quality, price: { credits: number; provider: string }) =>
    action.mutate(
      {
        once: true,
        path: `/api/scenes/${scene.id}/dress`,
        body: {
          objectId: object.id,
          quality,
          prompt: prompt ?? defaultPrompt,
          ...(provider ? { provider } : {}),
          ...(reference ? { referenceKey: reference } : {}),
          prices: [{ credits: price.credits, provider: price.provider }],
        },
      },
      { onError: (e) => setError(serverReason(e.message)), onSuccess: () => setError("") },
    );
  const upload = async (file: File) => {
    setUploading(true);
    setError("");
    try {
      if (!["image/png", "image/jpeg", "image/webp"].includes(file.type))
        throw new Error("Use a PNG, JPEG or WebP image");
      const res = await postAsset(file, file.type);
      if (!res.ok) throw await uploadFailure(res);
      setReference((await res.json()).key);
    } catch (e) {
      setError(e instanceof Error ? serverReason(e.message) : "Upload failed");
    } finally {
      setUploading(false);
    }
  };
  const jobs = candidates.data ?? [];
  const fit = measured ? fitRatio(measured, object.size) : null;
  // Candidates are newest first; a failed newest job is the object's state.
  const failed = jobs[0]?.status === "failed" ? jobs[0] : undefined;
  const promptField = useRef<HTMLTextAreaElement>(null);
  // Retry and Regenerate repeat a stored request and spend at its quality's
  // price, so each shows that price first and stays disabled without one.
  // The provider is the job's own, also when another one is chosen above.
  const matches = (job: GenerationJob) => (o: Estimate["objects"][number]) =>
    o.quality === (job.quality ?? "draft") && o.provider === (job.provider ?? o.provider);
  // Work from a picture has its own price. The two are asked for apart, so that a missing one leaves the other known.
  const others = (picture: boolean) =>
    jobs.filter((j) => !!j.fromReference === picture &&
      (picture !== !!reference || (priced.data && !priced.data.objects.some(matches(j)))))
      .map((j) => ({ objectId: object.id, quality: j.quality ?? "draft", provider: j.provider!, ...(picture ? { reference: true } : {}) }));
  const fromText = useEstimate(scene.id, others(false)), fromPicture = useEstimate(scene.id, others(true));
  const quotesFor = (job: GenerationJob) =>
    [...(!!job.fromReference === !!reference ? [priced] : []), job.fromReference ? fromPicture : fromText];
  const quoteFor = (job: GenerationJob) =>
    quotesFor(job).flatMap((q) => q.data?.objects ?? []).find(matches(job));
  const empty = useContext(NoCredits), emptyId = useId();
  /** With no credits available, whatever has a price waits. */
  const waits = (quote?: { credits: number }) => !!empty && !!quote?.credits;
  const described = (quote?: { credits: number }) => (waits(quote) ? emptyId : undefined);
  const repeat = (verb: "retry" | "regenerate", job: GenerationJob) => {
    const quote = quoteFor(job);
    if (!quote) return;
    action.mutate(
      { path: `/api/jobs/${job.id}/${verb}`, body: { prices: [{ credits: quote.credits, provider: quote.provider }] }, once: verb === "regenerate" },
      { onError: (e) => setError(serverReason(e.message)), onSuccess: () => setError("") },
    );
  };
  const priceLabel = (verb: string, job: GenerationJob) => {
    const quote = quoteFor(job);
    return quote
      ? `${verb} · ${quote.credits} ${quotesFor(job).find((q) => q.data)!.data!.unit}`
      : quotesFor(job).some((q) => q.error)
        ? `${verb} · price unavailable`
        : `${verb} · pricing…`;
  };
  return (
    <fieldset className="space-y-3 border-t pt-4" aria-label="Generate">
      <legend className="text-xs font-mono flex items-center gap-2">
        Generate <ProvenanceTag value={object.provenance} />
      </legend>
      {failed && (
        <div role="alert" className="space-y-1 border border-destructive/60 p-2 text-xs font-mono rounded-[4px]">
          <p className="text-destructive">{failed.reconciliationRequired ? "Reconciliation required" : "Generation failed"}</p>
          <p className="whitespace-pre-wrap break-words">{failed.reconciliationRequired ? RECONCILIATION_REQUIRED : failed.error ?? "No reason was returned."}</p>
          <p className="text-muted-foreground">
            The grey primitive is unchanged and still exact. No model was placed.
          </p>
          <div className="flex gap-2">
            {!failed.reconciliationRequired && <Button
              size="sm"
              variant="outline"
              disabled={action.isPending || !!failed.supersededBy || !quoteFor(failed) || waits(quoteFor(failed))}
              aria-describedby={described(quoteFor(failed))}
              onClick={() => repeat("retry", failed)}
            >
              {action.isPending ? "Retrying…" : priceLabel("Retry", failed)}
            </Button>}
            <Button size="sm" variant="ghost" onClick={() => promptField.current?.focus()}>
              Edit prompt
            </Button>
          </div>
        </div>
      )}
      <label className="block text-xs">
        Prompt
        <Textarea
          ref={promptField}
          value={prompt ?? defaultPrompt}
          onChange={(e) => setPrompt(e.target.value)}
          aria-label="Object prompt"
        />
      </label>
      <div
        className="border border-dashed p-2 text-xs"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const file = e.dataTransfer.files[0];
          if (file) void upload(file);
        }}
      >
        {reference ? (
          <span className="flex items-center gap-2">
            <img
              alt="Reference"
              className="h-10 w-10 object-cover"
              src={`/api/assets/${reference}`}
            />
            Reference image set
            <Button size="sm" variant="ghost" onClick={() => setReference(null)}>
              Remove
            </Button>
          </span>
        ) : (
          <label className="cursor-pointer">
            {uploading ? "Uploading…" : "Drop a reference image, or choose a file"}
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="sr-only"
              onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])}
            />
          </label>
        )}
      </div>
      <label className="block text-xs">
        Provider
        <select
          className="block w-full bg-background border p-2"
          value={provider}
          onChange={(e) => setProvider(e.target.value)}
        >
          <option value="">
            Default ({options.data?.qualityProvider.draft ?? "meshy"} for Draft,{" "}
            {options.data?.qualityProvider.final ?? "meshy"} for Final)
          </option>
          {options.data?.providers.map((p) => (
            <option key={p.id} value={p.id} disabled={!p.available}>
              {p.id}
              {p.available ? "" : ` · ${p.reason}`}
            </option>
          ))}
        </select>
      </label>
      <div className="grid grid-cols-2 gap-2">
        {qualities.map((quality, i) => {
          const row = priced.data?.objects[i];
          return (
            <div key={quality} className="space-y-1">
              <Button
                size="sm"
                className="w-full capitalize"
                disabled={action.isPending || !row || waits(row)}
                aria-describedby={described(row)}
                onClick={() => row && run(quality, row)}
              >
                {quality}
              </Button>
              <p className="text-[11px] text-muted-foreground font-mono" role="status">
                {row
                  ? `${row.credits} ${priced.data!.unit} · ~${row.minutes} min · ${row.provider}`
                  : priced.error
                    ? "Price unavailable"
                    : "Pricing…"}
              </p>
            </div>
          );
        })}
      </div>
      {[priced, fromText, fromPicture].some((q) => q.data?.objects.some(waits)) && <NoCreditsNote id={emptyId} />}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      <section aria-label="Candidates" className="space-y-1">
        <h4 className="text-xs">Candidates</h4>
        {!jobs.length && (
          <p className="text-[11px] text-muted-foreground">
            No candidates yet. Choose Draft or Final to generate one.
          </p>
        )}
        <div className="grid grid-cols-4 gap-1">
          {jobs.map((job) => (
            <figure
              key={job.id}
              className={`border text-[10px] p-1 space-y-1 ${object.asset && job.assetKey === object.asset ? "border-primary" : ""}`}
            >
              {job.thumbnailUrl ? (
                <img alt={`Candidate ${job.candidateIndex ?? ""}`} src={job.thumbnailUrl} className="aspect-square object-cover" />
              ) : (
                <div className="aspect-square bg-muted grid place-items-center">
                  {job.reconciliationRequired ? "not known" : job.status === "failed" ? "failed" : `${job.progress}%`}
                </div>
              )}
              <figcaption className="capitalize">{job.quality}</figcaption>
              {job.status === "succeeded" && (
                <>
                  <button
                    className="underline"
                    onClick={() =>
                      action.mutate(
                        { path: `/api/jobs/${job.id}/choose`, body: { baseRevision: scene.revision } },
                        { onError: (e) => setError(serverReason(e.message)), onSuccess: () => setError("") },
                      )
                    }
                  >
                    Choose
                  </button>{" "}
                  <label>
                    <input
                      type="checkbox"
                      checked={compare.includes(job.id)}
                      onChange={() =>
                        setCompare((ids) =>
                          ids.includes(job.id)
                            ? ids.filter((x) => x !== job.id)
                            : [...ids.slice(-1), job.id],
                        )
                      }
                    />{" "}
                    compare
                  </label>
                  {onCompare && <CompareButton object={object} job={job} putIn={putIn} onCompare={onCompare} className="h-auto min-h-11 w-full whitespace-normal px-1 py-1 text-[10px] leading-tight" />}
                </>
              )}
              {job.status === "failed" && (
                <>
                  <p className="text-destructive" title={job.error ?? ""}>
                    {job.reconciliationRequired ? RECONCILIATION_REQUIRED : job.error}
                  </p>
                  {!job.reconciliationRequired && <button
                    className="underline disabled:no-underline disabled:opacity-60"
                    disabled={action.isPending || !quoteFor(job) || waits(quoteFor(job))}
                    aria-describedby={described(quoteFor(job))}
                    onClick={() => repeat("retry", job)}
                  >
                    {priceLabel("Retry", job)}
                  </button>}
                </>
              )}
            </figure>
          ))}
        </div>
        {jobs.length > 0 && jobs.length < 4 && !jobs[0].reconciliationRequired && (
          <Button
            size="sm"
            variant="outline"
            disabled={action.isPending || !quoteFor(jobs[0]) || waits(quoteFor(jobs[0]))}
            aria-describedby={described(quoteFor(jobs[0]))}
            onClick={() => repeat("regenerate", jobs[0])}
          >
            {priceLabel("Regenerate", jobs[0])}
          </Button>
        )}
        {compare.length === 2 && (
          <div className="grid grid-cols-2 gap-1" aria-label="Compare candidates">
            {compare.map((id) => {
              const job = jobs.find((j) => j.id === id);
              return job?.thumbnailUrl ? (
                <img key={id} alt="Compared candidate" src={job.thumbnailUrl} />
              ) : (
                <div key={id} className="bg-muted aspect-square" />
              );
            })}
          </div>
        )}
      </section>
      <p className="text-xs font-mono" aria-label="Fit">
        {fit
          ? `fills ${fit.percent}% of ${formatLength(object.size.width)} × ${formatLength(object.size.depth)} × ${formatLength(object.size.height)}`
          : object.asset
            ? "Fit: not yet measured"
            : `Box ${formatLength(object.size.width)} × ${formatLength(object.size.depth)} × ${formatLength(object.size.height)}`}
      </p>
    </fieldset>
  );
}

/** Dress all: every undressed object with prompt, quality, provider and credits. */
export function DressAllSheet({
  scene,
  open,
  onOpenChange,
}: {
  scene: Scene;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const undressed = objectsToDress(scene);
  const [rows, setRows] = useState<
    Record<string, { checked: boolean; quality: Quality; provider: string }>
  >({});
  const [batch, setBatch] = useState<string[]>([]),
    [error, setError] = useState("");
  const jobs = useSceneJobs(scene.id);
  // One that is being made, or has a result to choose from, starts unchecked.
  const asked = new Set((jobs.data?.jobs ?? [])
    .filter((j) => j.kind === "object" && !j.supersededBy && (j.status === "queued" || j.status === "running" || j.status === "succeeded"))
    .map((j) => j.objectId));
  const row = (id: string) => rows[id] ?? { checked: !asked.has(id), quality: "draft" as Quality, provider: "" };
  const checked = undressed.filter((o) => row(o.id).checked);
  const asRequest = (o: SceneObject) => ({
    objectId: o.id,
    quality: row(o.id).quality,
    ...(row(o.id).provider ? { provider: row(o.id).provider } : {}),
  });
  // Another size, or a job that ended, can make an equal request a new one. Closed, the sheet asks for nothing:
  // it stays mounted, and every edit is a new revision.
  const estimate = useEstimate(scene.id, open ? checked.map(asRequest) : [], `${scene.revision}:${Array.from(asked).join()}`);
  const options = useDressOptions();
  const action = useJobAction(scene.id);
  const priced = useMemo(
    () => new Map(estimate.data?.objects.map((o) => [o.objectId, o])),
    [estimate.data],
  );
  // A failed estimate, or one without a row for a checked object, is not a price.
  const missing = !!estimate.data && checked.some((o) => !priced.has(o.id));
  const unavailable = !!estimate.error || missing;
  // The server does not make an equal request again, so it is neither sent nor counted.
  const equal = checked.filter((o) => priced.get(o.id)?.already);
  const fresh = checked.filter((o) => !priced.get(o.id)?.already);
  const total = !unavailable && estimate.data ? {
    ...estimate.data,
    ...(equal.length ? {
      totalCredits: fresh.reduce((sum, o) => sum + priced.get(o.id)!.credits, 0),
      totalMinutes: fresh.reduce((max, o) => Math.max(max, priced.get(o.id)!.minutes), 0),
    } : {}),
  } : null;
  const empty = useContext(NoCredits), emptyId = useId();
  const waits = !!empty && !!total?.totalCredits;
  const running = (jobs.data?.jobs ?? []).filter((j) => batch.includes(j.id));
  const retryable = running.filter((j) => j.status === "failed" && !j.supersededBy && !j.reconciliationRequired && j.objectId);
  const retries = useEstimate(scene.id, retryable.map((j) => ({ objectId: j.objectId!, quality: j.quality ?? "draft", ...(j.provider ? { provider: j.provider } : {}) })));
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-[640px] overflow-auto font-mono touch:[&_select]:min-h-11 touch:[&_button:not([role=checkbox])]:min-h-11">
        <SheetHeader>
          <SheetTitle>Dress all</SheetTitle>
        </SheetHeader>
        {!undressed.length && !running.length ? (
          <p className="text-sm text-muted-foreground mt-4">
            Every object is dressed. Regenerate single objects from the inspector.
          </p>
        ) : (
          <table className="w-full text-xs mt-4">
            <thead className="text-left text-muted-foreground">
              <tr>
                <th />
                <th>Object · prompt</th>
                <th>Quality</th>
                <th>Provider</th>
                <th className="text-right">Minutes</th>
                <th className="text-right">Credits</th>
              </tr>
            </thead>
            <tbody>
              {undressed.map((o) => {
                const r = row(o.id);
                const set = (patch: Partial<typeof r>) =>
                  setRows((all) => ({ ...all, [o.id]: { ...r, ...patch } }));
                return (
                  <tr key={o.id} className="border-t align-top">
                    <td className="py-1">
                      <Checkbox
                        aria-label={`Dress ${o.name}`}
                        checked={r.checked}
                        onCheckedChange={(v) => set({ checked: v === true })}
                      />
                    </td>
                    <td className="py-1">
                      <StatusDot status={o.status} /> {o.name}
                      <p className="text-muted-foreground">{o.role || o.name}</p>
                    </td>
                    <td>
                      <select
                        aria-label={`${o.name} quality`}
                        className="bg-background border"
                        value={r.quality}
                        onChange={(e) => set({ quality: e.target.value as Quality })}
                      >
                        <option value="draft">Draft</option>
                        <option value="final">Final</option>
                      </select>
                    </td>
                    <td>
                      <select
                        aria-label={`${o.name} provider`}
                        className="bg-background border max-sm:w-[5.5rem]"
                        value={r.provider}
                        onChange={(e) => set({ provider: e.target.value })}
                      >
                        <option value="">Default{!r.provider && priced.get(o.id) ? ` (${priced.get(o.id)!.provider})` : ""}</option>
                        {options.data?.providers.map((p) => (
                          <option key={p.id} value={p.id} disabled={!p.available}>
                            {p.id}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className="text-right">
                      {!r.checked
                        ? "—"
                        : priced.get(o.id)
                          ? `~${priced.get(o.id)!.minutes}`
                          : unavailable
                            ? "unavailable"
                            : "…"}
                    </td>
                    <td className="text-right">
                      {!r.checked
                        ? "—"
                        : priced.get(o.id)
                          ? priced.get(o.id)!.already ? "Already asked for" : priced.get(o.id)!.credits
                          : unavailable
                            ? "Price unavailable"
                            : "…"}
                    </td>
                  </tr>
                );
              })}
              {running.map((job) => {
                const object = scene.objects.find((o) => o.id === job.objectId);
                return (
                  <tr key={job.id} className="border-t">
                    <td />
                    <td>{object?.name ?? job.objectId}</td>
                    <td className="capitalize">{job.quality}</td>
                    <td>{job.provider}</td>
                    <td />
                    <td className="text-right">
                      {job.status === "failed" ? (
                        <span>
                          <span className="text-destructive">{job.reconciliationRequired ? RECONCILIATION_REQUIRED : job.error}</span>{" "}
                          {retryable.includes(job) && (() => {
                            const quote = retries.data?.objects[retryable.indexOf(job)], retryWaits = !!empty && !!quote?.credits;
                            return (
                              <Button
                                size="sm"
                                variant="outline"
                                disabled={!quote || action.isPending || retryWaits}
                                aria-describedby={retryWaits ? emptyId : undefined}
                                onClick={() =>
                                  action.mutate(
                                    { path: `/api/jobs/${job.id}/retry`, body: { prices: [{ credits: quote!.credits, provider: quote!.provider }] } },
                                    {
                                      onSuccess: (next: GenerationJob) => { setBatch((b) => [...b, next.id]); setError(""); },
                                      onError: (e) => setError(serverReason(e.message)),
                                    },
                                  )
                                }
                              >
                                {quote ? `Retry · ${quote.credits} ${retries.data!.unit}` : retries.error ? "Retry · price unavailable" : "Retry · pricing…"}
                              </Button>
                            );
                          })()}
                        </span>
                      ) : job.status === "succeeded" ? (
                        "done"
                      ) : (
                        `${job.status} ${job.progress}%`
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="border-t">
                <td colSpan={4} className="py-2">
                  Total for {fresh.length} {fresh.length === 1 ? "object" : "objects"}
                </td>
                <td className="text-right py-2" aria-label="Total minutes">
                  {total ? `~${total.totalMinutes} min` : unavailable ? "unavailable" : "—"}
                </td>
                <td className="text-right py-2" role="status">
                  {total
                    ? `${total.totalCredits} ${total.unit}`
                    : unavailable
                      ? "Price unavailable"
                      : "—"}
                </td>
              </tr>
            </tfoot>
          </table>
        )}
        {unavailable && checked.length > 0 && (
          <p role="status" className="text-xs text-muted-foreground mt-2">
            Price unavailable ·{" "}
            {estimate.error
              ? "the estimate could not be loaded, so nothing can start."
              : "no verified price for every checked object, so nothing can start."}
          </p>
        )}
        {equal.length > 0 && (
          <p role="status" className="text-xs text-muted-foreground mt-2">
            Already asked for like this, so not made or paid again here: {equal.map((o) => o.name).join(", ")}. Regenerate in the inspector makes another result.
          </p>
        )}
        {(waits || (empty && retries.data?.objects.some((o) => o.credits))) && <div className="mt-2"><NoCreditsNote id={emptyId} /></div>}
        {error && (
          <p role="alert" className="text-xs text-destructive mt-2">
            {error}
          </p>
        )}
        <Button
          className="mt-4"
          disabled={!fresh.length || !total || action.isPending || waits}
          aria-describedby={waits ? emptyId : undefined}
          onClick={() =>
            action.mutate(
              { path: `/api/scenes/${scene.id}/dress-all`, body: {
                objects: fresh.map(asRequest),
                prices: fresh.map((o) => ({ credits: priced.get(o.id)!.credits, provider: priced.get(o.id)!.provider })),
              } },
              {
                onSuccess: ({ jobs: made, already = [], notStarted = [] }: {
                  jobs: GenerationJob[];
                  already?: { jobId: string; objectName: string }[];
                  notStarted?: NotStarted[];
                }) => {
                  setBatch((b) => Array.from(new Set([...b, ...made.map((j) => j.id), ...already.map((a) => a.jobId)])));
                  const name = (j: GenerationJob) => scene.objects.find((o) => o.id === j.objectId)?.name ?? j.id;
                  setError(already.length || notStarted.length
                    ? runOutcome({ started: made.map(name), already: already.map((a) => a.objectName), notStarted })
                    : "");
                },
                onError: (e) => setError(serverReason(e.message)),
              },
            )
          }
        >
          {total
            ? `Start · ${total.totalCredits} ${total.unit}`
            : unavailable
              ? "Start · price unavailable"
              : "Start · …"}
        </Button>
      </SheetContent>
    </Sheet>
  );
}
