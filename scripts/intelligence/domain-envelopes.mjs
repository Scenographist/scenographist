// SCENO-INT-12, -13, -14, -39 and -40 (#592, #593, #594, #619, #620): writes the
// audio, audio interoperability, MVR and GPU payloads as
// sceno.intelligence.domain-receipt/v1 records, and the render and simulation
// payload as one v2 record per domain (SCENO-INT-03, #583).
//
// The payload stays the full account: inputs per case, text answers, findings
// and everything that was not run. Each record binds it by digest. A record
// holds numbers with units only, so:
//
// - a text answer becomes a count: 1 expected, 1 when the text matched, else 0;
// - ticks and frames become counts (the closed unit table has neither);
// - a number the product failed to produce becomes a count that fails, never
//   an unmeasured value;
// - a payload with more than 256 cases becomes several records, each named
//   `.part-<n>-of-<total>`, so a missing part shows.
//
// It refuses (throws EnvelopeError, writes nothing) a payload its own closed
// check refuses, one from another commit or from changed files, one whose
// digests are not those of the files on disk, a GPU fixture (a rehearsal is
// not a measurement) and a device that only reports itself to be physical.
//
// The closed check does not prove that a payload came from this source. Replay
// the audio payloads (`--verify`) and check the MVR one with --root,
// --archives and --sha first; CI does both in the same job.
//
// Usage:
//   node scripts/intelligence/domain-envelopes.mjs <payload.json> --out <dir> --tested-sha <40 hex>
//        [--archives <mvr dir>] [--measured-at <UTC time>] [--repository <owner/name>]
// Exit 0: every record passed. 1: a record failed or is incomplete. 2: refused.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { arch, platform } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { SCHEMA as AUDIO, validateAudioReceipt } from './domain/audio/validate.mjs';
import { METRICS } from './domain/gpu/tolerances.mjs';
import { SCHEMA as GPU, validateGpuVisualReceipt } from './domain/gpu/validate.mjs';
import { SCHEMA as MVR, validateMvrReceipt } from './domain/mvr/validate.mjs';
import { SCHEMA as RENDER_SIM, validateOracleReceipt } from './domain/oracles/render-sim/validate.mjs';
import { SCHEMA as INTEROP, validateAudioOracleReceipt } from './domain/oracles/audio-interop/validate.mjs';
import { assertValidRecord, recordDigest } from './schemas.mjs';

const ROOT = resolve(import.meta.dirname, '../..');
const SHA40 = /^[0-9a-f]{40}$/;
/** The most measurements one record may hold (domain-receipt.v1). */
export const MAX_MEASUREMENTS = 256;

export class EnvelopeError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'EnvelopeError';
    this.code = code;
  }
}
const refuse = (code, message) => { throw new EnvelopeError(code, message); };
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** Payload unit to quantity and unit of the closed table. `label` is text and handled apart. */
const UNIT = Object.freeze({
  sample: ['sample-offset', 'samples'],
  tick: ['count', 'count'],
  frame: ['count', 'count'],
  count: ['count', 'count'],
  ratio: ['ratio', 'ratio'],
  s: ['time', 's'],
  rad: ['angle', 'rad'],
  Hz: ['frequency', 'Hz'],
  m: ['length', 'm'],
  px: ['image-distance', 'px'],
  percent: ['ratio', 'percent'],
});

/**
 * A case id as a measurement name: lowercase, at most four dotted segments, a
 * leading minus written `neg`. Two ids that end up equal are refused by the
 * caller rather than merged.
 */
export function measurementName(id) {
  const parts = id.toLowerCase().split('.').map((s) => s.replace(/^-(?=\d)/, 'neg').replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'x');
  return [...parts.slice(0, 3), ...(parts.length > 3 ? [parts.slice(3).join('-')] : [])].join('.');
}

const measured = (name, quantity, unit, expected, actual, tolerance) =>
  ({ name, quantity, unit, expected, actual, tolerance, outcome: Math.abs(actual - expected) <= tolerance ? 'pass' : 'fail' });
const matched = (name, ok) => measured(name, 'count', 'count', 1, ok ? 1 : 0, 0);
const unmeasured = (name, quantity, unit) => ({ name, quantity, unit, expected: null, actual: null, tolerance: null, outcome: 'unmeasured' });

