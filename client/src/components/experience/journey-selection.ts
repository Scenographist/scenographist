import type { SavedExperiencePlan } from '@shared/lens/experience/saved';
import { pointLocation } from '@shared/lens/experience/planar';

/** Ephemeral workspace selection. Stable visit IDs, never a saved array index. */
export type JourneySelection = { routeId: string | null; stopId: string | null; zoneId: string | null; segmentId: string | null };
export const noJourneySelection: JourneySelection = { routeId: null, stopId: null, zoneId: null, segmentId: null };
export function selectJourneyStop(plan: SavedExperiencePlan, stopId: string): JourneySelection {
  const route = plan.routes.find(r => r.stopIds.includes(stopId));
  if (!route) return noJourneySelection;
  return { routeId: route.id, stopId, zoneId: route.zoneIds[route.stopIds.indexOf(stopId)], segmentId: null };
}
export function selectJourneyZone(plan: SavedExperiencePlan, before: JourneySelection, zoneId: string | null, routeId = before.routeId): JourneySelection {
  if (!plan.zones.some(z => z.id === zoneId)) return { ...noJourneySelection, routeId: plan.routes.find(r => r.id === routeId)?.id ?? null };
  const current = before.stopId && selectJourneyStop(plan, before.stopId);
  if (current && current.zoneId === zoneId && current.routeId === routeId) return current;
  const route = plan.routes.find(r => r.id === routeId && r.zoneIds.includes(zoneId!)) ?? plan.routes.find(r => r.zoneIds.includes(zoneId!));
  return route ? selectJourneyStop(plan, route.stopIds[route.zoneIds.indexOf(zoneId!)]) : { routeId: plan.routes.find(r => r.id === routeId)?.id ?? null, zoneId, stopId: null, segmentId: null };
}
export function reconcileJourneySelection(plan: SavedExperiencePlan, before: JourneySelection): JourneySelection {
  if (before.stopId && plan.routes.some(r => r.stopIds.includes(before.stopId!))) return selectJourneyStop(plan, before.stopId);
  if (before.segmentId && plan.routes.some(r => r.id === before.routeId && r.segmentIds.includes(before.segmentId!))) return before;
  if (before.zoneId) return selectJourneyZone(plan, before, before.zoneId);
  return { ...noJourneySelection, routeId: plan.routes.find(r => r.id === before.routeId)?.id ?? plan.routes[0]?.id ?? null };
}
export function journeyZoneAt(plan: SavedExperiencePlan, point: { x: number; z: number }, preferred: string | null): string | null {
  const hits = plan.zones.filter(z => pointLocation(point, z.outline) !== 'outside');
  return hits.find(z => z.id === preferred)?.id ?? hits.at(-1)?.id ?? null;
}
/** Display labels keyed by stable ID. A zone or route whose name another one in
 * the plan shares carries its ID, so a namesake never reads as a revisit or as
 * the other entry in a picker (#136). Unique names are shown unchanged. */
export function journeyLabels(plan: Pick<SavedExperiencePlan, 'zones' | 'routes'>) {
  const label = (items: { id: string; name: string }[]) => {
    const key = (name: string) => name.trim().toLocaleLowerCase(), count = new Map<string, number>();
    for (const item of items) count.set(key(item.name), (count.get(key(item.name)) ?? 0) + 1);
    return new Map(items.map(item => [item.id, count.get(key(item.name))! > 1 ? `${item.name} · ${item.id}` : item.name]));
  };
  return { zones: label(plan.zones), routes: label(plan.routes) };
}
