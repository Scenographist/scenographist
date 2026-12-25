// SCENO-INT-11 (#591): spatial receipts for experience routes.
//
// One sceno.intelligence.domain-receipt/v1 record (SCENO-INT-03, #583) per
// authored experience fixture, check `spatial.experience-routes`, domain
// `spatial`. For each authored visitor route it measures:
//
// - route order and ordered waypoints, compared in place by this builder
//   against the authored journey (a reversed route keeps its length, so
//   waypoints are compared one by one);
// - route distance, centreline clearance and centred corridor width written
//   by the product (exhibition-layout.json, visitor-routes.csv), against the
//   values scripts/check-experience-geometry.py works out again from the
//   authored journey and source scene (its --report, #496);
// - the below-target flag, against this builder's own comparison of that
//   recomputed width with the authored target width.
//
// It is geometry evidence about the authored fixtures. It is not a safety,
// egress, accessibility or building-code assessment, and the receipt says
// nothing about any real venue.
//
// Refuses (throws SpatialReceiptError) when the inputs do not describe each
// other: a route report made from other source or layout bytes than the files
// on disk, routes that are not the authored ones, duplicate fixtures or
// routes, a built fixture with routes that the report leaves out, unsafe
// names, or malformed JSON or CSV.
//
// Usage:
//   node scripts/intelligence/spatial-receipts.mjs <experience-geometry-dir> --route-report <file>
//        --out <dir> --tested-sha <40 hex> [--source <dir>] [--measured-at <UTC time>] [--repository <owner/name>]
//        [--expect <fixture,...>]
// --source defaults to tests/fixtures/experience, --expect to ROUTE_FIXTURES. Exit 0: every receipt passed.
// 1: a receipt failed or is incomplete. 2: refused, or bad arguments.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { arch, platform } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { assertValidRecord, recordDigest } from './schemas.mjs';

export const ROUTES_CHECK = 'spatial.experience-routes';
export const REPORT_SCHEMA = 'scenographist.experience-routes/1';
export const SOURCE_LABEL = 'tests/fixtures/experience';
/** The checker's own tolerance (TOLERANCE_M in check-experience-geometry.py). */
export const TOLERANCE_M = 1e-9;
/**
 * The fixtures with visitor routes that script/evaluate-experience-geometry.ts
 * builds. The command line refuses a run that lacks one, so a fixture whose
 * whole directory is gone cannot go unnoticed.
 */
export const ROUTE_FIXTURES = Object.freeze([
  'authored-exhibition', 'authored-experiential-retail', 'authored-festival', 'authored-immersive-installation', 'authored-museum',
]);

const SHA40 = /^[0-9a-f]{40}$/;
const SHA64 = /^[0-9a-f]{64}$/;
const FIXTURE = /^authored-[a-z0-9-]{1,48}$/;
const SOURCE_FILE = /^[a-z0-9-]{1,48}\.json$/;
const ROUTE_ID = /^[a-z][a-z0-9-]{0,47}$/;
const LAYOUT_COLUMNS = ['ID', 'Name', 'Distance (m)', 'Centreline clearance (m)', 'Centred corridor width (m)', 'Target width (m)', 'Assumed speed (m/s)', 'Assumed travel (s)'];

export class SpatialReceiptError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'SpatialReceiptError';
    this.code = code;
  }
}

const refuse = (code, message) => {
  throw new SpatialReceiptError(code, message);
};
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

function readBytes(path, label) {
  try {
    return readFileSync(path);
  } catch {
    return refuse('MISSING_INPUT', `${label} not found`);
  }
}

function parseJson(bytes, label) {
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    return refuse('MALFORMED_REPORT', `${label} is not JSON`);
  }
}

