// SCENO-INT-11 (#591): receipts for the material schedule and the A/V
// inspector, sceno.intelligence.domain-receipt/v1, domain `spatial`.
//
//   spatial.material-schedule  one per experience fixture: every cell of
//     material-assignments.csv and every text cell of the equipment schedules.
//   spatial.av-inspector       one per authored case: every answer, evidence
//     label, dependency and input.
//
// Expected values come from the authored JSON scenes, or are written out below
// for the two fixtures authored in TypeScript. Nothing here imports the product.
//
// Synthetic fixtures only. No equipment, venue, finish or fire rating is assessed.
//
// Usage:
//   node scripts/intelligence/schedule-receipts.mjs <material-schedule|av-inspector> <experience-geometry-dir>
//        --out <dir> --tested-sha <40 hex> [--source <dir>] [--measured-at <UTC time>] [--repository <owner/name>]
// Exit 0: every receipt passed. 1: one failed or is incomplete. 2: refused.
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { arch, platform } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { AV_KINDS, EQUIPMENT_FIXTURES, parseJson, readBytes, refuse, schedule, sha256 } from './equipment-receipts.mjs';
import { assertValidRecord } from './schemas.mjs';
import { measurement, receiptOutcome, SOURCE_LABEL, SpatialReceiptError } from './spatial-receipts.mjs';

const SHA40 = /^[0-9a-f]{40}$/;
const ITEM_ID = /^[a-z][a-z0-9-]{0,47}$/;
const kebab = (text) => text.replace(/\s*\(.*\)/, '').replace(/([a-z])([A-Z])/g, '$1-$2').replace(/ /g, '-').toLowerCase();
const count = (name, expected, actual) => measurement(name, 'count', 'count', expected, actual, 0);
/** 1 when the reported value is there and equal, 0 when it differs, unmeasured when its row is missing. */
const same = (name, row, equal) => count(name, 1, row ? Number(equal(row)) : null);
const byName = (list) => list.sort((a, b) => (a.name < b.name ? -1 : 1));

// ---------- Material schedule ----------

export const ASSEMBLY = 'authored-material-assembly';
export const MATERIAL_FIXTURES = Object.freeze([...EQUIPMENT_FIXTURES, ASSEMBLY]);
const MATERIAL_COLUMNS = ['Equipment ID', 'Object ID', 'Item', 'Equipment kind', 'Material key', 'Material name', 'Assignment', 'Provenance'];
const TEXT_COLUMNS = ['Object ID', 'Item', 'Zone', 'Material', 'Rated W (indicative)', 'Power source', 'Provenance', 'Notes'];
const SCHEDULES = { installation: 'installation-components.csv', av: 'av-equipment.csv', graphics: 'graphics.csv' };
const SATIN = 'Panel "A", satin\nowner label';
// material-assembly.ts: three visual-only parts and one authored child under a plywood root.
// Object, name, provenance, material key, material name, assignment. A part takes the nearest
// part's finish, then the root's; an authored child inherits nothing.
const ASSEMBLY_ROWS = [
  ['panel', 'panel', 'visual only', 'panel-finish', SATIN, 'explicit'],
  ['inherited-panel', 'inherited-panel', 'visual only', 'panel-finish', SATIN, 'inherited'],
  ['root-inherited', 'root-inherited', 'visual only', 'root-wood', 'Root plywood', 'inherited'],
  ['authored-child', 'Arrival graphic', 'exact', '', '', 'unassigned'],
];

