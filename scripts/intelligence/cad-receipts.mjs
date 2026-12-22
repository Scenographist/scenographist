// SCENO-INT-09 (#589): CAD verification receipts.
//
// Turns the existing OpenCascade readback reports into
// sceno.intelligence.domain-receipt/v1 records (SCENO-INT-03, #583):
//
// - `cad.step-readback`: one receipt per STEP file of a validation contract
//   (scripts/check-cad-step.py, run on the custom parts and the templates).
// - `cad.assembly-readback`: one receipt for the native assembly
//   (scripts/native-cad/verify-assembly.py, #389).
//
// Each measurement pairs an expected value from the authored contract (or the
// checker's analytic values) with the value OpenCascade read back, in a unit
// from the closed table, with the tolerance the checker applies. The builder
// recomputes every comparison itself; it does not copy a verdict.
//
// It refuses (throws CadReceiptError, writes nothing) when the inputs do not
// describe each other: a readback whose digest is not the digest of the file
// on disk, a readback for a file the contract does not list, an unknown
// reader, an unsafe path, a malformed report, or ambiguous STEP units.
//
// Usage:
//   node scripts/intelligence/cad-receipts.mjs <cad-root> --out <dir> --tested-sha <40 hex>
//        [--measured-at <UTC time>] [--repository <owner/name>]
// <cad-root> holds custom/, templates/ and native/ as the cad-readback CI job
// writes them. Exit 0: every receipt passed. Exit 1: a receipt failed or is
// incomplete. Exit 2: refused, or bad arguments.
//
// No network, no clock in the library (times are inputs), node: built-ins only.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { arch, platform } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { assertValidRecord, recordDigest } from './schemas.mjs';

export const STEP_CHECK = 'cad.step-readback';
export const ASSEMBLY_CHECK = 'cad.assembly-readback';

/** Readers the builder accepts, mapped to the oracle token. */
export const READERS = Object.freeze({
  'cadquery-ocp': 'cadquery-ocp',
  'cadquery-ocp STEPCAF/XDE': 'cadquery-ocp',
});

/**
 * The tolerances the checkers apply, owned here rather than read from the
 * report, so a report cannot loosen its own tolerance.
 * check-cad-step.py: dimensions and bounds `< 0.001` mm, volume
 * `<= max(0.001, expected * 1e-9)` mm3, counts exact.
 * verify-assembly.py: centroid 1e-5 mm, volume 0.001 mm3, area 0.001 mm2.
 */
export const TOLERANCES = Object.freeze({
  lengthMm: 0.001,
  volumeMm3: (expected) => Math.max(0.001, expected * 1e-9),
  assemblyCentroidMm: 1e-5,
  assemblyVolumeMm3: 0.001,
  assemblyAreaMm2: 0.001,
});

/** Millimetres per STEP length unit, for the units this builder recognises. */
const SI_PREFIX_MM = Object.freeze({ $: 1000, '.KILO.': 1e6, '.DECI.': 100, '.CENTI.': 10, '.MILLI.': 1, '.MICRO.': 0.001 });
const CONVERSION_MM = Object.freeze({ INCH: 25.4, FOOT: 304.8 });

const SHA40 = /^[0-9a-f]{40}$/;
const SHA64 = /^[0-9a-f]{64}$/;
const FILE_NAME = /^[A-Za-z0-9._@+-]{1,128}$/;
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const AXES = ['x', 'y', 'z'];

export class CadReceiptError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'CadReceiptError';
    this.code = code;
  }
}

const refuse = (code, message) => {
  throw new CadReceiptError(code, message);
};

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function readJson(path, label) {
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    refuse('MISSING_INPUT', `${label} not found`);
  }
  try {
    // Python's json.dumps writes NaN and Infinity, which JSON.parse refuses.
    return JSON.parse(text);
  } catch {
    refuse('MALFORMED_REPORT', `${label} is not JSON`);
  }
}

