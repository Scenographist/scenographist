// #140: stand drawing PDF, graphics schedule CSV and visitor route sheet from
// the saved #133 Experience/Exhibition preset. Synthetic authored geometry only.
import { beforeEach, expect, it } from 'vitest';
import { env } from 'cloudflare:test';
import { PDFDocument, PDFRawStream, decodePDFRawStream } from 'pdf-lib';
import type { Scene } from '../../shared/scene';
import { experienceOp } from '../../shared/lens/experience/saved';
import { GRAPHICS_HEADER, ROUTE_HEADER, gridSetOut } from '../../shared/lens/experience/packs';
import { savedPreset } from '../../tests/fixtures/experience/saved-preset';
import { createScene, getScene, edit, primitive } from './scene-fixtures';
import { registerUser, resetDatabase, requestAs, json, type TestUser } from './helpers';
import { contributor } from '../services/export/registry';
import { planPackage, loadExtras } from '../services/export/manifest';
import { parseCsv } from '../services/export/csv';
import { defaultArchSettings } from '../../shared/lens/arch/schema';
import type { Take } from '../../shared/takes';

const PACK_FILES = ['experience/stand-drawing.pdf', 'experience/graphics-schedule.csv', 'experience/visitor-route.csv'];
let user: TestUser, scene: Scene;

function presetWithGraphics(s: Scene) {
  const plan = savedPreset(s);
  plan.equipment = [
    { id: 'gfx-arrival', objectId: 'arrival-panel', zoneId: 'zone-entry', kind: 'graphics', ratedWatts: null, powerSource: 'unknown', notes: '=HYPERLINK("x")' },
    { id: 'gfx-exit', objectId: 'exit-panel', zoneId: 'zone-immersive-exit', kind: 'graphics', ratedWatts: null, powerSource: 'unknown', notes: '' },
    { id: 'av-projector', objectId: 'projector', zoneId: 'zone-immersive-exit', kind: 'projection', ratedWatts: 450, powerSource: 'manufacturer', notes: '' },
  ];
  plan.sequence = [{ zoneId: 'zone-entry', assumedDurationSeconds: 45 } as (typeof plan.sequence)[number]];
  return plan;
}

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser('packs-owner@example.invalid');
  scene = await createScene(user, { bounds: { width: 20, depth: 12, height: 8 } });
  const objects = [
    primitive('box', 'arrival-panel', { name: 'Arrival graphic', position: { x: -6, y: 1.2, z: -3.2 }, size: { width: 2.4, height: 2.4, depth: 0.05 } }),
    primitive('box', 'exit-panel', { name: 'Exit graphic', position: { x: 6, y: 1.5, z: -3.2 }, size: { width: 1.2, height: 3, depth: 0.05 } }),
    primitive('box', 'projector', { name: 'Projector', position: { x: 6, y: 3, z: -1.5 }, size: { width: 0.5, height: 0.3, depth: 0.5 } }),
  ];
  expect((await edit(user, scene.id, objects.map((object) => ({ type: 'add', object })))).status).toBe(200);
});

async function saved(plan = presetWithGraphics(scene)) {
  expect((await edit(user, scene.id, [experienceOp(plan)])).status).toBe(200);
  return getScene(user, scene.id);
}
async function write(s: Scene, path: string, options?: Record<string, unknown>) {
  const ctx = { env, userId: user.id, sceneId: s.id, scene: s, options };
  const pkg = planPackage(s, 'stage', await loadExtras(ctx, 'stage'), options);
  const file = pkg.files.find((f) => f.path === path);
  expect(file?.writer).toBe('experience-packs');
  const out = await contributor(file!.writer)!.write(file!.path, s, undefined, ctx);
  return { file: file!, out };
}
/** Visible text of every page content stream (pdf-lib writes WinAnsi hex strings). */
async function pdfText(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes);
  let text = '';
  for (const [, obj] of doc.context.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const raw = new TextDecoder('latin1').decode(decodePDFRawStream(obj).decode());
    for (const m of raw.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g))
      text += m[1].replace(/../g, (h) => String.fromCharCode(parseInt(h, 16))) + '\n';
  }
  return { doc, text };
}

it('lists route-sheet stops in the same ordered stop and zone ids as the saved route', async () => {
  const s = await saved();
  const { out, file } = await write(s, 'experience/visitor-route.csv');
  const rows = parseCsv(out as string);
  expect(rows[0]).toEqual(ROUTE_HEADER);
  const body = rows.slice(1), col = (name: string) => body.map((r) => r[ROUTE_HEADER.indexOf(name)]);
  expect(col('Stop ID')).toEqual(['stop-arrival', 'stop-immersive', 'stop-return']);
  expect(col('Zone ID')).toEqual(['zone-entry', 'zone-immersive-exit', 'zone-entry']);
  expect(col('Stop')).toEqual(['1', '2', '3']);
  expect(col('Revisit')).toEqual(['no', 'no', 'yes']);
  // Dwell is the owner's saved assumption, never a default zero.
  expect(col('Dwell intent (s)')).toEqual(['45', '', '45']);
  expect(col('Dwell basis')).toEqual(['owner assumption', 'unknown', 'owner assumption']);
  expect(col('Target width (m)')).toEqual(['1', '1', '1']);
  expect(col('Source')[0]).toBe(`live scene, revision ${s.revision}`);
  expect(file.fidelity).toBe('exact');
  expect((out as string).includes('\r\n')).toBe(true);
});

