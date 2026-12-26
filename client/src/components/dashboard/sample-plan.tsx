// The free sample's plan on the Scenes page (#362): its rooms, openings, route
// and stops, drawn from the same data a new copy is made from.
import type { ReactNode } from "react";
import { HARBOUR_LIGHT_SIZE, HARBOUR_OPENINGS, HARBOUR_ROOMS, HARBOUR_ROUTE } from "@shared/harbour-light";
import { FREE_SAMPLES } from "@shared/scene-creation";

const PAD = 0.5;
const view = { x: -HARBOUR_LIGHT_SIZE.width / 2 - PAD, z: -HARBOUR_LIGHT_SIZE.depth / 2 - PAD, width: HARBOUR_LIGHT_SIZE.width + 2 * PAD, depth: HARBOUR_LIGHT_SIZE.depth + 2 * PAD };
const stops = HARBOUR_ROUTE.filter((point) => point.stop);
/** Text is laid over the drawing, not in it, so it keeps its size at any width. */
const at = (x: number, z: number) => ({ left: `${((x - view.x) / view.width) * 100}%`, top: `${((z - view.z) / view.depth) * 100}%` });

export function SamplePlan() {
  return (
    // A phone shows the plan after the action, so Try a sample is in the first view (#543 F10).
    <figure className="shrink-0 max-md:order-last md:w-72 lg:w-80 font-mono text-[11px] text-muted-foreground" data-testid="sample-plan">
      <div className="relative" role="img" aria-label={`${FREE_SAMPLES["harbour-light"].label} plan: ${HARBOUR_ROOMS.map((room) => room.name).join(", ")}, with ${HARBOUR_OPENINGS.map((opening) => opening.name).join(" and ")} between them and the visitor route through three stops`}>
        <svg viewBox={`${view.x} ${view.z} ${view.width} ${view.depth}`} className="block w-full" fill="none" stroke="currentColor" aria-hidden>
          {HARBOUR_ROOMS.map(({ id, x, z }) => (
            <rect key={id} data-room={id} x={x[0]} y={z[0]} width={x[1] - x[0]} height={z[1] - z[0]} strokeOpacity={0.5} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
          ))}
          {HARBOUR_OPENINGS.map(({ id, x, z, width }) => (
            <line key={id} data-opening={id} x1={x} x2={x} y1={z - width / 2} y2={z + width / 2} className="stroke-background" strokeWidth={5} vectorEffect="non-scaling-stroke" />
          ))}
          <polyline data-route points={HARBOUR_ROUTE.map(({ x, z }) => `${x},${z}`).join(" ")} strokeWidth={1.5} strokeDasharray="5 5" vectorEffect="non-scaling-stroke" />
        </svg>
        {HARBOUR_ROOMS.map(({ id, name, x, z }) => <Label key={id} x={x[0]} z={z[0]} className="px-1.5 py-1">{name}</Label>)}
        {stops.map(({ id, x, z }, i) => (
          <Label key={id} x={x} z={z} className="grid h-5 w-5 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-current bg-card text-foreground">{i + 1}</Label>
        ))}
      </div>
      <figcaption className="pt-1">Sample · {HARBOUR_ROOMS.length} rooms · 1 route · {stops.length} stops</figcaption>
    </figure>
  );
}

function Label({ x, z, className, children }: { x: number; z: number; className: string; children: ReactNode }) {
  return <span aria-hidden className={`absolute leading-none ${className}`} style={at(x, z)}>{children}</span>;
}
