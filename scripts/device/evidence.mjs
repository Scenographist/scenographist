// Device evidence records (#147, #157): validate, summarise, export CSV, and
// convert a desktop route-measurement report into the same shape.
//
//   node scripts/device/evidence.mjs validate <record.json> [--draft]
//   node scripts/device/evidence.mjs summary  <record.json>
//   node scripts/device/evidence.mjs csv      <record.json>        > record.csv
//   node scripts/device/evidence.mjs from-harness <route-measurements report.json> > record.json
//
// `--draft` turns missing repeats, steps and announcements into warnings, for a
// record that is still being filled in. A final record must validate without it.
import { readFileSync } from 'node:fs';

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
];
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
  const find = (list, r) => list.find((w) => w.route === routeKey(r) && w.load === r.load && Number(w.sample) === Number(r.sample));
  return (record.collected ?? []).filter((c) => c.kind === 'measurement').map((c) => {
    const w = find(wire, c), mem = find(memory, c);
    return {
      route: routeKey(c), load: c.load, sample: c.sample, ok: c.ok === true,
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
  need(!Number.isNaN(Date.parse(record?.recordedAt)), 'recordedAt must be an ISO date');
  const d = record.device ?? {};
  need(['phone', 'tablet', 'desktop'].includes(d.class), 'device.class must be phone, tablet or desktop');
  need(typeof d.physical === 'boolean', 'device.physical must be true or false');
  if (d.physical) for (const k of ['model', 'os', 'osVersion', 'browser', 'browserVersion']) need(typeof d[k] === 'string' && d[k].trim() !== '', `device.${k} is required for a physical device`);
  need(/^[0-9a-f]{7,40}$/.test(record.build?.commit ?? ''), 'build.commit must be the tested commit SHA');
  need(['local-adb', 'local-lan', 'preview', 'production', 'local-loopback'].includes(record.build?.originKind), 'build.originKind must be local-adb, local-lan, preview, production or local-loopback');
  need(record.fixture?.venueSha256 === PINNED.venueSha256, 'fixture.venueSha256 differs from the pinned #157 venue');
  need(record.fixture?.largeAssetSha256 === PINNED.largeAssetSha256, 'fixture.largeAssetSha256 differs from the pinned #157 large asset');

  const measured = rows(record);
  for (const route of ROUTES) for (const load of ['cold', 'warm']) {
    const ok = measured.filter((r) => r.route === route && r.load === load && r.ok);
    const msg = `${route} ${load}: ${ok.length} complete sample(s), ${REPEATS[load]} required`;
    if (d.physical) later(ok.length >= REPEATS[load] || (record.blocked ?? []).some((b) => String(b.step).includes(route)), msg);
    else need(ok.length >= 1, msg, true);
  }
  for (const r of measured) {
    if (!r.ok) warnings.push(`${r.route} ${r.load} #${r.sample} incomplete${r.error ? `: ${r.error}` : ''}`);
    if (d.physical && r.ok && r.wireBytes === null) later(false, `${r.route} ${r.load} #${r.sample}: no wire reading (lan-proxy or remote inspector)`);
    if (r.orbitPerformed === false) warnings.push(`${r.route} ${r.load} #${r.sample}: no drag was seen during the orbit window`);
  }
  for (const b of (record.collected ?? []).filter((c) => c.kind === 'background')) {
    const m = b.manual ?? {};
    later(OUTCOMES.includes(m.outcome), `background ${b.route}: manual.outcome must be one of ${OUTCOMES.join(', ')}`);
    later(typeof m.editKept === 'boolean' && typeof m.selectionKept === 'boolean', `background ${b.route}: manual.editKept and manual.selectionKept must be true or false`);
  }
  if (d.physical) later((record.collected ?? []).filter((c) => c.kind === 'background').length >= 2, 'backgrounding: record 60 s and 10 min returns');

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

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const [cmd, file] = process.argv.slice(2);
  if (!cmd || !file) { console.error('usage: evidence.mjs validate|summary|csv|from-harness <file.json> [--draft]'); process.exit(2); }
  const data = JSON.parse(readFileSync(file, 'utf8'));
  if (cmd === 'validate') {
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
