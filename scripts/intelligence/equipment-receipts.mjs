// SCENO-INT-11 (#591): equipment fit and schedule receipts for the authored
// experience fixtures. One sceno.intelligence.domain-receipt/v1 record per
// fixture, check `spatial.equipment-fit`, domain `spatial`.
//
// For each authored equipment item it measures whether the product says the
// item is inside the venue and inside its assigned zone, against fitsInside()
// below, and compares its size, object and schedules with the authored scene.
// Nothing here imports the product. The product subtracts polygons; this asks
// how deep the zone boundary reaches into the item's plan box.
//
// Plan boxes of synthetic fixtures only. Not a clearance, loading, access or
// safety assessment.
//
// Usage:
//   node scripts/intelligence/equipment-receipts.mjs <experience-geometry-dir> --out <dir> --tested-sha <40 hex>
//        [--source <dir>] [--measured-at <UTC time>] [--repository <owner/name>]
// Exit 0: every receipt passed. 1: one failed or is incomplete. 2: refused.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { arch, platform } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { assertValidRecord } from './schemas.mjs';
import { measurement, parseCsv, receiptOutcome, SOURCE_LABEL, SpatialReceiptError } from './spatial-receipts.mjs';

export const EQUIPMENT_CHECK = 'spatial.equipment-fit';
/** An overhang up to this much is flush. Written out here, not imported, so a change in the product shows. */
export const FIT_TOLERANCE_M = 1e-9;
/** Too close to the tolerance for double arithmetic to decide. */
const UNDECIDED_M = 1e-10;
/** The fixtures script/evaluate-experience-geometry.ts builds from an authored source file; every one must be present. */
export const EQUIPMENT_FIXTURES = Object.freeze([
  'authored-exhibition', 'authored-experiential-retail', 'authored-festival', 'authored-immersive-installation', 'authored-museum',
]);
const SHA40 = /^[0-9a-f]{40}$/;
const ITEM_ID = /^[a-z][a-z0-9-]{0,47}$/;
export const COLUMNS = ['ID', 'Object ID', 'Item', 'Zone', 'Width (m)', 'Depth (m)', 'Height (m)', 'Material', 'Rated W (indicative)', 'Power source', 'Provenance', 'Notes'];
export const AV_KINDS = ['projection', 'led-screen', 'audio', 'av'];
const FILES = {
  analysis: 'geometry-analysis.json', installation: 'installation-components.csv', av: 'av-equipment.csv', graphics: 'graphics.csv',
};

