// SCENO-INT-13 (#593): closed check of an MVR, GDTF and receiver receipt.
//
// Usage: node scripts/intelligence/domain/mvr/validate.mjs <receipt.json> [--root <repo>]
//          [--archives <dir>] [--sha <trusted commit>]
// With --root, digests, rigs, pinned parsers and application records are all
// recomputed from the files, so a receipt cannot describe other bytes. Only
// the named files are read, and never through a symbolic link. With
// --archives, the digest of each generated MVR is recomputed too. With --sha,
// the receipt and a clean checkout must both be at that commit; without it,
// the result is a local check and not release evidence.
//
// It keeps receivers apart from the checker, refuses a parser version that
// differs from the pinned one, refuses any physical receiver class (this
// schema version has no observed physical lane), requires every adversarial
// control, recounts application records, findings and the summary, and
// recomputes the verdict.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SCHEMA = 'scenographist.mvr-receiver/2';
/** Each control and the text its rejection must contain: the check it was built to trip, not just any failure. */
export const CONTROL_REASONS = {
  'duplicate-uuid': 'len(set(ids)) == len(ids)',
  'missing-gdtf': 'node.gdtf_spec in archive.namelist()',
  'unknown-mode': 'mode.name == node.gdtf_mode',
  'patch-shift': './Addresses/Address',
  'fixture-id-change': "fxml.findtext('FixtureID') == str(p['channel'])",
  'dropped-fixture': 'fixture_ids == {',
  'gdtf-channel-count': 'len(mode.dmx_channels) ==',
  'path-entry': "'/' not in info.filename",
  'orientation-loss': 'abs(actual[i][j]-expected[i][j])',
  'metres-as-millimetres': 'abs(actual[i][j]-expected[i][j])',
  'missing-group-childlist': "group.find('ChildList') is not None",
  'archive-bomb': 'refused by preflight: compression-ratio',
  'archive-nested-bomb': 'refused by preflight: compression-ratio',
  'archive-many-members': 'refused by preflight: member-count',
  'archive-duplicate-member': 'refused by preflight: duplicate-member',
  'archive-traversal': 'refused by preflight: member-path',
  'archive-symlink': 'refused by preflight: symlink-member',
  'archive-xml-entity': 'refused by preflight: xml-doctype',
};
export const REQUIRED_CONTROLS = Object.keys(CONTROL_REASONS);
const SOURCE = 'tests/fixtures/mvr/rigs.json', WRITER = 'shared/export/mvr.ts', PINS = 'scripts/mvr/requirements.txt';
export const CHECKER_FILES = ['scripts/mvr/verify.py', 'scripts/intelligence/domain/mvr/collect.py', 'scripts/intelligence/domain/mvr/validate.mjs'];
export const APP_RECORDS = ['docs/receiving/2026-12-09-blenderdmx.json', 'docs/receiving/2026-12-10-gdtf-modes.json', 'docs/receiving/2026-12-10-mvr-identity.json'];
export const REQUIRED_NOT_RUN = ['physical-console', 'physical-fixture', 'dmx-output', 'mvr-xchange', 'application-rerun', 'envelope-binding'];
const PARSERS = ['pymvr', 'pygdtf'];
const HEX64 = /^[0-9a-f]{64}$/;
const HEX40 = /^[0-9a-f]{40}$/;
const TOP = ['schema', 'domain', 'revision', 'source', 'writer', 'checker', 'parserReceivers', 'parserRows', 'controls', 'applicationRecords', 'findings', 'summary', 'verdict', 'verdictScope', 'applicationOutcome', 'notRun'];

