/**
 * #156: the Plan's zoom and centre, kept per scene for this visit. Plan is
 * rebuilt when the view, Field or the workspace changes; it opens where it was
 * left. 100% is the view a scene's Plan first opens at.
 */
import { useCallback, useRef, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { useShortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

export interface PlanView { zoom: number; x: number; z: number }

const views = new Map<string, PlanView>();
const listeners = new Set<() => void>();
export const planViews = {
  get: (sceneId: string) => views.get(sceneId),
  set(sceneId: string, view: PlanView) {
    views.set(sceneId, view);
    for (const fn of Array.from(listeners)) fn();
  },
  clear() {
    views.clear();
    for (const fn of Array.from(listeners)) fn();
  },
};
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};

/** The Plan zoom as a whole percentage; re-renders only when that changes. */
export function usePlanZoom(sceneId: string) {
  return useSyncExternalStore(subscribe, () => Math.round((views.get(sceneId)?.zoom ?? 1) * 100));
}

const STOPS = [0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8, 12, 16, 24, 32];
export const MIN_PLAN_ZOOM = STOPS[0], MAX_PLAN_ZOOM = STOPS[STOPS.length - 1];

/** The next round zoom in or out; a pinched value between two stops moves to its neighbour. */
export function zoomStep(zoom: number, direction: 1 | -1) {
  const beyond = direction > 0 ? STOPS.find((stop) => stop > zoom * 1.001) : [...STOPS].reverse().find((stop) => stop < zoom * 0.999);
  return beyond ?? (direction > 0 ? MAX_PLAN_ZOOM : MIN_PLAN_ZOOM);
}

/** The zoom at which the whole scene, with a small margin, is in a view this
 * many metres wide and high at 100%. */
export function fitZoom(bounds: { width: number; depth: number }, view: { width: number; height: number }) {
  const zoom = Math.min(view.width / (bounds.width * 1.1), view.height / (bounds.depth * 1.1));
  return Number.isFinite(zoom) && zoom > 0 ? Math.min(MAX_PLAN_ZOOM, Math.max(MIN_PLAN_ZOOM, zoom)) : 1;
}

/** Zoom out, the readout, zoom in and Fit. `hidden` keeps only the keys and
 * palette commands (Advanced, whose Plan can be a few dozen pixels high). */
export function PlanZoomControls({ sceneId, onStep, onFit, hidden = false, className }: {
  sceneId: string; onStep: (direction: 1 | -1) => void; onFit: () => void; hidden?: boolean; className?: string;
}) {
  const percent = usePlanZoom(sceneId);
  const live = useRef({ onStep, onFit });
  live.current = { onStep, onFit };
  const zoomIn = useCallback(() => live.current.onStep(1), []),
    zoomOut = useCallback(() => live.current.onStep(-1), []),
    fit = useCallback(() => live.current.onFit(), []);
  // Typed characters, as the registry matches them: - and = belong to part view.
  useShortcut({ id: "studio-plan-zoom-in", label: "Plan: zoom in", key: "+", run: zoomIn });
  useShortcut({ id: "studio-plan-zoom-out", label: "Plan: zoom out", key: "_", run: zoomOut });
  useShortcut({ id: "studio-plan-fit", label: "Plan: fit the scene", key: "0", run: fit });
  if (hidden) return null;
  const button = "h-full min-h-8 min-w-8 rounded-none px-2 text-xs max-lg:min-h-11 max-lg:min-w-11 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11";
  return (
    <div role="group" aria-label="Zoom" data-testid="plan-zoom"
      className={cn("z-10 inline-flex items-center divide-x overflow-hidden rounded-md border bg-background/95 font-mono text-xs", className)}>
      <Button size="sm" variant="ghost" type="button" className={button} aria-label="Zoom out" aria-keyshortcuts="_" disabled={percent <= MIN_PLAN_ZOOM * 100} onClick={zoomOut}><span aria-hidden>−</span></Button>
      <span className="min-w-12 px-1 text-center tabular-nums" aria-live="polite" data-testid="plan-zoom-readout">{percent}%</span>
      <Button size="sm" variant="ghost" type="button" className={button} aria-label="Zoom in" aria-keyshortcuts="Plus" disabled={percent >= MAX_PLAN_ZOOM * 100} onClick={zoomIn}><span aria-hidden>+</span></Button>
      <Button size="sm" variant="ghost" type="button" className={button} aria-keyshortcuts="0" onClick={fit}>Fit</Button>
    </div>
  );
}
