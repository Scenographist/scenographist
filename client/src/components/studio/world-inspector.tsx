/**
 * World inspector (#12): source, prompt, Draft or Final with its price before
 * Generate, then point count, file size, collider, exposure, tint, the clip box
 * and placement. The baked-lighting row is shown in every state and cannot be
 * dismissed. Scan upload streams a finished splat file to the Worker and
 * registers it as a world.
 */
import { useContext, useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { Scene, SceneObject, SceneOp } from "@shared/scene";
import type { GenerationJob } from "@shared/dress";
import {
  BAKED_LIGHTING,
  formatBytes,
  MAX_SPLAT_BYTES,
  normalizeYaw,
  SPLAT_EXTENSIONS,
  worldFrame,
  type WorldParams,
  type WorldSource,
} from "@shared/world";
import { Button } from "@/components/ui/button";
import { LengthInput } from "@/components/ui/length-input";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { CostLine } from "@/components/ui/cost-line";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { uploadFailure } from "@/lib/upload-failure";
import { apiRequest } from "@/lib/queryClient";
import { outcomeUnknown, refusalDetails, serverReason } from "@/lib/request-reason";
import { useCapability } from "@/hooks/use-assistance-availability";
import { registerShortcut } from "@/lib/shortcuts";
import { formatLength } from "@/lib/units";
import { postAsset } from "@/lib/post-asset";
import { NoCredits, NoCreditsNote } from "./no-credits";

interface Estimate {
  /** The owner approved these prices. Until then the server refuses a world. */
  approved: boolean;
  provider: string;
  unit: string;
  usdPerCredit: number;
  draft: { credits: number; usd: number; minutes: number };
  final: { credits: number; usd: number; minutes: number };
}
const SOURCES: { id: WorldSource; label: string }[] = [
  { id: "text", label: "Text" },
  { id: "image", label: "Image" },
  { id: "panorama", label: "Panorama" },
  { id: "scan", label: "Scan upload" },
  { id: "blockout", label: "From blockout" },
];
const LIMIT_MB = MAX_SPLAT_BYTES / 1024 / 1024;

/** The readable part of an API error ("503: {json}" → its error text). */
const errorText = serverReason;

/** Common files that are not splats, with the reason and the next step. */
const NOT_A_SPLAT: { exts: string[]; reason: string }[] = [
  { exts: ["e57", "las", "laz"], reason: "is a point cloud, not a Gaussian splat" },
  { exts: ["obj", "fbx", "glb", "gltf"], reason: "is a mesh. Import it as a mesh object instead" },
  {
    exts: ["mp4", "mov", "zip"],
    reason: "needs a training job to become a splat, which is not available here",
  },
];

/** Message for a file over the recorded limit, or with a format Spark cannot load. */

export function scanFileProblem(file: { name: string; size: number }): string | null {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  if (!(SPLAT_EXTENSIONS as readonly string[]).includes(ext)) {
    const known = NOT_A_SPLAT.find((k) => k.exts.includes(ext));
    const list = `Use a splat file: ${SPLAT_EXTENSIONS.join(", ")}`;
    return known ? `${file.name} ${known.reason}. ${list}` : list;
  }
  if (!file.size) return "Choose a non-empty splat file";
  if (file.size > MAX_SPLAT_BYTES)
    return `${file.name} is ${formatBytes(file.size)}. Splat files can be at most ${LIMIT_MB} MB`;
  return null;
}

export function WorldInspector({
  scene,
  object,
  onEdit,
  disabled,
}: {
  scene: Scene;
  object: SceneObject;
  onEdit: (ops: SceneOp[]) => void;
  disabled: boolean;
}) {
  const params = object.params as WorldParams;
  const client = useQueryClient();
  // The server's date decides, not this computer's (#1111).
  const generation = useCapability("generation.world.worldlabs");
  const ended = generation?.reason === "provider_ended";
  const [picked, setSource] = useState<WorldSource>(params.source);
  const source = ended ? "scan" : picked;
  const [prompt, setPrompt] = useState(params.prompt ?? "");
  const [quality, setQuality] = useState(params.quality);
  const [referenceKey, setReferenceKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  // A Generate without a known result: only that same request can be sent, under its own id.
  const [unresolved, setUnresolved] = useState(false);
  const operation = useRef<string>();
  // A World from a picture has its own price. Its picture is only sent, and only priced, for these sources.
  const picture = source === "image" || source === "panorama";
  const estimatePath = `/api/scenes/${scene.id}/worlds/estimate`;
  const estimate = useQuery<Estimate>({ queryKey: [picture ? `${estimatePath}?reference=1` : estimatePath], staleTime: 0 });
  const jobs = useQuery<GenerationJob[]>({
    queryKey: [`/api/scenes/${scene.id}/worlds/${object.id}/jobs`],
    enabled: params.state === "failed",
  });
  const set = (change: Partial<WorldParams>) =>
    onEdit([{ type: "set params", id: object.id, params: { ...params, ...change } }]);
  const working = params.state === "queued" || params.state === "running";
  const fixed = disabled || working || unresolved;
  const price = estimate.data?.[quality];
  // Unknown until the estimate is read; without one, priceReady is false anyway.
  const priceVerified = !estimate.data || estimate.data.approved === true;
  const priceReady = priceVerified && !!price && !estimate.isError && !estimate.isFetching;

  /** The scene's jobs follow a World from its start, and with them the credits. */
  const follow = () => void client.invalidateQueries({ queryKey: [`/api/scenes/${scene.id}/dress/jobs`] });
  async function generate() {
    if (!priceReady || !estimate.data) return;
    setBusy(true);
    setMessage("");
    operation.current ??= crypto.randomUUID();
    let unknown = false;
    try {
      await apiRequest("POST", `/api/scenes/${scene.id}/worlds`, {
        operationId: operation.current,
        prices: [{ credits: price.credits, provider: estimate.data.provider }],
        source,
        quality,
        worldId: object.id,
        name: object.name,
        ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
        ...(picture && referenceKey ? { referenceKey } : {}),
      });
    } catch (e) {
      const reason = errorText(e instanceof Error ? e.message : "Could not start the world");
      unknown = outcomeUnknown(e) || refusalDetails(e)?.reason === "in_progress";
      setMessage(unknown ? `${reason} Generate again to see whether it started. It is not started twice.` : reason);
      void estimate.refetch();
    } finally {
      if (!unknown) operation.current = undefined;
      setUnresolved(unknown);
      setBusy(false);
      follow();
    }
  }
  async function retry(jobId: string) {
    if (!retryReady || !retryEstimate.data || !retryPrice) return;
    setBusy(true);
    setMessage("");
    try {
      await apiRequest("POST", `/api/jobs/${jobId}/retry`, { prices: [{ credits: retryPrice.credits, provider: retryEstimate.data.provider }] });
      await client.invalidateQueries({ queryKey: [`/api/scenes/${scene.id}/worlds/${object.id}/jobs`] });
    } catch (e) {
      setMessage(errorText(e instanceof Error ? e.message : "Retry failed"));
      void retryEstimate.refetch();
    } finally {
      setBusy(false);
      follow();
    }
  }
  async function uploadImage(file: File) {
    setMessage("");
    setReferenceKey(null);
    try {
      const res = await postAsset(file, file.type);
      if (!res.ok) throw await uploadFailure(res);
      const body = await res.json() as { key?: unknown };
      if (typeof body.key !== "string" || !body.key) throw new Error("Upload returned no asset key; retry the image");
      setReferenceKey(body.key);
    } catch (error) {
      setMessage(error instanceof Error ? serverReason(error.message) : "Image upload failed; retry the image");
    }
  }

  const latestFailed = jobs.data?.find((j) => j.status === "failed" && !j.supersededBy);
  // A retry repeats its own request, whatever source is chosen above.
  const retryEstimate = useQuery<Estimate>({
    queryKey: [latestFailed?.fromReference ? `${estimatePath}?reference=1` : estimatePath], staleTime: 0, enabled: !!latestFailed,
  });
  const retryPrice = retryEstimate.isError ? undefined : retryEstimate.data?.[latestFailed?.quality === "final" ? "final" : "draft"];
  const retryReady = priceVerified && !!retryPrice && !retryEstimate.isFetching;
  // After an unknown outcome, Generate asks for the same World again: it only finds out.
  const empty = useContext(NoCredits) && !unresolved;
  const waits = empty && priceVerified && !!price?.credits, retryWaits = empty && retryReady && !!retryPrice?.credits;
  return (
    <section aria-label="World" className="space-y-4" data-testid="world-inspector">
      <div className="flex justify-between items-center">
        <span className="text-xs uppercase tracking-wider">World · {params.state}</span>
        <ProvenanceTag value={object.provenance} />
      </div>
      <p role="note" className="text-xs border border-amber-500/40 bg-amber-500/10 p-2" data-testid="baked-lighting">
        {BAKED_LIGHTING}
      </p>

      {ended && (
        <p role="note" className="text-xs text-muted-foreground" data-testid="world-ended">
          {generation.message}
          {params.source !== "scan" && params.state === "succeeded" ? " Adding a scan here replaces this world." : ""}
        </p>
      )}
      <div role="radiogroup" aria-label="World source" className="flex flex-wrap gap-1">
        {SOURCES.filter((s) => !ended || s.id === "scan").map((s) => (
          <button
            key={s.id}
            role="radio"
            aria-checked={source === s.id}
            disabled={fixed}
            className={`border px-2 py-1 text-xs ${source === s.id ? "border-primary bg-primary/10" : ""}`}
            onClick={() => setSource(s.id)}
          >
            {s.label}
          </button>
        ))}
      </div>

      {source === "scan" ? (
        <ScanUpload scene={scene} object={object} disabled={disabled} />
      ) : (
        <>
          {picture && (
            <label className="block text-xs">
              {source === "panorama" ? "Panorama image" : "Reference image"}
              <Input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                aria-label={source === "panorama" ? "Panorama image" : "Reference image"}
                disabled={fixed}
                onChange={(e) => e.target.files?.[0] && void uploadImage(e.target.files[0])}
              />
              {referenceKey && <span className="text-muted-foreground">Uploaded</span>}
            </label>
          )}
          {source === "blockout" && (
            <p className="text-xs text-muted-foreground">
              Sends the scene's {scene.objects.filter((o) => o.kind !== "world").length} object boxes, in metres, as
              the layout.
            </p>
          )}
          <label className="block text-xs">
            Prompt
            <Textarea
              aria-label="World prompt"
              value={prompt}
              disabled={fixed}
              placeholder="A city at dusk around a rooftop terrace"
              onChange={(e) => setPrompt(e.target.value)}
            />
          </label>
          <div role="radiogroup" aria-label="World quality" className="grid grid-cols-2 gap-2">
            {(["draft", "final"] as const).map((q) => (
              <button
                key={q}
                role="radio"
                aria-checked={quality === q}
                disabled={fixed}
                className={`border p-2 text-left text-xs ${quality === q ? "border-primary bg-primary/10" : ""}`}
                onClick={() => setQuality(q)}
              >
                <span className="block capitalize">{q}</span>
                <span className="text-muted-foreground" data-testid={`world-price-${q}`}>
                  {estimate.data
                    ? `${estimate.data[q].credits} ${estimate.data.unit} · $${estimate.data[q].usd.toFixed(2)}${priceVerified ? "" : " · estimate, not verified"}`
                    : "…"}
                </span>
              </button>
            ))}
          </div>
          <p role="note" className="text-xs text-muted-foreground">
            World API retirement: 8 January 2027. Keep copies of provider assets. Replacement provider decision
            pending. Local scan import stays available.{" "}
            <a className="underline" href="https://docs.worldlabs.ai/discontinuation" target="_blank" rel="noreferrer">Provider notice</a>
          </p>
          {estimate.isError && <p role="alert" className="text-xs text-destructive">
            World estimate unavailable. <Button variant="outline" size="sm" disabled={estimate.isFetching} onClick={() => void estimate.refetch()}>Retry estimate</Button>
          </p>}
          {!priceVerified ? (
            <CostLine state="unavailable" unavailableReason="price unavailable until the World price is verified" />
          ) : price && !estimate.isError ? (
            <CostLine state="known" amount={price.credits} unit={estimate.data!.unit} />
          ) : (
            <CostLine state={estimate.isError ? "unavailable" : "estimating"} unavailableReason="price could not be read" />
          )}
          {waits && <NoCreditsNote id="world-no-credits" />}
          <Button
            className="w-full"
            aria-describedby={waits ? "world-no-credits" : undefined}
            disabled={
              disabled ||
              !!waits ||
              !priceReady ||
              busy ||
              working ||
              (source === "text" && !prompt.trim()) ||
              (picture && !referenceKey)
            }
            onClick={() => void generate()}
          >
            {working ? "Generating…" : params.state === "succeeded" ? "Generate again" : "Generate"}
            {!priceVerified ? " · price unavailable" : price ? ` · ${price.credits} ${estimate.data!.unit}` : ""}
          </Button>
        </>
      )}
      {message && (
        <p role="alert" className="text-xs text-destructive">
          {message}
        </p>
      )}
      {params.state === "failed" && (
        <div className="text-xs border border-destructive p-2 space-y-2" data-testid="world-failed">
          <p>{!jobs.data ? "Not finished" : latestFailed?.reconciliationRequired ? "Result not known" : "Generation failed"}: {params.error ?? "no reason given"}</p>
          {!ended && latestFailed && !latestFailed.reconciliationRequired && (<>
            {retryWaits && <NoCreditsNote id="world-retry-no-credits" />}
            <Button size="sm" variant="outline" aria-describedby={retryWaits ? "world-retry-no-credits" : undefined} disabled={!!retryWaits || disabled || busy || unresolved || !retryReady} onClick={() => void retry(latestFailed.id)}>
              Retry{!priceVerified ? " · price unavailable" : retryPrice ? ` · ${retryPrice.credits} ${retryEstimate.data!.unit}` : " · estimate unavailable"}
            </Button>
          </>)}
        </div>
      )}

      {params.state === "succeeded" && (
        <WorldDisplay object={object} params={params} set={set} disabled={disabled} />
      )}
    </section>
  );
}

function WorldDisplay({
  object,
  params,
  set,
  disabled,
}: {
  object: SceneObject;
  params: WorldParams;
  set: (change: Partial<WorldParams>) => void;
  disabled: boolean;
}) {
  const frame = worldFrame(params);
  const clip = params.clip;
  const defaultClip = () => ({
    centre: { x: 0, y: object.size.height / 2, z: 0 },
    size: { width: object.size.width * 2, depth: object.size.depth * 2, height: object.size.height * 2 },
  });
  // Shortcuts shown beside the controls (K, Shift+L, , and .). They read the latest
  // params through a ref so they register once per mounted world.
  const latest = useRef({ params, set, disabled, defaultClip });
  latest.current = { params, set, disabled, defaultClip };
  // Keep the uncontrolled slider in step with , and . without remounting it,
  // so a keyboard user does not lose focus after each step.
  const exposureInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (exposureInput.current) exposureInput.current.value = String(params.exposure);
  }, [params.exposure]);
  useEffect(() => {
    const enabled = () => !latest.current.disabled;
    const exposure = (delta: number) => () => {
      const { params: p, set: apply } = latest.current;
      const next = Math.min(EXPOSURE_MAX, Math.max(EXPOSURE_MIN, p.exposure + delta));
      if (next !== p.exposure) apply({ exposure: next });
    };
    const off = [
      registerShortcut({
        id: "world-clip-box",
        label: "World: add or remove the keep-inside clip box",
        key: "k",
        enabled,
        run: () => {
          const { params: p, set: apply, defaultClip: make } = latest.current;
          apply({ clip: p.clip ? null : make() });
        },
      }),
      registerShortcut({
        id: "world-collider",
        label: "World: show or hide the collider wireframe",
        // Shift L: plain L is Takes' copy-link while a take is focused.
        key: "shift+l",
        enabled: () => enabled() && !!latest.current.params.colliderKey,
        run: () => {
          const { params: p, set: apply } = latest.current;
          apply({ showCollider: !p.showCollider });
        },
      }),
      // , and . rather than [ ]: the Film lens panel steps primes with [ ] while a World is selected.
      registerShortcut({ id: "world-exposure-down", label: "World: exposure down", key: ",", enabled, run: exposure(-EXPOSURE_STEP) }),
      registerShortcut({ id: "world-exposure-up", label: "World: exposure up", key: ".", enabled, run: exposure(EXPOSURE_STEP) }),
    ];
    return () => off.forEach((fn) => fn());
  }, []);
  const num = (label: string, value: number, apply: (v: number) => void, min?: number) => (
    <label className="block text-[11px]" key={label}>
      {label.replace(' (m)', '')}
      <LengthInput aria-label={label.replace(' (m)', '')} value={value} min={min} disabled={disabled} onCommit={apply} />
    </label>
  );
  return (
    <div className="space-y-3 text-xs" data-testid="world-display">
      <dl className="grid grid-cols-2 gap-1">
        <dt className="text-muted-foreground">Points</dt>
        <dd data-testid="world-points">{params.pointCount === null ? "not stated" : params.pointCount.toLocaleString()}</dd>
        <dt className="text-muted-foreground">File size</dt>
        <dd data-testid="world-bytes">{params.byteSize === null ? "—" : formatBytes(params.byteSize)}</dd>
        <dt className="text-muted-foreground">Format</dt>
        <dd>{params.splatFormat ?? "—"}</dd>
        {params.source === "scan" && (
          <>
            <dt className="text-muted-foreground">Captured</dt>
            <dd>{params.capturedAt ?? "—"}</dd>
            <dt className="text-muted-foreground">Location</dt>
            <dd>{params.location ?? "—"}</dd>
          </>
        )}
      </dl>
      <fieldset className="border p-2 space-y-2" data-testid="world-placement">
        <legend className="px-1">Scale, orientation, ground</legend>
        <p className="text-muted-foreground" data-testid="world-convention">+Y up · front faces +Z · ground at Y 0</p>
        <div className="grid grid-cols-2 gap-2">
          <label className="block text-[11px]">
            Scale{params.metricScale && params.source !== "scan" ? " (from the World API)" : ""}
            <ScaleInput value={frame.scale} disabled={disabled} onCommit={(metricScale) => set({ metricScale })} />
          </label>
          <label className="block text-[11px]">
            Ground offset
            <LengthInput
              aria-label="Ground offset"
              value={frame.groundOffset}
              min={-GROUND_LIMIT}
              max={GROUND_LIMIT}
              disabled={disabled}
              onCommit={(groundOffset) => set({ groundOffset })}
            />
          </label>
          <label className="block text-[11px]">
            Yaw (°)
            <YawInput value={params.yaw ?? 0} disabled={disabled} onCommit={(yaw) => set({ yaw })} />
          </label>
          <div className="flex items-end gap-1" role="group" aria-label="Quarter turns">
            <Button
              size="sm"
              variant="outline"
              aria-label="Turn world 90° anticlockwise"
              disabled={disabled}
              onClick={() => set({ yaw: normalizeYaw((params.yaw ?? 0) + 90) })}
            >
              ⟲ 90°
            </Button>
            <Button
              size="sm"
              variant="outline"
              aria-label="Turn world 90° clockwise"
              disabled={disabled}
              onClick={() => set({ yaw: normalizeYaw((params.yaw ?? 0) - 90) })}
            >
              ⟳ 90°
            </Button>
          </div>
        </div>
        {typeof params.providerGroundOffset === "number" && params.source !== "scan" && (
          <div className="flex items-center justify-between gap-2" data-testid="world-align-ground">
            <span className="text-muted-foreground">
              World API ground: {formatLength(params.providerGroundOffset, undefined, 2)}
            </span>
            <Button
              size="sm"
              variant="outline"
              disabled={disabled || params.groundOffset === params.providerGroundOffset}
              onClick={() => set({ groundOffset: params.providerGroundOffset })}
            >
              Align ground to floor deck
            </Button>
          </div>
        )}
      </fieldset>
      <label className="flex items-center justify-between">
        <span>Show collider <kbd className="ml-1 text-muted-foreground">Shift+L</kbd></span>
        <Switch
          aria-label="Show collider"
          checked={params.showCollider}
          disabled={disabled || !params.colliderKey}
          onCheckedChange={(showCollider) => set({ showCollider })}
        />
      </label>
      {!params.colliderKey && <p className="text-muted-foreground">This world has no collider mesh.</p>}
      <label className="flex items-center justify-between">
        Flip upright (y-down file)
        <Switch
          aria-label="Flip upright"
          checked={params.flipY ?? true}
          disabled={disabled}
          onCheckedChange={(flipY) => set({ flipY })}
        />
      </label>
      <label className="block">
        Exposure · {params.exposure > 0 ? "+" : ""}
        {params.exposure.toFixed(1)} stops (splat only) <kbd className="ml-1 text-muted-foreground">, .</kbd>
        <input
          ref={exposureInput}
          type="range"
          aria-label="Exposure"
          min={EXPOSURE_MIN}
          max={EXPOSURE_MAX}
          step={EXPOSURE_STEP}
          defaultValue={params.exposure}
          disabled={disabled}
          className="w-full"
          onPointerUp={(e) => set({ exposure: Number((e.target as HTMLInputElement).value) })}
          onKeyUp={(e) => set({ exposure: Number((e.target as HTMLInputElement).value) })}
        />
      </label>
      <label className="flex items-center justify-between">
        Tint (splat only)
        <input
          type="color"
          aria-label="Tint"
          defaultValue={params.tint}
          disabled={disabled}
          onBlur={(e) => e.target.value !== params.tint && set({ tint: e.target.value })}
        />
      </label>
      <fieldset className="border p-2 space-y-2" data-testid="clip-box">
        <legend className="px-1">
          Clip box (keep inside) <kbd className="ml-1 text-muted-foreground">K</kbd>
        </legend>
        {clip ? (
          <>
            <p data-testid="clip-size">
              {formatLength(clip.size.width)} × {formatLength(clip.size.depth)} × {formatLength(clip.size.height)}
            </p>
            <div className="grid grid-cols-3 gap-1">
              {num("Centre X (m)", clip.centre.x, (x) => set({ clip: { ...clip, centre: { ...clip.centre, x } } }))}
              {num("Centre Y (m)", clip.centre.y, (y) => set({ clip: { ...clip, centre: { ...clip.centre, y } } }))}
              {num("Centre Z (m)", clip.centre.z, (z) => set({ clip: { ...clip, centre: { ...clip.centre, z } } }))}
              {num("Width (m)", clip.size.width, (width) => set({ clip: { ...clip, size: { ...clip.size, width } } }), 0.1)}
              {num("Depth (m)", clip.size.depth, (depth) => set({ clip: { ...clip, size: { ...clip.size, depth } } }), 0.1)}
              {num("Height (m)", clip.size.height, (height) => set({ clip: { ...clip, size: { ...clip.size, height } } }), 0.1)}
            </div>
            <Button size="sm" variant="outline" disabled={disabled} onClick={() => set({ clip: null })}>
              Remove clip box
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => set({ clip: defaultClip() })}
          >
            Add clip box
          </Button>
        )}
      </fieldset>
    </div>
  );
}