/** The rows a fixture's schedules should hold, from its authored source. */
function authoredRows(fixture, { plan, scene }) {
  if (!Array.isArray(plan?.equipment) || !plan.equipment.length || !Array.isArray(scene?.objects)) refuse('MALFORMED_REPORT', 'the authored source has no equipment plan');
  if (fixture === ASSEMBLY) {
    const { kind, ratedWatts, powerSource, notes } = plan.equipment[0];
    return ASSEMBLY_ROWS.map(([objectId, name, provenance, key, material, assignment], i) =>
      ({ id: `item-${i}`, objectId, name, provenance, key, material, assignment, kind, zone: '', ratedWatts, powerSource, notes }));
  }
  // These scenes hold plain boxes and no material palette, so a key is its own name and nothing is inherited.
  if (Object.keys(scene.settings ?? {}).length) refuse('MALFORMED_REPORT', `${fixture} has scene settings this does not recompute`);
  return plan.equipment.map((e) => {
    const object = scene.objects.find((o) => o.id === e.objectId) ?? refuse('MALFORMED_REPORT', 'an item names no scene object');
    if (object.kind !== 'box') refuse('MALFORMED_REPORT', `${fixture} has an object this does not recompute`);
    const key = object.material ?? '';
    return {
      id: e.id, objectId: e.objectId, name: object.name, provenance: object.provenance, key, material: key, assignment: key ? 'explicit' : 'unassigned',
      kind: e.kind, zone: e.zoneId ?? '', ratedWatts: e.ratedWatts, powerSource: e.powerSource, notes: e.notes,
    };
  });
}

export function materialMeasurements(fixture, authored, outputs) {
  const items = authoredRows(fixture, authored);
  if (items.some((e) => typeof e.id !== 'string' || !ITEM_ID.test(e.id))) refuse('UNSAFE_PATH', 'equipment id');
  if (new Set(items.map((e) => e.id)).size !== items.length) refuse('DUPLICATE_FIXTURE', 'equipment id');
  const out = [];
  const compare = (name, bytes, file, columns, wanted, cells) => {
    const rows = schedule(bytes, file, columns), [idColumn] = columns ?? ['ID'];
    out.push(count(`${name}.count`, wanted.length, rows.length), count(`${name}.in-order`, wanted.length, wanted.filter((e, i) => rows[i]?.[idColumn] === e.id).length));
    for (const item of wanted) {
      const row = rows.find((r) => r[idColumn] === item.id);
      for (const [column, value] of Object.entries(cells(item))) out.push(same(`${name}.${item.id}.${kebab(column)}`, row, (r) => r[column] === value));
    }
  };
  compare('material', outputs.material, 'material-assignments.csv', MATERIAL_COLUMNS, items, (e) => ({
    'Object ID': e.objectId, Item: e.name, 'Equipment kind': e.kind, 'Material key': e.key, 'Material name': e.material, Assignment: e.assignment, Provenance: e.provenance,
  }));
  const wanted = { installation: items, av: items.filter((e) => AV_KINDS.includes(e.kind)), graphics: items.filter((e) => e.kind === 'graphics') };
  for (const [name, file] of Object.entries(SCHEDULES)) compare(name, outputs[name], file, undefined, wanted[name], (e) => {
    const values = [e.objectId, e.name, e.zone, e.key, e.ratedWatts === null ? '' : String(e.ratedWatts), e.powerSource, e.provenance, e.notes];
    return Object.fromEntries(TEXT_COLUMNS.map((c, i) => [c, values[i]]));
  });
  return byName(out);
}

// ---------- A/V inspector ----------

