// node --test scripts/device/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANNOUNCEMENTS, PINNED, REPEATS, SCHEMA, STEPS, csv, validate, CSV_COLUMNS } from './evidence.mjs';

const sample = (label, load, n, extra = {}) => ({
  kind: 'measurement', label, route: `/studio/scene-${label}`, load, sample: n, ok: true,
  firstEditable: { ms: 900, method: 'scene-response+canvas' }, contentVisibleMs: label === 'large asset' ? 5000 : null,
  orbit: { frames: 500, p50Ms: 16.7, p95Ms: 33.4, maxMs: 50, over50Ms: 0, performed: true },
  inputDelay: { supported: false }, peakJsHeapBytes: null, resourceTimingSettled: { totalTransferBytes: 0, transferSizeExposed: false, byCategory: {} }, ...extra,
});
function physical() {
  const collected = [], wire = [];
  for (const [label, route] of [['venue', 'venue'], ['large asset', 'largeAsset']])
    for (const load of ['cold', 'warm']) for (let n = 1; n <= REPEATS[load]; n++) { collected.push(sample(label, load, n)); wire.push({ route, load, sample: n, downBytes: 1000, source: 'lan-proxy' }); }
  for (const s of [60, 600]) collected.push({ kind: 'background', route: '/studio/x', hiddenForMs: s * 1000, manual: { outcome: 'notice', editKept: true, selectionKept: true } });
  return {
    schema: SCHEMA, recordedAt: '2026-12-10T09:00:00Z', operatorRole: 'owner',
    build: { commit: '8e5c8cb4bac45895cbf7912005c1ba9f714bb662', originKind: 'local-adb' },
    fixture: { venueSha256: PINNED.venueSha256, largeAssetSha256: PINNED.largeAssetSha256 },
    device: { class: 'phone', physical: true, model: 'Example phone', os: 'Android', osVersion: '16', browser: 'Chrome', browserVersion: '150' },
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
