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
/** A saved take, as review threads name it: id, take number and scene revision. */
export interface TakeRef {
  id: string;
  number: number;
  revision: number;
}

export interface ReviewStopCarry extends ReviewStop {
  latestNumber: number | null;
  removed: boolean;
  moved: boolean;
  /** The take the comment was made on; its numbering never changes. */
  sourceTake: TakeRef | null;
  /** The take `latestNumber` refers to; null when there is none to compare. */
  latestTake: TakeRef | null;
}

export function carryStop(
  stopId: string,
  snapshot: Scene | null,
  latest: Scene | null,
  takes: { source?: TakeRef | null; latest?: TakeRef | null } = {},
): ReviewStopCarry | null {
  const then = reviewStops(snapshot).find((s) => s.id === stopId);
  if (!then) return null;
  const sourceTake = takes.source ?? null;
  // No latest take to compare with is not a removal.
  if (!latest) return { ...then, latestNumber: then.number, removed: false, moved: false, sourceTake, latestTake: null };
  const now = reviewStops(latest).find((s) => s.id === stopId);
  return {
    ...then,
    latestNumber: now ? now.number : null,
    removed: !now,
    moved: !!now && (now.number !== then.number || now.routeId !== then.routeId),
    sourceTake,
    latestTake: takes.latest ?? null,
  };
}

/**
 * #138: where a stop comment's "compare with the revised take" interaction
 * goes. It is pure data, so a Review UI (pending design sign-off) and the
 * installer sheet (S02, keyed by source take and Stop ID) read the same answer.
 * - `current`: the comment's take is the latest take; focus the stop there.
 * - `same`: a newer take has the stop at the same number.
 * - `moved`: a newer take has the stop at another number or route.
 * - `removed`: the newer take dropped the stop. Only the archived source take
 *   can show it; there is no revised target.
 */
export type StopFocusState = "current" | "same" | "moved" | "removed";
export interface StopFocus {
  stopId: string;
  state: StopFocusState;
  /** Always present: the archived context the comment was made in. */
  source: { take: TakeRef | null; routeId: string; number: number; zoneId: string; zoneName: string };
  /** Where to focus in the revised take; null when removed or already current. */
  revised: { take: TakeRef | null; number: number } | null;
}

export function stopFocusTarget(stop: ReviewStopCarry): StopFocus {
  const source = { take: stop.sourceTake, routeId: stop.routeId, number: stop.number, zoneId: stop.zoneId, zoneName: stop.zoneName };
  const current = !stop.latestTake || (!!stop.sourceTake && stop.latestTake.id === stop.sourceTake.id);
  if (stop.removed) return { stopId: stop.id, state: "removed", source, revised: null };
  if (current) return { stopId: stop.id, state: "current", source, revised: null };
  return {
    stopId: stop.id,
    state: stop.moved ? "moved" : "same",
    source,
    revised: { take: stop.latestTake, number: stop.latestNumber! },
  };
}