function readBytes(path, label) {
  try {
    return readFileSync(path);
  } catch {
    return refuse('MISSING_INPUT', `${label} not found`);
  }
}

const finite = (value, where) => {
  if (typeof value !== 'number' || !Number.isFinite(value)) refuse('NON_FINITE', `${where} is not a finite number`);
  return value;
};

const vector3 = (value, where) => {
  if (!Array.isArray(value) || value.length !== 3) refuse('MALFORMED_REPORT', `${where} is not a 3-vector`);
  return value.map((v, i) => finite(v, `${where}[${i}]`));
};

const fileName = (value, where) => {
  if (typeof value !== 'string' || !FILE_NAME.test(value) || value === '.' || value === '..') refuse('UNSAFE_PATH', `${where} is not a plain file name`);
  return value;
};

/**
 * Split the DATA section of a STEP file into entity instances, `#id -> text`.
 * Semicolons inside quoted strings do not end an instance.
 * @param {string} text
 */
function stepEntities(text) {
  const start = text.indexOf('DATA;');
  if (start < 0) return new Map();
  const entities = new Map();
  let current = '';
  let quoted = false;
  for (const ch of text.slice(start + 5)) {
    if (ch === "'") quoted = !quoted;
    if (ch === ';' && !quoted) {
      const match = /^\s*#(\d+)\s*=\s*([\s\S]*)$/.exec(current);
      if (match) entities.set(match[1], match[2].replace(/\s+/g, ' ').trim());
      if (/^\s*ENDSEC\s*$/.test(current)) break;
      current = '';
    } else current += ch;
  }
  return entities;
}

function lengthUnitMm(entities, id, depth = 0) {
  const body = entities.get(id);
  if (!body || !/\bLENGTH_UNIT\(\s*\)/.test(body) || depth > 4) return null;
  const si = /\bSI_UNIT\(\s*(\$|\.[A-Z]+\.)\s*,\s*\.METRE\.\s*\)/.exec(body);
  if (si) return SI_PREFIX_MM[si[1]] ?? null;
  const conversion = /\bCONVERSION_BASED_UNIT\(\s*'([^']*)'/.exec(body);
  if (conversion) return CONVERSION_MM[conversion[1].toUpperCase()] ?? null;
  return null;
}

/**
 * Millimetres per length unit of a STEP file, read from the units its
 * representation contexts assign (GLOBAL_UNIT_ASSIGNED_CONTEXT). Independent
 * of OpenCascade: a plain text read of the file. null when no context names a
 * recognised length unit. Throws AMBIGUOUS_UNITS when contexts disagree.
 * @param {string} text
 * @returns {number | null}
 */
export function stepLengthUnitMm(text) {
  const entities = stepEntities(text);
  const found = new Set();
  for (const body of entities.values()) {
    const context = /\bGLOBAL_UNIT_ASSIGNED_CONTEXT\(\s*\(([^)]*)\)\s*\)/.exec(body);
    if (!context) continue;
    for (const ref of context[1].split(',')) {
      const id = /^\s*#(\d+)\s*$/.exec(ref)?.[1];
      if (id && /\bLENGTH_UNIT\(\s*\)/.test(entities.get(id) ?? '')) found.add(lengthUnitMm(entities, id));
    }
  }
  if (found.size > 1) refuse('AMBIGUOUS_UNITS', 'STEP contexts assign different length units');
  const [unit] = [...found];
  return unit ?? null;
}

/** One measurement; the outcome is computed here, never taken from a report. */
export function measurement(name, quantity, unit, expected, actual, tolerance) {
  const outcome = actual === null ? 'unmeasured' : Math.abs(actual - expected) <= tolerance ? 'pass' : 'fail';
  return { name, quantity, unit, expected, actual, tolerance, outcome };
}

/** The receipt outcome from its measurements, by the domain-receipt rule. */
export function receiptOutcome(measurements) {
  if (measurements.some((m) => m.outcome === 'fail')) return 'failed';
  if (measurements.every((m) => m.outcome === 'unmeasured')) return 'unavailable';
  if (measurements.some((m) => m.outcome === 'unmeasured')) return 'incomplete';
  return 'passed';
}