const exactKeys = (obj, keys, where, problems) => {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return problems.push({ code: 'not-object', where }), false;
  for (const k of Object.keys(obj)) if (!keys.includes(k)) problems.push({ code: 'unknown-field', where: `${where}.${k}` });
  for (const k of keys) if (!(k in obj)) problems.push({ code: 'missing-field', where: `${where}.${k}` });
  return true;
};
const str = (v) => typeof v === 'string' && v.length > 0;
const realDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const safePath = (p) => str(p) && !p.startsWith('/') && !p.split('/').includes('..');

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Bytes of a regular file inside root. Refuses a symbolic link in any part of the path. */
export function readInside(root, path) {
  if (!safePath(path)) throw new Error('unsafe path');
  const base = realpathSync(root), full = resolve(base, path);
  if (!full.startsWith(base + sep) || realpathSync(full) !== full || !lstatSync(full).isFile()) throw new Error('not a regular file inside root');
  return readFileSync(full);
}
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** The record entry the receipt must contain, worked out again from the committed file. */
function appEntry(root, path) {
  const bytes = readInside(root, path), d = JSON.parse(bytes.toString('utf8')), r = d.receiver;
  let counts = null, checks = null;
  if (d.rows) {
    const n = {};
    for (const row of d.rows) n[row.status] = (n[row.status] ?? 0) + 1;
    counts = Object.fromEntries(Object.entries(n).sort(([a], [b]) => (a < b ? -1 : 1)));
  } else {
    const pairs = d.summary
      ? Object.values(d.summary).map((v) => v.split('/').map(Number))
      : Object.values(d.forms).flatMap((f) => Object.values(f.rows)).map((v) => [v === true ? 1 : 0, 1]);
    checks = { passed: pairs.reduce((s, [a]) => s + a, 0), total: pairs.reduce((s, [, b]) => s + b, 0), recordOk: d.ok === true };
  }
  return { path, sha256: digest(bytes), date: d.date, receiver: { name: r.tool, version: r.toolVersion, host: `Blender ${r.blender} (${r.blenderBuildHash})`, receiverClass: 'software-application' }, observation: 'recorded', counts, checks };
}