export const AV_CASES = Object.freeze(['known', 'missing', 'generated', 'rolled', 'changed']);
const AV_FILE = 'av-inspector.json';
const deg = (radians) => (radians * 180) / Math.PI;
const PROJECTION = ['screenWidthM', 'screenHeightM', 'screenPlacement', 'lensThrowRatio', 'lensPosition'];
const VIEW = ['screenWidthM', 'screenHeightM', 'screenPlacement', 'viewerEye'];
/** Answer: label, unit, the inputs it is made from. */
const ANSWERS = {
  throwDistanceMinM: ['Throw distance, shortest', 'm', ['screenWidthM', 'lensThrowRatio']],
  throwDistanceMaxM: ['Throw distance, longest', 'm', ['screenWidthM', 'lensThrowRatio']],
  lensNormalDistanceM: ['Lens to screen plane', 'm', PROJECTION],
  lensWithinThrowRange: ['Lens within throw range', 'yes/no', PROJECTION],
  lensCeilingClearanceM: ['Ceiling above lens', 'm', ['ceilingHeightM', 'lensPosition']],
  screenTopCeilingClearanceM: ['Ceiling above screen top', 'm', ['ceilingHeightM', 'screenWidthM', 'screenHeightM', 'screenPlacement']],
  viewerDistanceM: ['Viewer to screen centre', 'm', VIEW],
  viewerSide: ['Viewer side of screen', 'front/back/coplanar', VIEW],
  viewerIncidenceDeg: ['Viewing angle off the screen axis', 'degrees', VIEW],
  viewerHorizontalSpanDeg: ['Horizontal angle the screen fills', 'degrees', VIEW],
  viewerVerticalSpanDeg: ['Vertical angle the screen fills', 'degrees', VIEW],
};
const placed = (z) => ({ position: { x: 0, y: 2, z: 0 }, rotationDegrees: { x: 0, y: 0, z } });
// av.ts: a 4 x 2.25 m screen centred 2 m up, a lens 7 m in front of its centre, an eye 6 m in front and 1.2 m up.
const INPUTS = {
  screenWidthM: ['measured', 'survey', 4], screenHeightM: ['measured', 'survey', 2.25], screenPlacement: ['measured', 'survey', placed(0)],
  lensThrowRatio: ['measured', 'manufacturer', { min: 1.5, max: 2 }], lensPosition: ['measured', 'survey', { x: 0, y: 2, z: 7 }],
  viewerEye: ['measured', 'survey', { x: 0, y: 1.2, z: 6 }], ceilingHeightM: ['assumed', 'estimate', 3.2],
};
/** Worked by hand from those positions; the screen faces the lens and the eye squarely, so each angle is one or two right triangles. */
const VALUES = {
  throwDistanceMinM: 4 * 1.5, throwDistanceMaxM: 4 * 2, lensNormalDistanceM: 7, lensWithinThrowRange: true,
  lensCeilingClearanceM: 3.2 - 2, screenTopCeilingClearanceM: 3.2 - 2 - 2.25 / 2,
  viewerDistanceM: Math.sqrt(6 * 6 + 0.8 * 0.8), viewerSide: 'front', viewerIncidenceDeg: deg(Math.atan(0.8 / 6)),
  viewerHorizontalSpanDeg: deg(2 * Math.atan(2 / 6)), viewerVerticalSpanDeg: deg(Math.atan(1.925 / 6) + Math.atan(0.325 / 6)),
};
/** What each case changes from the first. */
const CASES = {
  known: [{}, {}],
  missing: [{ lensThrowRatio: ['missing', null, null] }, {}],
  // A visual-only screen: its size and placement are generated, never measured.
  generated: [{ screenWidthM: ['assumed', 'generated', 4], screenHeightM: ['assumed', 'generated', 2.25], screenPlacement: ['assumed', 'generated', placed(0)] }, {}],
  // Turned a quarter in its own plane: the 4 m side is vertical, and the eye is 0.8 m off centre along it.
  rolled: [{ screenPlacement: ['measured', 'survey', placed(90)] }, {
    screenTopCeilingClearanceM: 3.2 - 2 - 4 / 2,
    viewerHorizontalSpanDeg: deg(Math.atan(2.8 / 6) + Math.atan(1.2 / 6)), viewerVerticalSpanDeg: deg(2 * Math.atan(1.125 / 6)),
  }],
  // The screen became 5 m wide after it was measured, so the lens at 7 m is short of the 7.5 m it now needs.
  changed: [{ screenWidthM: ['assumed', 'drawing', 5] }, {
    throwDistanceMinM: 5 * 1.5, throwDistanceMaxM: 5 * 2, lensWithinThrowRange: false, viewerHorizontalSpanDeg: deg(2 * Math.atan(2.5 / 6)),
  }],
};
const AV_TOLERANCE = 1e-9; // metres or degrees
const equal = (a, b) => (b !== null && typeof b === 'object'
  ? a !== null && typeof a === 'object' && Object.keys(a).length === Object.keys(b).length && Object.keys(b).every((k) => equal(a[k], b[k])) : a === b);

