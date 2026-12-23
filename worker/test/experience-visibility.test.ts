import { describe, expect, it } from 'vitest';
import { materialAssembly } from '../../tests/fixtures/experience/material-assembly';
import { partVisible } from '../../shared/part-tree';
import { analyzeExperience } from '../../shared/lens/experience/analysis';
import { analyzeJourneys } from '../../shared/lens/experience/journeys';
import { analyzeExhibition } from '../../shared/lens/experience/exhibition';
import { experienceHandoff } from '../../shared/lens/experience/handoff';
import type { ExperiencePlan } from '../../shared/lens/experience/schema';

function assembly() {
  const { s, p: materialPlan } = materialAssembly();
  const p = { ...materialPlan, routes: [] as ExperiencePlan["routes"] };
  for (const object of s.objects) {
    object.position = { x: 6, y: .5, z: 6 };
    object.size = { width: 1, height: 1, depth: 1 };
  }
  s.objects[1].position = { x: 0, y: .5, z: 0 };
  p.routes = [{ id: 'walk', name: 'Authored route', points: [{ x: -1, z: 0 }, { x: 1, z: 0 }], targetWidthM: .5, assumedSpeedMps: null }];
  return { s, p };
}

describe('experience planning follows viewport part visibility', () => {
  for (const hiddenBy of ['part flag', 'part visibility', 'owner visibility'] as const) {
    it(`excludes obstacles hidden by ${hiddenBy} while retaining inventory`, () => {
      const { s, p } = assembly();
      if (hiddenBy === 'part flag') s.objects[1].params.hidden = true;
      if (hiddenBy === 'part visibility') s.objects[1].visible = false;
      if (hiddenBy === 'owner visibility') s.objects[0].visible = false;
      const before = structuredClone({ s, p });
      const expected = p.equipment.map(e => partVisible(s.objects, s.objects.find(o => o.id === e.objectId)!));
      expect(expected).toEqual(hiddenBy === 'owner visibility' ? [false, false, false, true] : [false, false, true, true]);
      const analysis = analyzeExperience(p, s);
      expect(analysis.routes[0].clearanceM).toBeCloseTo(Math.sqrt(50.5), 12);
      expect(analysis.conflicts.flatMap(c => [c.a, c.b])).not.toContain('panel');
      expect(analysis.conflicts.flatMap(c => [c.a, c.b])).not.toContain('inherited-panel');
      expect(analyzeJourneys(p, s).routes[0].conflicts).toEqual([]);
      expect(analyzeExhibition(p, s).equipment.map(e => e.visible)).toEqual(expected);
      expect(analysis.equipment.map(e => e.objectId)).toEqual(p.equipment.map(e => e.objectId));
      expect(analysis.indicativePower.unknownItems).toBe(4);
      expect(experienceHandoff(p, s)['material-assignments.csv']).toContain('inherited-panel');
      expect({ s, p }).toEqual(before);
    });
  }
  it('retains visible part obstacles and independent authored children', () => {
    const { s, p } = assembly();
    expect(analyzeExperience(p, s).routes[0].clearanceM).toBe(0);
    expect(analyzeJourneys(p, s).routes[0].conflicts.map(c => c.objectId)).toEqual(['panel']);
    s.objects[0].visible = false;
    s.objects[4].position = { x: 0, y: .5, z: 0 };
    expect(analyzeExperience(p, s).routes[0].clearanceM).toBe(0);
    expect(analyzeJourneys(p, s).routes[0].conflicts.map(c => c.objectId)).toEqual(['authored-child']);
  });
});