export const refuse = (code, message) => { throw new SpatialReceiptError(code, message); };
export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** Cosine and sine of a yaw in degrees; exact for quarter turns. */
function turn(degrees) {
  const quarter = (((degrees / 90) % 4) + 4) % 4;
  if (Number.isInteger(quarter)) return [[1, 0], [0, 1], [-1, 0], [0, -1]][quarter];
  return [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
}

/** The polygon in the box's own axes, with the box centre at the origin. */
function inBoxAxes({ x: cx, z: cz, yaw }, polygon) {
  const [c, s] = turn(yaw);
  return polygon.map(({ x, z }) => [(x - cx) * c - (z - cz) * s, (x - cx) * s + (z - cz) * c]);
}

/** How deep the segment a-b reaches into the box |x| <= hw, |z| <= hd; 0 or less when it stays out. */
function depthInside(a, b, hw, hd) {
  const [dx, dz] = [b[0] - a[0], b[1] - a[1]];
  // The depth min(hw - |x|, hd - |z|) is concave and piecewise linear along the segment, so it peaks at an end or a break.
  const at = [0, 1, -a[0] / dx, -a[1] / dz];
  for (const p of [1, -1]) for (const q of [1, -1]) at.push((hw - hd - p * a[0] + q * a[1]) / (p * dx - q * dz));
  return Math.max(...at.filter((t) => t >= 0 && t <= 1).map((t) => Math.min(hw - Math.abs(a[0] + t * dx), hd - Math.abs(a[1] + t * dz))));
}

/**
 * Whether a plan box lies inside a simple polygon, flush edges included. True
 * exactly when its centre is inside and no part of the boundary reaches into
 * it, which also covers notches that miss every corner. null when the overhang
 * is too close to the tolerance to call.
 * @param {{ x: number, z: number, yaw: number, width: number, depth: number }} box
 * @param {{ x: number, z: number }[]} polygon
 */
export function fitsInside(box, polygon) {
  const points = inBoxAxes(box, polygon);
  const edges = points.map((p, i) => [p, points[(i + 1) % points.length]]);
  const overhangM = Math.max(0, ...edges.map(([a, b]) => depthInside(a, b, box.width / 2, box.depth / 2)));
  const centreInside = edges.filter(([a, b]) => a[1] > 0 !== b[1] > 0 && a[0] + ((0 - a[1]) * (b[0] - a[0])) / (b[1] - a[1]) > 0).length % 2 === 1;
  const fits = Math.abs(overhangM - FIT_TOLERANCE_M) < UNDECIDED_M ? null : overhangM < FIT_TOLERANCE_M && centreInside;
  return { fits, overhangM, centreInside };
}

export function readBytes(path, label) {
  try { return readFileSync(path); } catch { return refuse('MISSING_INPUT', `${label} not found`); }
}
export function parseJson(bytes, label) {
  try { return JSON.parse(bytes.toString('utf8')); } catch { return refuse('MALFORMED_REPORT', `${label} is not JSON`); }
}
export function schedule(bytes, label, columns = COLUMNS) {
  const [header, ...rows] = parseCsv(bytes.toString('utf8'));
  if (header?.length !== columns.length || columns.some((c, i) => header[i] !== c)) refuse('MALFORMED_REPORT', `${label} columns`);
  if (rows.some((r) => r.length !== columns.length)) refuse('MALFORMED_REPORT', `${label} row width`);
  return rows.map((cells) => Object.fromEntries(columns.map((c, i) => [c, cells[i]])));
}
const cellNumber = (cell) => (typeof cell === 'string' && cell.trim() !== '' && Number.isFinite(Number(cell)) ? Number(cell) : null);
const flag = (value) => (typeof value === 'boolean' ? Number(value) : null);
const count = (name, expected, actual) => measurement(name, 'count', 'count', expected, actual, 0);

/** The measurements for one fixture. `outputs` holds the bytes of the FILES entries. */
export function equipmentMeasurements(authored, outputs) {
  const { plan, scene } = authored ?? {};
  if (!Array.isArray(plan?.equipment) || !plan.equipment.length || !Array.isArray(plan.zones) || !Array.isArray(scene?.objects))
    refuse('MALFORMED_REPORT', 'the authored source has no equipment plan');
  const analysis = parseJson(outputs.analysis, FILES.analysis);
  if (analysis?.units !== 'm' || !Array.isArray(analysis.exhibition?.equipment)) refuse('MALFORMED_REPORT', `${FILES.analysis} has no equipment in metres`);
  const reported = analysis.exhibition.equipment;
  const rows = Object.fromEntries(['installation', 'av', 'graphics'].map((k) => [k, schedule(outputs[k], FILES[k])]));
  const { width, depth } = scene.bounds;
  const venue = authored.options?.venue ?? plan.venue
    ?? [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, z]) => ({ x: (x * width) / 2, z: (z * depth) / 2 }));
  const wanted = {
    installation: plan.equipment, av: plan.equipment.filter((e) => AV_KINDS.includes(e.kind)), graphics: plan.equipment.filter((e) => e.kind === 'graphics'),
  };
  const inOrder = (items, ids) => items.filter((e, i) => ids[i] === e.id).length;
  const out = [
    count('analysis.count', plan.equipment.length, reported.length),
    count('analysis.in-order', plan.equipment.length, inOrder(plan.equipment, reported.map((e) => e?.id))),
  ];
  for (const [name, items] of Object.entries(wanted)) out.push(
    count(`${name}.count`, items.length, rows[name].length),
    count(`${name}.in-order`, items.length, inOrder(items, rows[name].map((r) => r.ID))),
  );
  const seen = new Set();
  for (const item of plan.equipment) {
    if (typeof item?.id !== 'string' || !ITEM_ID.test(item.id)) refuse('UNSAFE_PATH', 'equipment id');
    if (seen.has(item.id)) refuse('DUPLICATE_FIXTURE', `equipment ${item.id}`);
    seen.add(item.id);
    const object = scene.objects.find((o) => o.id === item.objectId) ?? refuse('MALFORMED_REPORT', `${item.id} names no scene object`);
    const got = reported.find((e) => e?.id === item.id) ?? null;
    // Tilted objects use another approximation in the product; this does not recompute it, so they stay unmeasured.
    const flat = object.kind === 'box' && object.rotation.x === 0 && object.rotation.z === 0;
    const box = { x: object.position.x, z: object.position.z, yaw: object.rotation.y, width: object.size.width, depth: object.size.depth };
    const fit = (polygon) => { const { fits } = flat ? fitsInside(box, polygon) : { fits: null }; return fits === null ? null : Number(fits); };
    const id = `equipment.${item.id}`;
    out.push(
      count(`${id}.object`, 1, got ? Number(got.objectId === item.objectId && (got.zoneId ?? null) === (item.zoneId ?? null)) : null),
      count(`${id}.in-venue`, fit(venue), flag(got?.withinVenue)),
      count(`${id}.placed-as-authored`, 1, got ? Number(['x', 'y', 'z'].every((k) => got.position?.[k] === object.position[k])) : null),
    );
    if (item.zoneId) {
      const zone = plan.zones.find((z) => z.id === item.zoneId) ?? refuse('MALFORMED_REPORT', `${item.id} names no zone`);
      out.push(count(`${id}.in-zone`, fit(zone.outline), flag(got?.withinAssignedZone)));
    } else out.push(count(`${id}.no-zone`, 1, got ? Number(got.withinAssignedZone === null) : null));
    for (const [name, items] of Object.entries(wanted)) {
      if (!items.includes(item)) continue;
      const row = rows[name].find((r) => r.ID === item.id);
      out.push(count(`${id}.${name}.object`, 1, row ? Number(row['Object ID'] === item.objectId && row.Zone === (item.zoneId ?? '')) : null));
      for (const [axis, column] of [['width', 'Width (m)'], ['depth', 'Depth (m)'], ['height', 'Height (m)']])
        out.push(measurement(`${id}.${name}.${axis}`, 'length', 'm', object.size[axis], cellNumber(row?.[column]), 0));
    }
  }
  return out.sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** One receipt per expected fixture; a missing fixture or file is refused, never skipped. */