export function avMeasurements(id, report) {
  if (!equal(report?.units, { length: 'm', angle: 'degrees' }) || !Array.isArray(report.inputs) || !Array.isArray(report.results)) refuse('MALFORMED_REPORT', `${AV_FILE} case ${id}`);
  const [inputs, values] = [{ ...INPUTS, ...CASES[id][0] }, { ...VALUES, ...CASES[id][1] }], out = [];
  for (const [kind, list, wanted] of [['inputs', report.inputs, Object.keys(INPUTS)], ['results', report.results, Object.keys(ANSWERS)]]) out.push(
    count(`${kind}.count`, wanted.length, list.length), count(`${kind}.in-order`, wanted.length, wanted.filter((key, i) => list[i]?.id === key).length));
  for (const [key, [state, source, value]] of Object.entries(inputs))
    out.push(same(`input.${kebab(key)}`, report.inputs.find((i) => i?.id === key), (i) => i.state === state && i.source === source && equal(i.value, value)));
  for (const [key, [label, unit, needs]] of Object.entries(ANSWERS)) {
    const row = report.results.find((r) => r?.id === key), name = `result.${kebab(key)}`, value = values[key];
    const missing = needs.filter((i) => inputs[i][0] === 'missing');
    const evidence = missing.length ? 'blocked' : needs.every((i) => inputs[i][0] === 'measured') ? 'measured' : 'assumed';
    out.push(
      same(`${name}.label-and-unit`, row, (r) => r.label === label && r.unit === unit),
      same(`${name}.made-from`, row, (r) => equal(r.inputs, needs) && equal(r.missing, missing)),
      same(`${name}.evidence`, row, (r) => r.evidence === evidence),
    );
    if (missing.length) out.push(same(`${name}.no-value`, row, (r) => r.value === null));
    else if (typeof value !== 'number') out.push(same(`${name}.value`, row, (r) => r.value === value));
    else out.push(measurement(`${name}.value`, ...(unit === 'm' ? ['length', 'm'] : ['angle', 'deg']), value, Number.isFinite(row?.value) ? row.value : null, AV_TOLERANCE));
  }
  const blocked = Object.keys(inputs).filter((i) => inputs[i][0] === 'missing').map((i) => ({ input: i, blocks: Object.keys(ANSWERS).filter((k) => ANSWERS[k][2].includes(i)) }));
  const listed = Array.isArray(report.unresolved) ? report.unresolved.map((q) => ({ input: q?.input, blocks: q?.blocks })) : null;
  out.push(same('unresolved', listed, (l) => equal(l, blocked)));
  return byName(out);
}

// ---------- Records ----------