function context(options) {
  const { testedSha, measuredAt, repository = 'Scenographist/scenographist', run = null, environment } = options;
  if (typeof testedSha !== 'string' || !SHA40.test(testedSha)) throw new TypeError('testedSha must be 40 lowercase hex');
  if (typeof measuredAt !== 'string') throw new TypeError('measuredAt is required (UTC time)');
  return {
    repository,
    testedSha,
    run,
    measuredAt,
    environment: environment ?? { kind: 'software', platform: null, backend: 'opencascade', driver: null },
  };
}

function oracleOf(report) {
  const name = READERS[report.reader];
  if (!name) refuse('UNKNOWN_READER', 'readback reader is not a recognised OpenCascade reader');
  if (typeof report.version !== 'string' || !VERSION.test(report.version)) refuse('MALFORMED_REPORT', 'readback version');
  return { name, version: report.version, independent: true };
}

function receipt(ctx, check, inputs, oracle, measurements) {
  const sortedInputs = [...inputs].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const sorted = [...measurements].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const doc = {
    schema: 'sceno.intelligence.domain-receipt/v1',
    repository: ctx.repository,
    testedSha: ctx.testedSha,
    run: ctx.run,
    domain: 'cad',
    check,
    measuredAt: ctx.measuredAt,
    inputs: sortedInputs,
    oracle,
    // No CAD application received these files: OpenCascade is a parser
    // library, recorded as the oracle. A receiver is never implied.
    receiver: null,
    environment: ctx.environment,
    measurements: sorted,
    outcome: receiptOutcome(sorted),
  };
  return assertValidRecord('domain-receipt', doc);
}

const input = (role, path, bytes) => ({ role, path, size: bytes.length, sha256: sha256(bytes) });

/**
 * `cad.step-readback` receipts for one validation-contract directory.
 * @param {{ root: string, dir: string, testedSha: string, measuredAt: string, repository?: string, run?: object | null, environment?: object }} options
 *   root: the artifact root; dir: a plain subdirectory name under it (custom, templates).
 */