function caseMeasurement(m) {
  const name = measurementName(m.id);
  if (m.unit === 'label' || typeof m.actual !== 'number') return matched(name, m.verdict === 'pass');
  const [quantity, unit] = UNIT[m.unit] ?? refuse('UNKNOWN_UNIT', `${m.id} is in ${m.unit}`);
  const out = measured(name, quantity, unit, m.expected, m.actual, m.tolerance);
  if (out.outcome !== m.verdict) refuse('VERDICT_CHANGED', `${m.id} is ${m.verdict} in the payload and ${out.outcome} here`);
  return out;
}

const caseList = (check, referenceRole) => (doc) => ({
  domain: 'audio', check, revision: doc.revision, dirtyFiles: doc.dirtyFiles, referencePath: doc.reference.path, referenceRole,
  files: [...doc.subject.map((f) => ['subject', f]), ...doc.checker.map((f) => ['checker', f])],
  measurements: doc.measurements.map(caseMeasurement), backend: 'node', driver: null,
});

/** First segment of a render-sim quantity to its domain. A new one is refused until it is placed here. */
const RENDER_SIM_DOMAIN = Object.freeze({
  projection: 'render', coverage: 'render', fill: 'render', depth: 'render', furnace: 'render', radiance: 'render', energy: 'render', colour: 'render',
  sim: 'simulation', collision: 'simulation',
});

function renderSimParts(doc) {
  const cases = { render: [], simulation: [] };
  for (const m of doc.measurements) cases[RENDER_SIM_DOMAIN[m.quantity.split('.')[0]] ?? refuse('UNKNOWN_DOMAIN', `${m.quantity} is neither rendering nor simulation`)].push(m);
  // Both, always: a payload without one of them must not read as a finished pair.
  for (const [domain, list] of Object.entries(cases)) if (!list.length) refuse('MISSING_DOMAIN', `the payload has no ${domain} case`);
  return Object.entries(cases).map(([domain, measurements]) => ({
    ...caseList(`${domain}.oracle`, 'render-sim-reference')({ ...doc, measurements }), domain, version: 'v2',
    // The cases compute on the CPU: never evidence of a GPU.
    backend: doc.deviceClass,
  }));
}

function gpuParts(doc) {
  if (doc.observation !== 'observed') refuse('NOT_A_MEASUREMENT', 'a fixture payload is a rehearsal; only an observed run is recorded');
  if (!['cpu-reference', 'software'].includes(doc.device.deviceClass)) refuse('DEVICE_NOT_ATTESTED', `a ${doc.device.deviceClass} device is a self-report; nothing attests it yet`);
  const byName = new Map((doc.comparison?.metrics ?? []).map((m) => [m.name, m]));
  const metrics = METRICS.map((want) => {
    const m = byName.get(want.name);
    // 8-bit levels have no unit in the closed table: a share of full scale has.
    const levels = want.name.endsWith('-levels');
    const name = `comparison.${levels ? want.name.replace(/-levels$/, '-share') : want.name}`;
    if (!m) return unmeasured(name, 'ratio', 'ratio');
    const out = levels ? measured(name, 'ratio', 'ratio', 0, m.value / 255, want.tolerance / 255)
      : want.comparator === '>=' ? measured(name, 'ratio', 'ratio', 1, m.value, 1 - want.tolerance)
        : measured(name, 'ratio', 'ratio', 0, m.value, want.tolerance);
    if ((out.outcome === 'pass') !== m.pass) refuse('VERDICT_CHANGED', `${want.name} reads differently here`);
    return out;
  });
  return {
    domain: 'gpu', check: 'gpu.still-comparison', revision: doc.revision, dirtyFiles: doc.dirtyFiles,
    referencePath: 'native/render/compare.ts', referenceRole: 'still-comparison',
    // The comparator is the project's own code, so it is not an independent oracle.
    independent: false,
    files: doc.checker.map((f) => ['checker', f]),
    measurements: [...metrics,
      // Asked for by #594 and not in the payload: stated as unmeasured, so no GPU record can read as complete.
      unmeasured('frame.time', 'time', 'ms'), unmeasured('memory.peak', 'data-size', 'MiB')],
    backend: label(doc.device.deviceClass === 'cpu-reference' ? 'cpu-reference' : doc.device.device), driver: label(doc.device.driver),
  };
}

