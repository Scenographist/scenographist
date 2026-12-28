/**
 * #137: a view-only plan drawn without WebGL while the 3D view is paused.
 * Footprints come straight from the scene document, so the selection and any
 * edit made in the list or inspector show here at once.
 */
import type { Scene } from "@shared/scene";
import { formatLength, useDisplayUnits } from "@/lib/units";
import { footprint, outlineExtent } from "./object-list-model";

export function OutlinePlan({ scene, selected }: { scene: Scene; selected: string[] }) {
  useDisplayUnits();
  const extent = outlineExtent(scene);
  const objects = scene.objects.filter((object) => object.kind !== "world" && object.kind !== "part" && object.kind !== "cable" && object.visible);
  const chosen = objects.filter((object) => selected.includes(object.id));
  const pad = Math.max(extent.width, extent.depth) * 0.04;
  const label = chosen.length === 1
    ? `Outline plan, drawn without 3D, view only. ${chosen[0].name} selected, ${formatLength(chosen[0].size.width)}.`
    : `Outline plan, drawn without 3D, view only. ${objects.length} ${objects.length === 1 ? "object" : "objects"}.`;
  return (
    <figure className="space-y-1" data-testid="outline-plan">
      <svg role="img" aria-label={label} viewBox={`${extent.minX - pad} ${extent.minZ - pad} ${extent.width + pad * 2} ${extent.depth + pad * 2}`}
        className="block max-h-56 w-full rounded-sm border bg-muted/30" preserveAspectRatio="xMidYMid meet">
        {objects.map((object) => {
          const box = footprint(object);
          const on = selected.includes(object.id);
          return (
            <rect key={object.id} data-outline={object.id} data-selected={on || undefined}
              x={box.minX} y={box.minZ} width={Math.max(box.maxX - box.minX, 0.02)} height={Math.max(box.maxZ - box.minZ, 0.02)}
              vectorEffect="non-scaling-stroke"
              className={on ? "fill-primary/30 stroke-primary" : "fill-transparent stroke-muted-foreground"}
              strokeWidth={on ? 2 : 1} strokeDasharray={on ? undefined : "3 2"} />
          );
        })}
      </svg>
      <figcaption className="text-[11px] text-muted-foreground">
        Outline plan · drawn without 3D · view only
        {chosen.length === 1 && <> · <span className="text-foreground">{chosen[0].name} · {formatLength(chosen[0].size.width)} · selected</span></>}
      </figcaption>
    </figure>
  );
}