export function stepReadbackReceipts(options) {
  const ctx = context(options);
  const dir = fileName(options.dir, 'dir');
  const base = join(options.root, dir);
  const contractBytes = readBytes(join(base, 'validation-contract.json'), `${dir}/validation-contract.json`);
  const reportBytes = readBytes(join(base, 'readback.json'), `${dir}/readback.json`);
  const contract = readJson(join(base, 'validation-contract.json'), `${dir}/validation-contract.json`);
  const report = readJson(join(base, 'readback.json'), `${dir}/readback.json`);
  if (contract?.contractVersion !== 1) refuse('UNSUPPORTED_CONTRACT', 'contractVersion is not 1');
  if (contract.fileUnits !== 'mm') refuse('UNSUPPORTED_CONTRACT', 'contract fileUnits is not mm');
  if (!Array.isArray(contract.cases) || contract.cases.length === 0) refuse('UNSUPPORTED_CONTRACT', 'contract has no cases');
  if (!Array.isArray(report?.fixtures)) refuse('MALFORMED_REPORT', 'readback has no fixtures');
  const oracle = oracleOf(report);

  const cases = new Map();
  for (const [i, sample] of contract.cases.entries()) {
    const file = fileName(sample?.file, `cases[${i}].file`);
    if (cases.has(file)) refuse('DUPLICATE_FIXTURE', `contract lists ${file} twice`);
    cases.set(file, sample);
  }
  const readbacks = new Map();
  for (const [i, fixture] of report.fixtures.entries()) {
    const file = fileName(fixture?.file, `fixtures[${i}].file`);
    if (readbacks.has(file)) refuse('DUPLICATE_FIXTURE', `readback lists ${file} twice`);
    if (!cases.has(file)) refuse('UNEXPECTED_FIXTURE', `readback lists ${file}, which the contract does not`);
    readbacks.set(file, fixture);
  }

  const receipts = [];
  for (const [file, sample] of cases) {
    const stepBytes = readBytes(join(base, file), `${dir}/${file}`);
    const expected = sample.expected ?? refuse('UNSUPPORTED_CONTRACT', `${file} has no expected values`);
    const fixture = readbacks.get(file) ?? null;
    if (fixture) {
      if (typeof fixture.sha256 !== 'string' || !SHA64.test(fixture.sha256)) refuse('READBACK_UNBOUND', `readback of ${file} has no sha256`);
      if (fixture.sha256 !== sha256(stepBytes)) refuse('READBACK_DIGEST_MISMATCH', `readback of ${file} describes other bytes`);
    }
    const read = (key) => (fixture ? fixture[key] : null);
    const measurements = [];

    const dims = vector3(expected.dimensionsMm, `${file} expected.dimensionsMm`);
    const actualDims = fixture ? vector3(read('dimensionsMm'), `${file} dimensionsMm`) : [null, null, null];
    AXES.forEach((axis, i) => measurements.push(measurement(`dimension.${axis}`, 'length', 'mm', dims[i], actualDims[i], TOLERANCES.lengthMm)));

    const bounds = fixture ? read('boundsMm') : null;
    if (fixture && (!Array.isArray(bounds) || bounds.length !== 6)) refuse('MALFORMED_REPORT', `${file} boundsMm`);
    for (const [key, offset, prefix] of [['minMm', 0, 'min'], ['maxMm', 3, 'max']]) {
      if (expected[key] === undefined) continue;
      const want = vector3(expected[key], `${file} expected.${key}`);
      AXES.forEach((axis, i) => {
        const got = fixture ? finite(bounds[offset + i], `${file} boundsMm[${offset + i}]`) : null;
        measurements.push(measurement(`bounds.${prefix}-${axis}`, 'length', 'mm', want[i], got, TOLERANCES.lengthMm));
      });
    }

    const volume = finite(expected.volumeM3, `${file} expected.volumeM3`) * 1e9;
    measurements.push(measurement('volume', 'volume', 'mm3', volume, fixture ? finite(read('volumeMm3'), `${file} volumeMm3`) : null, TOLERANCES.volumeMm3(volume)));

    for (const key of ['solids', 'faces']) {
      if (expected[key] === undefined) continue;
      measurements.push(measurement(`topology.${key}`, 'count', 'count', finite(expected[key], `${file} expected.${key}`), fixture ? finite(read(key), `${file} ${key}`) : null, 0));
    }
    measurements.push(measurement('topology.brep-valid', 'count', 'count', 1, fixture ? (read('valid') === true ? 1 : 0) : null, 0));
    measurements.push(measurement('length-unit', 'length', 'mm', 1, stepLengthUnitMm(stepBytes.toString('latin1')), 0));

    receipts.push(
      receipt(
        ctx,
        STEP_CHECK,
        [
          input('step', `${dir}/${file}`, stepBytes),
          input('contract', `${dir}/validation-contract.json`, contractBytes),
          input('readback', `${dir}/readback.json`, reportBytes),
        ],
        oracle,
        measurements,
      ),
    );
  }
  return receipts;
}

/**
 * The `cad.assembly-readback` receipt for the native assembly directory.
 * @param {{ root: string, dir?: string, testedSha: string, measuredAt: string, repository?: string, run?: object | null, environment?: object }} options
 */