/** One receipt per fixture or case; a missing one is refused, never skipped. */
export function scheduleReceipts({ check, root, sourceRoot, testedSha, measuredAt, repository = 'Scenographist/scenographist', run = null, environment }) {
  if (typeof testedSha !== 'string' || !SHA40.test(testedSha)) throw new TypeError('testedSha must be 40 lowercase hex');
  if (!['material-schedule', 'av-inspector'].includes(check)) throw new TypeError('check must be material-schedule or av-inspector');
  const oracle = { name: check, version: `sha256-${sha256(readFileSync(new URL(import.meta.url))).slice(0, 16)}`, independent: true };
  const read = (files) => Object.fromEntries(Object.entries(files).map(([role, [path, file]]) => [role, { path, bytes: readBytes(file, path) }]));
  const source = (file) => [`${SOURCE_LABEL}/${file}`, join(sourceRoot, file)];
  const record = (name, inputs, measurements) => ({
    name, doc: assertValidRecord('domain-receipt', {
      schema: 'sceno.intelligence.domain-receipt/v1', repository, testedSha, run, domain: 'spatial', check: `spatial.${check}`, measuredAt,
      inputs: Object.entries(inputs).map(([role, { path, bytes }]) => ({ role, path, size: bytes.length, sha256: sha256(bytes) })).sort((a, b) => (a.path < b.path ? -1 : 1)),
      oracle, receiver: null, environment: environment ?? { kind: 'software', platform: null, backend: 'node', driver: null },
      measurements, outcome: receiptOutcome(measurements),
    }),
  });
  if (check === 'av-inspector') {
    const inputs = read({ source: source('av.ts'), report: [AV_FILE, join(root, AV_FILE)] });
    const data = parseJson(inputs.report.bytes, AV_FILE);
    if (data?.mode !== 'authored offline fixtures' || data.providerCalls !== 0) refuse('MALFORMED_REPORT', `${AV_FILE} is not the offline fixtures`);
    if (!Array.isArray(data.cases) || !equal(data.cases.map((c) => c?.id), [...AV_CASES])) refuse('UNEXPECTED_FIXTURE', `${AV_FILE} cases`);
    return data.cases.map(({ id, report }) => record(id, inputs, avMeasurements(id, report)));
  }
  return MATERIAL_FIXTURES.map((fixture) => {
    const files = { material: 'material-assignments.csv', ...SCHEDULES };
    const inputs = read({
      source: source(fixture === ASSEMBLY ? 'experiential.json' : `${fixture.slice('authored-'.length)}.json`),
      ...(fixture === ASSEMBLY && { assembly: source('material-assembly.ts') }),
      ...Object.fromEntries(Object.entries(files).map(([role, file]) => [role, [`${fixture}/${file}`, join(root, fixture, file)]])),
    });
    const outputs = Object.fromEntries(Object.keys(files).map((role) => [role, inputs[role].bytes]));
    return record(fixture, inputs, materialMeasurements(fixture, parseJson(inputs.source.bytes, inputs.source.path) ?? {}, outputs));
  });
}

export function main(argv = process.argv.slice(2), env = process.env) {
  const args = {}, positional = [];
  try {
    for (let i = 0; i < argv.length; i++) {
      if (['--out', '--tested-sha', '--measured-at', '--repository', '--source'].includes(argv[i]) && i + 1 < argv.length) args[argv[i].slice(2)] = argv[++i];
      else if (argv[i].startsWith('--')) throw new TypeError(`bad option ${argv[i]}`);
      else positional.push(argv[i]);
    }
    const [check, root] = positional;
    if (positional.length !== 2 || !['material-schedule', 'av-inspector'].includes(check) || !args.out || !args['tested-sha'])
      throw new TypeError('usage: schedule-receipts.mjs <material-schedule|av-inspector> <dir> --out <dir> --tested-sha <sha>');
    // A receipt from an earlier run must not outlive a refusal.
    if (existsSync(args.out)) for (const name of readdirSync(args.out)) if (name.startsWith(`spatial.${check}.`) && name.endsWith('.json')) rmSync(join(args.out, name));
    const receipts = scheduleReceipts({
      check, root: resolve(root), sourceRoot: resolve(args.source ?? SOURCE_LABEL), testedSha: args['tested-sha'],
      measuredAt: args['measured-at'] ?? new Date().toISOString(), repository: args.repository ?? env.GITHUB_REPOSITORY ?? 'Scenographist/scenographist',
      run: env.GITHUB_ACTIONS === 'true' ? { id: env.GITHUB_RUN_ID, attempt: Number(env.GITHUB_RUN_ATTEMPT), job: env.GITHUB_JOB } : null,
      environment: { kind: 'software', platform: `${platform()} ${arch()}`, backend: 'node', driver: null },
    });
    mkdirSync(args.out, { recursive: true });
    const written = receipts.map(({ name, doc }) => {
      const file = `spatial.${check}.${name}.json`;
      writeFileSync(join(args.out, file), `${JSON.stringify(doc, null, 2)}\n`);
      return { file, outcome: doc.outcome, measurements: doc.measurements.length };
    });
    console.log(JSON.stringify({ receipts: written.length, written }, null, 2));
    return receipts.every(({ doc }) => doc.outcome === 'passed') ? 0 : 1;
  } catch (error) {
    if (!(error instanceof SpatialReceiptError || error instanceof TypeError || error?.code === 'INVALID_RECORD')) throw error;
    console.error(`schedule-receipts refused: ${error.message}`);
    return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main();
