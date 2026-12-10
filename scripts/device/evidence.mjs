// Device evidence records (#147, #157): validate, summarise, export CSV, and
// convert a desktop route-measurement report into the same shape.
//
//   node scripts/device/evidence.mjs validate <record.json> [--draft]
//   node scripts/device/evidence.mjs summary  <record.json>
//   node scripts/device/evidence.mjs csv      <record.json>        > record.csv
//   node scripts/device/evidence.mjs from-harness <route-measurements report.json> > record.json
//   node scripts/device/evidence.mjs join <record.json> <collector-copy.json>... [--write]
//
// `join` adds each pasted collector copy's results to the record's `collected`
// list, skipping results already present. A copy holds every result of its tab,
// so copying after each sample and joining every copy is safe; this is how a
// partly recorded run resumes.
//
// `--draft` turns missing repeats, steps and announcements into warnings, for a
// record that is still being filled in. A final record must validate without it.
import { readFileSync, writeFileSync } from 'node:fs';

export const SCHEMA = 'scenographist.device-evidence/1';
export const PINNED = {
  venueSha256: '8d4c283cd80aff4d259641850a42ec8a823804b54f7769abaf4354f96c15c2a9',
  largeAssetSha256: '49d6ae4874c5b90ac305105a1ccbd25bc421573177398f34a91834df2709868b',
};
/** Repeats per route on a physical device: cold samples each after clearing site data; warm reloads after them. */
export const REPEATS = { cold: 3, warm: 5 };
export const ROUTES = ['venue', 'largeAsset'];
export const STEPS = [
  'Open the project and the scene from the Dashboard',
  'Walk a visitor route',
  'Photograph an obstruction (camera permission)',
  'Sketch a revision in Draw (pen, touch, mouse; stylus cancellation)',
  'Attach it to a saved take (Files)',
  'Get a review decision',
];
/** Controls whose spoken output is recorded, with the accessible name, role and state the DOM exposes today. */
export const ANNOUNCEMENTS = [
  ...[['all', 'All'], ['images', 'Images'], ['docs', 'Docs'], ['cad', '3D & CAD']].map(([id, name]) => ({ id: `files-filter-${id}`, issue: 154, route: 'files', control: `"File type" tablist`, expected: `${name}, tab, selected when active (one of 4)` })),
  ...[['all', 'All'], ['images', 'Images'], ['videos', 'Videos'], ['cad', '3D & CAD']].map(([id, name]) => ({ id: `apps-category-${id}`, issue: 154, route: 'apps', control: `"App categories" group`, expected: `${name}, button, pressed when active` })),
  ...[['account', 'Account'], ['appearance', 'Appearance'], ['behavior', 'Behavior'], ['data', 'Data Controls']].map(([id, name]) => ({ id: `settings-section-${id}`, issue: 154, route: 'settings', control: `"Settings sections" navigation`, expected: `${name}, button, current page when active` })),
  { id: 'field-chooser', issue: 156, route: 'fieldDirect', control: 'Field mode Select', expected: 'Choose an object, dialog' },
  { id: 'field-object-screen', issue: 156, route: 'fieldDirect', control: 'Choose an object dialog', expected: 'Screen · generating 42%, button' },
  { id: 'field-object-plinth', issue: 156, route: 'fieldDirect', control: 'Choose an object dialog', expected: 'Plinth · failed, button' },
  { id: 'field-object-assembly', issue: 156, route: 'fieldDirect', control: 'Choose an object dialog', expected: 'Assembly · candidates ready, button' },
  // Approved by the owner on 10 December 2026 (text only): Session 09's Field rows and Session 05's Studio rows.
  { id: 'field-action-select', issue: 156, route: 'fieldDirect', control: '"Field actions" navigation', expected: 'Select Q, button, pressed (record how Q is spoken)' },
  { id: 'field-action-measure', issue: 156, route: 'fieldDirect', control: '"Field actions" navigation', expected: 'Measure M, button, not pressed' },
  { id: 'field-action-comment', issue: 156, route: 'fieldDirect', control: '"Field actions" navigation', expected: 'Comment ⇧J, button, unavailable with nothing selected (record how ⇧ is spoken)' },
  { id: 'field-action-more', issue: 156, route: 'fieldDirect', control: '"Field actions" navigation', expected: 'More ⇧M, button' },
  { id: 'field-selection-empty', issue: 156, route: 'fieldDirect', control: '"Field selection" region, polite live', expected: 'No object selected' },
  { id: 'field-more-dialog', issue: 156, route: 'fieldDirect', control: 'Field actions › More', expected: 'More tools, dialog, Existing Studio tools use this scene and selection.' },
  { id: 'field-measure-dialog', issue: 156, route: 'fieldDirect', control: 'Field actions › Measure', expected: 'Measure scene distance, dialog' },
  { id: 'studio-outliner-object', issue: 137, route: 'venue', control: 'Outliner (on a phone, behind the Outliner switch)', expected: 'Stage, button, pressed when selected' },
  { id: 'studio-inspector-position-x', issue: 137, route: 'venue', control: 'Inspector, with Stage selected', expected: 'position x, text field' },
];
/** The only units a record may use; a record states them so a reader never has to guess. */
export const UNITS = { durations: 'ms', bytes: 'bytes', memory: 'bytes', frameTimes: 'ms', timestamps: 'UTC ISO 8601 from the device clock' };
export const PERMISSIONS = ['camera', 'microphone'];
const PROMPTS = ['shown', 'not-shown', 'unavailable'];
/** Renderers and user agents that mean "this row came from software, not the named device". */
const SOFTWARE_RENDERER = /SwiftShader|llvmpipe|softpipe|Software Rasterizer|Microsoft Basic Render|Mesa OffScreen/i;
const HEADLESS = /HeadlessChrome/;
const COLLECTOR = 'scenographist.device-collector/1';
const ZONED = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const VIEWPORT_LIKE = /^\d{3,4}\s*[x×]\s*\d{3,4}$/;
/** Steps that cannot be done without a secure context (camera; Files upload uses crypto.randomUUID). */
const SECURE_STEPS = [3, 5];
// A row's identity: the collector's observation id, or (rows from before ids) its time and sample.
const sampleKey = (c) => c.id ?? `${c.kind}|${c.recordedAt}|${c.route}|${c.load ?? ''}|${c.sample ?? ''}`;
/** A voided row stays in the record for audit but counts for nothing; it needs a reason. */
const isVoid = (c) => !!c.void;
const MATCH = ['exact', 'equivalent', 'different', 'missing', 'not-run'];
const STATUS = ['done', 'blocked', 'defect', 'not-run'];
const OUTCOMES = ['live', 'notice', 'reload', 'blank'];