/** RFC 4180 rows (quoted fields, doubled quotes, CRLF or LF). Throws MALFORMED_REPORT on an unterminated quote. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let closedQuote = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 2;
        continue;
      }
      if (ch === '"') {
        quoted = false;
        closedQuote = true;
      } else field += ch;
      i += 1;
      continue;
    }
    if (closedQuote && ch !== ',' && ch !== '\n' && ch !== '\r')
      refuse('MALFORMED_REPORT', 'unexpected character after quoted CSV field');
    if (ch === '"') {
      if (field !== '') refuse('MALFORMED_REPORT', 'unexpected quote in unquoted CSV field');
      quoted = true;
    } else if (ch === ',') {
      closedQuote = false;
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      closedQuote = false;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
    } else field += ch;
    i += 1;
  }
  if (quoted) refuse('MALFORMED_REPORT', 'unterminated quoted CSV field');
  if (closedQuote || field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function csvRecords(bytes, label) {
  const [header, ...body] = parseCsv(bytes.toString('utf8'));
  if (!header || !LAYOUT_COLUMNS.every((c) => header.includes(c))) refuse('MALFORMED_REPORT', `${label} lacks the route columns`);
  return body.map((cells) => Object.fromEntries(header.map((h, k) => [h, cells[k] ?? ''])));
}

/** A finite number or null, never NaN or Infinity. */
const finiteOrNull = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const csvNumber = (text) => {
  if (typeof text !== 'string' || text.trim() === '') return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
};
const samePoint = (a, b) => a !== null && typeof a === 'object' && b !== null && typeof b === 'object' && a.x === b.x && a.z === b.z && Object.keys(a).length === Object.keys(b).length;

/** One measurement; the outcome is computed here, never taken from a report. */
export function measurement(name, quantity, unit, expected, actual, tolerance) {
  const unmeasured = expected === null || actual === null;
  const outcome = unmeasured ? 'unmeasured' : Math.abs(actual - expected) <= tolerance ? 'pass' : 'fail';
  return { name, quantity, unit, expected, actual: unmeasured ? null : actual, tolerance, outcome };
}

export function receiptOutcome(measurements) {
  if (measurements.some((m) => m.outcome === 'fail')) return 'failed';
  if (measurements.every((m) => m.outcome === 'unmeasured')) return 'unavailable';
  if (measurements.some((m) => m.outcome === 'unmeasured')) return 'incomplete';
  return 'passed';
}

/** The validated route report: entries grouped by fixture, in report order. */
function readRouteReport(bytes) {
  const report = parseJson(bytes, 'route report');
  if (report?.schema !== REPORT_SCHEMA) refuse('MALFORMED_REPORT', `route report schema is not ${REPORT_SCHEMA}`);
  if (typeof report.checkerSha256 !== 'string' || !SHA64.test(report.checkerSha256)) refuse('MALFORMED_REPORT', 'checkerSha256');
  if (report.toleranceM !== TOLERANCE_M) refuse('MALFORMED_REPORT', 'the report was made with another tolerance');
  if (!Array.isArray(report.routes)) refuse('MALFORMED_REPORT', 'routes');
  const fixtures = new Map();
  for (const [i, entry] of report.routes.entries()) {
    const where = `routes[${i}]`;
    if (typeof entry?.fixture !== 'string' || !FIXTURE.test(entry.fixture)) refuse('UNSAFE_PATH', `${where}.fixture`);
    if (typeof entry.source !== 'string' || !SOURCE_FILE.test(entry.source)) refuse('UNSAFE_PATH', `${where}.source`);
    if (typeof entry.routeId !== 'string' || !ROUTE_ID.test(entry.routeId)) refuse('UNSAFE_PATH', `${where}.routeId`);
    if (!Number.isSafeInteger(entry.index) || entry.index < 0) refuse('MALFORMED_REPORT', `${where}.index`);
    for (const key of ['lengthM', 'targetWidthM']) if (finiteOrNull(entry[key]) === null) refuse('NON_FINITE', `${where}.${key}`);
    for (const key of ['clearanceM', 'corridorWidthM']) if (entry[key] !== null && finiteOrNull(entry[key]) === null) refuse('NON_FINITE', `${where}.${key}`);
    for (const key of ['sourceSha256', 'layoutSha256']) if (typeof entry[key] !== 'string' || !SHA64.test(entry[key])) refuse('REPORT_UNBOUND', `${where}.${key}`);
    if (!fixtures.has(entry.fixture)) fixtures.set(entry.fixture, { source: entry.source, routes: [] });
    const group = fixtures.get(entry.fixture);
    if (group.source !== entry.source) refuse('MALFORMED_REPORT', `${entry.fixture} names two sources`);
    if (group.routes.some((r) => r.routeId === entry.routeId || r.index === entry.index)) refuse('DUPLICATE_FIXTURE', `${entry.fixture} ${entry.routeId}`);
    group.routes.push(entry);
  }
  return { report, fixtures };
}

/**
 * Refuses when a built fixture has visitor routes, in its authored source or
 * its layout, but no entry in the report: it would get no receipt at all.
 */
