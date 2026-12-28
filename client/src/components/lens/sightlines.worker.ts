// Runs the sightline analysis (#16) off the main thread.
import type { SceneObject } from "@shared/scene";
import { sightlines } from "@shared/lens/stage/sightlines";
import type { SightlineView } from "./stage";
import type { StageSettings } from "@shared/lens/stage/schema";

self.onmessage = (e: MessageEvent<{ objects: SceneObject[]; settings: StageSettings; spacing: number; view: SightlineView }>) => {
  const { objects, settings, spacing, view } = e.data;
  let last = 0;
  const result = sightlines(objects, settings, {
    spacing,
    ...view,
    onProgress: (done, total) => {
      const now = Date.now();
      if (now - last > 100 || done === total) {
        last = now;
        (self as unknown as Worker).postMessage({ type: "progress", done, total });
      }
    },
  });
  (self as unknown as Worker).postMessage({ type: "result", result });
};
