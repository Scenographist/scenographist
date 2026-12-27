import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { errorStatus, serverReason } from "@/lib/request-reason";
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
  /** What a save must name, so that it cannot replace a list nobody here has seen. */
  revision?: string;
}
type SavedList = { stops: ReviewViewpoint[]; revision?: string };

/** The same stops in the same order; one that was just saved here has no id yet. */
const same = (a: ReviewViewpoint[], b: ReviewViewpoint[]) =>
  a.length === b.length && a.every((v, i) => JSON.stringify({ ...v, id: v.id && b[i].id }) === JSON.stringify({ ...b[i], id: v.id && b[i].id }) && (!v.id || v.id === b[i].id));
/** The dock is low: what is said under the list would otherwise be out of sight. */
const showNew = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: "start" });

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
  // Always asked again: a list kept from earlier may have been changed since.
  const stops = useQuery<Stops>({ queryKey: key, refetchOnMount: "always" });
  const [draft, setDraft] = useState<ReviewViewpoint[]>([]);
  /** The saved list the draft was made from. */
  const [base, setBase] = useState<SavedList>({ stops: [] });
  const [state, setState] = useState<"idle" | "saving" | "failed">("idle");
  const [error, setError] = useState("");
  const [refused, setRefused] = useState(false);
  const [noView, setNoView] = useState(false);
  const section = useRef<HTMLElement>(null);
  /** A list that came in while something was being edited. */
  const waiting = useRef(false);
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
  const latest: SavedList = { stops: own.map(editable), revision: stops.data?.revision };
  const dirty = !same(draft, base.stops);
  const adopt = (list: SavedList) => {
    setDraft(list.stops);
    setBase(list);
  };
  // A list that comes in never takes away what somebody is still editing.
  useEffect(() => {
    if (!stops.data) return;
    waiting.current = dirty && !same(draft, latest.stops);
    if (!waiting.current) adopt(latest);
  }, [stops.data]); // eslint-disable-line react-hooks/exhaustive-deps
  // Once the edit is taken back, the list that came in is shown after all, but not under somebody's hands:
  // a field that goes away would send the next keys to Studio's shortcuts.
  const showWaiting = (focus: Element | null) => {
    if (dirty || !waiting.current || section.current?.contains(focus)) return;
    waiting.current = false;
    adopt(latest);
  };
  useEffect(() => showWaiting(document.activeElement), [dirty]); // eslint-disable-line react-hooks/exhaustive-deps
  const outdated = dirty && !!stops.data && latest.revision !== base.revision && !same(draft, latest.stops);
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
  async function save(revision = base.revision) {
    if (state === "saving") return;
    const sent = draft;
    setState("saving");
    setError("");
    try {
      const answer = await apiRequest("PUT", `/api/scenes/${sceneId}/viewpoints`, {
        takeId: takeId ?? null,
        revision,
        viewpoints: draft.map(({ id, ...v }) => (id ? { id, ...v } : v)),
      });
      const saved = (await answer.json()) as Omit<Stops, "cameras">;
      const kept = saved.viewpoints.filter((v) => (v.takeId ?? null) === (takeId ?? null)).map(editable);
      waiting.current = false;
      setBase({ stops: kept, revision: saved.revision });
      // What was typed while this was being saved is not in it.
      setDraft((now) => (now === sent ? kept : now));
      client.setQueryData<Stops>(key, (old) => ({ cameras: [], ...old, ...saved }));
      setState("idle");
    } catch (e) {
      setState("failed");
      setRefused(errorStatus(e) === 409);
      setError(e instanceof Error ? serverReason(e.message) : "Could not save the stops");
      // Refused as outdated, or no answer: see what is stored now. The draft stays.
      if ([409, undefined].includes(errorStatus(e))) await client.invalidateQueries({ queryKey: key });
    }
  }
  const go = (s: { id: string; position: Vec3; target: Vec3 }, i: number) =>
    onGoTo?.({ position: s.position, target: s.target, key: `${s.id || "new"}:${i}:${Date.now()}` });

  return (
    <section ref={section} onBlur={(e) => showWaiting(e.relatedTarget ?? document.activeElement)} tabIndex={-1} className="space-y-3 focus:outline-none" aria-label="Review stops" data-testid="viewpoint-editor">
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
          onClick={() => void save()}
          disabled={!dirty || outdated || state === "saving" || draft.some((v) => !v.name.trim())}
        >
          {state === "saving" ? "Saving…" : "Save stops"}
        </Button>
      </div>
      <p role="status" className="text-sm text-muted-foreground empty:hidden">
        {noView && "Open a 3D view first. The stop is saved from its camera."}
      </p>
      {outdated && (
        <div key={latest.revision} ref={showNew} role="alert" className="space-y-2 text-sm" data-testid="viewpoints-outdated">
          <p>
            The saved stops were changed somewhere else, so yours are not saved. They are still in the list above. Saved now:{" "}
            {latest.stops.map((v) => v.name).join(", ") || "no stops"}.
          </p>
          {state === "failed" && !refused && (
            <p ref={showNew} className="text-destructive">
              {error}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                adopt(latest);
                setState("idle");
                // This button goes away with the question.
                section.current?.focus();
              }}
            >
              Discard mine and load the saved stops
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                section.current?.focus({ preventScroll: true });
                void save(latest.revision);
              }}
              disabled={state === "saving" || draft.some((v) => !v.name.trim())}
            >
              Replace the saved stops with mine
            </Button>
          </div>
        </div>
      )}
      {state === "failed" && !outdated && dirty && (
        <p ref={showNew} role="alert" className="text-sm text-destructive">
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
