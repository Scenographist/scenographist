// Equipment fit receipts (#591): hand-worked boundary cases, the product against the independent calculation, and altered outputs.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { analyzeExhibition } from '../../shared/lens/experience/exhibition';
import { experienceHandoff } from '../../shared/lens/experience/handoff';
import { sceneSchema } from '../../shared/scene';
import { equipmentReceipts, EQUIPMENT_FIXTURES, fitsInside, main } from './equipment-receipts.mjs';
import { validate } from './schemas.mjs';

const SOURCE = new URL('../../tests/fixtures/experience/', import.meta.url).pathname;
const SHA = 'a'.repeat(40), AT = '2026-12-23T12:00:00Z';
const authored = (name: string): any => JSON.parse(readFileSync(join(SOURCE, `${name}.json`), 'utf8'));
const museum = authored('museum');
type Box = { x: number; z: number; yaw: number; width: number; depth: number };
const poly = (points: number[][]) => points.map(([x, z]) => ({ x, z }));

/** What the product says about one box in one zone. */
function product(box: Box, zone: number[][]) {
  const s = structuredClone(museum), object = s.scene.objects.find((o: any) => o.id === 'speaker');
  object.position = { x: box.x, y: 0.5, z: box.z };
  object.rotation = { x: 0, y: box.yaw, z: 0 };
  object.size = { width: box.width, depth: box.depth, height: 1 };
  s.plan.zones.find((z: any) => z.id === 'zone-2').outline = poly(zone);
  return analyzeExhibition(s.plan, sceneSchema.parse(s.scene), s.options).equipment.find((e) => e.id === 'e-speaker')!.withinAssignedZone;
}

const SQUARE = [[4, -4], [8, -4], [8, 0], [4, 0]];
// A 4 m square with a 1 m wide, 2 m deep notch cut into its far side.
const NOTCHED = [[4, -4], [8, -4], [8, 0], [6.5, 0], [6.5, -2], [5.5, -2], [5.5, 0], [4, 0]];
// A thin spike reaches in from the right-hand side to x = 5.
const SPIKED = [[4, -4], [8, -4], [8, -2.01], [5, -2], [8, -1.99], [8, 0], [4, 0]];
const box = (x: number, z: number, width: number, depth: number, yaw = 0): Box => ({ x, z, width, depth, yaw });
// The expected answers were worked out by hand from the drawings above.
const CASES: [string, Box, number[][], boolean][] = [
  ['well inside', box(6, -2, 1, 1), SQUARE, true],
  ['fills the zone exactly', box(6, -2, 4, 4), SQUARE, true],
  ['flush with one edge', box(4.5, -2, 1, 1), SQUARE, true],
  ['1 mm over that edge', box(4.499, -2, 1, 1), SQUARE, false],
  ['1 micrometre over that edge', box(4.499999, -2, 1, 1), SQUARE, false],
  ['fits as drawn, 3 m wide', box(6, -3.5, 3, 1), SQUARE, true],
  ['the same item turned 90 degrees sticks out', box(6, -3.5, 3, 1, 90), SQUARE, false],
  ['turned 270 degrees and flush', box(6, -0.25, 0.5, 2.15, 270), SQUARE, true],
  ['turned 360 degrees and flush', box(6, -0.25, 1.6, 0.5, 360), SQUARE, true],
  ['turned 360 degrees and 1 micrometre over', box(6, -0.249999, 1.6, 0.5, 360), SQUARE, false],
  ['turned 45 degrees, corners inside', box(6, -2, 2.8, 2.8, 45), SQUARE, true],
  ['turned 45 degrees, corners outside', box(6, -2, 2.9, 2.9, 45), SQUARE, false],
  ['a 4 m wedge that is 1.9 nanometres over at one end only', box(6, -2, 4, 4), [[4, -4], [8, -4], [8, -1.9e-9], [4, 0]], false],
  ['wholly outside', box(2, -2, 1, 1), SQUARE, false],
  ['covers the whole zone', box(6, -2, 6, 6), SQUARE, false],
  ['every corner inside, a notch cuts through', box(6, -1, 3, 1), NOTCHED, false],
  ['exactly fills the notch, so every corner is on the edge', box(6, -1, 1, 2), NOTCHED, false],
  ['below the notch, flush with it', box(6, -2.5, 3, 1), NOTCHED, true],
  ['every corner inside, a spike reaches in', box(6, -2, 1.5, 1.5), SPIKED, false],
  ['left of the spike tip', box(4.5, -2, 1, 1), SPIKED, true],
];
for (const [name, item, zone, expected] of CASES) test(`fit: ${name}`, () => {
  assert.equal(fitsInside(item, poly(zone)).fits, expected, 'independent calculation');
  assert.equal(product(item, zone), expected, 'product');
});