export function validateMvrReceipt(doc, { root, archives, revision } = {}) {
  const problems = [];
  const p = (code, where) => problems.push({ code, where });
  const fileDigest = (path, sha, where) => {
    if (!safePath(path)) return p('bad-path', where);
    if (!HEX64.test(sha ?? '')) return p('bad-digest', where);
    if (root) {
      let actual = null;
      try { actual = digest(readInside(root, path)); } catch { /* missing, or a link */ }
      if (actual !== sha) p('digest-mismatch', `${where}:${path}`);
    }
  };
  if (!exactKeys(doc, TOP, 'receipt', problems)) return problems;
  if (doc.schema !== SCHEMA) p('schema', 'schema');
  if (doc.domain !== 'mvr-receiver') p('domain', 'domain');
  if (doc.revision !== null && !HEX40.test(doc.revision ?? '')) p('bad-revision', 'revision');
  if (revision !== undefined && (!HEX40.test(revision) || doc.revision !== revision)) p('revision-mismatch', 'revision');
  for (const k of ['source', 'writer']) if (exactKeys(doc[k], ['path', 'sha256'], k, problems)) {
    if (doc[k].path !== (k === 'source' ? SOURCE : WRITER)) p('unexpected-file', k);
    fileDigest(doc[k].path, doc[k].sha256, k);
  }
  const checkerPaths = new Set();
  if (!Array.isArray(doc.checker) || !doc.checker.length) p('empty-digests', 'checker');
  else doc.checker.forEach((c, i) => { if (exactKeys(c, ['path', 'sha256'], `checker[${i}]`, problems)) { fileDigest(c.path, c.sha256, `checker[${i}]`); checkerPaths.add(c.path); } });

  if (!same(doc.checker?.map?.((c) => c?.path), CHECKER_FILES)) p('unexpected-file', 'checker');

  // Receivers are not the checker: a receiver is a named third-party reader with a pinned version.
  const pins = {};
  if (root) try {
    for (const m of readInside(root, PINS).toString('utf8').matchAll(/^([\w-]+)==(\S+)\s+--hash=sha256:([0-9a-f]{64})/gm)) pins[m[1]] = [m[2], m[3]];
  } catch { p('pins-unreadable', PINS); }
  const recv = Array.isArray(doc.parserReceivers) ? doc.parserReceivers : (p('not-array', 'parserReceivers'), []);
  const names = recv.map((r) => r?.name);
  if (PARSERS.some((n) => !names.includes(n)) || names.length !== PARSERS.length) p('parser-set', 'parserReceivers');
  recv.forEach((r, i) => {
    if (!exactKeys(r, ['name', 'version', 'pinnedVersion', 'pinnedSha256', 'receiverClass'], `parserReceivers[${i}]`, problems)) return;
    if (r.version !== r.pinnedVersion || !str(r.version)) p('parser-version-drift', `parserReceivers[${i}]`);
    if (!HEX64.test(r.pinnedSha256 ?? '')) p('bad-digest', `parserReceivers[${i}]`);
    if (root && !same(pins[r.name], [r.pinnedVersion, r.pinnedSha256])) p('pin-mismatch', `parserReceivers[${i}]`);
    if (r.receiverClass !== 'parser-library') p('receiver-class', `parserReceivers[${i}]`);
    if ([...checkerPaths].some((c) => c.toLowerCase().includes(String(r.name).toLowerCase()))) p('receiver-is-checker', `parserReceivers[${i}]`);
  });

  let sourceRigs = null;
  if (root) try { sourceRigs = new Map(JSON.parse(readInside(root, SOURCE).toString('utf8')).map((r) => [r.id, r.scene.objects])); } catch { p('source-unreadable', SOURCE); }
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
      const objects = sourceRigs?.get(r.rig);
      if (objects && (r.objects !== objects.length || r.fixtures !== objects.filter((o) => o.kind === 'fixture' && o.visible).length || r.gdtfProfiles > r.fixtures)) p('row-source-mismatch', w);
      if (archives && sourceRigs?.has(r.rig)) {
        let actual = null;
        try { actual = digest(readInside(archives, `${r.rig}.mvr`)); } catch { /* missing, or a link */ }
        if (actual !== r.mvrSha256) p('archive-mismatch', w);
      }
    } else if (r.status === 'fail') {
      if (!str(r.error)) p('fail-without-error', w);
    } else p('bad-status', w);
    for (const k of ['objects', 'fixtures', 'gdtfProfiles']) if (!Number.isInteger(r[k]) || r[k] < 0) p('bad-count', `${w}.${k}`);
  });

  if (sourceRigs && !same([...rigs].sort(), [...sourceRigs.keys()].sort())) p('rig-set', 'parserRows');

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
    if (!(c.id in CONTROL_REASONS)) p('unknown-control', w);
    else if (c.detected && (!str(c.how) || !c.how.includes(CONTROL_REASONS[c.id]) || /^(accepted|rejected for another reason)/.test(c.how))) p('control-contradiction', w);
  });
  for (const id of REQUIRED_CONTROLS) if (!cids.has(id)) p('missing-control', id);

  const apps = Array.isArray(doc.applicationRecords) ? doc.applicationRecords : (p('not-array', 'applicationRecords'), []);
  const findings = [];
  if (!same(apps.map((a) => a?.path), APP_RECORDS)) p('record-set', 'applicationRecords');
  let clean = true;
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
    }
    // Date, receiver, counts and checks all come from the committed file, whichever kind of record it is.
    if (root && APP_RECORDS.includes(a.path)) {
      try {
        const want = appEntry(root, a.path);
        for (const k of ['date', 'receiver', 'counts', 'checks']) if (!same(a[k], want[k])) p('recount-mismatch', `${w}.${k}`);
      } catch { p('record-unreadable', w); }
    }
    if (a.checks && (a.checks.passed !== a.checks.total || a.checks.recordOk !== true)) clean = false;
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

  // The verdict says nothing about the application records: their outcome is stated separately.
  if (doc.verdictScope !== 'parser-library-only') p('verdict-scope', 'verdictScope');
  if (doc.applicationOutcome !== (clean && !findings.length ? 'clean' : 'findings')) p('application-outcome', 'applicationOutcome');

  const areas = Array.isArray(doc.notRun) ? doc.notRun : (p('not-array', 'notRun'), []);
  areas.forEach((n, i) => { if (exactKeys(n, ['area', 'reason'], `notRun[${i}]`, problems) && !(str(n.reason) && n.reason.length >= 10)) p('not-run-without-reason', `notRun[${i}]`); });
  for (const area of REQUIRED_NOT_RUN) if (!areas.some((n) => n?.area === area)) p('missing-not-run', area);
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const file = process.argv[2];
  const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] ?? '' : undefined; };
  const root = arg('--root'), archives = arg('--archives'), revision = arg('--sha');
  const doc = JSON.parse(readFileSync(file, 'utf8'));
  const problems = validateMvrReceipt(doc, { root, archives, revision });
  if (revision !== undefined) {
    // Release evidence: everything must be checked, against a clean checkout of the trusted commit.
    if (!root || !archives) problems.push({ code: 'sha-needs-root-and-archives', where: 'caller' });
    else {
      const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' }).trim();
      if (git('rev-parse', 'HEAD') !== revision) problems.push({ code: 'checkout-not-trusted-revision', where: 'root' });
      if (git('status', '--porcelain', '--', SOURCE, WRITER, PINS, ...CHECKER_FILES, ...APP_RECORDS)) problems.push({ code: 'dirty-checkout', where: 'root' });
    }
  }
  for (const q of problems) console.log(`${q.code} ${q.where}`);
  console.log(`${file}: ${problems.length ? 'refused' : 'valid'}, parser verdict ${doc.verdict}, application records: ${doc.applicationOutcome}${revision === undefined ? ' (local check, no trusted commit given)' : ''}`);
  process.exitCode = problems.length || doc.verdict !== 'pass' ? 1 : 0;
}
