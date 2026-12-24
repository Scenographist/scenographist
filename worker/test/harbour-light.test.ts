import '../../shared/registrations';
import protocol from '../../docs/studies/first-time-designer/protocol.md?raw';
import template from '../../docs/studies/first-time-designer/record-template.json';
import { env } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { json, registerUser, requestAs, resetDatabase, type TestUser } from './helpers';
import { applyOps, sceneSchema, validateScene, type Scene } from '../../shared/scene';
import { sampleContent } from '../../shared/scene-creation';
import { HARBOUR_LIGHT_VERSION } from '../../shared/harbour-light';
import { FIT_INSIDE, openingFit } from '../../shared/lens/arch/openings';
import { analyzeExperience } from '../../shared/lens/experience/analysis';
import { analyzeJourneys } from '../../shared/lens/experience/journeys';
import { experienceOf } from '../../shared/lens/experience/saved';
import { scoreOf } from '../../shared/playback/score';
import { resolveTargets, snapshotTargets } from '../../shared/playback/targets';
import { previewSavedAlternatives } from '../../shared/spatial-eval/saved-alternatives';
import { reviewStops } from '../../shared/review-stops';

const bounds = { width: 24, depth: 18, height: 12 };
const sample = (): Scene => ({ id: 's', projectId: 'p', title: 'Harbour light exhibition', discipline: 'stage', bounds, revision: 0, ...sampleContent('harbour-light', bounds) });
const width = (scene: Scene, id: string) => scene.objects.find(o => o.id === id)!.size.width;

describe('Harbour light, the free sample (#362, #353)', () => {
  it('is a valid scene in the existing formats, the same every time', () => {
    const scene = sample();
    expect(() => sceneSchema.parse(scene)).not.toThrow();
    expect(validateScene(scene)).toEqual([]);
    expect(sample()).toEqual(scene);
  });
  it('has three rooms, an opening between each pair, one route and one stop per room', () => {
    const scene = sample(), plan = experienceOf(scene)!;
    expect(scene.objects.filter(o => o.kind === 'volume').map(o => o.name)).toEqual(['Arrival', 'Archive', 'Reveal']);
    expect(plan.zones.map(z => z.name)).toEqual(['Arrival', 'Archive', 'Reveal']);
    const openings = scene.objects.filter(o => o.kind === 'opening');
    expect(openings.map(o => [o.name, o.size.width])).toEqual([['Opening A', 1.8], ['Opening B', 2]]);
    for (const o of openings) expect(openingFit(o, scene.objects.find(w => w.id === o.parentId))).toBe(FIT_INSIDE);
    expect(plan.routes).toHaveLength(1);
    expect(reviewStops(scene).map(s => [s.number, s.zoneName])).toEqual([[1, 'Arrival'], [2, 'Archive'], [3, 'Reveal']]);
  });
  it('walks through both openings: no wall stands in the route', () => {
    const scene = sample(), plan = experienceOf(scene)!;
    const [route] = analyzeExperience(plan, scene).routes;
    // By hand: the leg from way-arrival to Opening A runs (3.2, -1.9); the nearest
    // jamb corner is (-0.1, 0.9) from the opening's centre, 0.723 m off that line.
    expect(route.clearanceM).toBeCloseTo(0.7228, 3);
    expect(route.underTarget).toBe(false);
    const [journey] = analyzeJourneys(plan, scene).routes;
    expect(journey.conflicts).toEqual([]);
    expect(journey.visits.map(v => v.zoneId)).toEqual(['zone-arrival', 'zone-archive', 'zone-reveal']);
    expect(() => previewSavedAlternatives(scene, plan.routes[0].id)).not.toThrow();
  });
  it('leaves the wall whole for an opening nobody can walk through', () => {
    const clearance = (over: Partial<Scene['objects'][number]>, wall: Partial<Scene['objects'][number]> = {}) => {
      const scene = sample(), plan = experienceOf(scene)!;
      scene.objects = scene.objects.map(o => o.id === 'opening-b' ? { ...o, ...over } : o.id === 'wall-b' ? { ...o, ...wall } : o);
      return analyzeExperience(plan, scene).routes[0].clearanceM;
    };
    const b = sample().objects.find(o => o.id === 'opening-b')!, wall = sample().objects.find(o => o.id === 'wall-b')!;
    expect(clearance({})).toBeGreaterThan(0.6);
    expect(clearance({ size: { ...b.size, height: 2 }, position: { ...b.position, y: 1 } })).toBeGreaterThan(0.6);
    const whole: [string, Partial<typeof b>, Partial<typeof b>?][] = [
      ['a window', { params: { type: 'window' } }],
      ['a vent', { size: { ...b.size, height: 0.1 }, position: { ...b.position, y: 0.05 } }],
      ['a hatch', { size: { ...b.size, height: 1.9 }, position: { ...b.position, y: 0.95 } }],
      ['raised', { position: { ...b.position, y: 1.3 } }],
      ['taller than the wall', { size: { ...b.size, height: 3.2 }, position: { ...b.position, y: 1.6 } }],
      ['wider than the wall', { size: { ...b.size, width: 9 }, position: { ...b.position, z: 0 } }],
      ['past its end', { position: { ...b.position, z: 3.5 }, size: { ...b.size, width: 6 } }],
      ['skewed', { rotation: { x: 0, y: 80, z: 0 } }],
      ['off the centre line', { position: { ...b.position, x: b.position.x + 0.01 } }],
      ['thinner than the wall', {}, { size: { ...wall.size, depth: 0.25 } }],
      ['not exact', { provenance: 'visual only' }],
      ['hidden', { visible: false }],
      ['in no wall', { parentId: null }],
    ];
    for (const [name, over, on] of whole) expect(clearance(over, on), name).toBe(0);
  });
  it('still analyses a large plan once its walls have doors', () => {
    const scene = sample(), plan = experienceOf(scene)!;
    const wall = scene.objects.find(o => o.id === 'wall-b')!, door = scene.objects.find(o => o.id === 'opening-b')!;
    scene.objects = [...scene.objects.filter(o => o.kind === 'volume'), ...Array.from({ length: 300 }, (_, i) => [
      { ...wall, id: `w${i}` }, { ...door, id: `d${i}`, parentId: `w${i}` }]).flat()];
    const route = plan.routes[0], points = Array.from({ length: 150 }, (_, i) => ({ x: -8 + i * 0.05, z: 3 }));
    const large = { ...plan, routes: [{ ...route, points, waypointIds: points.map((_, i) => `p${i}`), segmentIds: points.slice(1).map((_, i) => `s${i}`), zoneIds: [], stopIds: [], beats: [] }] };
    expect(() => analyzeExperience(large, scene)).not.toThrow();
  });
  it('has a silent score that plays: every cue names a stop and a light in the scene', () => {
    const scene = sample(), read = scoreOf(scene);
    if (read.status !== 'ok') throw new Error(read.status);
    const { targets, zones } = snapshotTargets(scene);
    expect(resolveTargets(read.score, { takeId: 'live', digest: '', targets, assetDigests: {}, zones, source: 'double' }).ok).toBe(true);
    const stops = reviewStops(scene).map(s => s.id);
    expect(read.score.cues.map(c => c.stopId)).toEqual(stops);
    expect(experienceOf(scene)!.routes[0].beats!.map(b => b.cueId)).toEqual(read.score.cues.map(c => c.id));
  });
  it('lets anything be edited or removed: Opening B widens, and each object can go', () => {
    const scene = sample(), b = scene.objects.find(o => o.id === 'opening-b')!;
    const wider = applyOps(scene, [{ type: 'resize', id: b.id, size: { ...b.size, width: 2.2 } }]);
    expect(validateScene(wider)).toEqual([]);
    expect(openingFit(wider.objects.find(o => o.id === b.id)!, wider.objects.find(o => o.id === 'wall-b'))).toBe(FIT_INSIDE);
    for (const o of scene.objects) {
      const children = scene.objects.filter(c => c.parentId === o.id);
      expect(validateScene(applyOps(scene, [...children, o].map(({ id }) => ({ type: 'remove', id })))), o.name).toEqual([]);
    }
  });
  it('fits the smallest scene it names and refuses a smaller one in plain words', () => {
    expect(sampleContent('harbour-light', { width: 18, depth: 8, height: 3 }).objects).toHaveLength(10);
    expect(() => sampleContent('harbour-light', { width: 14, depth: 8, height: 3 }))
      .toThrow('Harbour light exhibition needs a scene of at least 18.0 m × 8.0 m × 3.0 m; enlarge the scene or start blank');
  });
});

