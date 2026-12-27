// The newest camera pose, for views that follow it without redrawing Studio.
import type { CameraPose } from "@/components/studio/viewport";
let pose: CameraPose | null = null;
const listeners = new Set<() => void>();
export const livePose = {
  get: () => pose,
  set(next: CameraPose | null) { pose = next; listeners.forEach((f) => f()); },
  subscribe(f: () => void) { listeners.add(f); return () => { listeners.delete(f); }; },
};
