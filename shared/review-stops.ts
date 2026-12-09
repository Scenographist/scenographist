/**
 * #138: journey stops for review comments, keyed by the stable stop ids of
 * #133's saved experience plan (`routes[].stopIds`). A stop's number is its
 * position in its route, so it can change between takes while its id stays.
 */
import type { Scene } from "./scene";
import { experienceOf } from "./lens/experience/saved";

export interface ReviewStop {
  id: string;
  routeId: string;
  routeName: string;
  /** 1-based position in its route in this take. */
  number: number;
  zoneId: string;
  zoneName: string;
}

/** Every journey stop in a scene or take, in route order; none without a plan. */
export function reviewStops(scene: Pick<Scene, "settings"> | null): ReviewStop[] {
  if (!scene) return [];
  let plan;
  try {
    plan = experienceOf(scene);
  } catch {
    // A plan that no longer parses has no stops to anchor to; pins still work.
    return [];
  }
  if (!plan) return [];
  const zones = new Map(plan.zones.map((z) => [z.id, z.name]));
  return plan.routes.flatMap((route) =>
    route.stopIds.map((id, i) => ({
      id,
      routeId: route.id,
      routeName: route.name,
      number: i + 1,
      zoneId: route.zoneIds[i],
      zoneName: zones.get(route.zoneIds[i]) ?? route.zoneIds[i],
    })),
  );
}

/**
 * Where a comment's stop is: as it was in the comment's own take (kept even
 * after the stop is removed, so archived context survives), and in the latest
 * take. `latestNumber` is null when the latest take no longer has the stop.
 */
export interface ReviewStopCarry extends ReviewStop {
  latestNumber: number | null;
  removed: boolean;
  moved: boolean;
}

export function carryStop(stopId: string, snapshot: Scene | null, latest: Scene | null): ReviewStopCarry | null {
  const then = reviewStops(snapshot).find((s) => s.id === stopId);
  if (!then) return null;
  // No latest take to compare with is not a removal.
  if (!latest) return { ...then, latestNumber: then.number, removed: false, moved: false };
  const now = reviewStops(latest).find((s) => s.id === stopId);
  return {
    ...then,
    latestNumber: now ? now.number : null,
    removed: !now,
    moved: !!now && (now.number !== then.number || now.routeId !== then.routeId),
  };
}
