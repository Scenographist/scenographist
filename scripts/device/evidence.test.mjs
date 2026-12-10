// node --test scripts/device/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANNOUNCEMENTS, PINNED, REPEATS, SCHEMA, STEPS, UNITS, csv, join, validate, CSV_COLUMNS } from './evidence.mjs';

const PHONE = { userAgent: 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36 Chrome/150.0 Mobile Safari/537.36', secureContext: true, timeZone: 'Europe/London', utcOffsetMinutes: 0, renderer: 'Adreno (TM) 740', vendor: 'Qualcomm' };
let clock = Date.parse('2026-12-10T09:00:00Z');
const stamp = () => new Date((clock += 60_000)).toISOString();

const sample = (label, load, n, extra = {}) => ({
  kind: 'measurement', collector: 'scenographist.device-collector/1', recordedAt: stamp(), environment: { ...PHONE },
  label, route: `/studio/scene-${label}`, load, sample: n, ok: true,
  firstEditable: { ms: 900, method: 'scene-response+canvas' }, contentVisibleMs: label === 'large asset' ? 5000 : null,
  orbit: { frames: 500, p50Ms: 16.7, p95Ms: 33.4, maxMs: 50, over50Ms: 0, performed: true },
  inputDelay: { supported: false }, peakJsHeapBytes: null, resourceTimingSettled: { totalTransferBytes: 0, transferSizeExposed: false, byCategory: {} }, ...extra,
});
function physical() {
  const collected = [], wire = [];
  for (const [label, route] of [['venue', 'venue'], ['large asset', 'largeAsset']])
    for (const load of ['cold', 'warm']) for (let n = 1; n <= REPEATS[load]; n++) { collected.push(sample(label, load, n)); wire.push({ route, load, sample: n, downBytes: 1000, source: 'lan-proxy' }); }
  for (const s of [60, 600]) collected.push({ kind: 'background', collector: 'scenographist.device-collector/1', recordedAt: stamp(), environment: { ...PHONE }, route: '/studio/x', hiddenForMs: s * 1000, manual: { outcome: 'notice', editKept: true, selectionKept: true } });
  return {
    schema: SCHEMA, recordedAt: '2026-12-10T09:00:00Z', operatorRole: 'owner',
    build: { commit: '8e5c8cb4bac45895cbf7912005c1ba9f714bb662', originKind: 'local-adb', secureContext: true },
    fixture: { venueSha256: PINNED.venueSha256, largeAssetSha256: PINNED.largeAssetSha256 },
    device: { class: 'phone', physical: true, model: 'Example phone', os: 'Android', osVersion: '16', browser: 'Chrome', browserVersion: '150' },
    units: { ...UNITS }, clock: { timeZone: 'Europe/London', utcOffsetMinutes: 0, deviceClockOffsetSeconds: null },
    permissions: [
      { name: 'camera', prompt: 'shown', afterDeny: 'notice with a retry button', afterAllow: 'camera preview opened' },
      { name: 'microphone', prompt: 'shown', afterDeny: 'typed brief only', afterAllow: 'recording started' },
    ],
    assistiveTechnology: { name: 'TalkBack', version: '16', approvedForRecording: true },
    collected, wire, memory: [],
    briefToReview: STEPS.map((_, i) => ({ step: i + 1, status: 'done' })),
    announcements: ANNOUNCEMENTS.map((a) => ({ id: a.id, expected: a.expected, heard: a.expected, match: 'exact' })),
    blocked: [],
  };
}

test('a complete physical record validates', () => {
  const r = validate(physical());
  assert.deepEqual(r.errors, []);
  assert.equal(r.rows.length, 2 * (REPEATS.cold + REPEATS.warm));
});
test('missing warm repeats fail a final record but only warn in draft', () => {
  const rec = physical();
  rec.collected = rec.collected.filter((c) => !(c.load === 'warm' && c.sample === REPEATS.warm));
  assert.ok(validate(rec).errors.some((e) => /warm: 4 complete sample/.test(e)));
  assert.deepEqual(validate(rec, { draft: true }).errors, []);
});
test('a fixture digest mismatch is rejected', () => {
  const rec = physical(); rec.fixture.largeAssetSha256 = 'f'.repeat(64);
  assert.ok(validate(rec).errors.some((e) => /largeAssetSha256/.test(e)));
});
test('privacy: emails, credential fields and IP addresses are rejected', () => {
  for (const mutate of [(r) => { r.announcements[0].heard = 'someone@example.com'; }, (r) => { r.device.password = 'x'; }, (r) => { r.limitations = ['served from 192.168.1.20']; }]) {
    const rec = physical(); mutate(rec);
    assert.ok(validate(rec).errors.some((e) => /^privacy/.test(e)));
  }
});
test('spoken announcements require an approved screen reader, and defects need an issue link', () => {
  const rec = physical(); rec.assistiveTechnology.approvedForRecording = false;
  rec.briefToReview[2] = { step: 3, status: 'defect' };
  const errors = validate(rec).errors;
  assert.ok(errors.some((e) => /approved screen reader/.test(e)));
  assert.ok(errors.some((e) => /defect needs its issue link/.test(e)));
});
test('CSV has the template columns and one row per item', () => {
  const lines = csv(physical()).trim().split('\n');
  assert.equal(lines[0], CSV_COLUMNS.join(','));
  assert.equal(lines.length, 1 + 2 * (REPEATS.cold + REPEATS.warm) + 2 + STEPS.length + ANNOUNCEMENTS.length);
});

test('a software row relabelled physical is rejected: SwiftShader, headless, or a harness row', () => {
  const soft = physical(); soft.collected[0].environment.renderer = 'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)';
  assert.ok(validate(soft).errors.some((e) => /venue cold 1: software renderer/.test(e)));
  const headless = physical(); headless.collected[1].environment.userAgent = 'Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/150.0';
  assert.ok(validate(headless).errors.some((e) => /venue cold 2: headless browser/.test(e)));
  const harness = physical(); delete harness.collected[2].collector; harness.collected[2].environment = undefined;
  assert.ok(validate(harness, { draft: true }).errors.some((e) => /venue cold 3: not a scenographist.device-collector\/1 row/.test(e)));
  // The same rows in a record labelled software are fine.
  soft.device.physical = false; assert.ok(!validate(soft).errors.some((e) => /software renderer/.test(e)));
});
test('a repeated paste does not count twice, and join skips results already present', () => {
  const rec = physical();
  const cold = rec.collected.filter((c) => c.label === 'venue' && c.load === 'cold');
  rec.collected = rec.collected.filter((c) => !(c.label === 'venue' && c.load === 'cold' && c.sample === 3));
  rec.collected.push(cold[0], cold[1]); // samples 1 and 2 pasted twice: 4 rows, still only 2 samples
  const errors = validate(rec).errors;
  assert.ok(errors.some((e) => /venue cold #1: 2 complete rows/.test(e)));
  assert.ok(errors.some((e) => /venue cold: 2 complete sample/.test(e)));
  const fresh = physical(); const all = fresh.collected; fresh.collected = all.slice(0, 3);
  const r1 = join(fresh, [{ collector: 'scenographist.device-collector/1', results: all.slice(0, 5) }]);
  const r2 = join(fresh, [{ collector: 'scenographist.device-collector/1', results: all }]);
  assert.deepEqual([r1, r2], [{ added: 2, skipped: 3 }, { added: all.length - 5, skipped: 5 }]);
  assert.deepEqual(validate(fresh).errors, []);
});
test('an interrupted sample re-run with the same number is one sample, and draft lists what remains', () => {
  const rec = physical();
  rec.collected.unshift({ ...rec.collected[0], recordedAt: '2026-12-10T08:59:00Z', ok: false, error: 'interrupted: the measured frame was closed or replaced' });
  assert.deepEqual(validate(rec).errors, []);
  const partial = physical(); partial.collected = partial.collected.slice(0, 4);
  const draft = validate(partial, { draft: true });
  assert.deepEqual(draft.errors, []);
  assert.ok(draft.warnings.some((w) => /venue warm: 1 complete sample/.test(w)));
  assert.ok(draft.warnings.some((w) => /largeAsset cold: 0 complete sample/.test(w)));
});
test('secure context: the collector\'s reading must match the origin, and camera steps need a secure page', () => {
  const lan = physical(); lan.build.originKind = 'local-lan';
  assert.ok(validate(lan).errors.some((e) => /local-lan is plain http, but the collector saw a secure page/.test(e)));
  for (const c of lan.collected) c.environment.secureContext = false;
  const errors = validate(lan).errors;
  assert.ok(errors.some((e) => /step 3: cannot be done in a non-secure context/.test(e)));
  assert.ok(errors.some((e) => /permissions camera: a prompt cannot be shown in a non-secure context/.test(e)));
  const adb = physical(); for (const c of adb.collected) c.environment.secureContext = false;
  assert.ok(validate(adb).errors.some((e) => /originKind local-adb should be secure/.test(e)));
});
test('physical records state units, the device clock and both permission prompts', () => {
  const rec = physical(); delete rec.units; delete rec.clock; rec.permissions = [{ name: 'camera', prompt: 'shown' }];
  const errors = validate(rec).errors;
  assert.ok(errors.some((e) => /^units must be exactly/.test(e)));
  assert.ok(errors.some((e) => /clock.timeZone and clock.utcOffsetMinutes/.test(e)));
  assert.ok(errors.some((e) => /microphone prompt behaviour missing/.test(e)));
  assert.ok(errors.some((e) => /camera: record what happened after Deny and after Allow/.test(e)));
  const wrong = physical(); wrong.units.durations = 's';
  assert.ok(validate(wrong).errors.some((e) => /^units/.test(e)));
});
