import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { serverReason } from "@/lib/request-reason";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { CameraPose } from "@/components/studio/viewport";

type Vec3 = { x: number; y: number; z: number };
export interface ReviewViewpoint {
  id: string;
  name: string;
  position: Vec3;
  target: Vec3;
  fov: number | null;
}
interface CameraStop {
  id: string;
  name: string;
  position: Vec3;
  target: Vec3;
  fov: number;
}
interface Stops {
  viewpoints: (ReviewViewpoint & { takeId?: string | null })[];
  cameras: CameraStop[];
}

/**
 * Guided review stops (#19) for one take, edited in Studio. Stops saved with a
 * take apply to links for that take only; with no take they apply to every
 * take. Film-lens cameras (#15) in the take are listed as stops too and are
 * edited by moving the camera, not here.
 *
 * Studio mounts it with the current orbit pose (`camera`) so "Add this view"
 * stores what the owner is looking at, and `onGoTo` to preview a stop.
 */
export function ViewpointEditor({
  sceneId,
  takeId,
  camera,
  onGoTo,
}: {
  sceneId: string;
  takeId?: string | null;
  camera: () => CameraPose | null;
  onGoTo?: (pose: CameraPose & { key: string }) => void;
}) {
  const client = useQueryClient();
  const key = [`/api/scenes/${sceneId}/viewpoints${takeId ? `?takeId=${encodeURIComponent(takeId)}` : ""}`];
  const stops = useQuery<Stops>({ queryKey: key });
  const [draft, setDraft] = useState<ReviewViewpoint[]>([]);
  const [state, setState] = useState<"idle" | "saving" | "failed">("idle");
  const [error, setError] = useState("");
  const [noView, setNoView] = useState(false);
  // Only this take's own stops are edited here; scene-wide ones are shown below.
  const own = (stops.data?.viewpoints ?? []).filter((v) => (v.takeId ?? null) === (takeId ?? null));
  const shared = (stops.data?.viewpoints ?? []).filter((v) => (v.takeId ?? null) !== (takeId ?? null));
  const editable = (v: ReviewViewpoint): ReviewViewpoint => ({
    id: v.id,
    name: v.name,
    position: v.position,
    target: v.target,
    fov: v.fov ?? null,
  });
  useEffect(() => setDraft(own.map(editable)), [stops.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = JSON.stringify(draft) !== JSON.stringify(own.map(editable));
  const move = (i: number, d: number) =>
    setDraft((list) => {
      const j = i + d;
      if (j < 0 || j >= list.length) return list;
      const next = [...list];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  function add() {
    const pose = camera();
    // The plan has no camera to keep, and on a narrow screen it may be the only view so far.
    setNoView(!pose);
    if (!pose) return;
    setDraft((list) => [
      ...list,
      { id: "", name: `Stop ${list.length + 1}`, position: pose.position, target: pose.target, fov: null },
    ]);
  }
  async function save() {
    setState("saving");
    setError("");
    try {
      await apiRequest("PUT", `/api/scenes/${sceneId}/viewpoints`, {
        takeId: takeId ?? null,
        viewpoints: draft.map(({ id, ...v }) => (id ? { id, ...v } : v)),
      });
      await client.invalidateQueries({ queryKey: key });
      setState("idle");
    } catch (e) {
      setState("failed");
      setError(e instanceof Error ? serverReason(e.message) : "Could not save the stops");
    }
  }
  const go = (s: { id: string; position: Vec3; target: Vec3 }, i: number) =>
    onGoTo?.({ position: s.position, target: s.target, key: `${s.id || "new"}:${i}:${Date.now()}` });

  return (
    <section className="space-y-3" aria-label="Review stops" data-testid="viewpoint-editor">
      <p className="text-xs text-muted-foreground">
        Reviewers step through these in order{takeId ? " on links to this take" : " on every link"}.
      </p>
      {stops.isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
      <ol className="space-y-2">
        {draft.map((v, i) => (
          <li key={`${v.id}-${i}`} className="flex items-center gap-1" data-testid="viewpoint-row">
            <Label className="sr-only" htmlFor={`vp-${i}`}>
              Stop {i + 1} name
            </Label>
            <Input
              id={`vp-${i}`}
              className="h-8"
              value={v.name}
              maxLength={120}
              onChange={(e) => setDraft((list) => list.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
            />
            <Button size="sm" variant="ghost" aria-label={`Look from ${v.name}`} onClick={() => go(v, i)}>
              View
            </Button>
            <Button size="sm" variant="ghost" aria-label={`Move ${v.name} up`} disabled={i === 0} onClick={() => move(i, -1)}>
              ↑
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Move ${v.name} down`}
              disabled={i === draft.length - 1}
              onClick={() => move(i, 1)}
            >
              ↓
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`Remove ${v.name}`}
              onClick={() => setDraft((list) => list.filter((_, j) => j !== i))}
            >
              ×
            </Button>
          </li>
        ))}
      </ol>
      <div className="flex gap-2">
        <Button size="sm" variant="outline" onClick={add} disabled={draft.length >= 50}>
          Add this view
        </Button>
        <Button
          size="sm"
          onClick={save}
          disabled={!dirty || state === "saving" || draft.some((v) => !v.name.trim())}
        >
          {state === "saving" ? "Saving…" : "Save stops"}
        </Button>
      </div>
      <p role="status" className="text-sm text-muted-foreground empty:hidden">
        {noView && "Open a 3D view first. The stop is saved from its camera."}
      </p>
      {state === "failed" && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {(shared.length > 0 || (stops.data?.cameras.length ?? 0) > 0) && (
        <div className="space-y-1">
          <h4 className="text-xs font-medium text-muted-foreground">Also shown to reviewers</h4>
          <ul className="space-y-1 text-sm">
            {shared.map((v, i) => (
              <li key={v.id}>
                <button type="button" className="underline-offset-2 hover:underline" onClick={() => go(v, i)}>
                  {v.name}
                </button>{" "}
                <span className="text-xs text-muted-foreground">every take</span>
              </li>
            ))}
            {stops.data?.cameras.map((c, i) => (
              <li key={c.id}>
                <button type="button" className="underline-offset-2 hover:underline" onClick={() => go(c, i)}>
                  {c.name}
                </button>{" "}
                <span className="text-xs text-muted-foreground">camera</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
