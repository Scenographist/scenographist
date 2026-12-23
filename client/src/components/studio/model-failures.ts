/**
 * Models that could not be loaded, shared by every view of the open scene: two
 * views of one scene fail for the same files, so one of them carries the
 * notice, and the object lists mark the same rows in words (#543).
 */
import { useEffect, useRef, useSyncExternalStore } from "react";

export interface ModelFailure { id: string; name: string; asset: string; message: string }

/** The words beside the object's name in a list. */
export const MODEL_FAILED = "model not loaded";

/** These keep the same array when nothing changed, so a rebuild does not redraw or re-announce the notice. */
export function withFailure(failures: ModelFailure[], failure: ModelFailure): ModelFailure[] {
  const shown = { ...failure, message: failure.message === "Asset HTTP 404" ? "model file is missing" : failure.message };
  const at = failures.findIndex((f) => f.id === failure.id);
  if (at < 0) return [...failures, shown];
  if (JSON.stringify(failures[at]) === JSON.stringify(shown)) return failures;
  return failures.map((f, i) => (i === at ? shown : f));
}
export function withoutFailure(failures: ModelFailure[], id: string): ModelFailure[] {
  return failures.some((f) => f.id === id) ? failures.filter((f) => f.id !== id) : failures;
}
/** Drop failures whose object is gone or now uses another file. */
export function stillWanted(failures: ModelFailure[], assets: ReadonlyMap<string, string>): ModelFailure[] {
  const kept = failures.filter((f) => assets.get(f.id) === f.asset);
  return kept.length === failures.length ? failures : kept;
}

/** Views with a failure, in the order they reported it. */
const views = new Map<object, ModelFailure[]>();
/** Object id to the file that failed. Outlives the view: on a phone the list
 * takes the view's place. A later load of the object clears it. */
const marks = new Map<string, string>();
const listeners = new Set<() => void>();
let version = 0;
function report(view: object, failures: ModelFailure[]) {
  // Only a change in what is said redraws the views: React can hand the same
  // failures over in a new array, and redrawing for that would never end.
  if (JSON.stringify(failures) === JSON.stringify(views.get(view) ?? [])) return;
  if (failures.length) views.set(view, failures);
  else views.delete(view);
  for (const failure of failures) marks.set(failure.id, failure.asset);
  publish();
}
function publish() {
  version++;
  for (const listener of Array.from(listeners)) listener();
}
/** This file loaded for the object. A take can draw an older one, which says nothing about the current file. */
export function modelLoaded(id: string, asset: string) {
  if (marks.get(id) !== asset) return;
  marks.delete(id);
  publish();
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => void listeners.delete(listener); };
const getVersion = () => version;

/** Report a view's failures; true for the one view that shows the notice. A
 * view apart from the open scene, such as a take, always shows its own. */
export function useModelFailureNotice(failures: ModelFailure[], apart: boolean): boolean {
  const view = useRef({}).current;
  useSyncExternalStore(subscribe, getVersion);
  useEffect(() => { report(view, apart ? [] : failures); }, [view, failures, apart]);
  useEffect(() => () => report(view, []), [view]);
  return apart || views.keys().next().value === view;
}

/** Whether this object's current model could not be loaded when last tried. */
export function useFailedModels(): (object: { id: string; asset: string | null }) => boolean {
  useSyncExternalStore(subscribe, getVersion);
  return (object) => !!object.asset && marks.get(object.id) === object.asset;
}
