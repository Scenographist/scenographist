/**
 * #22 Deliverable 1: "From image" in Blockout mode. Upload one PNG, JPEG or
 * WebP, show the cost line and wait for confirmation, start the layout job,
 * then review the proposed grey primitives beside the source image. Apply
 * sends only the checked ids; the server rebuilds geometry and tags it
 * "visual only". Discard writes nothing. Before an image is chosen the panel is
 * one folded row, so the scene keeps the height; every later step shows open.
 */
import { assetUrl } from "@/components/lens/common";
import { useEffect, useId, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import type { Scene, SceneViolation } from "@shared/scene";
import { IMAGE_LAYOUT_NOTICE } from "@shared/image-layout";
import { CostLine } from "@/components/ui/cost-line";
import { ProvenanceTag } from "@/components/ui/provenance-tag";
import { Button } from "@/components/ui/button";
import { registerShortcut } from "@/lib/shortcuts";
import { formatLength } from "@/lib/units";
import { postAsset } from "@/lib/post-asset";
import { registerModePanel } from "./mode-panels";

interface Proposed {
  sourceId: string;
  objectId: string;
  name: string;
  size: { width: number; depth: number; height: number };
  confidence: number | null;
  /** #31: reconstructed mesh from the layout host, if any. */
  asset?: string | null;
  state: "ok" | "flagged" | "refused";
  violations: SceneViolation[];
}
type State =
  | { step: "empty" }
  | { step: "uploading" }
  | { step: "confirm"; key: string; preview: string; price?: Estimate["price"]; configured?: boolean; pricing?: boolean; changed?: string }
  | { step: "working"; key: string; preview: string; jobId?: string }
  | { step: "done"; preview: string; jobId: string; objects: Proposed[] }
  | { step: "failed"; message: string; preview?: string };

/** GET /api/scenes/:id/image-layouts/estimate: price is null until a row exists (#9). */
interface Estimate {
  configured: boolean;
  price: { credits: number; minutes: number } | null;
  unit: string;
}

const ACCEPT = ["image/png", "image/jpeg", "image/webp"];

async function errorText(res: Response) {
  try {
    return ((await res.json()) as { error?: string }).error ?? res.statusText;
  } catch {
    return res.statusText;
  }
}

/**
 * The job this tab is waiting for, so that a reload or another mode does not lose
 * it and invite a second one. The server checks the owner on every request.
 */
const jobSlot = (sceneId: string) => `scenographist:image-layout:${sceneId}`;
function keepJob(sceneId: string, job: { jobId: string; key: string } | null) {
  try {
    if (job) sessionStorage.setItem(jobSlot(sceneId), JSON.stringify(job));
    else sessionStorage.removeItem(jobSlot(sceneId));
  } catch { /* Storage is off. After a reload only the render queue shows the job. */ }
}
function keptJob(sceneId: string): State {
  try {
    const { jobId, key } = JSON.parse(sessionStorage.getItem(jobSlot(sceneId)) ?? "{}") as { jobId?: unknown; key?: unknown };
    if (typeof jobId === "string" && typeof key === "string") return { step: "working", key, preview: assetUrl(key), jobId };
  } catch { /* As above. */ }
  return { step: "empty" };
}

/** Keyed by scene, so a job never shows in, or is applied to, another one. */
export function FromImage({ scene }: { scene: Scene }) {
  return <SceneFromImage key={scene.id} scene={scene} />;
}

function SceneFromImage({ scene }: { scene: Scene }) {
  const client = useQueryClient();
  const [state, setState] = useState<State>(() => keptJob(scene.id));
  const [note, setNote] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [applyError, setApplyError] = useState<SceneViolation[] | string | null>(null);
  const [unfolded, setUnfolded] = useState(false);
  const disclosure = useRef<HTMLButtonElement>(null);
  const contentId = useId();
  const foldable = state.step === "empty", open = !foldable || unfolded;
  useEffect(() => registerShortcut({
    id: "blockout-from-image", label: "Blockout: open From image", key: "", enabled: () => !!disclosure.current,
    // After the palette closes and has put focus back.
    run: () => { setUnfolded(true); requestAnimationFrame(() => disclosure.current?.focus()); },
  }), []);

  async function upload(file: File) {
    if (!ACCEPT.includes(file.type))
      return setState({ step: "failed", message: "Use a PNG, JPEG or WebP image." });
    setState({ step: "uploading" });
    const res = await postAsset(file, file.type).catch(() => null);
    const unfinished: State = { step: "failed", message: "The upload did not finish. Check the connection and try again." };
    if (!res) return setState(unfinished);
    if (!res.ok) return setState({ step: "failed", message: await errorText(res) });
    // A reply cut short, or not ours, must not leave the panel on "Uploading".
    const key = ((await res.json().catch(() => null)) as { key?: string } | null)?.key;
    if (!key) return setState(unfinished);
    // The stored picture, as the server will read it, not the local file.
    const preview = assetUrl(key);
    await confirm(key, preview);
  }

  /** Show the picture with the price as it is now. Nothing can be started before it is known. */
  async function confirm(key: string, preview: string, changed?: string) {
    setState({ step: "confirm", key, preview, pricing: true, changed });
    const est = await fetch(`/api/scenes/${scene.id}/image-layouts/estimate`, { credentials: "include" }).catch(() => null);
    const known = est?.ok ? ((await est.json().catch(() => null)) as Estimate | null) : null;
    setState((s) => (s.step === "confirm" && s.key === key ? { ...s, pricing: false, price: known?.price ?? null, configured: known?.configured } : s));
  }

  async function start(key: string, preview: string, credits: number) {
    setState({ step: "working", key, preview });
    setNote(null);
    const res = await fetch(`/api/scenes/${scene.id}/image-layouts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // A new id every time: a lost answer sends the person to the queue, not to a second press.
      body: JSON.stringify({ assetKey: key, confirm: { credits, operationId: crypto.randomUUID() } }),
      credentials: "include",
    }).catch(() => null);
    // The job may exist. Starting another could run, and cost, twice.
    const unknown: State = { step: "failed", preview, message: "The answer did not arrive, so the job may have started. Check the render queue before you try again." };
    if (!res) return setState(unknown);
    if (res.status === 503)
      return setState({
        step: "failed",
        preview,
        message: `${await errorText(res)}. Nothing was run and nothing was charged.`,
      });
    if (!res.ok) {
      const reason = ((await res.clone().json().catch(() => null)) as { details?: { reason?: string } } | null)?.details?.reason;
      const message = await errorText(res);
      // The picture stays: only the price has to be read and confirmed again.
      return reason === "price_changed" ? confirm(key, preview, message) : setState({ step: "failed", preview, message });
    }
    const jobId = ((await res.json().catch(() => null)) as { jobId?: string } | null)?.jobId;
    if (!jobId) return setState(unknown);
    // Here and not only in the effect: the panel may have closed meanwhile.
    keepJob(scene.id, { jobId, key });
    setState({ step: "working", key, preview, jobId });
  }

  const jobId = state.step === "working" ? state.jobId : undefined;
  useEffect(() => {
    // A finished layout stays reachable until it is applied or discarded.
    if (state.step === "empty" || state.step === "failed") keepJob(scene.id, null);
  }, [state.step, scene.id]);
  useEffect(() => {
    if (!jobId || state.step !== "working") return;
    let stop = false, timer: ReturnType<typeof setTimeout> | undefined;
    const preview = state.preview;
    const again = (ms: number) => { timer = setTimeout(poll, ms); };
    const poll = async () => {
      const res = await fetch(`/api/scenes/${scene.id}/image-layouts/${jobId}`, { credentials: "include" }).catch(() => null);
      const body = res?.ok ? ((await res.json().catch(() => null)) as { status: string; error: string | null; objects: Proposed[] } | null) : null;
      if (stop) return;
      if (res && res.status >= 400 && res.status < 500) {
        const message = await errorText(res);
        return stop ? undefined : setState({ step: "failed", preview, message });
      }
      if (!body) {
        // Not an answer about the job, which is still running or finished.
        setNote("Cannot reach the server. Still checking.");
        return again(5000);
      }
      setNote(null);
      if (body.status === "succeeded") {
        setChecked(new Set(body.objects.filter((o) => o.state !== "refused").map((o) => o.sourceId)));
        setState({ step: "done", preview, jobId, objects: body.objects });
      } else if (body.status === "queued" || body.status === "running") again(2000);
      // Any other status is final. The queue page can stop this job too (#159).
      else setState({ step: "failed", preview, message: body.error ?? (body.status === "failed" ? "The layout job failed." : `The layout job was ${body.status}.`) });
    };
    void poll();
    return () => {
      stop = true;
      clearTimeout(timer);
    };
  }, [jobId, scene.id]);

  async function cancel(id: string, preview: string) {
    const res = await fetch(`/api/scenes/${scene.id}/image-layouts/${id}/cancel`, { method: "POST", credentials: "include" }).catch(() => null);
    // 409: it had already ended, and the next check shows how. A finished layout must not be hidden by a late cancel.
    if (res?.status === 409) return;
    if (!res || res.status >= 500) return setNote("The cancel was not confirmed. Still checking.");
    const message = res.ok ? "Cancelled. A host job that had started may still be charged." : await errorText(res);
    setState((s) => (s.step === "working" && s.jobId === id ? { step: "failed", preview, message } : s));
  }

  async function apply(id: string) {
    setApplyError(null);
    const res = await fetch(`/api/scenes/${scene.id}/image-layouts/${id}/apply`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseRevision: scene.revision, objectIds: Array.from(checked) }),
      credentials: "include",
    });
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string; details?: SceneViolation[] };
      return setApplyError(Array.isArray(body.details) ? body.details : body.error ?? "Apply refused");
    }
    await client.invalidateQueries({ queryKey: ["/api/scenes", scene.id] });
    setState({ step: "empty" });
  }

  return (
    <section
      aria-label="From image"
      className="space-y-2 text-xs font-mono"
      // The whole panel takes a dropped image, so the folded row does too.
      onDragOver={(e) => foldable && e.preventDefault()}
      onDrop={(e) => {
        if (!foldable) return;
        e.preventDefault();
        const file = e.dataTransfer.files[0];
        if (file) void upload(file);
      }}
    >
      <h2 className="uppercase tracking-wider">
        {foldable ? (
          <button
            ref={disclosure}
            type="button"
            aria-expanded={open}
            aria-controls={contentId}
            className="flex min-h-8 w-full items-center gap-2 uppercase tracking-wider focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 [@media(pointer:coarse)]:min-h-11"
            onClick={() => setUnfolded(!unfolded)}
          >
            <ChevronRight aria-hidden className={`size-3 ${open ? "rotate-90" : ""}`} />
            From image
          </button>
        ) : (
          "From image"
        )}
      </h2>
      <div id={contentId} hidden={!open} className="space-y-2">
        <p className="text-muted-foreground">{IMAGE_LAYOUT_NOTICE}</p>
        {foldable && (
          <label className="block border border-dashed p-4 text-center cursor-pointer focus-within:outline focus-within:outline-2">
            Drop one reference image, or choose a file
            <input
              type="file"
              aria-label="Reference image"
              accept={ACCEPT.join(",")}
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void upload(file);
              }}
            />
          </label>
        )}
      </div>
      {state.step === "uploading" && <p role="status">Uploading the image…</p>}
      {state.step === "confirm" && (
        <div className="space-y-2">
          <img src={state.preview} alt="Reference" className="max-h-32" />
          {state.changed && <p role="alert">{state.changed}</p>}
          {state.price ? (
            <CostLine state="known" amount={state.price.credits} unit="credits" />
          ) : state.pricing ? (
            <CostLine state="estimating" />
          ) : (
            <CostLine
              state="unavailable"
              // No host at all is a different gap from a host without a price (#31).
              unavailableReason={state.configured === false ? "no image-to-layout host is set up" : undefined}
            />
          )}
          <div className="flex gap-2">
            <Button size="sm" disabled={!state.price} onClick={() => state.price && void start(state.key, state.preview, state.price.credits)}>
              Make blockout
            </Button>
            {!state.price && !state.pricing && (
              <Button size="sm" variant="outline" onClick={() => void confirm(state.key, state.preview)}>
                Check the price again
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={() => setState({ step: "empty" })}>
              Cancel
            </Button>
          </div>
        </div>
      )}
      {state.step === "working" && (
        <div className="space-y-2">
          <p role="status">Reading the image into objects…</p>
          {note && <p role="status">{note}</p>}
          {state.jobId && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => void cancel(state.jobId!, state.preview)}
            >
              Cancel job
            </Button>
          )}
        </div>
      )}
      {state.step === "failed" && (
        <div role="alert" className="space-y-2">
          <p>{state.message}</p>
          <Button size="sm" variant="outline" onClick={() => setState({ step: "empty" })}>
            Start over
          </Button>
        </div>
      )}
      {state.step === "done" && (
        <div className="flex gap-3">
          <img src={state.preview} alt="Reference" className="max-h-40 w-1/3 object-contain" />
          <div className="flex-1 space-y-1">
            <ul>
              {state.objects.map((o) => (
                <li key={o.sourceId} className={`flex items-center gap-2 ${o.state === "flagged" ? "text-amber-500" : ""}`}>
                  <input
                    type="checkbox"
                    aria-label={`Include ${o.name}`}
                    disabled={o.state === "refused"}
                    checked={checked.has(o.sourceId)}
                    onChange={(e) => {
                      const next = new Set(checked);
                      if (e.target.checked) next.add(o.sourceId);
                      else next.delete(o.sourceId);
                      setChecked(next);
                    }}
                  />
                  <span className="inline-block h-3 w-3 bg-zinc-500" aria-hidden />
                  <span className="flex-1">{o.name}</span>
                  {o.asset && <span data-testid={`mesh-${o.sourceId}`}>3D mesh</span>}
                  <span>
                    {formatLength(o.size.width)} × {formatLength(o.size.depth)} × {formatLength(o.size.height)}
                  </span>
                  <ProvenanceTag value="visual only" />
                  {o.violations.length > 0 && <span title={o.violations.map((v) => v.message).join("; ")}>{o.state}</span>}
                </li>
              ))}
            </ul>
            {applyError && (
              <div role="alert">
                {typeof applyError === "string"
                  ? applyError
                  : applyError.map((v, i) => <p key={i}>{v.code}: {v.message}</p>)}
              </div>
            )}
            <div className="flex gap-2">
              <Button size="sm" disabled={!checked.size} onClick={() => apply(state.jobId)}>
                Apply {checked.size}
              </Button>
              <Button size="sm" variant="outline" onClick={() => setState({ step: "empty" })}>
                Discard
              </Button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

let disposeFromImage: (() => void) | null = null;
/** Register "From image" as a Blockout panel for every discipline. Idempotent. */
export function registerFromImagePanel() {
  if (!disposeFromImage)
    disposeFromImage = registerModePanel({
      id: "blockout-from-image",
      mode: "Blockout",
      disciplines: ["stage", "film", "game", "architecture", "interior"],
      component: FromImage,
    });
  return disposeFromImage;
}
