// SCENO-INT-13 (#593): closed check of an MVR, GDTF and receiver receipt.
//
// Usage: node scripts/intelligence/domain/mvr/validate.mjs <receipt.json> [--root <repo>]
// With --root, every digest (source, writer, checker, application records) is
// recomputed from the files, so a receipt cannot describe other bytes.
//
// It keeps receivers apart from the checker, refuses a parser version that
// differs from the pinned one, refuses any physical receiver class (this
// schema version has no observed physical lane), requires every adversarial
// control, recounts application records, findings and the summary, and
// recomputes the verdict.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SCHEMA = 'scenographist.mvr-receiver/1';
export const REQUIRED_CONTROLS = ['duplicate-uuid', 'missing-gdtf', 'unknown-mode', 'patch-shift', 'fixture-id-change', 'dropped-fixture', 'gdtf-channel-count', 'path-entry', 'orientation-loss', 'metres-as-millimetres', 'missing-group-childlist'];
export const REQUIRED_NOT_RUN = ['physical-console', 'physical-fixture', 'dmx-output', 'mvr-xchange', 'application-rerun'];
const PARSERS = ['pymvr', 'pygdtf'];
const HEX64 = /^[0-9a-f]{64}$/;
const HEX40 = /^[0-9a-f]{40}$/;
const TOP = ['schema', 'domain', 'revision', 'source', 'writer', 'checker', 'parserReceivers', 'parserRows', 'controls', 'applicationRecords', 'findings', 'summary', 'verdict', 'notRun'];

const exactKeys = (obj, keys, where, problems) => {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return problems.push({ code: 'not-object', where }), false;
  for (const k of Object.keys(obj)) if (!keys.includes(k)) problems.push({ code: 'unknown-field', where: `${where}.${k}` });
  for (const k of keys) if (!(k in obj)) problems.push({ code: 'missing-field', where: `${where}.${k}` });
  return true;
};
const str = (v) => typeof v === 'string' && v.length > 0;
const realDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const safePath = (p) => str(p) && !p.startsWith('/') && !p.split('/').includes('..');

