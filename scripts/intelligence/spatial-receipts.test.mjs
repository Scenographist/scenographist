// SCENO-INT-11 (#591): spatial receipts for experience routes. Offline: the
// fixtures are real output of script/evaluate-experience-geometry.ts, the
// authored sources, and the route report of check-experience-geometry.py. The
// experience-geometry workflow runs the builder on fresh output.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ROUTES_CHECK, ROUTE_FIXTURES, SpatialReceiptError, main, parseCsv, receiptFileName, routeReceipts } from './spatial-receipts.mjs';
import { recordDigest, validate } from './schemas.mjs';

const FIXTURES = fileURLToPath(new URL('./fixtures/int-11/', import.meta.url));
const SHA = 'c'.repeat(40);
const AT = '2026-12-19T12:00:00Z';
const MUSEUM = 'authored-museum';
const IMMERSIVE = 'authored-immersive-installation';
const temps = [];
after(() => temps.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function copy() {
  const root = mkdtempSync(join(tmpdir(), 'int-11-'));
  temps.push(root);
  cpSync(FIXTURES, root, { recursive: true });
  return root;
}
const options = (root) => ({ root, sourceRoot: join(root, 'source'), routeReport: join(root, 'route-report.json'), testedSha: SHA, measuredAt: AT });
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
function editJson(path, change) {
  const doc = readJson(path);
  change(doc);
  writeFileSync(path, `${JSON.stringify(doc, null, 2)}\n`);
}
/** Edit a layout and rebind the route report to it, so only a measurement can catch the change. */
function editLayout(root, fixture, change) {
  const path = join(root, fixture, 'exhibition-layout.json');
  editJson(path, change);
  const digest = sha256(readFileSync(path));
  editJson(join(root, 'route-report.json'), (r) => r.routes.filter((e) => e.fixture === fixture).forEach((e) => (e.layoutSha256 = digest)));
}
const receiptFor = (root, fixture) => routeReceipts(options(root)).find((r) => receiptFileName(r) === `${ROUTES_CHECK}.${fixture}.json`);
const failing = (doc) => doc.measurements.filter((m) => m.outcome === 'fail').map((m) => m.name);
const refusal = (code) => (error) => error instanceof SpatialReceiptError && error.code === code;

describe('positive fixtures', () => {
  test('each fixture passes as a valid spatial receipt', () => {
    const receipts = routeReceipts(options(copy()));
    assert.deepEqual(receipts.map((r) => [receiptFileName(r), r.outcome]), [
      [`${ROUTES_CHECK}.${IMMERSIVE}.json`, 'passed'],
      [`${ROUTES_CHECK}.${MUSEUM}.json`, 'passed'],
    ]);
    for (const doc of receipts) {
      assert.deepEqual(validate('domain-receipt', doc), []);
      assert.equal(doc.domain, 'spatial');
      assert.equal(doc.receiver, null);
      assert.equal(doc.oracle.name, 'check-experience-geometry');
      assert.match(doc.oracle.version, /^sha256-[0-9a-f]{16}$/);
    }
  });

  test('a route below its target width, and one blocked at the centreline, measure as such', () => {
    const doc = receiptFor(copy(), IMMERSIVE);
    const m = (name) => doc.measurements.find((x) => x.name === name);
    assert.deepEqual([m('route.route-0.corridor-width').expected, m('route.route-0.below-target').expected], [5.9, 0]);
    assert.deepEqual([m('route.route-1.clearance').expected, m('route.route-1.below-target').expected], [0, 1]);
    assert.equal(m('route.route-1.distance').tolerance, 1e-9);
    assert.deepEqual(doc.inputs.map((i) => i.role).sort(), ['analysis', 'layout', 'route-report', 'schedule', 'source']);
    assert.equal(doc.inputs.find((i) => i.role === 'source').path, 'tests/fixtures/experience/immersive-installation.json');
  });

  test('identical inputs give identical receipts', () => {
    const root = copy();
    assert.deepEqual(routeReceipts(options(root)).map(recordDigest), routeReceipts(options(root)).map(recordDigest));
  });
});

describe('the #496 mutations fail the measurement they break', () => {
  test('a reversed route keeps its length but fails waypoint order', () => {
    const root = copy();
    editLayout(root, MUSEUM, (l) => l.routes[0].points.reverse());
    const doc = receiptFor(root, MUSEUM);
    assert.equal(doc.outcome, 'failed');
    assert.deepEqual(failing(doc), ['route.route-0.waypoints-in-place']);
    assert.deepEqual(validate('domain-receipt', doc), []);
  });

  test('a reversed journey in the analysis only', () => {
    const root = copy();
    editJson(join(root, MUSEUM, 'geometry-analysis.json'), (a) => {
      const w = a.journeys.routes[0].waypoints;
      const positions = w.map((x) => x.position).reverse();
      w.forEach((x, k) => (x.position = positions[k]));
    });
    assert.deepEqual(failing(receiptFor(root, MUSEUM)), ['route.route-0.waypoints-in-place']);
  });

  test('an inverted below-target flag', () => {
    const root = copy();
    editLayout(root, IMMERSIVE, (l) => (l.routes[1].underTarget = false));
    assert.deepEqual(failing(receiptFor(root, IMMERSIVE)), ['route.route-1.below-target']);
  });

  test('a wrong route distance, in the layout and in the schedule', () => {
    const root = copy();
    editLayout(root, MUSEUM, (l) => (l.routes[0].lengthM += 0.5));
    const csv = join(root, MUSEUM, 'visitor-routes.csv');
    writeFileSync(csv, readFileSync(csv, 'utf8').replace('"route-0","Authored route 0","18"', '"route-0","Authored route 0","18.5"'));
    assert.deepEqual(failing(receiptFor(root, MUSEUM)), ['route.route-0.distance', 'route.route-0.distance-schedule']);
  });

  test('an authored speed gives a travel time of distance over speed, in the layout and in the schedule', () => {
    const run = (layoutTravel, scheduleTravel) => {
      const root = copy(), source = join(root, 'source', 'museum.json'), csv = join(root, MUSEUM, 'visitor-routes.csv');
      editJson(source, (s) => { s.plan.routes[0].assumedSpeedMps = 1.5; });
      editJson(join(root, 'route-report.json'), (r) => r.routes.filter((e) => e.fixture === MUSEUM).forEach((e) => (e.sourceSha256 = sha256(readFileSync(source)))));
      editLayout(root, MUSEUM, (l) => Object.assign(l.routes[0], { assumedSpeedMps: 1.5, assumedTravelSeconds: layoutTravel }));
      writeFileSync(csv, readFileSync(csv, 'utf8').replace('"1","2","",""', `"1","2","1.5","${scheduleTravel}"`));
      return failing(receiptFor(root, MUSEUM));
    };
    assert.deepEqual(run(12, 12), []);
    for (const [layout, schedule] of [[12, 27], [27, 12], [null, 12], [12, '']]) assert.deepEqual(run(layout, schedule), ['route.route-0.assumed-travel']);
  });

  test('the scenes CI exports include routes with and without an authored speed', () => {
    // A travel time is only calculated, and so only checked on product output, where a speed was authored.
    const speeds = ROUTE_FIXTURES.flatMap((name) => readJson(fileURLToPath(new URL(`../../tests/fixtures/experience/${name.replace('authored-', '')}.json`, import.meta.url))).plan.routes.map((r) => r.assumedSpeedMps));
    assert.ok(speeds.includes(null) && speeds.filter((v) => v > 0).length >= 2, `${speeds}`);
  });

  test('a wrong clearance or target, or an extra row, in the schedule only', () => {
    const edit = (from, to) => {
      const root = copy();
      const csv = join(root, MUSEUM, 'visitor-routes.csv');
      const text = readFileSync(csv, 'utf8');
      assert.ok(text.includes(from));
      writeFileSync(csv, text.replace(from, to));
      return failing(receiptFor(root, MUSEUM));
    };
    assert.deepEqual(edit('"18","0.5","1","2"', '"18","9","1","2"'), ['route.route-0.clearance-schedule']);
    assert.deepEqual(edit('"18","0.5","1","2"', '"18","0.5","1","1"'), ['route.route-0.target-width-schedule']);
    assert.deepEqual(edit('Authored route 0', 'Main exit'), ['route.route-0.name']);
    assert.deepEqual(edit('"1","2","",""', '"1","2","1.4",""'), ['route.route-0.assumed-speed']);
    assert.deepEqual(edit('"1","2","",""', '"1","2","","12.9"'), ['route.route-0.assumed-travel']);
    assert.deepEqual(edit('"route-0"', '"route-0","copy","18","0.5","9","2","",""\r\n"route-0"'), ['route.route-0.corridor-width-schedule', 'route.route-0.name', 'routes.count-schedule']);
    const root = copy();
    editJson(join(root, MUSEUM, 'geometry-analysis.json'), (a) => a.journeys.routes.push({ ...a.journeys.routes[0], id: 'route-9' }));
    assert.deepEqual(failing(receiptFor(root, MUSEUM)), ['routes.count-analysis']);
  });

  test('a corridor reported 1 mm wider than the scene allows', () => {
    const root = copy();
    editLayout(root, MUSEUM, (l) => (l.routes[0].centredCorridorWidthM += 0.001));
    assert.deepEqual(failing(receiptFor(root, MUSEUM)), ['route.route-0.corridor-width']);
  });

  test('routes swapped in every output', () => {
    const root = copy();
    editLayout(root, IMMERSIVE, (l) => l.routes.reverse());
    assert.deepEqual(failing(receiptFor(root, IMMERSIVE)), ['routes.in-order']);
  });

  test('a route dropped from the layout fails the count and leaves its layout values unmeasured', () => {
    const root = copy();
    editLayout(root, IMMERSIVE, (l) => l.routes.pop());
    const doc = receiptFor(root, IMMERSIVE);
    assert.equal(doc.outcome, 'failed');
    assert.deepEqual(failing(doc), ['routes.count', 'routes.in-order']);
    const route1 = doc.measurements.filter((m) => m.name.startsWith('route.route-1.'));
    // The schedule still lists the route, so its schedule values are still measured.
    assert.deepEqual(route1.filter((m) => m.outcome !== 'unmeasured').map((m) => m.name), ['route.route-1.clearance-schedule', 'route.route-1.corridor-width-schedule', 'route.route-1.distance-schedule', 'route.route-1.target-width-schedule']);
  });

  test('a route the checker did not report is incomplete, not passed', () => {
    const root = copy();
    editJson(join(root, 'route-report.json'), (r) => (r.routes = r.routes.filter((e) => !(e.fixture === IMMERSIVE && e.routeId === 'route-1'))));
    const doc = receiptFor(root, IMMERSIVE);
    assert.equal(doc.outcome, 'incomplete');
    assert.deepEqual(validate('domain-receipt', doc), []);
  });
});

describe('refusals', () => {
  const build = (root) => () => routeReceipts(options(root));

  test('a route report made from another layout or source', () => {
    const root = copy();
    editJson(join(root, MUSEUM, 'exhibition-layout.json'), (l) => (l.routes[0].lengthM += 1));
    assert.throws(build(root), refusal('REPORT_DIGEST_MISMATCH'));
    const other = copy();
    editJson(join(other, 'source', 'museum.json'), (s) => (s.plan.routes[0].targetWidthM = 3));
    assert.throws(build(other), refusal('REPORT_DIGEST_MISMATCH'));
  });

  test('a report entry with no digests', () => {
    const root = copy();
    editJson(join(root, 'route-report.json'), (r) => delete r.routes[0].layoutSha256);
    assert.throws(build(root), refusal('REPORT_UNBOUND'));
  });

  test('a reported route that is not authored, or reported twice', () => {
    const root = copy();
    editJson(join(root, 'route-report.json'), (r) => r.routes.push({ ...r.routes[0], routeId: 'route-9', index: 9 }));
    assert.throws(build(root), refusal('UNEXPECTED_FIXTURE'));
    const other = copy();
    editJson(join(other, 'route-report.json'), (r) => r.routes.push(r.routes[0]));
    assert.throws(build(other), refusal('DUPLICATE_FIXTURE'));
  });

  test('a report that leaves out every route of an authored fixture', () => {
    // Without the refusal the fixture would get no receipt and the rest would pass.
    for (const fixture of [MUSEUM, IMMERSIVE]) {
      const root = copy();
      editJson(join(root, 'route-report.json'), (r) => (r.routes = r.routes.filter((e) => e.fixture !== fixture)));
      assert.throws(build(root), refusal('MISSING_INPUT'));
    }
  });

  test('the same when the layout lost its routes too', () => {
    const root = copy();
    editJson(join(root, MUSEUM, 'exhibition-layout.json'), (l) => (l.routes = []));
    editJson(join(root, 'route-report.json'), (r) => (r.routes = r.routes.filter((e) => e.fixture !== MUSEUM)));
    assert.throws(build(root), refusal('MISSING_INPUT'));
  });

  test('a built fixture without routes, or a source that was not built, needs no report entry', () => {
    const root = copy();
    mkdirSync(join(root, 'authored-material-assembly'));
    writeFileSync(join(root, 'authored-material-assembly', 'exhibition-layout.json'), '{"routes":[]}\n');
    cpSync(join(root, 'source', 'museum.json'), join(root, 'source', 'exhibition-event.json'));
    assert.equal(routeReceipts(options(root)).length, 2);
  });

  test('an expected fixture that is gone, with its report entries', () => {
    const root = copy();
    rmSync(join(root, MUSEUM), { recursive: true });
    editJson(join(root, 'route-report.json'), (r) => (r.routes = r.routes.filter((e) => e.fixture !== MUSEUM)));
    assert.equal(routeReceipts(options(root)).length, 1, 'without a list the builder cannot know');
    assert.throws(() => routeReceipts({ ...options(root), expectedFixtures: [IMMERSIVE, MUSEUM] }), refusal('MISSING_INPUT'));
  });

  test('a fixture directory behind a symbolic link', () => {
    const root = copy();
    renameSync(join(root, MUSEUM), join(root, 'elsewhere'));
    symlinkSync(join(root, 'elsewhere'), join(root, MUSEUM));
    assert.throws(build(root), refusal('UNSAFE_PATH'));
  });

  test('outputs in another unit', () => {
    const root = copy();
    editLayout(root, MUSEUM, (l) => (l.units = 'ft'));
    assert.throws(build(root), refusal('MALFORMED_REPORT'));
    const other = copy();
    editJson(join(other, MUSEUM, 'geometry-analysis.json'), (a) => (a.units = 'ft'));
    assert.throws(build(other), refusal('MALFORMED_REPORT'));
  });

  test('unsafe fixture, source and route names', () => {
    for (const [key, value] of [['fixture', '../authored-museum'], ['source', '../museum.json'], ['routeId', 'Route 0']]) {
      const root = copy();
      editJson(join(root, 'route-report.json'), (r) => (r.routes[0][key] = value));
      assert.throws(build(root), refusal('UNSAFE_PATH'), key);
    }
  });

  test('NaN, non-finite values, another tolerance or schema', () => {
    const root = copy();
    const path = join(root, 'route-report.json');
    writeFileSync(path, readFileSync(path, 'utf8').replace('"lengthM": 18.0', '"lengthM": NaN'));
    assert.throws(build(root), refusal('MALFORMED_REPORT'));
    for (const [change, code] of [
      [(r) => (r.routes[0].clearanceM = '0.5'), 'NON_FINITE'],
      [(r) => (r.toleranceM = 0.001), 'MALFORMED_REPORT'],
      [(r) => (r.schema = 'scenographist.experience-routes/2'), 'MALFORMED_REPORT'],
    ]) {
      const other = copy();
      editJson(join(other, 'route-report.json'), change);
      assert.throws(build(other), refusal(code));
    }
  });

  test('a schedule without the route columns', () => {
    const root = copy();
    writeFileSync(join(root, MUSEUM, 'visitor-routes.csv'), '"ID","Name"\r\n"route-0","x"\r\n');
    assert.throws(build(root), refusal('MALFORMED_REPORT'));
  });
});

describe('CSV reading', () => {
  test('quoted fields, doubled quotes, commas and CRLF', () => {
    assert.deepEqual(parseCsv('"a","b ""c"", d"\r\n"1",""\r\n'), [['a', 'b "c", d'], ['1', '']]);
    assert.throws(() => parseCsv('"open'), (e) => e instanceof SpatialReceiptError && e.code === 'MALFORMED_REPORT');
  });
});

describe('command line', () => {
  const quiet = (fn) => {
    const [log, error] = [console.log, console.error];
    console.log = console.error = () => {};
    try {
      return fn();
    } finally {
      [console.log, console.error] = [log, error];
    }
  };
  const args = (root, out, extra = []) => [root, '--source', join(root, 'source'), '--route-report', join(root, 'route-report.json'), '--out', join(root, out), '--tested-sha', SHA, '--measured-at', AT, '--expect', `${IMMERSIVE},${MUSEUM}`, ...extra];

  test('every built fixture is expected by default, and an old receipt does not survive a refusal', () => {
    assert.equal(ROUTE_FIXTURES.length, 5);
    const root = copy();
    assert.equal(quiet(() => main(args(root, 'a'), {})), 0);
    writeFileSync(join(root, 'a', 'opening-schedule-receipt.json'), '{}');
    const all = args(root, 'a');
    assert.equal(quiet(() => main(all.filter((_, i) => i !== all.indexOf('--expect') && i !== all.indexOf('--expect') + 1), {})), 2);
    assert.deepEqual(readdirSync(join(root, 'a')), ['opening-schedule-receipt.json']);
    assert.ok(existsSync(join(root, MUSEUM)));
  });

  test('exit 0 with one file per fixture; 1 on a failed receipt; 2 on a refusal', () => {
    const root = copy();
    assert.equal(quiet(() => main(args(root, 'a'), {})), 0);
    assert.deepEqual(readdirSync(join(root, 'a')).sort(), [`${ROUTES_CHECK}.${IMMERSIVE}.json`, `${ROUTES_CHECK}.${MUSEUM}.json`]);
    editLayout(root, MUSEUM, (l) => (l.routes[0].underTarget = false));
    assert.equal(quiet(() => main(args(root, 'b'), {})), 1);
    editJson(join(root, MUSEUM, 'exhibition-layout.json'), (l) => (l.routes[0].lengthM = 1));
    assert.equal(quiet(() => main(args(root, 'c'), {})), 2);
    assert.equal(quiet(() => main([root, '--out', join(root, 'd'), '--tested-sha', SHA], {})), 2);
  });
});
