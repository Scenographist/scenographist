// SCENO-INT-12 (#592): closed check of an audio timing receipt.
//
// Refuses unknown or missing fields, non-finite numbers, non-integer sample,
// tick, frame or count values, a tolerance other than the pinned one, a
// verdict that does not follow from expected, actual and tolerance, duplicate
// IDs, a summary or overall verdict that does not match the measurements, a
// device class other than software, and a receipt that omits a required
// not-run area. It recomputes; it never trusts a field it can derive.
import { REQUIRED_NOT_RUN, TOLERANCES, TOLERANCE_TABLE_VERSION, UNITS } from './tolerances.mjs';

export const SCHEMA = 'scenographist.audio-timing/1';
const HEX64 = /^[0-9a-f]{64}$/;
const HEX40 = /^[0-9a-f]{40}$/;
const TOP = ['schema', 'domain', 'toleranceTable', 'revision', 'dirtyFiles', 'subject', 'checker', 'reference', 'deviceClass', 'evidenceKind', 'sampleRates', 'measurements', 'summary', 'verdict', 'notRun'];
const MEASUREMENT = ['id', 'quantity', 'unit', 'sampleRate', 'inputs', 'expected', 'actual', 'tolerance', 'verdict'];
const RATES = new Set([8000, 11025, 16000, 22050, 24000, 32000, 44100, 48000, 88200, 96000, 176400, 192000]);

/** Pass when actual is within tolerance of expected; exact for integer and text units. */
export function verdictOf({ unit, expected, actual, tolerance }) {
  const u = UNITS[unit];
  if (!u) return 'fail';
  if (u.text) return typeof expected === 'string' && expected === actual ? 'pass' : 'fail';
  if (typeof expected !== 'number' || typeof actual !== 'number') return 'fail';
  if (!Number.isFinite(expected) || !Number.isFinite(actual)) return 'fail';
  if (u.integer) return Number.isInteger(actual) && expected === actual ? 'pass' : 'fail';
  return Math.abs(actual - expected) <= tolerance ? 'pass' : 'fail';
}

const exactKeys = (obj, keys, where, problems) => {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return problems.push({ code: 'not-object', where }), false;
  for (const k of Object.keys(obj)) if (!keys.includes(k)) problems.push({ code: 'unknown-field', where: `${where}.${k}` });
  for (const k of keys) if (!(k in obj)) problems.push({ code: 'missing-field', where: `${where}.${k}` });
  return true;
};

function digestList(list, where, problems) {
  if (!Array.isArray(list) || list.length === 0) return problems.push({ code: 'empty-digests', where });
  const seen = new Set();
  list.forEach((d, i) => {
    if (!exactKeys(d, ['path', 'sha256'], `${where}[${i}]`, problems)) return;
    if (typeof d.path !== 'string' || d.path.startsWith('/') || d.path.includes('..')) problems.push({ code: 'bad-path', where: `${where}[${i}]` });
    if (!HEX64.test(d.sha256)) problems.push({ code: 'bad-digest', where: `${where}[${i}]` });
    if (seen.has(d.path)) problems.push({ code: 'duplicate-path', where: `${where}[${i}]` });
    seen.add(d.path);
  });
}