function mvrParts(doc, { archives }) {
  if (!archives) refuse('MISSING_INPUT', 'an MVR payload needs --archives');
  return {
    domain: 'mvr', check: 'mvr.parser-readback', revision: doc.revision, dirtyFiles: [],
    referencePath: 'scripts/mvr/verify.py', referenceRole: 'mvr-verify',
    files: [['source', doc.source], ['writer', doc.writer], ...doc.checker.map((f) => ['checker', f])],
    generated: doc.parserRows.map((r) => ({ role: 'archive', path: `mvr/${r.rig}.mvr`, from: join(archives, `${r.rig}.mvr`), sha256: r.mvrSha256 })),
    measurements: [...doc.parserRows.map((r) => matched(`rig.${measurementName(r.rig)}.readback`, r.status === 'pass')),
      ...doc.controls.map((c) => matched(`control.${measurementName(c.id)}.rejected`, c.detected))],
    backend: doc.parserReceivers.map((r) => `${r.name} ${r.version}`).join(' + '), driver: null,
  };
}

/** A short label of the closed schema, or null when the text does not fit one. */
function label(text) {
  const cleaned = typeof text === 'string' ? text.replace(/[^A-Za-z0-9 ._()+/-]+/g, ' ').trim().slice(0, 80) : '';
  return /^[A-Za-z0-9]/.test(cleaned) ? cleaned : null;
}

const KINDS = Object.freeze({
  [AUDIO]: { check: (doc) => validateAudioReceipt(doc), parts: caseList('audio.timing-gain', 'audio-reference') },
  [INTEROP]: { check: (doc) => validateAudioOracleReceipt(doc), parts: caseList('audio.interop-oracle', 'audio-interop-reference') },
  [RENDER_SIM]: { check: (doc) => validateOracleReceipt(doc), parts: renderSimParts },
  [GPU]: { check: (doc) => validateGpuVisualReceipt(doc), parts: gpuParts },
  [MVR]: { check: (doc, o) => validateMvrReceipt(doc, { root: o.root, archives: o.archives }), parts: mvrParts },
});

/**
 * The domain-receipt records of one payload.
 * @param {Buffer} bytes the payload file
 * @param {{ testedSha: string, measuredAt: string, payloadName?: string, root?: string, archives?: string, repository?: string, run?: object | null, platformLabel?: string | null }} options
 */
export function domainEnvelopes(bytes, options) {
  const { testedSha, measuredAt, payloadName = 'payload.json', root = ROOT, archives, repository = 'Scenographist/scenographist', run = null, platformLabel = null } = options;
  if (typeof testedSha !== 'string' || !SHA40.test(testedSha)) throw new TypeError('testedSha must be 40 lowercase hex');
  if (typeof measuredAt !== 'string') throw new TypeError('measuredAt is required (UTC time)');
  let doc;
  try { doc = JSON.parse(bytes.toString('utf8')); } catch { refuse('MALFORMED_PAYLOAD', 'the payload is not JSON'); }
  const kind = Object.hasOwn(KINDS, doc?.schema) ? KINDS[doc.schema] : refuse('UNKNOWN_PAYLOAD', 'no domain of domain-receipt takes this payload');
  const problems = kind.check(doc, { root, archives });
  if (problems.length) refuse('INVALID_PAYLOAD', problems.slice(0, 5).map((p) => `${p.code} ${p.where}`).join('; '));
  return [kind.parts(doc, { archives })].flat().flatMap((part) => recordsOf(part, bytes, { testedSha, measuredAt, payloadName, root, repository, run, platformLabel }));
}

