import { expect, it } from 'vitest';
import { savedPreset } from '../../../../tests/fixtures/experience/saved-preset';
import { reorderExperienceStops } from '@shared/lens/experience/saved';
import { journeyLabels, journeyZoneAt, noJourneySelection, reconcileJourneySelection, selectJourneyStop, selectJourneyZone } from './journey-selection';
const fixture = () => savedPreset({ bounds: { width: 20, depth: 12, height: 8 } });
it('selects a specific visit, preserves it when its zone is picked and defaults to the first visit otherwise', () => {
  const plan = fixture(), visit = selectJourneyStop(plan, 'stop-return');
  expect(visit).toEqual({ routeId: 'route-journey', stopId: 'stop-return', zoneId: 'zone-entry', segmentId: null });
  expect(selectJourneyZone(plan, visit, 'zone-entry')).toEqual(visit);
  expect(selectJourneyZone(plan, noJourneySelection, 'zone-entry').stopId).toBe('stop-arrival');
  expect(selectJourneyZone(plan, visit, 'zone-immersive-exit').stopId).toBe('stop-immersive');
});
it('preserves visit identity after reorder and across unrelated revisions, without changing the plan', () => {
  const plan = fixture(), before = structuredClone(plan), selection = selectJourneyStop(plan, 'stop-return');
  const reordered = reorderExperienceStops(plan, 'route-journey', ['stop-return', 'stop-arrival', 'stop-immersive']);
  expect(reconcileJourneySelection(reordered, selection)).toEqual(selection);
  expect(plan).toEqual(before);
});
it('selects unvisited zones without inventing a stop and clears deleted selections', () => {
  const plan = fixture(); plan.zones.push({ ...plan.zones[0], id: 'unvisited', name: 'Unvisited' });
  expect(selectJourneyZone(plan, selectJourneyStop(plan, 'stop-return'), 'unvisited')).toMatchObject({ zoneId: 'unvisited', stopId: null });
  const removed = selectJourneyStop(plan, 'stop-return'); plan.routes = []; plan.zones = [];
  expect(reconcileJourneySelection(plan, removed)).toEqual(noJourneySelection);
  expect(selectJourneyStop(plan, 'missing')).toEqual(noJourneySelection);
});
it('prefers the active route when the same zone occurs on several routes', () => {
  const plan = fixture();plan.routes.push({ ...plan.routes[0], id: 'second-route', stopIds: ['second-a','second-b','second-c'] });
  expect(selectJourneyZone(plan, { ...noJourneySelection, routeId: 'second-route' }, 'zone-entry').stopId).toBe('second-a');
});
it('picks real polygon boundaries, preserves the preferred overlap and ignores empty ground', () => {
  const plan = fixture();
  expect(journeyZoneAt(plan, { x: -6, z: -2 }, null)).toBe('zone-entry');
  expect(journeyZoneAt(plan, { x: -7, z: -2 }, null)).toBe('zone-entry');
  expect(journeyZoneAt(plan, { x: 0, z: 0 }, null)).toBeNull();
  plan.zones.push({ ...plan.zones[0], id: 'overlapping', name: 'Overlap' });
  expect(journeyZoneAt(plan, { x: -6, z: -2 }, 'zone-entry')).toBe('zone-entry');
  expect(journeyZoneAt(plan, { x: -6, z: -2 }, null)).toBe('overlapping');
});
it('keeps a selected geometry segment independent of visits and clears a deleted segment', () => {
  const plan = fixture(), selected = { ...noJourneySelection, routeId: 'route-journey', segmentId: 'across-notch' };
  expect(reconcileJourneySelection(plan, selected)).toEqual(selected);
  plan.routes = [];
  expect(reconcileJourneySelection(plan, selected)).toEqual(noJourneySelection);
});
it('labels namesake zones and routes by stable ID, leaves unique names and revisits unchanged (#136)', () => {
  const plan = fixture();
  expect([...journeyLabels(plan).zones.values()]).toEqual(['Entry', 'Immersive room / Exit']);
  expect(journeyLabels(plan).routes.get('route-journey')).toBe('Visitor journey');
  plan.zones.push({ ...structuredClone(plan.zones[0]), id: 'zone-entry-annex', name: ' entry ' });
  plan.routes.push({ ...structuredClone(plan.routes[0]), id: 'route-late' });
  const names = journeyLabels(plan);
  expect(names.zones.get('zone-entry')).toBe('Entry · zone-entry');
  expect(names.zones.get('zone-entry-annex')).toBe(' entry  · zone-entry-annex');
  expect(names.zones.get('zone-immersive-exit')).toBe('Immersive room / Exit');
  expect([names.routes.get('route-journey'), names.routes.get('route-late')]).toEqual(['Visitor journey · route-journey', 'Visitor journey · route-late']);
  // The revisit of zone-entry keeps the same label as its first visit; the namesake does not.
  expect(plan.routes[0].zoneIds.map(id => names.zones.get(id))).toEqual(['Entry · zone-entry', 'Immersive room / Exit', 'Entry · zone-entry']);
});