export function assemblyReadbackReceipt(options) {
  const ctx = context(options);
  const dir = fileName(options.dir ?? 'native', 'dir');
  const base = join(options.root, dir);
  const files = { step: 'native-rig.step', archive: 'native-rig.zip', manifest: 'manifest.json', recipe: 'recipe.json', readback: 'readback.json' };
  const bytes = Object.fromEntries(Object.entries(files).map(([role, file]) => [role, readBytes(join(base, file), `${dir}/${file}`)]));
  const manifest = readJson(join(base, files.manifest), `${dir}/${files.manifest}`);
  const report = readJson(join(base, files.readback), `${dir}/${files.readback}`);
  const oracle = oracleOf(report);
  const fixture = report?.fixture;
  if (!fixture || typeof fixture !== 'object') refuse('MALFORMED_REPORT', 'readback has no fixture');

  const stepDigest = sha256(bytes.step);
  if (fixture.stepSha256 !== stepDigest) refuse('READBACK_DIGEST_MISMATCH', 'readback describes another STEP file');
  if (manifest?.stepSha256 !== stepDigest) refuse('READBACK_DIGEST_MISMATCH', 'manifest describes another STEP file');
  if (report.archiveSha256 !== sha256(bytes.archive)) refuse('READBACK_DIGEST_MISMATCH', 'readback describes another archive');
  if (manifest.recipeSha256 !== sha256(bytes.recipe)) refuse('READBACK_DIGEST_MISMATCH', 'manifest describes another recipe');
  if (manifest.units !== 'mm') refuse('UNSUPPORTED_CONTRACT', 'manifest units are not mm');
  if (!Array.isArray(manifest.definitions) || !Array.isArray(manifest.occurrences)) refuse('MALFORMED_REPORT', 'manifest definitions or occurrences');
  if (!Array.isArray(report.expectedSolids) || report.expectedSolids.length === 0) refuse('READBACK_NO_EXPECTED', 'readback carries no expectedSolids');
  if (!Array.isArray(fixture.solids)) refuse('MALFORMED_REPORT', 'readback fixture has no solids');

  const measurements = [
    measurement('assembly.part-definitions', 'count', 'count', manifest.definitions.length, finite(fixture.partDefinitions, 'partDefinitions'), 0),
    measurement('assembly.part-occurrences', 'count', 'count', manifest.occurrences.filter((o) => o?.definitionId != null).length, finite(fixture.partOccurrences, 'partOccurrences'), 0),
    measurement('topology.brep-valid', 'count', 'count', 1, fixture.valid === true ? 1 : 0, 0),
    measurement('length-unit', 'length', 'mm', 1, stepLengthUnitMm(bytes.step.toString('latin1')), 0),
  ];

  const actual = new Map();
  for (const [i, solid] of fixture.solids.entries()) {
    if (typeof solid?.id !== 'string' || !ID.test(solid.id)) refuse('UNSAFE_PATH', `solids[${i}].id`);
    if (actual.has(solid.id)) refuse('DUPLICATE_FIXTURE', `solid ${solid.id} read back twice`);
    actual.set(solid.id, solid);
  }
  const expectedIds = new Set();
  for (const [i, want] of report.expectedSolids.entries()) {
    if (typeof want?.id !== 'string' || !ID.test(want.id)) refuse('UNSAFE_PATH', `expectedSolids[${i}].id`);
    if (expectedIds.has(want.id)) refuse('DUPLICATE_FIXTURE', `solid ${want.id} expected twice`);
    expectedIds.add(want.id);
    const got = actual.get(want.id) ?? null;
    const centre = vector3(want.centroidMm, `expected ${want.id} centroidMm`);
    const gotCentre = got ? vector3(got.centroidMm, `${want.id} centroidMm`) : [null, null, null];
    measurements.push(
      measurement(`solid.${want.id}.volume`, 'volume', 'mm3', finite(want.volumeMm3, `expected ${want.id} volume`), got ? finite(got.volumeMm3, `${want.id} volume`) : null, TOLERANCES.assemblyVolumeMm3),
      measurement(`solid.${want.id}.area`, 'area', 'mm2', finite(want.areaMm2, `expected ${want.id} area`), got ? finite(got.areaMm2, `${want.id} area`) : null, TOLERANCES.assemblyAreaMm2),
      ...AXES.map((axis, k) => measurement(`solid.${want.id}.centroid-${axis}`, 'length', 'mm', centre[k], gotCentre[k], TOLERANCES.assemblyCentroidMm)),
    );
  }
  for (const id of actual.keys()) if (!expectedIds.has(id)) refuse('UNEXPECTED_FIXTURE', `solid ${id} is not expected`);

  return receipt(
    ctx,
    ASSEMBLY_CHECK,
    Object.entries(files).map(([role, file]) => input(role, `${dir}/${file}`, bytes[role])),
    oracle,
    measurements,
  );
}

