// Random and awkward round CAD parts for round_check.py. Usage: round.ts TREE OUT.json
import { writeFileSync } from "node:fs";
const [tree, out] = process.argv.slice(2);
const { evaluateAnalyticCad } = await import(`${tree}/shared/native-cad/analytic.ts`);
let seed = 23;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647, between = (a: number, b: number) => a + rnd() * (b - a);
const plane = (reach = 20) => {
  const a = rnd() * 6, b = rnd() * 6, at = () => between(-reach, reach);
  return { origin: [at(), at(), at()], u: [Math.cos(a) * Math.cos(b), Math.sin(a) * Math.cos(b), Math.sin(b)], v: [-Math.sin(a), Math.cos(a), 0] };
};
const rows: unknown[] = [];
const run = (spec: unknown) => {
  const { vertices, triangles, featureByTriangle, volumeM3, surfaceAreaM2, centroid, featureIds, tessellation } = evaluateAnalyticCad(spec);
  return { vertices, triangles, featureByTriangle, volumeM3, surfaceAreaM2, centroid, featureIds, segments: tessellation.segments };
};
const add = (name: string, shape: object, more: object = {}) => {
  const spec = { version: 3, units: "m", id: "part", revision: 0, tolerance: 1e-7, chordError: 1e-3, maximumSegments: 4096, workplane: plane(), ...shape, ...more };
  try { rows.push({ name, spec, ...run(spec) }); } catch (e) { rows.push({ name, spec, error: (e as Error).message }); }
};
const plate = (width: number, height: number, thickness: number, x: number, y: number, radius: number, id = "bore") => ({ kind: "plate-bore", width, height, thickness, bore: { id, center: [x, y], radius } });
for (let i = 0; i < 150; i++) add(`cylinder${i}`, { kind: "cylinder", radius: between(.005, 4), height: between(.005, 6) }, { chordError: 10 ** between(-5, -2) });
for (let i = 0; i < 300; i++) {
  const w = between(.1, 6), h = between(.1, 6), r = between(.03, .48) * Math.min(w, h), gap = 10 ** between(-5, 0);
  // The hole is anywhere it fits, and often within a hair of an edge or a corner.
  const near = (half: number) => { const room = half - r; return (rnd() < .5 ? -1 : 1) * Math.max(0, rnd() < .5 ? room - gap : rnd() * room - 1e-5); };
  add(`plate${i}`, plate(w, h, between(.002, .5), near(w / 2), near(h / 2), r), { chordError: 10 ** between(-5, -1.5) });
}
// Rays from the hole pass exactly through the corners: the case that can lose or double a corner.
for (const chordError of [.05, .02, .01, .004, .001, .0001]) for (const [x, y] of [[0, 0], [.1, .1], [-.1, .1]]) add(`corner-ray${x},${y},${chordError}`, plate(1, 1, .1, x, y, .2), { chordError });
// The same part turned and moved as far as a part's own plane may go, 100 m.
for (let i = 0; i < 40; i++) add(`far${i}`, plate(2, 1, .1, .3, -.1, .2), { workplane: plane(100) });
// Editing the radius, the thickness or the position keeps both feature names.
for (const [i, s] of [plate(2, 1, .1, 0, 0, .2), plate(2, 1, .1, 0, 0, .3), plate(2, 1, .2, .4, 0, .3)].entries()) add(`edit${i}`, s, { revision: i });
add("exact-plate", plate(.5, .4, .02, 0, 0, .01));
add("refuse-tangent", plate(2, 1, .1, 0, .3, .2));
add("refuse-inside-tolerance", plate(2, 1, .1, 0, .3 - 5e-8, .2));
add("refuse-crossing", plate(2, 1, .1, .95, 0, .2));
add("refuse-outside", plate(2, 1, .1, 5, 0, .2));
add("refuse-larger", plate(2, 1, .1, 0, 0, 3));
add("refuse-zero-radius", plate(2, 1, .1, 0, 0, 0));
add("refuse-not-a-number", plate(2, 1, .1, 0, 0, Number.NaN));
add("refuse-same-name", plate(2, 1, .1, 0, 0, .2, "part"));
add("refuse-millimetres", plate(2, 1, .1, 0, 0, .2), { units: "mm" });
add("refuse-skewed-plane", plate(2, 1, .1, 0, 0, .2), { workplane: { origin: [0, 0, 0], u: [1, 0, 0], v: [.1, 1, 0] } });
add("refuse-too-far", plate(2, 1, .1, 0, 0, .2), { workplane: { origin: [101, 0, 0], u: [1, 0, 0], v: [0, 1, 0] } });
add("refuse-too-few-segments", { kind: "cylinder", radius: 4, height: 1 }, { chordError: 1e-6, maximumSegments: 100 });
writeFileSync(out, JSON.stringify(rows));