export function equipmentReceipts({
  root, sourceRoot, testedSha, measuredAt, repository = 'Scenographist/scenographist', run = null, environment = null, expectedFixtures = EQUIPMENT_FIXTURES,
}) {
  if (typeof testedSha !== 'string' || !SHA40.test(testedSha)) throw new TypeError('testedSha must be 40 lowercase hex');
  const oracle = { name: 'equipment-fit', version: `sha256-${sha256(readFileSync(new URL(import.meta.url))).slice(0, 16)}`, independent: true };
  return expectedFixtures.map((fixture) => {
    if (!/^authored-[a-z0-9-]{1,48}$/.test(fixture)) refuse('UNSAFE_PATH', 'fixture name');
    const source = `${fixture.slice('authored-'.length)}.json`;
    const inputs = { source: [`${SOURCE_LABEL}/${source}`, join(sourceRoot, source)] };
    for (const [role, file] of Object.entries(FILES)) inputs[role] = [`${fixture}/${file}`, join(root, fixture, file)];
    const bytes = Object.fromEntries(Object.entries(inputs).map(([role, [label, path]]) => [role, readBytes(path, label)]));
    const measurements = equipmentMeasurements(parseJson(bytes.source, inputs.source[0]), bytes);
    return assertValidRecord('domain-receipt', {
      schema: 'sceno.intelligence.domain-receipt/v1', repository, testedSha, run, domain: 'spatial', check: EQUIPMENT_CHECK, measuredAt,
      inputs: Object.entries(inputs).map(([role, [path]]) => ({ role, path, size: bytes[role].length, sha256: sha256(bytes[role]) }))
        .sort((a, b) => (a.path < b.path ? -1 : 1)),
      oracle, receiver: null,
      environment: environment ?? { kind: 'software', platform: null, backend: 'node', driver: null },
      measurements, outcome: receiptOutcome(measurements),
    });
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
    if (positional.length !== 1 || !args.out || !args['tested-sha']) throw new TypeError('usage: equipment-receipts.mjs <dir> --out <dir> --tested-sha <sha>');
    // A receipt from an earlier run must not outlive a refusal.
    if (existsSync(args.out)) for (const name of readdirSync(args.out)) if (name.startsWith(`${EQUIPMENT_CHECK}.`) && name.endsWith('.json')) rmSync(join(args.out, name));
    const receipts = equipmentReceipts({
      root: resolve(positional[0]), sourceRoot: resolve(args.source ?? SOURCE_LABEL), testedSha: args['tested-sha'],
      measuredAt: args['measured-at'] ?? new Date().toISOString(), repository: args.repository ?? env.GITHUB_REPOSITORY ?? 'Scenographist/scenographist',
      run: env.GITHUB_ACTIONS === 'true' ? { id: env.GITHUB_RUN_ID, attempt: Number(env.GITHUB_RUN_ATTEMPT), job: env.GITHUB_JOB } : null,
      environment: { kind: 'software', platform: `${platform()} ${arch()}`, backend: 'node', driver: null },
    });
    mkdirSync(args.out, { recursive: true });
    const written = receipts.map((doc, i) => {
      const file = `${EQUIPMENT_CHECK}.${EQUIPMENT_FIXTURES[i]}.json`;
      writeFileSync(join(args.out, file), `${JSON.stringify(doc, null, 2)}\n`);
      return { file, outcome: doc.outcome, measurements: doc.measurements.length };
    });
    console.log(JSON.stringify({ receipts: written.length, written }, null, 2));
    return receipts.every((doc) => doc.outcome === 'passed') ? 0 : 1;
  } catch (error) {
    if (!(error instanceof SpatialReceiptError || error instanceof TypeError || error?.code === 'INVALID_RECORD')) throw error;
    console.error(`equipment-receipts refused: ${error.message}`);
    return 2;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exitCode = main();