function recordsOf(part, bytes, { testedSha, measuredAt, payloadName, root, repository, run, platformLabel }) {
  if (part.revision !== testedSha) refuse('REVISION_MISMATCH', 'the payload describes another commit');
  if (part.dirtyFiles.length) refuse('DIRTY_PAYLOAD', 'the payload was built from changed files');

  const read = (path, name, digest) => {
    let data;
    try { data = readFileSync(path); } catch { refuse('MISSING_INPUT', `${name} not found`); }
    if (sha256(data) !== digest) refuse('DIGEST_MISMATCH', `the payload describes another ${name}`);
    return data.length;
  };
  const inputs = [
    { role: 'payload', path: `payload/${payloadName}`, size: bytes.length, sha256: sha256(bytes) },
    ...part.files.map(([role, f]) => ({ role, path: f.path, size: read(resolve(root, f.path), f.path, f.sha256), sha256: f.sha256 })),
    ...(part.generated ?? []).map((g) => ({ role: g.role, path: g.path, size: read(g.from, g.path, g.sha256), sha256: g.sha256 })),
  ].sort((a, b) => (a.path < b.path ? -1 : 1));

  const names = new Set();
  for (const m of part.measurements) {
    if (names.has(m.name)) refuse('NAME_COLLISION', `${m.name} stands for two cases`);
    names.add(m.name);
  }
  const sorted = [...part.measurements].sort((a, b) => (a.name < b.name ? -1 : 1));
  const total = Math.ceil(sorted.length / MAX_MEASUREMENTS);
  const oracle = { name: part.referenceRole, version: `sha256-${sha256(readFileSync(resolve(root, part.referencePath))).slice(0, 16)}`, independent: part.independent ?? true };
  return Array.from({ length: total }, (_, i) => {
    const measurements = sorted.slice(i * MAX_MEASUREMENTS, (i + 1) * MAX_MEASUREMENTS);
    return assertValidRecord('domain-receipt', {
      schema: `sceno.intelligence.domain-receipt/${part.version ?? 'v1'}`, repository, testedSha, run,
      domain: part.domain, check: total === 1 ? part.check : `${part.check}.part-${i + 1}-of-${total}`,
      measuredAt, inputs, oracle,
      // Parser libraries and reference code are not receiving applications.
      receiver: null,
      environment: { kind: 'software', platform: platformLabel, backend: part.backend, driver: part.driver },
      measurements,
      outcome: measurements.some((m) => m.outcome === 'fail') ? 'failed' : measurements.some((m) => m.outcome === 'unmeasured') ? 'incomplete' : 'passed',
    });
  });
}

function ciRun(env) {
  if (env.GITHUB_ACTIONS !== 'true') return null;
  return { id: env.GITHUB_RUN_ID, attempt: Number(env.GITHUB_RUN_ATTEMPT), job: env.GITHUB_JOB };
}

export function main(argv = process.argv.slice(2), env = process.env) {
  let records, args;
  try {
    args = { positional: [] };
    for (let i = 0; i < argv.length; i++) {
      if (['--out', '--tested-sha', '--archives', '--measured-at', '--repository'].includes(argv[i])) {
        if (i + 1 >= argv.length) throw new TypeError(`${argv[i]} needs a value`);
        args[argv[i].slice(2)] = argv[++i];
      } else if (argv[i].startsWith('--')) throw new TypeError(`unknown option ${argv[i]}`);
      else args.positional.push(argv[i]);
    }
    if (args.positional.length !== 1 || !args.out || !args['tested-sha']) throw new TypeError('usage: domain-envelopes.mjs <payload.json> --out <dir> --tested-sha <sha>');
    let bytes;
    try { bytes = readFileSync(args.positional[0]); } catch { refuse('MISSING_INPUT', 'payload not found'); }
    records = domainEnvelopes(bytes, {
      testedSha: args['tested-sha'], measuredAt: args['measured-at'] ?? new Date().toISOString(), payloadName: basename(args.positional[0]),
      archives: args.archives && resolve(args.archives), repository: args.repository ?? env.GITHUB_REPOSITORY ?? 'Scenographist/scenographist',
      run: ciRun(env), platformLabel: `${platform()} ${arch()}`,
    });
  } catch (error) {
    if (error instanceof EnvelopeError || error instanceof TypeError || error?.code === 'INVALID_RECORD') {
      console.error(`domain-envelopes refused: ${error.message}`);
      return 2;
    }
    throw error;
  }
  mkdirSync(args.out, { recursive: true });
  for (const doc of records) {
    writeFileSync(join(args.out, `${doc.check}.json`), `${JSON.stringify(doc, null, 2)}\n`);
    console.log(`${doc.check}: ${doc.outcome}, ${doc.measurements.length} measurements, ${recordDigest(doc)}`);
  }
  return records.every((r) => r.outcome === 'passed') ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main();
