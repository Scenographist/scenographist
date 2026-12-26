/**
 * What Studio had open when the person left it for another page (#149), so
 * Connect and back is a switch and not a new start. It lives in this page's
 * memory only: a reload starts afresh. One visit is kept, for one account
 * and scene.
 */
import type { CameraPose } from "@/components/studio/viewport";
import type { GuidedView } from "@/components/studio/guided-studio";
import type { StudioMode } from "@/components/studio/mode-panels";
import type { Scene } from "@shared/scene";

export interface StudioVisit {
  account: string | undefined;
  sceneId: string | undefined;
  selected: string[];
  mode: StudioMode;
  view: GuidedView;
  /** Studio's own holder: its viewport reports the final pose after Studio has said goodbye. */
  camera: { readonly current: CameraPose | null };
}
let left: StudioVisit | null = null;

export function leaveStudio(visit: StudioVisit) {
  left = visit.sceneId ? visit : null;
}

/** The visit to go on with, once, or null. Objects deleted meanwhile are left out. */
export function returnToStudio(account: string | undefined, sceneId: string | undefined, scene?: Pick<Scene, "objects">) {
  const visit = left;
  left = null;
  if (!visit || !account || visit.account !== account || visit.sceneId !== sceneId) return null;
  const { mode, view } = visit;
  const selected = scene ? visit.selected.filter((id) => scene.objects.some((o) => o.id === id)) : visit.selected;
  return { selected, mode, view, pose: visit.camera.current };
}