const SUPPLEMENTAL_CASES = ['planar-features', 'oblique-cylinder'];

function supplementalReceipts(options, dir = 'native') {
  const reportPath = `${dir}/readback.json`;
  const reportBytes = readBytes(join(options.root, reportPath), reportPath);
  const report = readJson(join(options.root, reportPath), reportPath);
  const entries = report.supplemental ?? [];
  if (!Array.isArray(entries)) refuse('MALFORMED_REPORT', 'supplemental readback');
  // The legacy golden archived only the assembly and recorded no supplemental expectations.
  const hasEvidence = entries.some((entry) => entry?.expected !== undefined)
    || SUPPLEMENTAL_CASES.some((id) =>
      ['.step', '-manifest.json', '-recipe.json'].some((suffix) => existsSync(join(options.root, dir, id + suffix))));
  if (!hasEvidence) return [];
  if (entries.length !== SUPPLEMENTAL_CASES.length) refuse('READBACK_UNBOUND', 'supplemental case count');
  return SUPPLEMENTAL_CASES.map((id) => {
    const candidates = entries.filter((entry) => entry?.id === id);
    if (candidates.length > 1) refuse('DUPLICATE_FIXTURE', id);
    const actual = candidates[0];
    const expected = actual?.expected;
    if (!expected) refuse('READBACK_NO_EXPECTED', id);
    const paths = { step: `${dir}/${id}.step`, manifest: `${dir}/${id}-manifest.json`, recipe: `${dir}/${id}-recipe.json` };
    const bytes = Object.fromEntries(Object.entries(paths).map(([role, path]) => [role, readBytes(join(options.root, path), path)]));
    const manifest = readJson(join(options.root, paths.manifest), paths.manifest);
    if (sha256(bytes.step) !== actual.stepSha256 || actual.stepSha256 !== manifest?.stepSha256
        || sha256(bytes.recipe) !== actual.recipeSha256 || actual.recipeSha256 !== manifest?.recipeSha256)
      refuse('READBACK_DIGEST_MISMATCH', id);
    if (manifest.units !== 'mm') refuse('UNSUPPORTED_CONTRACT', 'supplemental manifest units are not mm');
    const want = vector3(expected.centroidMm, 'expected centroid');
    const got = vector3(actual.centroidMm, 'measured centroid');
    const diameters = actual.analyticDiametersMm;
    const expectedDiameters = expected.analyticDiametersMm;
    const diameterCount = id === 'oblique-cylinder' ? 2 : 0;
    if (!Array.isArray(diameters) || !Array.isArray(expectedDiameters) || expectedDiameters.length !== diameterCount)
      refuse('MALFORMED_REPORT', 'supplemental analytic diameters');
    return receipt(context(options), 'cad.supplemental-readback', [
      ...Object.entries(paths).map(([role, path]) => input(role, path, bytes[role])),
      input('readback', reportPath, reportBytes),
    ], oracleOf(report), [
      measurement('length-unit', 'length', 'mm', 1, stepLengthUnitMm(bytes.step.toString('latin1')), 0),
      measurement('topology.brep-valid', 'count', 'count', 1, actual.valid === true ? 1 : 0, 0),
      measurement('topology.solids', 'count', 'count', 1, finite(actual.solids, 'solid count'), 0),
      measurement('volume', 'volume', 'mm3', finite(expected.volumeMm3, 'expected volume'), finite(actual.volumeMm3, 'measured volume'), TOLERANCES.assemblyVolumeMm3),
      measurement('area', 'area', 'mm2', finite(expected.areaMm2, 'expected area'), finite(actual.areaMm2, 'measured area'), TOLERANCES.assemblyAreaMm2),
      ...AXES.map((axis, i) => measurement(`centroid.${axis}`, 'length', 'mm', want[i], got[i], TOLERANCES.assemblyCentroidMm)),
      measurement('topology.cylindrical-faces', 'count', 'count', diameterCount, diameters.length, 0),
      ...expectedDiameters.map((value, i) => measurement(`analytic.diameter-${i + 1}`, 'length', 'mm', finite(value, 'expected diameter'),
        i < diameters.length ? finite(diameters[i], 'measured diameter') : null, 1e-6)),
    ]);
  });
}