function requireEveryFixture(root, sourceRoot, fixtures, expected) {
  for (const fixture of expected) if (!fixtures.has(fixture)) refuse('MISSING_INPUT', `the route report has no route from ${fixture}`);
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    refuse('MISSING_INPUT', 'the experience geometry directory is not readable');
  }
  // A link is neither followed nor skipped: skipping it would hide the fixture behind it.
  const link = entries.find((e) => e.isSymbolicLink() && /^authored-/i.test(e.name));
  if (link) refuse('UNSAFE_PATH', 'a fixture directory is a symbolic link');
  const names = entries.filter((e) => e.isDirectory() && FIXTURE.test(e.name) && !fixtures.has(e.name)).map((e) => e.name);
  for (const fixture of names.sort()) {
    const label = `${fixture}/exhibition-layout.json`;
    const layout = parseJson(readBytes(join(root, fixture, 'exhibition-layout.json'), label), label);
    const source = `${fixture.slice('authored-'.length)}.json`;
    // A fixture built in code (authored-material-assembly) has no authored source file.
    const authored = existsSync(join(sourceRoot, source))
      ? parseJson(readBytes(join(sourceRoot, source), `${SOURCE_LABEL}/${source}`), `${SOURCE_LABEL}/${source}`)
      : null;
    if ([layout?.routes, authored?.plan?.routes].some((routes) => Array.isArray(routes) && routes.length > 0))
      refuse('MISSING_INPUT', `the route report has no route from ${fixture}`);
  }
}

/**
 * `spatial.experience-routes` receipts, one per fixture in the route report.
 * @param {{ root: string, sourceRoot: string, routeReport: string, testedSha: string, measuredAt: string, repository?: string, run?: object | null, environment?: object, expectedFixtures?: readonly string[] }} options
 */