const EXPOSURE_MIN = -4;
const EXPOSURE_MAX = 4;
const EXPOSURE_STEP = 0.5;
/** Bounds the shared schema accepts for placement. */
const GROUND_LIMIT = 1000;
const SCALE_MAX = 100_000;

/** Unitless world scale; refuses zero, negative and out-of-range values. */
function ScaleInput({ value, onCommit, disabled }: { value: number; onCommit: (v: number) => void; disabled: boolean }) {
  const shown = String(Number(value.toFixed(3)));
  const [draft, setDraft] = useState(shown);
  const [error, setError] = useState("");
  useEffect(() => { setDraft(shown); setError(""); }, [shown]);
  const commit = (text: string) => {
    if (text === shown) return;
    const v = Number(text);
    if (!text.trim() || !Number.isFinite(v) || v <= 0 || v > SCALE_MAX) {
      setError(`Scale must be greater than 0 and at most ${SCALE_MAX.toLocaleString()}.`);
      return;
    }
    setError("");
    if (v !== value) onCommit(v);
  };
  return (
    <>
      <Input
        aria-label="Scale"
        inputMode="decimal"
        value={draft}
        disabled={disabled}
        aria-invalid={!!error}
        onChange={(e) => { setDraft(e.target.value); setError(""); }}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
          if (e.key === "Escape") { setDraft(shown); setError(""); }
        }}
      />
      {error && <span role="alert" className="text-xs text-destructive">{error}</span>}
    </>
  );
}

