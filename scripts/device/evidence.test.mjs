// node --test scripts/device/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANNOUNCEMENTS, PINNED, REPEATS, SCHEMA, STEPS, UNITS, compare, csv, join, summary, validate, CSV_COLUMNS } from './evidence.mjs';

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
test('timestamps need a time and a zone, on the record and on each row', () => {
  // Shape, then the calendar: 30 February, month 13, 25:00 and :60 have the right shape but never happened.
  for (const bad of ['2026-12-10', '2026-12-10T09:00:00', 'yesterday', '2026-02-30T09:00:00Z', '2026-13-01T09:00:00Z', '2026-12-10T25:00:00Z', '2026-12-10T09:60:00Z', '2026-12-10T09:00:60Z']) {
    const rec = physical(); rec.recordedAt = bad;
    assert.ok(validate(rec).errors.some((e) => /^recordedAt must be a real ISO date and time with a zone/.test(e)), bad);
  }
  const leap = physical(); leap.collected[0].recordedAt = '2026-02-29T09:00:00Z';
  assert.ok(validate(leap).errors.some((e) => /venue cold 1: recordedAt must be a real/.test(e)), '2026 is not a leap year');
  const row = physical(); row.collected[0].recordedAt = '2026-12-10 09:00';
  assert.ok(validate(row).errors.some((e) => /venue cold 1: recordedAt must be/.test(e)));
  const offset = physical(); offset.recordedAt = '2026-12-10T10:00:00+01:00';
  assert.deepEqual(validate(offset).errors, []);
});
test('a missing browser version is an error on a device and a warning on software', () => {
  const dev = physical(); dev.device.browserVersion = '';
  assert.ok(validate(dev).errors.includes('device.browserVersion is required for a physical device'));
  const soft = physical(); soft.device.physical = false; delete soft.device.browserVersion;
  assert.ok(validate(soft).warnings.some((w) => /^device.browserVersion is missing/.test(w)));
});
test('the device model is not a viewport, and a phone row measured at desktop width is refused', () => {
  const rec = physical(); rec.device.model = '412x915';
  assert.ok(validate(rec).errors.some((e) => /device.model "412x915" is a size/.test(e)));
  const wide = physical(); wide.collected[0].environment.screen = '412x915'; wide.collected[0].frameViewport = '980x1995';
  assert.ok(validate(wide).errors.some((e) => /venue cold 1: measured at 980 CSS px on a 412 px screen/.test(e)));
  const right = physical(); right.collected[0].environment.screen = '412x915'; right.collected[0].frameViewport = '412x839';
  assert.deepEqual(validate(right).errors, []);
});
test('a restarted sample is a new observation: join keeps both attempts by id', () => {
  const rec = physical(); rec.collected.forEach((c, i) => { c.id = `obs-${i}`; });
  const first = { ...rec.collected[0], id: 'obs-retry-a', ok: false, error: 'interrupted' };
  const again = { ...rec.collected[0], id: 'obs-retry-b' }; // same route, load, sample and even the same second
  const fresh = physical(); fresh.collected = rec.collected.slice(1);
  assert.deepEqual(join(fresh, [{ results: [first, again, again] }]), { added: 2, skipped: 1 });
  rec.collected.push(rec.collected[3]);
  assert.ok(validate(rec).errors.some((e) => /observation obs-3 appears 2 times/.test(e)));
});
test('a wrong row is voided with a reason and the other rows stay untouched', () => {
  const rec = physical();
  const before = JSON.stringify(rec.collected.slice(1));
  rec.collected[0].void = { reason: 'operator dragged before ORBIT NOW' };
  const r = validate(rec);
  assert.ok(r.errors.some((e) => /venue cold: 2 complete sample/.test(e)), 'a voided sample no longer counts');
  assert.equal(r.rows.find((x) => x.voided).voided, 'operator dragged before ORBIT NOW');
  assert.equal(JSON.stringify(rec.collected.slice(1)), before);
  rec.collected.push({ ...rec.collected[0], void: undefined, id: 'obs-rerun', recordedAt: '2026-12-10T12:00:00Z' });
  delete rec.collected.at(-1).void;
  assert.deepEqual(validate(rec).errors, [], 'the re-run under the same number restores the count');
  const wire = physical(); wire.wire[0].void = { reason: 'counter not reset before this sample' };
  wire.wire.push({ ...wire.wire[0], void: undefined, downBytes: 2000 }); delete wire.wire.at(-1).void;
  assert.deepEqual(validate(wire).errors, [], 'a voided wire reading and its replacement are not a duplicate');
  const bare = physical(); bare.collected[0].void = true;
  assert.ok(validate(bare).errors.some((e) => /void needs a reason/.test(e)));
});
test('local-lan-https is a secure origin: secure rows pass, a non-secure reading is refused', () => {
  const ok = physical(); ok.build.originKind = 'local-lan-https';
  assert.deepEqual(validate(ok).errors, []);
  const bad = physical(); bad.build.originKind = 'local-lan-https'; for (const c of bad.collected) c.environment.secureContext = false;
  assert.ok(validate(bad).errors.some((e) => /originKind local-lan-https should be secure/.test(e)));
});

