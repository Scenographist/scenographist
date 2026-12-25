// Random and awkward planar CAD parts for planar_check.py. Usage: planar.ts TREE OUT.json
import { writeFileSync } from "node:fs";
const [tree, out] = process.argv.slice(2);
const { evaluatePlanarCad } = await import(`${tree}/shared/native-cad/planar.ts`);
type P = number[];
let seed = 11;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, whole = (n: number) => Math.floor(rnd() * n);
const star = (cx: number, cy: number, r0: number, r1: number, n: number): P[] => {
  const p = Array.from({ length: n }, (_, i) => { const a = (i + rnd() * .6) * 2 * Math.PI / n, r = r0 + rnd() * (r1 - r0); return [cx + r * Math.cos(a), cy + r * Math.sin(a)]; });
  if (rnd() < .5) p.reverse();
  return [...p, p[0]];
};
const rect = (x: number, y: number, w: number, h: number): P[] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]];
const scaled = (loop: P[], by: number, add = 0) => loop.map((p) => p.map((v) => v * by + add));
const tenths = (x: number, y: number, w: number, h: number) => rect(x, y, w, h).map((p) => p.map((v) => v / 10));
const plane = () => {
  const a = rnd() * 6, b = rnd() * 6;
  return { origin: [rnd() * 20, rnd() * 20, rnd() * 20], u: [Math.cos(a) * Math.cos(b), Math.sin(a) * Math.cos(b), Math.sin(b)], v: [-Math.sin(a), Math.cos(a), 0] };
};
const rows: unknown[] = [];
const add = (name: string, o: { outer: P[]; d?: number; holes?: P[][]; pocket?: P[]; depth?: number }) => {
  const spec = { version: 2, units: "m", id: "part", revision: 0, tolerance: 1e-7, workplane: plane(), extrusion: { id: "extrusion", distance: o.d ?? .4 },
    profile: { id: "outline", outer: o.outer, holes: (o.holes ?? []).map((loop, i) => ({ id: `h${i}`, loop })) }, pockets: o.pocket ? [{ id: "pocket", loop: o.pocket, depth: o.depth ?? .05 }] : [] };
  try {
    const r = evaluatePlanarCad(spec);
    rows.push({ name, spec, vertices: r.vertices, triangles: r.triangles, volume: r.volumeM3 });
  } catch (e) { rows.push({ name, spec, error: (e as Error).message }); }
};
for (let i = 0; i < 150; i++) add(`rand${i}`, { outer: star(0, 0, 3, 5, 4 + whole(20)), d: .1 + rnd(), holes: [star(1, 0, .2, .5, 4 + whole(6)), star(-1, .8, .2, .5, 4)], pocket: star(-.8, -1, .2, .5, 5) });
for (let i = 0; i < 500; i++) add(`rand-grid${i}`, { outer: tenths(0, 0, 20, 10), d: .1, holes: [tenths(1 + whole(4), 1 + whole(6), 1 + whole(3), 1 + whole(3)), tenths(9 + whole(2), 1 + whole(6), 1 + whole(3), 1 + whole(3)), tenths(15 + whole(2), 1 + whole(6), 1 + whole(2), 1 + whole(3))] });
for (let i = 0; i < 150; i++) add(`rand-big${i}`, { outer: scaled(star(0, 0, 3, 5, 4 + whole(20)), 18, 3), holes: [scaled(star(1, 0, .2, .5, 4 + whole(6)), 18, 3), scaled(star(-1, .8, .2, .5, 4), 18, 3)] });
add("issue-378", { outer: [[0, 0], [2, 0], [2, .8], [1.5, .8], [1.5, 1], [0, 1], [0, 0]], d: .1, holes: [rect(.2, .2, .3, .2)], pocket: rect(.8, .2, .4, .3) });
const panel = rect(0, 0, 2, 1);
add("crossing", { outer: [[0, 0], [1, 1], [1, 0], [0, 1], [0, 0]] });
add("open", { outer: [[0, 0], [1, 0], [1, 1], [0, 1]] });
add("deep-pocket", { outer: panel, d: .1, pocket: rect(.5, .2, .2, .2), depth: .1 });
add("hole-on-edge", { outer: panel, holes: [rect(0, .2, .2, .2)] });
add("hole-outside", { outer: panel, holes: [rect(5, 5, 1, 1)] });
add("touching-holes", { outer: panel, holes: [rect(.2, .2, .2, .2), rect(.4, .2, .2, .2)] });
add("nested-holes", { outer: panel, holes: [rect(.2, .2, .6, .6), rect(.4, .4, .1, .1)] });
writeFileSync(out, JSON.stringify(rows));