/** Placement yaw in degrees; refuses values outside ±360 and stores (-180, 180]. */
function YawInput({ value, onCommit, disabled }: { value: number; onCommit: (v: number) => void; disabled: boolean }) {
  const shown = String(Number(value.toFixed(1)));
  const [draft, setDraft] = useState(shown);
  const [error, setError] = useState("");
  useEffect(() => { setDraft(shown); setError(""); }, [shown]);
  const commit = (text: string) => {
    if (text === shown) return;
    const v = Number(text);
    if (!text.trim() || !Number.isFinite(v) || Math.abs(v) > 360) {
      setError("Yaw must be between -360° and 360°.");
      return;
    }
    setError("");
    const next = normalizeYaw(v);
    if (next !== value) onCommit(next);
    else setDraft(shown);
  };
  return (
    <>
      <Input
        aria-label="Yaw"
        inputMode="decimal"
        value={draft}
        disabled={disabled}
        aria-invalid={!!error}
        onChange={(e) => { setDraft(e.target.value); setError(""); }}
        onBlur={(e) => commit(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); e.currentTarget.blur(); }
          if (e.key === "Escape") { setDraft(shown); setError(""); }
        }}
      />
      {error && <span role="alert" className="text-xs text-destructive">{error}</span>}
    </>
  );
}