test('the calculation declines to decide an overhang at the tolerance itself', () => {
  const zone = poly([[0, -1], [2, -1], [2, 1], [0, 1]]);
  assert.equal(fitsInside(box(0.5 - 1e-9, 0, 1, 1), zone).fits, null);
  assert.equal(fitsInside(box(0.5 - 1e-8, 0, 1, 1), zone).fits, false);
  assert.equal(fitsInside(box(0.5 - 1e-12, 0, 1, 1), zone).fits, true);
});

test('the product and the calculation agree on 1,500 seeded placements, both answers well represented', () => {
  let seed = 591;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const tally = { true: 0, false: 0 };
  for (let i = 0; i < 1500; i++) {
    const zone = [SQUARE, NOTCHED, SPIKED][i % 3], yaw = i % 2 ? Math.round(random() * 720 - 360) : 90 * Math.round(random() * 8 - 4);
    const item = box(4 + random() * 4, -4 + random() * 4, 0.05 + random() * 1.5, 0.05 + random() * 1.5, yaw);
    const { fits, overhangM } = fitsInside(item, poly(zone));
    assert.notEqual(fits, null);
    assert.equal(product(item, zone), fits, JSON.stringify({ item, zone, overhangM }));
    tally[`${fits!}`]++;
  }
  assert.ok(tally.true > 200 && tally.false > 200, JSON.stringify(tally));
});

test('zones turned with the item: 2,000 placements whose overhang is known by construction', () => {
  // Reported in review of #923: the Boolean library threw on about one in five of these at 270 degrees.
  let seed = 923;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647, cm = (n: number) => Math.round(n * 100) / 100;
  const tally = { true: 0, false: 0 };
  for (let i = 0; i < 2000; i++) {
    const yaw = [0, 90, 180, 270, 360, 45, 60, -117][Math.floor(random() * 8)], over = [-1e-3, -1e-6, 0, 0, 1e-6, 1e-3][Math.floor(random() * 6)];
    const x = cm(random() * 6 - 3), z = cm(random() * 6 - 3), width = cm(0.5 + random() * 2), depth = cm(0.5 + random() * 2);
    const c = Math.cos((yaw * Math.PI) / 180), s = Math.sin((yaw * Math.PI) / 180);
    // In the item's own frame: the zone's left edge lies `over` inside the item's, its near edge is flush, and it is larger elsewhere.
    const [l, n, r, f] = [-width / 2 + over, -depth / 2, width / 2 + cm(random()), depth / 2 + cm(random())];
    const zone = [[l, n], [r, n], [r, f], [l, f]].map(([u, v]) => [x + u * c + v * s, z - u * s + v * c]);
    const item = box(x, z, width, depth, yaw), expected = over <= 0;
    assert.equal(fitsInside(item, poly(zone)).fits, expected, 'independent calculation');
    assert.equal(product(item, zone), expected, JSON.stringify({ item, zone, over }));
    tally[`${expected}`]++;
  }
  assert.ok(tally.true > 500 && tally.false > 500);
});

test('the placement that made the analysis throw is answered', () => {
  const zone = [[-2.1762624243200124, -0.6206029104747199], [-0.8312624243200123, -2.9502112466548596], [1.9313586137523466, -1.3552112466548594], [0.5863586137523465, 0.9743970895252805]];
  assert.equal(product(box(0, -1.05, 2.46, 3.04, 60), zone), true);
});

let root: string;
const write = (dir: string) => {
  for (const fixture of EQUIPMENT_FIXTURES) {
    const { scene: raw, plan, options } = authored(fixture.slice('authored-'.length)), scene = sceneSchema.parse(raw);
    mkdirSync(join(dir, fixture), { recursive: true });
    const outputs = { ...experienceHandoff(plan, scene), 'geometry-analysis.json': JSON.stringify({ version: 1, units: 'm', exhibition: analyzeExhibition(plan, scene, options) }) };
    for (const [name, text] of Object.entries(outputs)) writeFileSync(join(dir, fixture, name), text);
  }
};
before(() => { root = mkdtempSync(join(tmpdir(), 'equipment-')); write(root); });
after(() => rmSync(root, { recursive: true, force: true }));
const receipts = () => equipmentReceipts({ root, sourceRoot: SOURCE, testedSha: SHA, measuredAt: AT }) as any[];