export function routeReceipts(options) {
  const { root, sourceRoot, testedSha, measuredAt, repository = 'Scenographist/scenographist', run = null } = options;
  if (typeof testedSha !== 'string' || !SHA40.test(testedSha)) throw new TypeError('testedSha must be 40 lowercase hex');
  if (typeof measuredAt !== 'string') throw new TypeError('measuredAt is required (UTC time)');
  const environment = options.environment ?? { kind: 'software', platform: null, backend: 'python-stdlib', driver: null };
  const reportBytes = readBytes(options.routeReport, 'route report');
  const { report, fixtures } = readRouteReport(reportBytes);
  if (fixtures.size === 0) refuse('MISSING_INPUT', 'the route report lists no routes');
  requireEveryFixture(root, sourceRoot, fixtures, options.expectedFixtures ?? []);
  const oracle = { name: 'check-experience-geometry', version: `sha256-${report.checkerSha256.slice(0, 16)}`, independent: true };

  return [...fixtures.keys()].sort().map((fixture) => {
    const { source, routes: reported } = fixtures.get(fixture);
    const files = {
      source: [`${SOURCE_LABEL}/${source}`, join(sourceRoot, source)],
      layout: [`${fixture}/exhibition-layout.json`, join(root, fixture, 'exhibition-layout.json')],
      analysis: [`${fixture}/geometry-analysis.json`, join(root, fixture, 'geometry-analysis.json')],
      schedule: [`${fixture}/visitor-routes.csv`, join(root, fixture, 'visitor-routes.csv')],
    };
    const bytes = Object.fromEntries(Object.entries(files).map(([role, [label, path]]) => [role, readBytes(path, label)]));
    for (const entry of reported) {
      if (entry.sourceSha256 !== sha256(bytes.source)) refuse('REPORT_DIGEST_MISMATCH', `the route report read another ${files.source[0]}`);
      if (entry.layoutSha256 !== sha256(bytes.layout)) refuse('REPORT_DIGEST_MISMATCH', `the route report read another ${files.layout[0]}`);
    }
    const authored = parseJson(bytes.source, files.source[0]);
    const layout = parseJson(bytes.layout, files.layout[0]);
    const analysis = parseJson(bytes.analysis, files.analysis[0]);
    const schedule = csvRecords(bytes.schedule, files.schedule[0]);
    const plan = authored?.plan?.routes;
    if (!Array.isArray(plan)) refuse('MALFORMED_REPORT', `${files.source[0]} has no plan routes`);
    if (!Array.isArray(layout?.routes) || !Array.isArray(analysis?.journeys?.routes)) refuse('MALFORMED_REPORT', `${fixture} outputs have no routes`);
    if (layout.units !== 'm' || analysis.units !== 'm') refuse('MALFORMED_REPORT', `${fixture} outputs are not in metres`);

    const measurements = [
      // Route order: each authored route id at its own index, in every output.
      measurement('routes.in-order', 'count', 'count', plan.length,
        plan.filter((r, i) => layout.routes[i]?.id === r.id && analysis.journeys.routes[i]?.id === r.id && schedule[i]?.ID === r.id).length, 0),
      measurement('routes.count', 'count', 'count', plan.length, layout.routes.length, 0),
      measurement('routes.count-analysis', 'count', 'count', plan.length, analysis.journeys.routes.length, 0),
      measurement('routes.count-schedule', 'count', 'count', plan.length, schedule.length, 0),
    ];
    const seen = new Set();
    for (const [index, route] of plan.entries()) {
      if (typeof route?.id !== 'string' || !ROUTE_ID.test(route.id)) refuse('UNSAFE_PATH', `${files.source[0]} route ${index} id`);
      if (seen.has(route.id)) refuse('DUPLICATE_FIXTURE', `${files.source[0]} lists ${route.id} twice`);
      seen.add(route.id);
      const points = Array.isArray(route.points) ? route.points : refuse('MALFORMED_REPORT', `${route.id} points`);
      const target = finiteOrNull(route.targetWidthM);
      const expected = reported.find((r) => r.routeId === route.id) ?? null;
      if (expected && expected.index !== index) refuse('MALFORMED_REPORT', `${route.id} is at another index in the route report`);
      const out = layout.routes.find((r) => r?.id === route.id) ?? null;
      const journey = analysis.journeys.routes.find((r) => r?.id === route.id) ?? null;
      const row = schedule.find((r) => r.ID === route.id) ?? null;

      // Waypoints in place: the layout's points and the analysis waypoints both match the authored point at that index.
      const inPlace = out && journey
        ? points.filter((p, k) => samePoint(out.points?.[k], p) && journey.waypoints?.[k]?.index === k && samePoint(journey.waypoints?.[k]?.position, p)).length
        : null;
      const outCount = out && journey && Array.isArray(out.points) && Array.isArray(journey.waypoints) ? Math.max(out.points.length, journey.waypoints.length) : null;
      const below = expected && expected.corridorWidthM !== null && target !== null ? (expected.corridorWidthM < target ? 1 : 0) : null;
      const value = (v) => (out ? finiteOrNull(v) : null);
      const prefix = `route.${route.id}`;
      // Speed is authored or absent, never assumed by the product, and a travel time needs a speed. `null` is an empty cell.
      const speed = route.assumedSpeedMps === null ? null : finiteOrNull(route.assumedSpeedMps) ?? refuse('MALFORMED_REPORT', `${route.id} assumedSpeedMps`);
      const travel = speed === null || !expected ? null : expected.lengthM / speed;
      const near = (v, want) => (want === null ? v === null : finiteOrNull(v) !== null && Math.abs(v - want) <= TOLERANCE_M);
      const cell = (column, want) => (want === null ? row[column] === '' : near(csvNumber(row[column]), want));
      const same = (name, compare) => measurement(`${prefix}.${name}`, 'count', 'count', 2, out && row ? compare().filter(Boolean).length : null, 0);
      measurements.push(
        measurement(`${prefix}.waypoints-in-place`, 'count', 'count', points.length, inPlace, 0),
        measurement(`${prefix}.waypoint-count`, 'count', 'count', points.length, outCount, 0),
        measurement(`${prefix}.distance`, 'length', 'm', expected?.lengthM ?? null, value(out?.lengthM), TOLERANCE_M),
        measurement(`${prefix}.distance-schedule`, 'length', 'm', expected?.lengthM ?? null, row ? csvNumber(row['Distance (m)']) : null, TOLERANCE_M),
        measurement(`${prefix}.clearance`, 'length', 'm', expected?.clearanceM ?? null, value(out?.clearanceM), TOLERANCE_M),
        measurement(`${prefix}.clearance-schedule`, 'length', 'm', expected?.clearanceM ?? null, row ? csvNumber(row['Centreline clearance (m)']) : null, TOLERANCE_M),
        measurement(`${prefix}.corridor-width`, 'length', 'm', expected?.corridorWidthM ?? null, value(out?.centredCorridorWidthM), TOLERANCE_M),
        measurement(`${prefix}.corridor-width-schedule`, 'length', 'm', expected?.corridorWidthM ?? null, row ? csvNumber(row['Centred corridor width (m)']) : null, TOLERANCE_M),
        measurement(`${prefix}.target-width`, 'length', 'm', target, value(out?.targetWidthM), 0),
        measurement(`${prefix}.target-width-schedule`, 'length', 'm', target, row ? csvNumber(row['Target width (m)']) : null, 0),
        measurement(`${prefix}.below-target`, 'count', 'count', below, out && typeof out.underTarget === 'boolean' ? (out.underTarget ? 1 : 0) : null, 0),
        same('name', () => [out.name === route.name, row.Name === route.name]),
        same('assumed-speed', () => [near(out.assumedSpeedMps, speed), cell('Assumed speed (m/s)', speed)]),
        same('assumed-travel', () => [near(out.assumedTravelSeconds, travel), cell('Assumed travel (s)', travel)]),
      );
    }
    for (const entry of reported) if (!seen.has(entry.routeId)) refuse('UNEXPECTED_FIXTURE', `${fixture} ${entry.routeId} is not an authored route`);

    const sortedMeasurements = measurements.sort((a, b) => (a.name < b.name ? -1 : 1));
    const inputs = [
      ...Object.entries(files).map(([role, [path]]) => ({ role, path, size: bytes[role].length, sha256: sha256(bytes[role]) })),
      { role: 'route-report', path: 'route-report.json', size: reportBytes.length, sha256: sha256(reportBytes) },
    ].sort((a, b) => (a.path < b.path ? -1 : 1));

    return assertValidRecord('domain-receipt', {
      schema: 'sceno.intelligence.domain-receipt/v1',
      repository,
      testedSha,
      run,
      domain: 'spatial',
      check: ROUTES_CHECK,
      measuredAt,
      inputs,
      oracle,
      receiver: null,
      environment,
      measurements: sortedMeasurements,
      outcome: receiptOutcome(sortedMeasurements),
    });
  });
}