describe('a copy of the sample on the server', () => {
  let user: TestUser;
  beforeEach(async () => { await resetDatabase(); user = await registerUser('harbour-light@example.test'); });
  const create = (over = {}) => requestAs(user, '/api/scenes/create', json('POST', { requestId: crypto.randomUUID(), title: 'Harbour light exhibition', discipline: 'stage', bounds,
    project: { kind: 'new', title: 'First production', category: 'stage-design' }, sample: 'harbour-light', ...over }));
  const count = async (table: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
  it('saves its rooms, route and score with the scene and Take 1, takes the first edit and its undo, and starts no job', async () => {
    const scene = await (await create()).json() as Scene;
    expect(scene.settings.takes).toBeDefined();
    expect(experienceOf(scene)!.routes[0].stopIds).toHaveLength(3);
    const { takes } = await (await requestAs(user, `/api/scenes/${scene.id}/takes`)).json() as { takes: { id: string }[] };
    const take = await env.DB.prepare('SELECT snapshot FROM takes WHERE id=?').bind(takes[0].id).first<{ snapshot: string }>();
    expect(reviewStops(JSON.parse(take!.snapshot))).toHaveLength(3);
    const b = scene.objects.find(o => o.id === 'opening-b')!;
    for (const [revision, to] of [[0, 2.2], [1, 2]] as const) {
      const edited = await requestAs(user, `/api/scenes/${scene.id}/ops`, json('POST', { baseRevision: revision, ops: [{ type: 'resize', id: b.id, size: { ...b.size, width: to } }] }));
      expect(edited.status).toBe(200);
      expect(width(await (await requestAs(user, `/api/scenes/${scene.id}`)).json() as Scene, b.id)).toBe(to);
    }
    expect(await count('generation_jobs')).toBe(0);
  });
  it('writes nothing when the scene is too small', async () => {
    const refused = await create({ bounds: { width: 12, depth: 8, height: 4 } });
    expect(refused.status).toBe(422);
    expect((await refused.json() as { error: string }).error).toContain('at least 18.0 m × 8.0 m × 3.0 m');
    expect([await count('projects'), await count('scenes'), await count('scene_creations')]).toEqual([0, 0, 0]);
  });
});

it('keeps the study protocol on this version of the sample', () => {
  expect(HARBOUR_LIGHT_VERSION).toBe('harbour-light/1');
  expect(template.sessions[0].sampleFixture).toBe(HARBOUR_LIGHT_VERSION);
  expect(protocol).toContain(`sampleFixture: "${HARBOUR_LIGHT_VERSION}"`);
});