// Dec 11: device identity, blocked steps, spoken results, units, pooling and comparisons.
const errorsOf = (rec, re) => validate(rec).errors.filter((e) => re.test(e));

test('a physical claim names real hardware: no blank, placeholder or version-less fields', () => {
  for (const [k, v] of [['model', ''], ['model', 'unknown'], ['model', 'N/A'], ['osVersion', '  '], ['osVersion', 'latest'], ['browser', '-'], ['browserVersion', 'current']]) {
    const rec = physical(); rec.device[k] = v;
    assert.equal(errorsOf(rec, new RegExp(`^device\\.${k}`)).length, 1, `${k}=${JSON.stringify(v)}`);
  }
  const software = physical(); software.device.physical = false; software.device.model = 'unknown';
  assert.equal(errorsOf(software, /^device\.model/).length, 0, 'a software record may leave hardware unnamed');
});

test('one record is one device: a copy from another phone is refused, and a phone record with a desktop GPU is emulation', () => {
  const mixed = physical();
  mixed.collected[1].environment = { ...PHONE, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Version/18.2 Mobile/15E148 Safari/604.1', renderer: 'Apple GPU' };
  assert.equal(errorsOf(mixed, /different browsers or devices/).length, 1);
  const voided = physical(); voided.collected[1] = { ...mixed.collected[1], void: { reason: 'pasted from the iPhone run by mistake' } };
  assert.equal(errorsOf(voided, /different browsers or devices/).length, 0, 'a voided stray row does not pool');
  const devtools = physical();
  for (const c of devtools.collected) c.environment = { ...PHONE, renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0, D3D11)', vendor: 'Google Inc. (NVIDIA)' };
  assert.ok(errorsOf(devtools, /desktop GPU .* in a phone record/).length >= 1);
  const tablet = physical(); tablet.device.class = 'tablet';
  for (const c of tablet.collected) c.environment = { ...PHONE, renderer: 'ANGLE (Intel, Intel(R) Iris(R) Xe Graphics Direct3D11)' };
  assert.equal(errorsOf(tablet, /desktop GPU/).length, 0, 'a Windows tablet may have an Intel GPU');
});

test('background returns: one about 60 s and one about 10 min, not two of the same', () => {
  const twins = physical();
  for (const b of twins.collected.filter((c) => c.kind === 'background')) b.hiddenForMs = 61_000;
  assert.match(errorsOf(twins, /^backgrounding/)[0], /have: 61 s, 61 s/);
  const evicted = physical();
  const ten = evicted.collected.filter((c) => c.kind === 'background')[1];
  ten.hiddenForMs = null; ten.manual.awaySeconds = 610; ten.manual.outcome = 'reload';
  assert.equal(errorsOf(evicted, /^backgrounding/).length, 0, 'an evicted tab is timed by the operator');
  // Each background record is its own window: it never joins the measurement medians.
  assert.equal(validate(physical()).rows.length, 2 * (REPEATS.cold + REPEATS.warm));
});

test('a blocked step names its first failed step and a next owner action', () => {
  const rec = physical();
  for (const n of [3, 4, 5, 6]) rec.briefToReview[n - 1] = { step: n, status: 'blocked', reason: 'no secure context over the LAN address' };
  assert.equal(errorsOf(rec, /blocked, but no blocked entry names it/).length, 4);
  rec.blocked = [{ reason: 'no secure context', nextOwnerAction: 'trust the local CA (section 4)' }];
  assert.equal(errorsOf(rec, /name the first step or route that failed/).length, 1);
  rec.blocked[0].step = '3–6';
  assert.deepEqual(errorsOf(rec, /blocked/), []);
});

test('a spoken pass must contain the name and state; empty, different or missing results never pass silently', () => {
  const at = (id, patch) => { const rec = physical(); Object.assign(rec.announcements.find((a) => a.id === id), patch); return rec; };
  assert.equal(errorsOf(at('field-object-screen', { heard: '', match: 'exact' }), /heard text required/).length, 1);
  assert.match(errorsOf(at('field-object-screen', { heard: 'Screen, button', match: 'equivalent' }), /field-object-screen/)[0], /does not contain "generating" and "42"/);
  assert.match(errorsOf(at('field-object-plinth', { heard: 'button', match: 'exact' }), /field-object-plinth/)[0], /"Plinth" and "failed"/);
  // The reader's own words for the same name and state are a pass.
  for (const [id, heard] of [['field-object-screen', 'Screen, generating 42 percent, button'], ['field-object-plinth', 'Plinth failed, button, double-tap to activate'], ['files-filter-cad', '3D and CAD, radio button, checked, 4 of 4'], ['field-action-comment', 'Comment, shift J, dimmed, button']])
    assert.deepEqual(validate(at(id, { heard, match: 'equivalent' })).errors, [], heard);
  assert.equal(errorsOf(at('field-action-more', { heard: 'More, button', match: 'different' }), /needs its issue link/).length, 1);
  assert.equal(errorsOf(at('field-action-more', { heard: '', match: 'missing' }), /needs its issue link/).length, 1);
  assert.equal(errorsOf(at('field-action-more', { heard: '', match: 'not-run' }), /needs a reason/).length, 1);
});

test('every accessibility outcome serializes: one CSV row per announcement, with its match and issue or reason', () => {
  const rec = physical();
  const outcomes = [
    { match: 'exact' }, { match: 'equivalent' },
    { match: 'different', heard: 'Unlabelled button', issue: '#999' },
    { match: 'missing', heard: '', issue: 'https://github.com/Scenographist/scenographist/issues/999' },
    { match: 'not-run', heard: '', reason: 'TalkBack stopped reading the dialog; re-run' },
  ];
  rec.announcements = rec.announcements.map((a, i) => ({ ...a, ...outcomes[i % outcomes.length] }));
  assert.deepEqual(validate(rec).errors, []);
  const lines = csv(rec).trim().split('\n').filter((l) => l.startsWith('announcement,'));
  assert.equal(lines.length, ANNOUNCEMENTS.length);
  const col = (name) => CSV_COLUMNS.indexOf(name);
  const cells = lines.map((l) => l.match(/("([^"]|"")*"|[^,]*)(,|$)/g).map((c) => c.replace(/,$/, '')));
  assert.deepEqual([...new Set(cells.map((c) => c[col('match')]))].sort(), ['different', 'equivalent', 'exact', 'missing', 'not-run']);
  assert.ok(cells.some((c) => c[col('reason')] === '#999'));
});

test('memory and frame times keep their units: null for unknown memory, never 0; ms, ordered percentiles', () => {
  const zero = physical(); zero.memory = [{ route: 'venue', load: 'cold', sample: 1, peakBytes: 0, source: 'safari-timelines' }];
  assert.equal(errorsOf(zero, /never 0/).length, 1);
  const unknown = physical(); unknown.memory = [{ route: 'venue', load: 'cold', sample: 1, peakBytes: null, source: 'safari-timelines' }];
  assert.deepEqual(validate(unknown).errors, []);
  const heap = physical(); heap.collected[0].peakJsHeapBytes = 0;
  assert.equal(errorsOf(heap, /peakJsHeapBytes 0/).length, 1);
  const seconds = physical(); seconds.collected[0].orbit = { frames: 500, p50Ms: 0.0167, p95Ms: 0.0334, maxMs: 0.05, over50Ms: 0, performed: true };
  assert.equal(errorsOf(seconds, /under 1 ms/).length, 1);
  const swapped = physical(); swapped.collected[0].orbit = { frames: 500, p50Ms: 33, p95Ms: 17, maxMs: 50, over50Ms: 0, performed: true };
  assert.equal(errorsOf(swapped, /p50 ≤ p95 ≤ max/).length, 1);
  const short = physical(); short.collected[0].orbit = { frames: 5, p50Ms: 18, p95Ms: 120, maxMs: 120, over50Ms: 1, performed: true };
  assert.ok(validate(short).warnings.some((w) => /only 5 orbit frames, so p95 is the slowest frame/.test(w)));
});

test('input delay and the whole event duration are separate columns', () => {
  const rec = physical(); rec.collected[0].inputDelay = { supported: true, delayP50Ms: 2, delayP95Ms: 6, delayMaxMs: 9, durationP95Ms: 48 };
  const header = CSV_COLUMNS, row = csv(rec).split('\n')[1].split(',');
  assert.deepEqual([row[header.indexOf('input_delay_p95_ms')], row[header.indexOf('input_duration_p95_ms')]], ['6', '48']);
});

test('light and heavy routes report their own fields; orientations are not pooled; a mixed run keeps per-row verdicts', () => {
  const noVisible = physical(); noVisible.collected.find((c) => c.label === 'large asset').contentVisibleMs = null;
  assert.equal(errorsOf(noVisible, /no contentVisibleMs/).length, 1);
  assert.equal(errorsOf(physical(), /contentVisibleMs/).length, 0, 'the venue needs no large-asset time');
  const rotated = physical();
  for (const c of rotated.collected.filter((x) => x.kind === 'measurement')) c.frameViewport = '412x839';
  rotated.collected.find((c) => c.label === 'venue' && c.load === 'warm').frameViewport = '839x412';
  assert.match(errorsOf(rotated, /portrait and landscape/)[0], /^venue warm/);
  const mixed = physical();
  mixed.collected.push({ ...sample('venue', 'cold', 1), ok: false, error: 'interrupted: the measured frame was closed or replaced' });
  mixed.collected.push({ ...sample('venue', 'cold', 2), void: { reason: 'counter not reset before this sample' } });
  const { rows: r, errors } = validate(mixed);
  assert.deepEqual(errors, []);
  assert.deepEqual(r.filter((x) => x.route === 'venue' && x.load === 'cold').map((x) => [x.sample, x.ok, x.voided !== null]), [[1, true, false], [2, true, false], [3, true, false], [1, false, false], [2, false, true]]);
  const reasons = csv(mixed).split('\n').filter((l) => /^measurement,.*,venue,cold,[12],false,/.test(l));
  assert.equal(reasons.length, 2);
  assert.ok(reasons.some((l) => l.includes('interrupted')) && reasons.some((l) => l.includes('void: counter not reset')));
});

test('release attribution and before/after comparisons need identified, comparable builds on the same hardware', () => {
  const before = physical(); before.build.ref = 'main';
  assert.match(summary(before), /on main/);
  const noRef = physical();
  assert.ok(validate(noRef).warnings.some((w) => /cannot be attributed/.test(w)));
  assert.match(summary(noRef), /not attributable to a release/);
  const after = physical(); after.build = { ...after.build, commit: '9adaa81f0000000000000000000000000000abcd', ref: 'pull/329' };
  for (const c of after.collected.filter((x) => x.kind === 'measurement')) c.firstEditable = { ms: 800, method: 'scene-response+canvas' };
  const ok = compare(before, after);
  assert.deepEqual(ok.errors, []);
  assert.match(ok.table, /\| venue \| cold \| 3 \/ 3 \| 1,000 → 1,000 \(\+0\) \| 900 → 800 ms \(-100\) \|/);
  const iphone = structuredClone(after); iphone.device = { ...iphone.device, model: 'Example iPhone', os: 'iOS', osVersion: '18.2', browser: 'Safari', browserVersion: '18.2' };
  const refused = compare(before, iphone);
  assert.equal(refused.table, null);
  assert.ok(['device.model', 'device.os', 'device.browser'].every((k) => refused.errors.some((e) => e.startsWith(k))));
  const unnamed = structuredClone(after); delete unnamed.build.commit;
  assert.ok(compare(before, unnamed).errors.some((e) => /after: build.commit missing/.test(e)));
  const network = structuredClone(after); network.network = { profile: 'constrained-4g' };
  assert.ok(compare(before, network).errors.some((e) => e.startsWith('network.profile')));
  assert.deepEqual(compare(before, before).warnings, ['the same commit on both sides: a repeat, not a before/after']);
});

test('privacy: local paths and computer names are refused, as emails and IP addresses are', () => {
  for (const note of ['cert at /Users/someone/scenographist-device-tls', 'served from my-macbook.local', 'C:\\Users\\someone\\copies', 'copied to /home/someone/copies']) {
    const rec = physical(); rec.limitations = [note];
    assert.equal(errorsOf(rec, /^privacy: the record contains a local path/).length, 1, note);
  }
  const fine = physical(); fine.limitations = ['cert in ~/scenographist-device-tls; originKind local-lan-https'];
  assert.deepEqual(validate(fine).errors, []);
});