export function receiptFileName(doc) {
  const fixture = doc.inputs.find((i) => i.role === 'layout').path.split('/')[0];
  return `${doc.check}.${fixture}.json`;
}

function ciRun(env) {
  if (env.GITHUB_ACTIONS !== 'true') return null;
  return { id: env.GITHUB_RUN_ID, attempt: Number(env.GITHUB_RUN_ATTEMPT), job: env.GITHUB_JOB };
}

function parseArgs(argv) {
  const args = { positional: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (['--out', '--tested-sha', '--measured-at', '--repository', '--route-report', '--source', '--expect'].includes(arg)) {
      if (i + 1 >= argv.length) throw new TypeError(`${arg} needs a value`);
      args[arg.slice(2)] = argv[++i];
    } else if (arg.startsWith('--')) throw new TypeError(`unknown option ${arg}`);
    else args.positional.push(arg);
  }
  if (args.positional.length !== 1 || !args.out || !args['tested-sha'] || !args['route-report']) {
    throw new TypeError('usage: spatial-receipts.mjs <dir> --route-report <file> --out <dir> --tested-sha <sha>');
  }
  return args;
}

export function main(argv = process.argv.slice(2), env = process.env) {
  let receipts;
  let args;
  try {
    args = parseArgs(argv);
    // A receipt from an earlier run must not outlive a refusal, or a run that no longer covers its fixture.
    if (existsSync(args.out))
      for (const name of readdirSync(args.out)) if (name.startsWith(`${ROUTES_CHECK}.`) && name.endsWith('.json')) rmSync(join(args.out, name));
    receipts = routeReceipts({
      root: resolve(args.positional[0]),
      sourceRoot: resolve(args.source ?? SOURCE_LABEL),
      routeReport: resolve(args['route-report']),
      testedSha: args['tested-sha'],
      measuredAt: args['measured-at'] ?? new Date().toISOString(),
      repository: args.repository ?? env.GITHUB_REPOSITORY ?? 'Scenographist/scenographist',
      run: ciRun(env),
      expectedFixtures: args.expect ? args.expect.split(',') : ROUTE_FIXTURES,
      environment: { kind: 'software', platform: `${platform()} ${arch()}`, backend: 'python-stdlib', driver: null },
    });
  } catch (error) {
    if (error instanceof SpatialReceiptError || error instanceof TypeError || error?.code === 'INVALID_RECORD') {
      console.error(`spatial-receipts refused: ${error.message}`);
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
    written.push({ file: name, outcome: doc.outcome, digest: recordDigest(doc) });
  }
  console.log(JSON.stringify({ receipts: receipts.length, ...summary, written }, null, 2));
  return summary.passed === receipts.length ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main();
