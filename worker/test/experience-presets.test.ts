import { beforeEach, expect, it, vi } from 'vitest';
import { env } from 'cloudflare:test';
import { sceneSchema, applyOps, sceneContent, type Scene } from '../../shared/scene';
import { experienceOf, experienceOp, reorderExperienceStops,routeVenueViolations, validateSavedExperience } from '../../shared/lens/experience/saved';
import { savedPreset } from '../../tests/fixtures/experience/saved-preset';
import { experienceHandoff } from '../../shared/lens/experience/handoff';
import { createScene, getScene, edit } from './scene-fixtures';
import { registerUser, resetDatabase, requestAs, json, type TestUser } from './helpers';
import type { Take } from '../../shared/takes';
import { contributor } from '../services/export/registry';
import { planPackage, loadExtras } from '../services/export/manifest';
import baseline from '../../tests/fixtures/experience/stage-compatibility.json';
import { stagePlanPdf, stageSectionPdf } from '../../shared/export/plans';
import { rigMvr } from '../../shared/export/mvr';
import { writeDxf } from '../services/export/dxf';
import { materialManifest } from '../../shared/materials';
import {analyzeExhibition} from '../../shared/lens/experience/exhibition';
let user: TestUser, scene: Scene;
beforeEach(async () => { await resetDatabase(); user = await registerUser('preset-owner@example.invalid'); scene = await createScene(user, { bounds: { width: 20, depth: 12, height: 8 } }); });
it('saves exact IDs/order/geometry through D1 reload, operations, undo/redo and take restore', async () => {
    const plan = savedPreset(scene), response = await edit(user, scene.id, [experienceOp(plan)]);
    expect(response.status).toBe(200);
    expect(experienceOf(await getScene(user, scene.id))).toEqual(plan);
    const takeResponse = await requestAs(user, `/api/scenes/${scene.id}/takes`, json('POST', { name: 'Saved journey' }));
    expect(takeResponse.status).toBe(201);
    const take = await takeResponse.json() as Take;
    const changed = structuredClone(plan);
    changed.zones[0].outline[0].x = -7.5;
    for (const next of [changed, plan, changed]) {
        expect((await edit(user, scene.id, [experienceOp(next)])).status).toBe(200);
        const read = experienceOf(await getScene(user, scene.id))!;
        expect(read).toEqual(next);
        expect(read.routes).toEqual(plan.routes);
    }
    const restore = await requestAs(user, `/api/takes/${take.id}/restore`, json('POST', {}));
    expect(restore.status).toBe(200);
    expect(experienceOf(await getScene(user, scene.id))).toEqual(plan);
    const stored = await env.DB.prepare('SELECT snapshot FROM takes WHERE id=?').bind(take.id).first<{
        snapshot: string;
    }>();
    expect(experienceOf(JSON.parse(stored!.snapshot))).toEqual(plan);
});
it('reports the stable offending segment even when both endpoints are inside a concave venue', () => {
    const plan = savedPreset(scene);
    expect(routeVenueViolations(plan)).toEqual([{ routeId: 'route-journey', segmentId: 'across-notch', segmentIndex: 1 }]);
    expect(analyzeExhibition(plan,scene).routes[0].withinVenue).toBe(false);
    const changed = structuredClone(plan);
    changed.zones.reverse();
    expect(routeVenueViolations(changed)).toEqual(routeVenueViolations(plan));
});
it('rejects malformed identities/references/bounds atomically and protects stale/foreign operations', async () => {
    const plan = savedPreset(scene);
    for (const change of [
        (p: typeof plan) => { p.routes[0].segmentIds = ['missing']; },
        (p: typeof plan) => { p.routes[0].waypointIds![1] = 'arrival'; },
        (p: typeof plan) => { p.routes[0].zoneIds = ['foreign-zone']; },
        (p: typeof plan) => { Reflect.deleteProperty(p.routes[0],'segmentIds'); },
        (p: typeof plan) => { Reflect.deleteProperty(p.routes[0],'stopIds'); },
        (p: typeof plan) => { p.routes[0].stopIds=['only-one']; },
        (p: typeof plan) => { p.routes[0].stopIds[1]=p.routes[0].waypointIds[0]; },
        (p: typeof plan) => { p.venue![0].x = 1000; },
        (p: typeof plan) => { p.zones[1].id = 'zone-entry'; },
    ]) {
        const invalid = structuredClone(plan);
        change(invalid);
        expect(() => validateSavedExperience(invalid, scene)).toThrow();
        expect((await edit(user, scene.id, [experienceOp(invalid)])).status).toBeGreaterThanOrEqual(400);
        expect(experienceOf(await getScene(user, scene.id))).toBeNull();
    }
    expect((await edit(user, scene.id, [experienceOp(plan)])).status).toBe(200);
    expect((await requestAs(user, `/api/scenes/${scene.id}/ops`, json('POST', { baseRevision: scene.revision, ops: [experienceOp(null)] }))).status).toBe(409);
    const other = await registerUser('preset-other@example.invalid');
    expect((await requestAs(other, `/api/scenes/${scene.id}/ops`, json('POST', { baseRevision: (await getScene(user, scene.id)).revision, ops: [experienceOp(null)] }))).status).toBe(404);
});
it('exports precisely the saved ordered references and preserves the portable handoff', async () => {
    const plan = savedPreset(scene), saved = applyOps(scene, [experienceOp(plan)]);
    const ctx = { env, userId: user.id, sceneId: scene.id, scene: saved };
    const pkg = planPackage(saved, 'stage', await loadExtras(ctx, 'stage'));
    const file = pkg.files.find(f => f.path === 'experience/plan.json');
    expect(file?.writer).toBe('experience-plan');
    const output = await contributor(file!.writer)!.write(file!.path, saved, undefined, ctx);
    expect(JSON.parse(output as string)).toEqual(plan);
    const portable = JSON.parse(experienceHandoff(plan, saved)['exhibition-layout.json']);
    expect(portable.routes[0].zoneIds).toEqual(plan.routes[0].zoneIds);
    expect(portable.routes[0].segmentIds).toEqual(plan.routes[0].segmentIds);
    expect(portable.routes[0].stopIds).toEqual(plan.routes[0].stopIds);
    expect(portable.venue).toEqual(plan.venue);
});
it('permutes repeated zone visits by stable stop identity without changing geometry or source data',()=>{
    const plan=savedPreset(scene),before=JSON.stringify(plan);
    const next=reorderExperienceStops(plan,'route-journey',['stop-return','stop-arrival','stop-immersive']);
    expect(next.routes[0].zoneIds).toEqual(['zone-entry','zone-entry','zone-immersive-exit']);
    expect(next.routes[0].stopIds).toEqual(['stop-return','stop-arrival','stop-immersive']);
    expect(next.routes[0].waypointIds).toEqual(plan.routes[0].waypointIds);
    expect(next.routes[0].segmentIds).toEqual(plan.routes[0].segmentIds);
    expect(JSON.stringify(plan)).toBe(before);
    for(const order of [['stop-arrival'],['stop-arrival','stop-arrival','stop-return'],['stop-arrival','stop-immersive','foreign']])
        expect(()=>reorderExperienceStops(plan,'route-journey',order)).toThrow('Invalid stop ordering');
});
it('never defaults, changes disciplines or rewrites an existing scene when registered', async () => {
    const bytes = JSON.stringify(scene), opened = sceneSchema.parse(JSON.parse(bytes));
    expect(opened).toEqual(scene);
    expect(experienceOf(opened)).toBeNull();
    expect(opened.discipline).toBe('stage');
    const ctx = { env, userId: user.id, sceneId: scene.id, scene: opened }, pkg = planPackage(opened, 'stage', await loadExtras(ctx, 'stage'));
    expect(pkg.files.some(f => f.writer === 'experience-plan')).toBe(false);
    expect(pkg.targets.some(t => t.requiresExperience)).toBe(false);
    expect(sceneContent(opened)).toEqual(sceneContent(scene));
});
it('opens and exports the existing main stage fixture byte-identically to the pre-preset golden', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(baseline.fixedTime));
    try {
        const opened = sceneSchema.parse(baseline.scene);
        expect(JSON.stringify(opened)).toBe(baseline.opened);
        const files: Record<string, string | Uint8Array> = {
            'stage/ground-plan.pdf': await stagePlanPdf(opened), 'stage/section.pdf': await stageSectionPdf(opened),
            'stage/rig.mvr': rigMvr(opened), 'stage/layout.dxf': writeDxf(opened), 'materials.json': JSON.stringify(materialManifest(opened), null, 2),
        };
        for (const [path, bytes] of Object.entries(files)) {
            const digest = await crypto.subtle.digest('SHA-256', typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes);
            const hash = Array.from(new Uint8Array(digest), v => v.toString(16).padStart(2, '0')).join('');
            expect(hash, path).toBe(baseline.sha256[path as keyof typeof baseline.sha256]);
        }
    }
    finally {
        vi.useRealTimers();
    }
});
it('preserves opaque Unicode and whitespace planning IDs rather than normalizing references on reload',async()=>{
  const plan=savedPreset(scene),old=plan.zones[0].id,next=' エントリー ';
  plan.zones[0].id=next;plan.routes[0].zoneIds=plan.routes[0].zoneIds!.map(id=>id===old?next:id);
  plan.routes[0].waypointIds![0]=' 到着 ';plan.routes[0].segmentIds![0]=' 進路 ';
  expect((await edit(user,scene.id,[experienceOp(plan)])).status).toBe(200);
  expect(experienceOf(await getScene(user,scene.id))).toEqual(plan);
});