export function validateAudioReceipt(doc) {
  const problems = [];
  if (!exactKeys(doc, TOP, 'receipt', problems)) return problems;
  if (doc.schema !== SCHEMA) problems.push({ code: 'schema', where: 'schema' });
  if (doc.domain !== 'audio') problems.push({ code: 'domain', where: 'domain' });
  if (doc.toleranceTable !== TOLERANCE_TABLE_VERSION) problems.push({ code: 'tolerance-table', where: 'toleranceTable' });
  if (doc.revision !== null && !HEX40.test(doc.revision)) problems.push({ code: 'bad-revision', where: 'revision' });
  if (!Array.isArray(doc.dirtyFiles) || doc.dirtyFiles.some((f) => typeof f !== 'string')) problems.push({ code: 'bad-dirty-files', where: 'dirtyFiles' });
  digestList(doc.subject, 'subject', problems);
  digestList(doc.checker, 'checker', problems);
  if (exactKeys(doc.reference, ['path', 'importsProductCode'], 'reference', problems) && doc.reference.importsProductCode !== false)
    problems.push({ code: 'reference-not-independent', where: 'reference.importsProductCode' });
  if (doc.deviceClass !== 'software') problems.push({ code: 'device-class', where: 'deviceClass' });
  if (doc.evidenceKind !== 'fixture') problems.push({ code: 'evidence-kind', where: 'evidenceKind' });
  if (!Array.isArray(doc.sampleRates) || doc.sampleRates.length === 0 || doc.sampleRates.some((r) => !RATES.has(r)))
    problems.push({ code: 'sample-rates', where: 'sampleRates' });

  const ids = new Set();
  let passed = 0, failed = 0;
  if (!Array.isArray(doc.measurements) || doc.measurements.length === 0) problems.push({ code: 'no-measurements', where: 'measurements' });
  else doc.measurements.forEach((m, i) => {
    const where = `measurements[${i}]`;
    if (!exactKeys(m, MEASUREMENT, where, problems)) return;
    if (typeof m.id !== 'string' || !m.id) problems.push({ code: 'bad-id', where });
    else if (ids.has(m.id)) problems.push({ code: 'duplicate-id', where: `${where}:${m.id}` });
    ids.add(m.id);
    const pinned = TOLERANCES[m.quantity];
    if (!pinned) return problems.push({ code: 'unknown-quantity', where: `${where}.quantity` });
    if (m.unit !== pinned.unit) problems.push({ code: 'unit-mismatch', where: `${where}.unit` });
    if (m.tolerance !== pinned.tolerance) problems.push({ code: 'tolerance-changed', where: `${where}.tolerance` });
    if (m.sampleRate !== null && !RATES.has(m.sampleRate)) problems.push({ code: 'bad-sample-rate', where: `${where}.sampleRate` });
    if (m.sampleRate !== null && !doc.sampleRates?.includes(m.sampleRate)) problems.push({ code: 'undeclared-sample-rate', where: `${where}.sampleRate` });
    const u = UNITS[m.unit];
    if (u && !u.text) {
      if (typeof m.expected !== 'number' || !Number.isFinite(m.expected)) problems.push({ code: 'non-finite-expected', where: `${where}.expected` });
      if (u.integer && !Number.isInteger(m.expected)) problems.push({ code: 'non-integer-expected', where: `${where}.expected` });
    }
    if (!m.inputs || typeof m.inputs !== 'object' || Array.isArray(m.inputs) ||
        Object.values(m.inputs).some((v) => !(typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)))))
      problems.push({ code: 'bad-inputs', where: `${where}.inputs` });
    const v = verdictOf(m);
    if (m.verdict !== v) problems.push({ code: 'verdict-mismatch', where: `${where}:${m.id}` });
    v === 'pass' ? passed++ : failed++;
  });
  const s = doc.summary;
  if (exactKeys(s, ['total', 'passed', 'failed'], 'summary', problems) &&
      (s.total !== (doc.measurements?.length ?? 0) || s.passed !== passed || s.failed !== failed))
    problems.push({ code: 'summary-mismatch', where: 'summary' });
  const overall = failed === 0 && passed > 0 ? 'pass' : 'fail';
  if (doc.verdict !== overall) problems.push({ code: 'overall-mismatch', where: 'verdict' });

  const areas = Array.isArray(doc.notRun) ? doc.notRun : [];
  if (!Array.isArray(doc.notRun)) problems.push({ code: 'bad-not-run', where: 'notRun' });
  areas.forEach((n, i) => {
    if (exactKeys(n, ['area', 'reason'], `notRun[${i}]`, problems) && (typeof n.reason !== 'string' || n.reason.length < 10))
      problems.push({ code: 'not-run-without-reason', where: `notRun[${i}]` });
  });
  for (const area of REQUIRED_NOT_RUN)
    if (!areas.some((n) => n?.area === area)) problems.push({ code: 'missing-not-run', where: area });
  return problems;
}
