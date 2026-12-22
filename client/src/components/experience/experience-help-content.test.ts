import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { surfaceGeometry } from '@shared/lens/experience/audiovisual';
import { inspectAv } from '@shared/lens/experience/av-inspector';
import { newExperience, routeVenueViolations, savedExperienceSchema, validateSavedExperience } from '@shared/lens/experience/saved';
import { AV_EXAMPLE, FIRST_SUCCESS_STEPS, HELP_TOPICS, THREE_ROOM_EXAMPLE, helpTopic, nextExperienceStep, searchExperienceHelp } from './experience-help-content';

const source = ['experience-tools.tsx', 'planning-preset.tsx', 'journey-rail.tsx', 'av-inspector.tsx'].map(f => readFileSync(resolve(__dirname, f), 'utf8')).join('\n')
  + readFileSync(resolve(__dirname, '../../../../shared/lens/experience/av-inspector.ts'), 'utf8');
const scene = { objects: [], bounds: { width: 20, depth: 20, height: 8 } };

function threeRoomPlan() {
  const plan = newExperience(scene, 'experiential');
  THREE_ROOM_EXAMPLE.zones.forEach((zone, i) => plan.zones.push({ id: `z${i}`, name: zone.name, kind: 'experience', outline: zone.points.map(p => ({ ...p })), objectIds: [], notes: '' }));
  const { route } = THREE_ROOM_EXAMPLE, points = route.points.map(p => ({ ...p }));
  // Same shape experience-tools.tsx writes when a route is finished after the zones.
  plan.routes.push({ id: 'r', name: route.name, points, waypointIds: points.map((_, i) => `w${i}`), segmentIds: points.slice(1).map((_, i) => `s${i}`), zoneIds: plan.zones.map(z => z.id), stopIds: plan.zones.map((_, i) => `stop${i}`), targetWidthM: route.targetWidthM, assumedSpeedMps: null });
  return plan;
}
const evidenced = <T,>(value: T) => ({ state: 'measured' as const, value, source: 'survey' as const, reference: 'help example' });

describe('Experience help content', () => {
  it('names only controls and labels that exist in the Experience components', () => {
    const quoted = HELP_TOPICS.flatMap(t => [t.body, ...(t.steps ?? []), t.advanced ?? '', t.viewOnly ?? '', t.control ?? ''])
      .concat(FIRST_SUCCESS_STEPS).flatMap(text => [...text.matchAll(/“([^”]+)”/g)].map(m => m[1]));
    const labels = new Set([...quoted, ...HELP_TOPICS.flatMap(t => t.control ? [t.control] : [])]);
    expect(labels.size).toBeGreaterThan(15);
    for (const label of labels) {
      // “<route name> append zone” and “Use selection as …” are templates in source.
      // “Draw zone”/“Finish route” render from `Draw {kind}` over ['zone', 'route', 'venue'].
      const probe = label.replace('<route name> ', '').replace(/ …$/, '').replace(/^Draw (zone|route)$/, 'Draw {kind}').replace(/^Finish (zone|route)$/, 'Finish {draft.kind}');
      // “Blocked: missing <input label>” renders `Blocked: missing ${...label}`.
      const blocked = /^Blocked: missing (.+)$/.exec(probe);
      for (const part of blocked ? ['Blocked: missing ', `"${blocked[1]}"`] : [probe]) expect(source.includes(part), label).toBe(true);
    }
  });
  it('builds the three-room example as a valid saved plan with stops Entrance → Gallery → Exit', () => {
    const plan = validateSavedExperience(threeRoomPlan(), scene);
    expect(savedExperienceSchema.safeParse(plan).success).toBe(true);
    expect(routeVenueViolations(plan)).toEqual([]);
    expect(plan.routes[0].zoneIds.map(id => plan.zones.find(z => z.id === id)!.name)).toEqual(['Entrance', 'Gallery', 'Exit']);
  });
  it('keeps the AV example within the current calculator, ends of the ratio range included', () => {
    const { screenWidthM: w, screenHeightM: h, throwRatio } = AV_EXAMPLE;
    expect(surfaceGeometry({ widthM: w, heightM: h, position: { x: 0, y: 2, z: 0 }, rotationDegrees: { x: 0, y: 0, z: 0 } }).diagonalM).toBeCloseTo(AV_EXAMPLE.diagonalM, 3);
    for (const [distance, within] of [[AV_EXAMPLE.throwDistanceM.min, true], [AV_EXAMPLE.throwDistanceM.max, true], [AV_EXAMPLE.throwDistanceM.min - 0.5, false], [AV_EXAMPLE.throwDistanceM.max + 0.5, false]] as const) {
      const report = inspectAv({
        screenWidthM: evidenced(w), screenHeightM: evidenced(h),
        screenPlacement: evidenced({ position: { x: 0, y: 2, z: 0 }, rotationDegrees: { x: 0, y: 0, z: 0 } }),
        lensThrowRatio: evidenced({ ...throwRatio }), lensPosition: evidenced({ x: 0, y: 2, z: distance }),
        viewerEye: evidenced({ x: 0, y: 1.6, z: 5 }), ceilingHeightM: evidenced(4),
      });
      const value = (id: string) => report.results.find(r => r.id === id)!.value;
      expect(value('throwDistanceMinM')).toBeCloseTo(AV_EXAMPLE.throwDistanceM.min, 9);
      expect(value('throwDistanceMaxM')).toBeCloseTo(AV_EXAMPLE.throwDistanceM.max, 9);
      expect(value('lensWithinThrowRange'), `${distance} m`).toBe(within);
    }
  });
  it('maps journey synonyms to one topic and throw distance to the AV inspector', () => {
    for (const word of ['journey', 'route', 'path', 'tour', 'circulation', 'Itinerary']) expect(searchExperienceHelp(word).map(t => t.id), word).toContain('journey');
    for (const word of ['path', 'tour', 'circulation']) expect(searchExperienceHelp(word)[0].id, word).toBe('journey');
    expect(searchExperienceHelp('throw distance')[0].id).toBe('av-throw');
    expect(searchExperienceHelp('how far')[0].id).toBe('av-throw');
    expect(helpTopic('av-throw').control).toBe('AV inspector · evidence and geometry');
    expect(searchExperienceHelp('diagonal')[0].id).toBe('av-width');
    expect(searchExperienceHelp('undo')[0].id).toBe('undo');
    expect(searchExperienceHelp('')).toHaveLength(HELP_TOPICS.length);
    expect(searchExperienceHelp('xyzzy')).toEqual([]);
  });
  it('picks the next step from the plan as it stands', () => {
    expect(nextExperienceStep({ plan: null })).toBe('first-zone');
    const plan = threeRoomPlan();
    expect(nextExperienceStep({ plan: { ...plan, zones: [], routes: [] } })).toBe('first-zone');
    expect(nextExperienceStep({ plan: { ...plan, routes: [] } })).toBe('add-stop');
    expect(nextExperienceStep({ plan, zoneId: 'z1', stopId: null })).toBe('zone-without-stop');
    expect(nextExperienceStep({ plan, zoneId: 'z1', stopId: 'stop1' })).toBe('journey');
  });
  it('gives every editing topic a view-only alternative and never mentions generation or credits as an action', () => {
    for (const topic of HELP_TOPICS) {
      if (topic.steps) expect(topic.viewOnly, topic.id).toBeTruthy();
      expect(`${topic.body} ${topic.steps?.join(' ')}`, topic.id).not.toMatch(/\b(generate|render|dress|spend)\b/i);
    }
  });
});
