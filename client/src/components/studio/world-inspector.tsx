/**
 * World Inspector (#12): source, prompt, Draft or Final with the price in
 * credits and dollars before Generate, then point count, file size, collider,
 * exposure, tint and the clip box. The baked-lighting row is always shown and
 * cannot be dismissed.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { formatLength } from "@/lib/units";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Progress } from "@/components/ui/progress";
import type { Scene, SceneObject, SceneOp } from "@shared/scene";
import {
  BAKED_LIGHTING,
  formatBytes,
  MAX_SPLAT_BYTES,
  SPLAT_EXTENSIONS,
  type WorldParams,
  type WorldSource,
} from "@shared/world";
import { useSceneJobs } from "./dress";

interface WorldEstimate {
  unit: string;
  draft: { credits: number; usd: number; minutes: number };
  final: { credits: number; usd: number; minutes: number };
}
const SOURCES: { value: WorldSource; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "image", label: "Image" },
  { value: "panorama", label: "Panorama" },
  { value: "scan", label: "Scan upload" },
  { value: "blockout", label: "From blockout" },
];
const invalidateScene = (client: ReturnType<typeof useQueryClient>, sceneId: string) =>
  client.invalidateQueries({
    predicate: (q) =>
      (q.queryKey[0] === "/api/scenes" && q.queryKey[1] === sceneId) ||
      (typeof q.queryKey[0] === "string" && q.queryKey[0].startsWith(`/api/scenes/${sceneId}/`)),
  });

export function BakedLightingRow() {
  return (
    <p role="note" className="border-l-2 border-amber-400 bg-amber-400/10 p-2 text-xs">
      {BAKED_LIGHTING}
    </p>
  );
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
  const setParams = (change: Partial<WorldParams>) =>
    onEdit([{ type: "set params", id: object.id, params: { ...params, ...change } }]);
  const [source, setSource] = useState<WorldSource>(params.source);
  const [prompt, setPrompt] = useState(params.prompt ?? "");
  const [quality, setQuality] = useState(params.quality);
  const [referenceKey, setReferenceKey] = useState<string | null>(null);
  const client = useQueryClient();
  const estimate = useQuery<WorldEstimate>({ queryKey: [`/api/scenes/${scene.id}/worlds/estimate`], staleTime: 60_000 });
  const jobs = useSceneJobs(scene.id);
  const job = jobs.data?.jobs.find((j) => j.objectId === object.id && j.kind === "world" && !j.supersededBy);
  const generate = useMutation({
    mutationFn: async () =>
      (
        await apiRequest("POST", `/api/scenes/${scene.id}/worlds`, {
          source,
          quality,
          worldId: object.id,
          ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
          ...(referenceKey ? { referenceKey } : {}),
        })
      ).json(),
    onSettled: () => invalidateScene(client, scene.id),
  });
  const retry = useMutation({
    mutationFn: async (jobId: string) => (await apiRequest("POST", `/api/jobs/${jobId}/retry`, {})).json(),
    onSettled: () => invalidateScene(client, scene.id),
  });
  const upload = useMutation({
    mutationFn: async (file: File) => {
      const res = await fetch("/api/assets", {
        method: "POST",
        headers: { "Content-Type": file.type },
        body: file,
        credentials: "include",
      });
      if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? "Upload failed");
      return ((await res.json()) as { key: string }).key;
    },
    onSuccess: setReferenceKey,
  });

  const state = job?.status === "queued" || job?.status === "running" ? job.status : params.state;
  const price = estimate.data?.[quality];
  const needsImage = source === "image" || source === "panorama";
  const canGenerate =
    !disabled && !generate.isPending && (source === "text" ? !!prompt.trim() : needsImage ? !!referenceKey : true);
  const clip = params.clip;
  const number = (label: string, value: number, apply: (v: number) => void, step = 0.1) => (
    <label className="text-[11px]" key={label}>
      {label}
      <Input
        key={`${object.id}-${label}-${value}`}
        type="number"
        step={step}
        aria-label={label}
        defaultValue={value}
        disabled={disabled}
        onBlur={(e) => {
          const v = Number(e.target.value);
          if (Number.isFinite(v) && v !== value) apply(v);
        }}
      />
    </label>
  );

  return (
    <section aria-label="World" className="space-y-3 text-xs">
      <BakedLightingRow />
      <div role="radiogroup" aria-label="Source" className="flex flex-wrap gap-1">
        {SOURCES.map((s) => (
          <Button
            key={s.value}
            role="radio"
            aria-checked={source === s.value}
            size="sm"
            variant={source === s.value ? "secondary" : "ghost"}
            onClick={() => setSource(s.value)}
          >
            {s.label}
          </Button>
        ))}
      </div>

      {source === "scan" ? (
        <ScanUpload scene={scene} object={object} />
      ) : (
        <div className="space-y-2">
          <label className="block">
            Prompt{source === "blockout" ? " (the scene's boxes are sent as the layout)" : ""}
            <Textarea
              aria-label="World prompt"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="a city skyline at dusk around a rooftop terrace"
              maxLength={2000}
            />
          </label>
          {needsImage && (
            <label className="block">
              {source === "panorama" ? "Panorama" : "Image"}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp"
                aria-label={`${source} file`}
                className="block mt-1"
                onChange={(e) => e.target.files?.[0] && upload.mutate(e.target.files[0])}
              />
              {upload.isPending && <span role="status">Uploading…</span>}
              {upload.error && <span role="alert" className="text-destructive">{upload.error.message}</span>}
              {referenceKey && <span className="text-muted-foreground">Uploaded</span>}
            </label>
          )}
          <div role="radiogroup" aria-label="Quality" className="space-y-1">
            {(["draft", "final"] as const).map((q) => {
              const p = estimate.data?.[q];
              return (
                <label key={q} className="flex items-center gap-2">
                  <input type="radio" name={`quality-${object.id}`} checked={quality === q} onChange={() => setQuality(q)} />
                  <span className="capitalize w-12">{q}</span>
                  <span className="text-muted-foreground">
                    {p ? `${p.credits} ${estimate.data!.unit} · $${p.usd.toFixed(2)} · ~${p.minutes} min` : estimate.isLoading ? "pricing…" : "no price"}
                  </span>
                </label>
              );
            })}
          </div>
          <p className="font-mono text-muted-foreground" role="status">
            {price ? `Estimate · ${price.credits} ${estimate.data!.unit} ($${price.usd.toFixed(2)})` : "Estimate unavailable · no price configured"}
          </p>
          <Button size="sm" disabled={!canGenerate} onClick={() => generate.mutate()}>
            Generate {quality === "final" ? "Final" : "Draft"} world
          </Button>
          {generate.error && (
            <p role="alert" className="text-destructive">
              {generate.error.message}
            </p>
          )}
        </div>
      )}

      {(state === "queued" || state === "running") && (
        <div role="status" className="space-y-1">
          <p>{state === "queued" ? "Queued" : `Generating · ${job?.progress ?? 0}%`}</p>
          <Progress value={job?.progress ?? 0} />
        </div>
      )}
      {state === "failed" && (
        <div role="alert" className="border border-destructive p-2 space-y-2">
          <p>Generation failed: {params.error ?? job?.error ?? "unknown reason"}</p>
          {job && (
            <Button size="sm" variant="outline" disabled={retry.isPending} onClick={() => retry.mutate(job.id)}>
              Retry
            </Button>
          )}
        </div>
      )}

      {params.state === "succeeded" && (
        <div className="space-y-2 border-t pt-2">
          <dl className="grid grid-cols-2 gap-1">
            <dt className="text-muted-foreground">Points</dt>
            <dd>{params.pointCount !== null ? params.pointCount.toLocaleString() : "not stated"}</dd>
            <dt className="text-muted-foreground">File size</dt>
            <dd>{params.byteSize !== null ? formatBytes(params.byteSize) : "unknown"}</dd>
            <dt className="text-muted-foreground">Format</dt>
            <dd>{params.splatFormat ?? "—"}</dd>
            {params.capturedAt && (
              <>
                <dt className="text-muted-foreground">Captured</dt>
                <dd>{params.capturedAt}</dd>
              </>
            )}
            {params.location && (
              <>
                <dt className="text-muted-foreground">Location</dt>
                <dd>{params.location}</dd>
              </>
            )}
          </dl>
          {params.colliderKey && (
            <label className="flex items-center gap-2">
              <Switch
                aria-label="Show collider"
                checked={params.showCollider}
                disabled={disabled}
                onCheckedChange={(v) => setParams({ showCollider: v })}
              />
              Show collider
            </label>
          )}
          <label className="block">
            Exposure · {params.exposure > 0 ? "+" : ""}
            {params.exposure.toFixed(1)} stops (splat only)
            <input
              type="range"
              aria-label="Exposure"
              min={-4}
              max={4}
              step={0.1}
              defaultValue={params.exposure}
              disabled={disabled}
              className="w-full"
              onPointerUp={(e) => setParams({ exposure: Number((e.target as HTMLInputElement).value) })}
              onKeyUp={(e) => setParams({ exposure: Number((e.target as HTMLInputElement).value) })}
            />
          </label>
          <label className="flex items-center gap-2">
            Tint (splat only)
            <input
              type="color"
              aria-label="Tint"
              value={params.tint}
              disabled={disabled}
              onChange={(e) => setParams({ tint: e.target.value })}
            />
          </label>
        </div>
      )}

      <fieldset className="border-t pt-2 space-y-2" disabled={disabled}>
        <legend>Clip box · metres</legend>
        {clip ? (
          <>
            <p className="text-muted-foreground">
              {formatLength(clip.size.width)} × {formatLength(clip.size.depth)} × {formatLength(clip.size.height)}
            </p>
            <div className="grid grid-cols-3 gap-2">
              {(["x", "y", "z"] as const).map((axis) =>
                number(`Clip centre ${axis}`, clip.centre[axis], (v) =>
                  setParams({ clip: { ...clip, centre: { ...clip.centre, [axis]: v } } }),
                ),
              )}
              {(["width", "depth", "height"] as const).map((axis) =>
                number(`Clip ${axis}`, clip.size[axis], (v) => {
                  if (v > 0) setParams({ clip: { ...clip, size: { ...clip.size, [axis]: v } } });
                }),
              )}
            </div>
            <Button size="sm" variant="ghost" onClick={() => setParams({ clip: null })}>
              Remove clip box
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            variant="outline"
            onClick={() =>
              setParams({
                clip: {
                  centre: { x: 0, y: scene.bounds.height / 2, z: 0 },
                  size: { width: scene.bounds.width * 2, depth: scene.bounds.depth * 2, height: scene.bounds.height },
                },
              })
            }
          >
            Add clip box around the set
          </Button>
        )}
      </fieldset>
    </section>
  );
}

type Stage = "idle" | "checking" | "uploading" | "registering" | "done" | "failed";
const STAGE_LABELS: Record<Stage, string> = {
  idle: "",
  checking: "Checking file",
  uploading: "Uploading splat",
  registering: "Adding to scene",
  done: "Done",
  failed: "Failed",
};

/** XHR for upload progress; fetch has no upload progress events. */
function putWithProgress(url: string, file: File, onProgress: (fraction: number) => void) {
  return new Promise<{ key: string; size: number }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(e.loaded / e.total);
    xhr.onload = () => {
      let body: { key?: string; size?: number; error?: string } = {};
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        /* not JSON */
      }
      if (xhr.status >= 200 && xhr.status < 300 && body.key) resolve({ key: body.key, size: body.size ?? file.size });
      else reject(new Error(body.error ?? `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error("Upload failed: network error"));
    xhr.send(file);
  });
}

/** Scan upload: file drop, named stages with progress, and a result card. */
export function ScanUpload({ scene, object }: { scene: Scene; object: SceneObject }) {
  const params = object.params as WorldParams;
  const [stage, setStage] = useState<Stage>("idle");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [capturedAt, setCapturedAt] = useState(params.capturedAt ?? "");
  const [location, setLocation] = useState(params.location ?? "");
  const [dragging, setDragging] = useState(false);
  const client = useQueryClient();
  const limit = `Splat files can be at most ${MAX_SPLAT_BYTES / 1024 / 1024} MB`;

  const start = async (file: File) => {
    setError(null);
    setProgress(0);
    setStage("checking");
    const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
    if (!(SPLAT_EXTENSIONS as readonly string[]).includes(extension)) {
      setStage("failed");
      setError(`Choose a splat file: ${SPLAT_EXTENSIONS.join(", ")}`);
      return;
    }
    if (file.size > MAX_SPLAT_BYTES) {
      setStage("failed");
      setError(`${file.name} is ${formatBytes(file.size)}. ${limit}.`);
      return;
    }
    try {
      setStage("uploading");
      const uploaded = await putWithProgress(
        `/api/worlds/scans/upload?filename=${encodeURIComponent(file.name)}`,
        file,
        setProgress,
      );
      setStage("registering");
      await apiRequest("POST", `/api/scenes/${scene.id}/worlds/scans`, {
        key: uploaded.key,
        worldId: object.id,
        name: object.name === "World" ? file.name.replace(/\.[^.]+$/, "") : object.name,
        capturedAt: capturedAt || null,
        location: location || null,
      });
      setStage("done");
      void invalidateScene(client, scene.id);
    } catch (e) {
      setStage("failed");
      setError(e instanceof Error ? e.message : "Upload failed");
    }
  };

  const stages: Stage[] = ["checking", "uploading", "registering", "done"];
  const busy = stage === "checking" || stage === "uploading" || stage === "registering";
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        <label>
          Capture date
          <Input type="date" aria-label="Capture date" value={capturedAt} onChange={(e) => setCapturedAt(e.target.value)} />
        </label>
        <label>
          Location
          <Input aria-label="Location" value={location} maxLength={200} onChange={(e) => setLocation(e.target.value)} />
        </label>
      </div>
      <label
        className={`block border border-dashed p-4 text-center cursor-pointer ${dragging ? "border-primary bg-primary/10" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const file = e.dataTransfer.files[0];
          if (file && !busy) void start(file);
        }}
      >
        Drop a splat file ({SPLAT_EXTENSIONS.join(", ")}, up to {MAX_SPLAT_BYTES / 1024 / 1024} MB) or choose one
        <input
          type="file"
          aria-label="Splat file"
          accept={SPLAT_EXTENSIONS.map((e) => `.${e}`).join(",")}
          className="sr-only"
          disabled={busy}
          onChange={(e) => e.target.files?.[0] && void start(e.target.files[0])}
        />
      </label>
      {stage !== "idle" && (
        <div className="space-y-1">
          <ol aria-label="Upload stages" className="flex gap-3">
            {stages.map((s) => (
              <li
                key={s}
                aria-current={stage === s ? "step" : undefined}
                className={stage === s ? "font-semibold" : stages.indexOf(s) < stages.indexOf(stage) ? "text-muted-foreground line-through" : "text-muted-foreground"}
              >
                {STAGE_LABELS[s]}
              </li>
            ))}
          </ol>
          {stage === "uploading" && <Progress aria-label="Upload progress" value={Math.round(progress * 100)} />}
        </div>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {stage === "done" && (
        <article aria-label="Scan result" className="border p-2 space-y-1">
          <p className="font-semibold">Scan added to the World group</p>
          <p>Captured {capturedAt || "date not given"}</p>
          <p>{location || "Location not given"}</p>
        </article>
      )}
    </div>
  );
}