test('the five authored fixtures pass, including one item that does not fit its zone', () => {
  const docs = receipts();
  assert.equal(docs.length, 5);
  for (const doc of docs) { assert.deepEqual(validate('domain-receipt', doc), []); assert.equal(doc.outcome, 'passed'); }
  const screen = docs.at(-1).measurements.find((m: any) => m.name === 'equipment.e-screen.in-zone');
  assert.deepEqual([screen.expected, screen.actual], [0, 0]);
});

const edit = (file: string, change: (text: string) => string) => () => {
  const path = join(root, 'authored-museum', file), text = readFileSync(path, 'utf8'), next = change(text);
  assert.notEqual(next, text, 'the control must change the file');
  writeFileSync(path, next);
};
const json = (change: (equipment: any[]) => void) => edit('geometry-analysis.json', (text) => {
  const doc = JSON.parse(text); change(doc.exhibition.equipment); return JSON.stringify(doc);
});
const CONTROLS: [string, () => void, string, string][] = [
  ['an item that does not fit is reported as fitting', json((e) => { e[1].withinAssignedZone = true; }), 'failed', 'equipment.e-screen.in-zone'],
  ['an item inside the venue is reported outside', json((e) => { e[0].withinVenue = false; }), 'failed', 'equipment.e-graphic.in-venue'],
  ['the fit answer is missing', json((e) => { e[2].withinAssignedZone = null; }), 'incomplete', 'equipment.e-speaker.in-zone'],
  ['an item is missing from the analysis', json((e) => { e.pop(); }), 'failed', 'analysis.count'],
  ['two items are swapped', json((e) => { e.reverse(); }), 'failed', 'analysis.in-order'],
  ['an item is assigned to another zone', json((e) => { e[0].zoneId = 'zone-2'; }), 'failed', 'equipment.e-graphic.object'],
  ['an item is moved 1 mm', json((e) => { e[0].position.x += 0.001; }), 'failed', 'equipment.e-graphic.placed-as-authored'],
  ['a schedule width is 1 mm out', edit('av-equipment.csv', (t) => t.replace('"3","0.1"', '"3.001","0.1"')), 'failed', 'equipment.e-screen.av.width'],
  ['width and depth are swapped', edit('installation-components.csv', (t) => t.replace('"3","0.1"', '"0.1","3"')), 'failed', 'equipment.e-screen.installation.depth'],
  ['an item is missing from the AV schedule', edit('av-equipment.csv', (t) => t.replace(/"e-speaker".*\r?\n?/, '')), 'failed', 'av.count'],
  ['a size cell is blank', edit('graphics.csv', (t) => t.replace('"2","0.05"', '"","0.05"')), 'incomplete', 'equipment.e-graphic.graphics.width'],
];
for (const [name, change, outcome, measurement] of CONTROLS) test(`control: ${name}`, (t) => {
  t.after(() => write(root));
  change();
  const doc = receipts().at(-1);
  assert.equal(doc.outcome, outcome);
  assert.notEqual(doc.measurements.find((m: any) => m.name === measurement).outcome, 'pass');
});

test('a missing fixture, a missing schedule or another column order is refused, and leaves no earlier receipt', (t) => {
  t.after(() => write(root));
  t.mock.method(console, 'log', () => {}); t.mock.method(console, 'error', () => {});
  const out = join(root, 'out'), run = () => main([root, '--out', out, '--tested-sha', SHA, '--measured-at', AT, '--source', SOURCE]);
  const receipt = join(out, 'spatial.equipment-fit.authored-museum.json');
  assert.equal(run(), 0);
  assert.equal(JSON.parse(readFileSync(receipt, 'utf8')).outcome, 'passed');
  const museumDir = join(root, 'authored-museum');
  for (const damage of [
    () => rmSync(museumDir, { recursive: true }), () => rmSync(join(museumDir, 'av-equipment.csv')),
    edit('graphics.csv', (text) => text.replace('"Width (m)","Depth (m)"', '"Depth (m)","Width (m)"')),
  ]) {
    write(root); assert.equal(run(), 0); damage(); assert.equal(run(), 2);
    assert.throws(() => readFileSync(receipt), /ENOENT/);
  }
});
