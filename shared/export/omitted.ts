/**
 * Objects a package's options leave out (#160, #140). The Worker drops these
 * from the scene it plans and writes (worker/services/export/options.ts); the
 * Export sheet names the same objects before the user confirms the exclusion.
 */
import type { Scene } from "../scene";

export interface OmitOptions {
  blockout?: "boxes" | "omit";
  visualOnly?: "proxies" | "omit";
}

export type OmitReason = "blockout" | "visual only" | "part of an excluded object";

/** Every object the options leave out, in scene order, with why. */
export function omittedObjects(scene: Scene, options: OmitOptions): { id: string; name: string; reason: OmitReason }[] {
  const reason = new Map<string, OmitReason>();
  for (const obj of scene.objects) {
    if (options.blockout === "omit" && obj.status === "blockout") reason.set(obj.id, "blockout");
    else if (options.visualOnly === "omit" && (obj.provenance !== "exact" || obj.asset !== null)) reason.set(obj.id, "visual only");
  }
  if (reason.size) {
    // Children of a removed object go with it (parts, openings in a wall).
    let grew = true;
    while (grew) {
      grew = false;
      for (const obj of scene.objects)
        if (!reason.has(obj.id) && obj.parentId && reason.has(obj.parentId)) {
          reason.set(obj.id, "part of an excluded object");
          grew = true;
        }
    }
  }
  return scene.objects.filter((o) => reason.has(o.id)).map((o) => ({ id: o.id, name: o.name, reason: reason.get(o.id)! }));
}