/**
 * Every receipt under a cad-readback root: contract directories (custom,
 * templates) and the native assembly, where present.
 */
export function cadReceipts(options) {
  const receipts = [];
  for (const dir of ['custom', 'templates']) {
    if (existsSync(join(options.root, dir, 'validation-contract.json'))) receipts.push(...stepReadbackReceipts({ ...options, dir }));
  }
  if (existsSync(join(options.root, 'native', 'manifest.json'))) {
    receipts.push(assemblyReadbackReceipt({ ...options, dir: 'native' }), ...supplementalReceipts(options));
  }
  if (receipts.length === 0) refuse('MISSING_INPUT', 'no CAD readback directory found');
  return receipts;
}

/** The step file a receipt is about, for its output file name. */
export function receiptFileName(doc) {
  const subject = doc.inputs.find((i) => i.role === 'step').path.replace(/\.step$/i, '').replaceAll('/', '.');
  return `${doc.check}.${subject}.json`;
}

function ciRun(env) {
  if (env.GITHUB_ACTIONS !== 'true') return null;
  return { id: env.GITHUB_RUN_ID, attempt: Number(env.GITHUB_RUN_ATTEMPT), job: env.GITHUB_JOB };
}

function parseArgs(argv) {
  const args = { positional: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (['--out', '--tested-sha', '--measured-at', '--repository'].includes(arg)) {
      if (i + 1 >= argv.length) throw new TypeError(`${arg} needs a value`);
      args[arg.slice(2)] = argv[++i];
    } else if (arg.startsWith('--')) throw new TypeError(`unknown option ${arg}`);
    else args.positional.push(arg);
  }
  if (args.positional.length !== 1 || !args.out || !args['tested-sha']) throw new TypeError('usage: cad-receipts.mjs <cad-root> --out <dir> --tested-sha <sha>');
  return args;
}

export function main(argv = process.argv.slice(2), env = process.env) {
  let receipts;
  let args;
  try {
    args = parseArgs(argv);
    receipts = cadReceipts({
      root: resolve(args.positional[0]),
      testedSha: args['tested-sha'],
      measuredAt: args['measured-at'] ?? new Date().toISOString(),
      repository: args.repository ?? env.GITHUB_REPOSITORY ?? 'Scenographist/scenographist',
      run: ciRun(env),
      environment: { kind: 'software', platform: `${platform()} ${arch()}`, backend: 'opencascade', driver: null },
    });
  } catch (error) {
    if (error instanceof CadReceiptError || error instanceof TypeError || error?.code === 'INVALID_RECORD') {
      console.error(`cad-receipts refused: ${error.message}`);
      for (const problem of error.errors ?? []) console.error(`  ${problem.code} ${problem.path}`);
      return 2;
    }
    throw error;
  }
  mkdirSync(args.out, { recursive: true });
  const summary = { passed: 0, failed: 0, incomplete: 0, unavailable: 0 };
  const written = [];
  for (const doc of receipts) {
    const name = receiptFileName(doc);
    writeFileSync(join(args.out, name), `${JSON.stringify(doc, null, 2)}\n`);
    summary[doc.outcome] += 1;
    written.push({ file: name, outcome: doc.outcome, digest: recordDigest(doc), measurements: doc.measurements.length });
  }
  console.log(JSON.stringify({ receipts: receipts.length, ...summary, written }, null, 2));
  return summary.passed === receipts.length ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main();
