import type { SceneObject } from "@shared/scene";
import type { WorldParams } from "@shared/world";

/**
 * Viewport status for visible worlds that are still generating. It shows no
 * percentage: the job API reports no real progress for world generation.
 */
export function WorldGeneratingStatus({ objects }: { objects: SceneObject[] }) {
  const generating = objects.filter((o) => {
    if (o.kind !== "world" || !o.visible) return false;
    const state = (o.params as WorldParams).state;
    return state === "queued" || state === "running";
  });
  if (!generating.length) return null;
  return (
    <div
      role="status"
      data-testid="world-generating"
      className="absolute top-3 left-1/2 -translate-x-1/2 bg-background/90 border px-2 py-1 text-[11px] font-mono pointer-events-none"
    >
      {generating.map((o) => (
        <p key={o.id}>Generating world · {o.name}</p>
      ))}
    </div>
  );
}