export function validateMvrReceipt(doc, { root } = {}) {
  const problems = [];
  const p = (code, where) => problems.push({ code, where });
  const fileDigest = (path, sha, where) => {
    if (!safePath(path)) return p('bad-path', where);
    if (!HEX64.test(sha ?? '')) return p('bad-digest', where);
    if (root) {
      let actual = null;
      try { actual = createHash('sha256').update(readFileSync(resolve(root, path))).digest('hex'); } catch { /* missing */ }
      if (actual !== sha) p('digest-mismatch', `${where}:${path}`);
    }
  };
  if (!exactKeys(doc, TOP, 'receipt', problems)) return problems;
  if (doc.schema !== SCHEMA) p('schema', 'schema');
  if (doc.domain !== 'mvr-receiver') p('domain', 'domain');
  if (doc.revision !== null && !HEX40.test(doc.revision ?? '')) p('bad-revision', 'revision');
  for (const k of ['source', 'writer']) if (exactKeys(doc[k], ['path', 'sha256'], k, problems)) fileDigest(doc[k].path, doc[k].sha256, k);
  const checkerPaths = new Set();
  if (!Array.isArray(doc.checker) || !doc.checker.length) p('empty-digests', 'checker');
  else doc.checker.forEach((c, i) => { if (exactKeys(c, ['path', 'sha256'], `checker[${i}]`, problems)) { fileDigest(c.path, c.sha256, `checker[${i}]`); checkerPaths.add(c.path); } });

  // Receivers are not the checker: a receiver is a named third-party reader with a pinned version.
  const recv = Array.isArray(doc.parserReceivers) ? doc.parserReceivers : (p('not-array', 'parserReceivers'), []);
  const names = recv.map((r) => r?.name);
  if (PARSERS.some((n) => !names.includes(n)) || names.length !== PARSERS.length) p('parser-set', 'parserReceivers');
  recv.forEach((r, i) => {
    if (!exactKeys(r, ['name', 'version', 'pinnedVersion', 'pinnedSha256', 'receiverClass'], `parserReceivers[${i}]`, problems)) return;
    if (r.version !== r.pinnedVersion || !str(r.version)) p('parser-version-drift', `parserReceivers[${i}]`);
    if (!HEX64.test(r.pinnedSha256 ?? '')) p('bad-digest', `parserReceivers[${i}]`);
    if (r.receiverClass !== 'parser-library') p('receiver-class', `parserReceivers[${i}]`);
    if ([...checkerPaths].some((c) => c.toLowerCase().includes(String(r.name).toLowerCase()))) p('receiver-is-checker', `parserReceivers[${i}]`);
  });

  const rigs = new Set();
  let rigsPassed = 0;
  const rows = Array.isArray(doc.parserRows) ? doc.parserRows : (p('not-array', 'parserRows'), []);
  if (!rows.length) p('no-rows', 'parserRows');
  rows.forEach((r, i) => {
    const w = `parserRows[${i}]`;
    if (!exactKeys(r, ['rig', 'mvrSha256', 'status', 'objects', 'fixtures', 'gdtfProfiles', 'error'], w, problems)) return;
    if (!str(r.rig) || rigs.has(r.rig)) p('duplicate-rig', w);
    rigs.add(r.rig);
    if (r.status === 'pass') {
      rigsPassed++;
      if (r.error !== null || !(r.objects > 0) || !(r.fixtures > 0) || !(r.gdtfProfiles > 0)) p('pass-without-content', w);
      if (!HEX64.test(r.mvrSha256 ?? '')) p('bad-digest', `${w}.mvrSha256`);
    } else if (r.status === 'fail') {
      if (!str(r.error)) p('fail-without-error', w);
    } else p('bad-status', w);
    for (const k of ['objects', 'fixtures', 'gdtfProfiles']) if (!Number.isInteger(r[k]) || r[k] < 0) p('bad-count', `${w}.${k}`);
  });

  const controls = Array.isArray(doc.controls) ? doc.controls : (p('not-array', 'controls'), []);
  const cids = new Set();
  let detected = 0;
  controls.forEach((c, i) => {
    const w = `controls[${i}]`;
    if (!exactKeys(c, ['id', 'breaks', 'rig', 'source', 'detected', 'how'], w, problems)) return;
    if (cids.has(c.id)) p('duplicate-control', w);
    cids.add(c.id);
    if (typeof c.detected !== 'boolean') p('bad-control', w);
    if (c.detected) detected++;
    if (c.detected && c.how === 'accepted by verify.py') p('control-contradiction', w);
  });
  for (const id of REQUIRED_CONTROLS) if (!cids.has(id)) p('missing-control', id);

  const apps = Array.isArray(doc.applicationRecords) ? doc.applicationRecords : (p('not-array', 'applicationRecords'), []);
  const findings = [];
  apps.forEach((a, i) => {
    const w = `applicationRecords[${i}]`;
    if (!exactKeys(a, ['path', 'sha256', 'date', 'receiver', 'observation', 'counts', 'checks'], w, problems)) return;
    fileDigest(a.path, a.sha256, w);
    if (!realDate(a.date)) p('bad-date', `${w}.date`);
    if (a.observation !== 'recorded') p('observation', `${w}.observation`);
    if (exactKeys(a.receiver, ['name', 'version', 'host', 'receiverClass'], `${w}.receiver`, problems)) {
      if (!str(a.receiver.name) || !str(a.receiver.version) || !str(a.receiver.host)) p('receiver-identity', `${w}.receiver`);
      if (a.receiver.receiverClass !== 'software-application')
        p(String(a.receiver.receiverClass).startsWith('physical') ? 'physical-not-supported' : 'receiver-class', `${w}.receiver.receiverClass`);
    }
    if ((a.counts === null) === (a.checks === null)) p('counts-or-checks', w);
    if (a.counts) {
      for (const [s, n] of Object.entries(a.counts)) {
        if (!['ok', 'mismatch', 'lost'].includes(s)) p('bad-status', `${w}.counts.${s}`);
        if (!Number.isInteger(n) || n < 0) p('bad-count', `${w}.counts.${s}`);
        else if (s !== 'ok' && n > 0) findings.push({ record: a.path, status: s, count: n });
      }
      if (root) {
        try {
          const rec = JSON.parse(readFileSync(resolve(root, a.path), 'utf8'));
          const recount = {};
          for (const r of rec.rows ?? []) recount[r.status] = (recount[r.status] ?? 0) + 1;
          if (JSON.stringify(Object.entries(recount).sort()) !== JSON.stringify(Object.entries(a.counts).sort())) p('recount-mismatch', w);
        } catch { p('record-unreadable', w); }
      }
    }
    if (a.checks && (exactKeys(a.checks, ['passed', 'total', 'recordOk'], `${w}.checks`, problems)) &&
        (!Number.isInteger(a.checks.passed) || !Number.isInteger(a.checks.total) || a.checks.passed > a.checks.total || a.checks.passed < 0))
      p('bad-count', `${w}.checks`);
  });
  const want = JSON.stringify(findings);
  if (JSON.stringify(doc.findings) !== want) p('findings-mismatch', 'findings');

  const s = doc.summary;
  if (exactKeys(s, ['rigs', 'rigsPassed', 'controls', 'controlsDetected'], 'summary', problems) &&
      (s.rigs !== rows.length || s.rigsPassed !== rigsPassed || s.controls !== controls.length || s.controlsDetected !== detected))
    p('summary-mismatch', 'summary');
  const verdict = rows.length > 0 && rigsPassed === rows.length && detected === controls.length && controls.length > 0 ? 'pass' : 'fail';
  if (doc.verdict !== verdict) p('verdict-mismatch', 'verdict');

  const areas = Array.isArray(doc.notRun) ? doc.notRun : (p('not-array', 'notRun'), []);
  areas.forEach((n, i) => { if (exactKeys(n, ['area', 'reason'], `notRun[${i}]`, problems) && !(str(n.reason) && n.reason.length >= 10)) p('not-run-without-reason', `notRun[${i}]`); });
  for (const area of REQUIRED_NOT_RUN) if (!areas.some((n) => n?.area === area)) p('missing-not-run', area);
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const file = process.argv[2];
  const at = process.argv.indexOf('--root');
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  const problems = validateMvrReceipt(doc, { root: at > 0 ? process.argv[at + 1] : undefined });
  for (const q of problems) console.log(`${q.code} ${q.where}`);
  console.log(`${file}: ${problems.length ? 'refused' : 'valid'}, verdict ${doc.verdict}`);
  process.exitCode = problems.length || doc.verdict !== 'pass' ? 1 : 0;
}