const routeKey = (r) => {
  const label = String(r.label ?? r.route ?? '');
  if (/large/i.test(label)) return 'largeAsset';
  if (/venue/i.test(label)) return 'venue';
  return label;
};
const median = (xs) => {
  const v = xs.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

/** Measurement rows from a record: the collector's results joined with the wire and memory readings. */
export function rows(record) {
  const wire = record.wire ?? [], memory = record.memory ?? [];
  const find = (list, r) => list.find((w) => !isVoid(w) && w.route === routeKey(r) && w.load === r.load && Number(w.sample) === Number(r.sample));
  return (record.collected ?? []).filter((c) => c.kind === 'measurement').map((c) => {
    const w = find(wire, c), mem = find(memory, c);
    return {
      id: c.id ?? null, route: routeKey(c), load: c.load, sample: c.sample, ok: c.ok === true && !isVoid(c), voided: isVoid(c) ? String(c.void.reason ?? c.void) : null,
      wireBytes: w?.downBytes ?? null, wireSource: w?.source ?? null,
      rtTransferBytes: c.resourceTimingSettled?.totalTransferBytes ?? null, rtTransferExposed: c.resourceTimingSettled?.transferSizeExposed ?? null,
      firstEditableMs: c.firstEditable?.ms ?? null, firstEditableMethod: c.firstEditable?.method ?? null,
      contentVisibleMs: c.contentVisibleMs ?? null,
      orbitFrames: c.orbit?.frames ?? null, orbitP50Ms: c.orbit?.p50Ms ?? null, orbitP95Ms: c.orbit?.p95Ms ?? null, orbitMaxMs: c.orbit?.maxMs ?? null, orbitOver50: c.orbit?.over50Ms ?? null, orbitPerformed: c.orbit?.performed ?? null,
      inputDelayP50Ms: c.inputDelay?.delayP50Ms ?? null, inputDelayP95Ms: c.inputDelay?.delayP95Ms ?? null, inputDelayMaxMs: c.inputDelay?.delayMaxMs ?? null, inputDelaySupported: c.inputDelay?.supported ?? null,
      peakJsHeapBytes: c.peakJsHeapBytes ?? null, memoryBytes: mem?.peakBytes ?? null, memorySource: mem?.source ?? (c.peakJsHeapBytes ? 'performance.memory (JS heap only)' : null),
      revalidated: Object.values(c.resourceTimingSettled?.byCategory ?? {}).reduce((n, x) => n + (x.revalidated ?? 0), 0),
      error: c.error ?? null,
    };
  });
}

export function validate(record, { draft = false } = {}) {
  const errors = [], warnings = [];
  const need = (cond, msg, soft = false) => { if (!cond) (soft ? warnings : errors).push(msg); };
  const later = (cond, msg) => need(cond, msg, draft);
  need(record?.schema === SCHEMA, `schema must be "${SCHEMA}"`);
  need(ZONED.test(record?.recordedAt ?? ''), 'recordedAt must be an ISO date and time with a zone (Z or ±hh:mm)');
  const d = record.device ?? {};
  need(['phone', 'tablet', 'desktop'].includes(d.class), 'device.class must be phone, tablet or desktop');
  need(typeof d.physical === 'boolean', 'device.physical must be true or false');
  if (d.physical) for (const k of ['model', 'os', 'osVersion', 'browser', 'browserVersion']) need(typeof d[k] === 'string' && d[k].trim() !== '', `device.${k} is required for a physical device`);
  else for (const k of ['browser', 'browserVersion']) if (!(typeof d[k] === 'string' && d[k].trim() !== '')) warnings.push(`device.${k} is missing: name the engine and version even for a software record`);
  // The model names hardware; sizes go in device.viewport and come from the collector.
  if (typeof d.model === 'string' && VIEWPORT_LIKE.test(d.model.trim())) need(false, `device.model "${d.model}" is a size, not a device: put sizes in device.viewport`);
  need(/^[0-9a-f]{7,40}$/.test(record.build?.commit ?? ''), 'build.commit must be the tested commit SHA');
  need(['local-adb', 'local-lan', 'local-lan-https', 'preview', 'production', 'local-loopback'].includes(record.build?.originKind), 'build.originKind must be local-adb, local-lan, local-lan-https, preview, production or local-loopback');
  need(record.fixture?.venueSha256 === PINNED.venueSha256, 'fixture.venueSha256 differs from the pinned #157 venue');
  need(record.fixture?.largeAssetSha256 === PINNED.largeAssetSha256, 'fixture.largeAssetSha256 differs from the pinned #157 large asset');

  // Provenance: a physical record must hold only rows the device collector took on real hardware.
  const collected = record.collected ?? [];
  if (d.physical) for (const c of collected.filter((x) => !isVoid(x))) {
    const where = `${c.kind} ${c.label ?? c.route ?? ''} ${c.load ?? ''} ${c.sample ?? ''}`.replace(/\s+/g, ' ').trim();
    const env = c.environment;
    need(c.collector === COLLECTOR && !!env, `${where}: not a ${COLLECTOR} row (a harness or hand-made row cannot be physical evidence)`);
    if (env && SOFTWARE_RENDERER.test(`${env.renderer ?? ''} ${env.vendor ?? ''}`)) need(false, `${where}: software renderer "${env.renderer}" in a record labelled physical`);
    if (env && HEADLESS.test(env.userAgent ?? '')) need(false, `${where}: headless browser in a record labelled physical`);
  }

  // Corrections: a wrong row is voided with a reason, never deleted, so the other rows stay as recorded.
  for (const c of [...collected, ...(record.wire ?? []), ...(record.memory ?? [])].filter(isVoid)) {
    const reason = typeof c.void === 'object' ? c.void.reason : c.void;
    need(typeof reason === 'string' && reason.trim().length >= 5, `${c.id ?? `${c.route} ${c.load} #${c.sample}`}: void needs a reason`);
  }
  const obsIds = new Map();
  for (const c of collected) if (c.id) obsIds.set(c.id, (obsIds.get(c.id) ?? 0) + 1);
  for (const [id, n] of obsIds) if (n > 1) need(false, `observation ${id} appears ${n} times`);

  // Timestamps and layout, per collected row.
  for (const c of collected) {
    const where = `${c.kind} ${c.label ?? c.route ?? ''} ${c.load ?? ''} ${c.sample ?? ''}`.replace(/\s+/g, ' ').trim();
    if (c.recordedAt !== undefined) need(ZONED.test(c.recordedAt), `${where}: recordedAt must be an ISO date and time with a zone`);
    const screenW = Number(String(c.environment?.screen ?? '').split('x')[0]) || null;
    const frameW = Number(String(c.frameViewport ?? c.environment?.viewport ?? '').split('x')[0]) || null;
    // Wider than the screen means the page had no viewport meta: a desktop-width layout on a phone.
    if (screenW && frameW && frameW > screenW * 1.05) need(false, `${where}: measured at ${frameW} CSS px on a ${screenW} px screen (desktop-width layout; use collector.js with its viewport meta)`);
  }

  // Secure context, as the collector observed it on the device.
  const contexts = [...new Set(collected.map((c) => c.environment?.secureContext).filter((v) => typeof v === 'boolean'))];
  const origin = record.build?.originKind;
  if (contexts.includes(false) && ['local-adb', 'local-lan-https', 'local-loopback', 'preview', 'production'].includes(origin)) need(false, `secure context: the collector saw a non-secure page, but originKind ${origin} should be secure`);
  if (contexts.includes(true) && origin === 'local-lan') need(false, 'secure context: originKind local-lan is plain http, but the collector saw a secure page');
  if (d.physical) need(typeof record.build?.secureContext === 'boolean', 'build.secureContext must be true or false, as the collector reported it');
  if (typeof record.build?.secureContext === 'boolean' && contexts.length) need(contexts.length === 1 && contexts[0] === record.build.secureContext, `build.secureContext (${record.build.secureContext}) differs from what the collector saw (${contexts.join(', ')})`);
  if (contexts.includes(false)) for (const s of record.briefToReview ?? []) if (SECURE_STEPS.includes(s.step)) need(s.status !== 'done', `briefToReview step ${s.step}: cannot be done in a non-secure context (record it blocked)`);

  // Clock and units.
  if (record.units !== undefined || d.physical) later(JSON.stringify(record.units) === JSON.stringify(UNITS), `units must be exactly ${JSON.stringify(UNITS)}`);
  const clock = record.clock ?? {};
  if (d.physical) later(typeof clock.timeZone === 'string' && clock.timeZone !== '' && Number.isInteger(clock.utcOffsetMinutes), 'clock.timeZone and clock.utcOffsetMinutes are required (the collector reports both)');
  if (clock.deviceClockOffsetSeconds !== undefined && clock.deviceClockOffsetSeconds !== null) need(typeof clock.deviceClockOffsetSeconds === 'number', 'clock.deviceClockOffsetSeconds must be a number of seconds or null');
  const day = 24 * 3600e3, recordedMs = Date.parse(record.recordedAt);
  for (const c of collected) if (c.recordedAt && Math.abs(Date.parse(c.recordedAt) - recordedMs) > 2 * day) warnings.push(`${c.kind} ${c.route ?? ''} ${c.load ?? ''} ${c.sample ?? ''}: recorded more than 2 days from recordedAt; check the device clock`);

  // Permission prompts (camera for step 3, microphone for the voice brief).
  const perms = record.permissions ?? [];
  if (d.physical) for (const name of PERMISSIONS) later(perms.some((p) => p.name === name), `permissions: ${name} prompt behaviour missing`);
  for (const p of perms) {
    need(PERMISSIONS.includes(p.name), `permissions: ${p.name} is not one of ${PERMISSIONS.join(', ')}`);
    need(PROMPTS.includes(p.prompt), `permissions ${p.name}: prompt must be ${PROMPTS.join(', ')}`);
    if (p.prompt === 'shown') need(!!p.afterDeny && !!p.afterAllow, `permissions ${p.name}: record what happened after Deny and after Allow`);
    if (p.prompt === 'shown' && contexts.includes(false) && !contexts.includes(true)) need(false, `permissions ${p.name}: a prompt cannot be shown in a non-secure context`);
  }

  const measured = rows(record);
  const seen = new Map();
  for (const r of measured.filter((x) => x.ok)) { const k = `${r.route} ${r.load} #${r.sample}`; seen.set(k, (seen.get(k) ?? 0) + 1); }
  for (const [k, n] of seen) if (n > 1) need(false, `${k}: ${n} complete rows; each sample counts once (remove repeated pastes, or renumber a re-run)`);
  const wireSeen = new Map();
  for (const w of (record.wire ?? []).filter((x) => !isVoid(x))) { const k = `${w.route} ${w.load} #${w.sample}`; wireSeen.set(k, (wireSeen.get(k) ?? 0) + 1); }
  for (const [k, n] of wireSeen) if (n > 1) need(false, `wire ${k}: ${n} readings; keep one per sample`);
  for (const route of ROUTES) for (const load of ['cold', 'warm']) {
    const ok = [...new Map(measured.filter((r) => r.route === route && r.load === load && r.ok).map((r) => [r.sample, r])).values()];
    const msg = `${route} ${load}: ${ok.length} complete sample(s), ${REPEATS[load]} required`;
    if (d.physical) later(ok.length >= REPEATS[load] || (record.blocked ?? []).some((b) => String(b.step).includes(route)), msg);
    else need(ok.length >= 1, msg, true);
  }
  for (const r of measured) {
    if (r.voided) continue;
    if (!r.ok) warnings.push(`${r.route} ${r.load} #${r.sample} incomplete${r.error ? `: ${r.error}` : ''}`);
    if (d.physical && r.ok && r.wireBytes === null) later(false, `${r.route} ${r.load} #${r.sample}: no wire reading (lan-proxy or remote inspector)`);
    if (r.orbitPerformed === false) warnings.push(`${r.route} ${r.load} #${r.sample}: no drag was seen during the orbit window`);
  }
  for (const b of (record.collected ?? []).filter((c) => c.kind === 'background' && !isVoid(c))) {
    const m = b.manual ?? {};
    later(OUTCOMES.includes(m.outcome), `background ${b.route}: manual.outcome must be one of ${OUTCOMES.join(', ')}`);
    later(typeof m.editKept === 'boolean' && typeof m.selectionKept === 'boolean', `background ${b.route}: manual.editKept and manual.selectionKept must be true or false`);
  }
  if (d.physical) later((record.collected ?? []).filter((c) => c.kind === 'background' && !isVoid(c)).length >= 2, 'backgrounding: record 60 s and 10 min returns');

  const steps = record.briefToReview ?? [];
  if (d.physical) for (let i = 1; i <= STEPS.length; i++) later(steps.some((s) => s.step === i), `briefToReview step ${i} (${STEPS[i - 1]}) missing`);
  for (const s of steps) {
    need(STATUS.includes(s.status), `briefToReview step ${s.step}: status must be ${STATUS.join(', ')}`);
    if (s.status === 'blocked' || s.status === 'not-run') need(!!s.reason, `briefToReview step ${s.step}: a ${s.status} step needs a reason`);
    if (s.status === 'defect') need(/^(#\d+|https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/issues\/\d+)$/.test(s.issue ?? ''), `briefToReview step ${s.step}: a defect needs its issue link`);
  }

  const at = record.assistiveTechnology ?? {};
  const ids = new Set(ANNOUNCEMENTS.map((a) => a.id));
  for (const a of record.announcements ?? []) {
    need(ids.has(a.id), `announcement ${a.id}: not one of the listed controls`);
    need(MATCH.includes(a.match), `announcement ${a.id}: match must be ${MATCH.join(', ')}`);
    if (a.match !== 'not-run' && a.match !== 'missing') need(typeof a.heard === 'string' && a.heard.trim() !== '', `announcement ${a.id}: heard text required`);
    if (a.match !== 'not-run') need(at.approvedForRecording === true && ['VoiceOver', 'TalkBack', 'Narrator', 'NVDA', 'JAWS', 'Orca'].includes(at.name), `announcement ${a.id}: assistiveTechnology must name an approved screen reader`);
  }
  if (d.physical && at.approvedForRecording) for (const a of ANNOUNCEMENTS) later((record.announcements ?? []).some((x) => x.id === a.id), `announcement ${a.id} missing`);
  for (const b of record.blocked ?? []) need(!!b.reason && !!b.nextOwnerAction, `blocked ${b.step}: reason and nextOwnerAction are required`);

  // Privacy: the record must not carry credentials, personal addresses or tokens.
  const text = JSON.stringify(record);
  need(!/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text), 'privacy: the record contains an email address');
  need(!/"(password|cookie|token|authorization|secret)"\s*:/i.test(text), 'privacy: the record contains a credential field');
  need(!/\b(?:\d{1,3}\.){3}\d{1,3}\b/.test(text.replace(/"userAgent":"[^"]*"/g, '')), 'privacy: the record contains an IP address (record originKind instead)');
  return { errors, warnings, rows: measured };
}

export function summary(record) {
  const out = [];
  const r = rows(record);
  out.push(`${record.device?.physical ? 'PHYSICAL' : 'NOT A PHYSICAL DEVICE'} · ${record.device?.class} · ${record.device?.model ?? ''} · ${record.device?.os ?? ''} ${record.device?.osVersion ?? ''} · ${record.device?.browser ?? ''} ${record.device?.browserVersion ?? ''} · commit ${String(record.build?.commit).slice(0, 12)} · ${record.build?.originKind}`);
  out.push('| Route | Load | n | Wire bytes | First editable (method) | Large asset visible | Orbit p50/p95 | Input delay p95 | Peak JS heap |');
  out.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const route of [...new Set(r.map((x) => x.route))]) for (const load of ['cold', 'warm']) {
    const s = r.filter((x) => x.route === route && x.load === load && x.ok);
    if (!s.length) continue;
    const m = (k) => median(s.map((x) => x[k]));
    const ms = (x) => (x === null ? 'n/a' : `${Math.round(x).toLocaleString('en-US')} ms`);
    const methods = [...new Set(s.map((x) => x.firstEditableMethod))].join(', ');
    out.push(`| ${route} | ${load} | ${s.length} | ${m('wireBytes') === null ? 'n/a' : m('wireBytes').toLocaleString('en-US')} | ${ms(m('firstEditableMs'))} (${methods}) | ${ms(m('contentVisibleMs'))} | ${ms(m('orbitP50Ms'))} / ${ms(m('orbitP95Ms'))} | ${ms(m('inputDelayP95Ms'))} | ${m('peakJsHeapBytes') === null ? 'n/a' : `${(m('peakJsHeapBytes') / 1e6).toFixed(1)} MB`} |`);
  }
  return out.join('\n');
}

export const CSV_COLUMNS = ['kind', 'recorded_at', 'device_class', 'physical', 'model', 'os', 'os_version', 'browser', 'browser_version', 'commit', 'origin_kind', 'network', 'route', 'load', 'sample', 'ok', 'wire_bytes', 'wire_source', 'rt_transfer_bytes', 'first_editable_ms', 'first_editable_method', 'content_visible_ms', 'orbit_frames', 'orbit_p50_ms', 'orbit_p95_ms', 'orbit_max_ms', 'orbit_over50', 'input_delay_p50_ms', 'input_delay_p95_ms', 'input_delay_max_ms', 'peak_js_heap_bytes', 'memory_bytes', 'memory_source', 'revalidated', 'step', 'status', 'announcement_id', 'expected', 'heard', 'match', 'outcome', 'edit_kept', 'selection_kept', 'hidden_for_ms', 'reason', 'next_owner_action'];
const cell = (v) => (v === null || v === undefined ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
export function csv(record) {
  const d = record.device ?? {};
  const base = { recorded_at: record.recordedAt, device_class: d.class, physical: d.physical, model: d.model, os: d.os, os_version: d.osVersion, browser: d.browser, browser_version: d.browserVersion, commit: record.build?.commit, origin_kind: record.build?.originKind, network: record.network?.profile };
  const lines = [CSV_COLUMNS.join(',')];
  const push = (o) => lines.push(CSV_COLUMNS.map((c) => cell({ ...base, ...o }[c])).join(','));
  for (const r of rows(record)) push({ kind: 'measurement', route: r.route, load: r.load, sample: r.sample, ok: r.ok, wire_bytes: r.wireBytes, wire_source: r.wireSource, rt_transfer_bytes: r.rtTransferBytes, first_editable_ms: r.firstEditableMs, first_editable_method: r.firstEditableMethod, content_visible_ms: r.contentVisibleMs, orbit_frames: r.orbitFrames, orbit_p50_ms: r.orbitP50Ms, orbit_p95_ms: r.orbitP95Ms, orbit_max_ms: r.orbitMaxMs, orbit_over50: r.orbitOver50, input_delay_p50_ms: r.inputDelayP50Ms, input_delay_p95_ms: r.inputDelayP95Ms, input_delay_max_ms: r.inputDelayMaxMs, peak_js_heap_bytes: r.peakJsHeapBytes, memory_bytes: r.memoryBytes, memory_source: r.memorySource, revalidated: r.revalidated });
  for (const b of (record.collected ?? []).filter((c) => c.kind === 'background')) push({ kind: 'background', route: b.route, outcome: b.manual?.outcome, edit_kept: b.manual?.editKept, selection_kept: b.manual?.selectionKept, hidden_for_ms: b.hiddenForMs });
  for (const s of record.briefToReview ?? []) push({ kind: 'step', step: s.step, status: s.status, reason: s.reason });
  for (const a of record.announcements ?? []) push({ kind: 'announcement', announcement_id: a.id, expected: a.expected, heard: a.heard, match: a.match });
  for (const b of record.blocked ?? []) push({ kind: 'blocked', step: b.step, reason: b.reason, next_owner_action: b.nextOwnerAction });
  return lines.join('\n') + '\n';
}

/** A desktop harness report in the evidence shape (not a physical device). */
export function fromHarness(report) {
  const collected = [], wire = [];
  for (const row of report.rows ?? []) {
    if (!/Studio/.test(row.route ?? row.label ?? '')) continue;
    const label = row.route ?? row.label;
    for (const load of ['cold', 'warm']) (row[load] ?? []).forEach((s, i) => {
      collected.push({ kind: 'measurement', collector: 'route-measurements harness', label, route: label, load, sample: i + 1, ok: s.firstEditableMs !== null, firstEditable: { ms: s.firstEditableMs, method: 'outliner-button' }, contentVisibleMs: s.contentVisibleMs, orbit: i === 0 && load === 'cold' && row.orbit ? { ...row.orbit, performed: true } : null, inputDelay: { supported: false, source: 'not measured by the harness' }, peakJsHeapBytes: s.peakJsHeapBytes, resourceTimingSettled: { totalTransferBytes: s.bytesSettled, transferSizeExposed: true, byCategory: {} } });
      wire.push({ route: routeKey({ label }), load, sample: i + 1, downBytes: s.wireBytesSettled ?? null, source: 'loopback-proxy' });
    });
  }
  return {
    schema: SCHEMA, recordedAt: report.recordedAt, operatorRole: 'automated desktop harness',
    build: { commit: report.app?.commit, originKind: 'local-loopback', secureContext: true },
    fixture: { venueSha256: report.fixtures?.venue?.sha256, largeAssetSha256: report.fixtures?.largeAsset?.sha256 },
    device: { class: 'desktop', physical: false, model: 'cloud container (no GPU)', os: 'Linux', osVersion: '', browser: report.browser?.name, browserVersion: report.browser?.version, renderer: report.browser?.renderer?.renderer, viewport: report.browser?.viewport, devicePixelRatio: 1 },
    network: { kind: 'emulated', profile: `${report.network?.profile}: ${report.network?.description}` },
    assistiveTechnology: { name: 'none', approvedForRecording: false },
    collected, wire, memory: [], briefToReview: [], announcements: [], blocked: [],
    limitations: report.unsupported ?? [],
  };
}

/** Add collector results to a record, skipping any already present. Returns the counts. */
export function join(record, copies) {
  record.collected ??= [];
  const have = new Set(record.collected.map(sampleKey));
  let added = 0, skipped = 0;
  for (const copy of copies) for (const r of copy.results ?? (Array.isArray(copy) ? copy : [])) {
    const k = sampleKey(r);
    if (have.has(k)) { skipped++; continue; }
    have.add(k); record.collected.push(r); added++;
  }
  return { added, skipped };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const [cmd, file, ...rest] = process.argv.slice(2);
  if (!cmd || !file) { console.error('usage: evidence.mjs validate|summary|csv|from-harness <file.json> [--draft] | join <record.json> <copy.json>... [--write]'); process.exit(2); }
  const data = JSON.parse(readFileSync(file, 'utf8'));
  if (cmd === 'join') {
    const copies = rest.filter((a) => !a.startsWith('--')).map((f) => JSON.parse(readFileSync(f, 'utf8')));
    const { added, skipped } = join(data, copies);
    if (rest.includes('--write')) writeFileSync(file, JSON.stringify(data, null, 2) + '\n'); else console.log(JSON.stringify(data, null, 2));
    console.error(`joined: ${added} added, ${skipped} already present`);
  } else if (cmd === 'validate') {
    const { errors, warnings, rows: r } = validate(data, { draft: process.argv.includes('--draft') });
    for (const w of warnings) console.log(`warning: ${w}`);
    for (const e of errors) console.log(`ERROR: ${e}`);
    console.log(`${errors.length ? 'INVALID' : 'VALID'}: ${r.length} measurement row(s), ${errors.length} error(s), ${warnings.length} warning(s)`);
    process.exit(errors.length ? 1 : 0);
  } else if (cmd === 'summary') console.log(summary(data));
  else if (cmd === 'csv') process.stdout.write(csv(data));
  else if (cmd === 'from-harness') console.log(JSON.stringify(fromHarness(data), null, 2));
  else { console.error(`unknown command ${cmd}`); process.exit(2); }
}