it('writes one graphics-schedule row per graphic surface that parses with a standard CSV reader', async () => {
  const s = await saved();
  const { out } = await write(s, 'experience/graphics-schedule.csv');
  const rows = parseCsv(out as string);
  expect(rows[0]).toEqual(GRAPHICS_HEADER);
  expect(rows.every((r) => r.length === GRAPHICS_HEADER.length)).toBe(true);
  const body = rows.slice(1), at = (r: string[], name: string) => r[GRAPHICS_HEADER.indexOf(name)];
  expect(body.map((r) => at(r, 'Surface ID'))).toEqual(['gfx-arrival', 'gfx-exit']);
  expect(body.map((r) => at(r, 'Object ID'))).toEqual(['arrival-panel', 'exit-panel']);
  expect(body.map((r) => [at(r, 'Width (m)'), at(r, 'Height (m)')])).toEqual([['2.4', '2.4'], ['1.2', '3']]);
  expect(body.map((r) => at(r, 'Zone'))).toEqual(['Entry', 'Immersive room / Exit']);
  const set = gridSetOut(savedPreset(s), { x: -6, z: -3.2 });
  expect(at(body[0], 'Grid')).toBe(set.ref);
  expect(at(body[0], 'X (m)')).toBe('-6');
  // Formula-like free text is neutralised; the projector is not a graphic surface.
  expect(at(body[0], 'Notes')).toBe(`'=HYPERLINK("x")`);
  expect(out as string).not.toContain('projector');
});

it('states units and the source take revision on the stand drawing PDF', async () => {
  const s = await saved();
  const take = await (await requestAs(user, `/api/scenes/${s.id}/takes`, json('POST', { name: 'Stand v2' }))).json() as Take;
  const { out } = await write(s, 'experience/stand-drawing.pdf', { takeId: take.id });
  const { doc, text } = await pdfText(out as Uint8Array);
  expect(doc.getTitle()).toContain('stand plan and elevation');
  expect(text).toContain('Units: metres');
  expect(text).toContain(`take ${take.number} "Stand v2", scene revision ${s.revision}`);
  expect(text).toContain('Stand width');
  expect(text).toContain('Stand depth');
  expect(text).toContain('Front elevation');
  expect(text).toMatch(/Height/);
  expect(text).toContain('0.20 m west and 0.23 m north of grid C-7/R-3');
});

it('switches the drawing to feet and inches and survives a deleted source take', async () => {
  let s = await saved();
  expect((await edit(user, s.id, [{ type: 'set scene setting', key: 'lens-arch', value: { ...defaultArchSettings, units: 'imperial' } }])).status).toBe(200);
  s = await getScene(user, s.id);
  const { text } = await pdfText((await write(s, 'experience/stand-drawing.pdf', { takeId: 'take-that-was-deleted' })).out as Uint8Array);
  expect(text).toContain('Units: feet and inches');
  expect(text).toContain(`deleted take, scene revision ${s.revision}`);
  expect(text).toMatch(/\d+'/);
});

it('plans nothing without a saved preset and nothing for another user', async () => {
  const bare = await getScene(user, scene.id);
  const ctx = { env, userId: user.id, sceneId: bare.id, scene: bare };
  const pkg = planPackage(bare, 'stage', await loadExtras(ctx, 'stage'));
  expect(pkg.files.some((f) => PACK_FILES.includes(f.path))).toBe(false);
  expect(pkg.targets.some((t) => t.id === 'stage-experience-packs')).toBe(false);
  const s = await saved();
  for (const kind of ['previs', 'stage', 'engine', 'bim'] as const) {
    const c = { env, userId: user.id, sceneId: s.id, scene: s };
    const files = planPackage(s, kind, await loadExtras(c, kind)).files.map((f) => f.path);
    for (const p of PACK_FILES) expect(files).toContain(p);
  }
  // A take id from another user resolves to no take, never their name.
  const other = await registerUser('packs-other@example.invalid');
  const otherScene = await createScene(other);
  const foreign = await (await requestAs(other, `/api/scenes/${otherScene.id}/takes`, json('POST', { name: 'Private' }))).json() as Take;
  const { out } = await write(s, 'experience/visitor-route.csv', { takeId: foreign.id });
  expect(out as string).not.toContain('Private');
});