type Stage = "idle" | "checking" | "uploading" | "registering" | "done" | "failed" | "cancelled";
const STAGES: { id: Exclude<Stage, "idle" | "done" | "failed" | "cancelled">; label: string }[] = [
  { id: "checking", label: "Check file" },
  { id: "uploading", label: "Upload" },
  { id: "registering", label: "Register world" },
];

/** PUT the file with progress; resolves with the stored key. */
function putScan(file: File, onProgress: (fraction: number) => void, signal: AbortSignal) {
  return new Promise<{ key: string }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", `/api/worlds/scans/upload?filename=${encodeURIComponent(file.name)}`);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    const abort = () => xhr.abort();
    signal.addEventListener("abort", abort, { once: true });
    xhr.onloadend = () => signal.removeEventListener("abort", abort);
    xhr.timeout = 600_000;
    xhr.onabort = () => reject(new DOMException("Upload cancelled", "AbortError"));
    xhr.ontimeout = () => reject(new Error("The upload timed out. Retry it."));
    xhr.onload = () => {
      let body: { key?: unknown } = {};
      try { body = JSON.parse(xhr.responseText); } catch { /* report a readable failure below */ }
      if (xhr.status >= 200 && xhr.status < 300 && typeof body.key === "string" && body.key.length)
        resolve({ key: body.key });
      else reject(new Error(errorText(`${xhr.status}: ${xhr.responseText}`)));
    };
    xhr.onerror = () => reject(new Error("The upload was interrupted"));
    if (signal.aborted) { reject(new DOMException("Upload cancelled", "AbortError")); return; }
    xhr.send(file);
  });
}

export function ScanUpload({ scene, object, disabled }: { scene: Scene; object: SceneObject; disabled: boolean }) {
  const params = object.params as WorldParams;
  const [stage, setStage] = useState<Stage>("idle");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [capturedAt, setCapturedAt] = useState(params.capturedAt ?? "");
  const [location, setLocation] = useState(params.location ?? "");
  const [result, setResult] = useState<WorldParams | null>(params.source === "scan" && params.splatKey ? params : null);

  const active = useRef<AbortController | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const lastFile = useRef<File | null>(null);
  const stored = useRef<{ file: File; key: string } | null>(null);
  useEffect(() => () => { active.current?.abort(); active.current = null; }, []);
  async function upload(file: File) {
    if (active.current) return;
    const controller = new AbortController(); active.current = controller;
    lastFile.current = file;
    setError(""); setProgress(0); setStage("checking");
    try {
      const problem = scanFileProblem(file);
      if (problem) throw new Error(problem);
      let key = stored.current?.file === file ? stored.current.key : null;
      if (!key) {
        setStage("uploading");
        const uploaded = await putScan(file, setProgress, controller.signal);
        key = uploaded.key;
        stored.current = {file, key};
      }
      if (controller.signal.aborted || active.current !== controller) return;
      setStage("registering");
      const res = await apiRequest("POST", `/api/scenes/${scene.id}/worlds/scans`, {
        key, worldId: object.id, name: object.name,
        capturedAt: capturedAt || null, location: location || null,
      });
      if (active.current !== controller) return;
      setResult(((await res.json()) as SceneObject).params as WorldParams);
      setStage("done"); lastFile.current = null; stored.current = null;
    } catch (e) {
      if (active.current !== controller) return;
      if (controller.signal.aborted) setStage("cancelled");
      else { setError(errorText(e instanceof Error ? e.message : "Upload failed")); setStage("failed"); }
    } finally {
      if (active.current === controller) active.current = null;
    }
  }
  const index = STAGES.findIndex((s) => s.id === stage);
  const inFlight = stage === "uploading" || stage === "registering";
  const blocked = useRef(true);
  blocked.current = disabled || inFlight;
  useEffect(
    () =>
      registerShortcut({
        id: "world-upload-scan",
        label: "World: choose a scan file to upload",
        key: "u",
        enabled: () => !blocked.current,
        run: () => fileInput.current?.click(),
      }),
    [],
  );
  return (
    <div className="space-y-2 text-xs" data-testid="scan-upload">
      <div className="grid grid-cols-2 gap-2">
        <label>
          Capture date
          <Input type="date" aria-label="Capture date" value={capturedAt} onChange={(e) => setCapturedAt(e.target.value)} />
        </label>
        <label>
          Location
          <Input aria-label="Location" maxLength={200} value={location} onChange={(e) => setLocation(e.target.value)} />
        </label>
      </div>
      <p role="note" className="text-muted-foreground" data-testid="scan-local-note">
        Adding a splat file is local processing with no paid job. Local scans stay available after the World API
        retires.
      </p>
      <label
        className="block border border-dashed p-4 text-center cursor-pointer focus-within:ring-2 focus-within:ring-ring"
        data-testid="scan-drop-zone"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          const file = e.dataTransfer.files[0];
          if (file && !disabled && !inFlight) void upload(file);
        }}
      >
        Drop a splat file ({SPLAT_EXTENSIONS.join(", ")}), up to {LIMIT_MB} MB
        <input
          ref={fileInput}
          type="file"
          aria-label="Splat file"
          className="sr-only"
          disabled={disabled || inFlight}
          accept={SPLAT_EXTENSIONS.map((e) => `.${e}`).join(",")}
          onChange={(e) => e.target.files?.[0] && void upload(e.target.files[0])}
        />
      </label>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled || inFlight}
        aria-keyshortcuts="U"
        onClick={() => fileInput.current?.click()}
      >
        Choose file <kbd className="ml-2 text-muted-foreground">U</kbd>
      </Button>
      {stage !== "idle" && (
        <ol className="flex gap-2" aria-label="Upload stages">
          {STAGES.map((s, i) => (
            <li
              key={s.id}
              aria-current={s.id === stage ? "step" : undefined}
              className={
                stage === "done" || i < index
                  ? "text-emerald-500"
                  : s.id === stage
                    ? "text-primary"
                    : "text-muted-foreground"
              }
            >
              {s.label}
              {s.id === "uploading" && stage === "uploading" ? ` ${Math.round(progress * 100)}%` : ""}
            </li>
          ))}
        </ol>
      )}
      {stage === "uploading" && <>
        <progress className="w-full" max={1} value={progress} aria-label="Upload progress" />
        <Button variant="outline" size="sm" onClick={() => active.current?.abort()}>Cancel upload</Button>
      </>}
      {stage === "cancelled" && <p role="status">Upload cancelled. The world was not registered.</p>}
      {(stage === "failed" || stage === "cancelled") && lastFile.current && (
        <Button variant="outline" size="sm" disabled={disabled} onClick={() => { if (lastFile.current) void upload(lastFile.current); }}>Retry upload</Button>
      )}
      {error && (
        <p role="alert" className="text-destructive" data-testid="scan-error">
          {error}
        </p>
      )}
      {result && (
        <div className="border p-2" data-testid="scan-result" aria-label="Scan result">
          <p className="font-medium">{object.name}</p>
          <p>Captured {result.capturedAt ?? "—"} · {result.location ?? "location not given"}</p>
          <p>
            {result.pointCount === null ? "Point count not stated" : `${result.pointCount.toLocaleString()} points`}
            {result.byteSize !== null ? ` · ${formatBytes(result.byteSize)}` : ""}
          </p>
        </div>
      )}
    </div>
  );
}
