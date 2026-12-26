/**
 * Generated planar parts for the CAD evaluator (#378): valid shapes that are hard to triangulate, and
 * input that has to be refused. The same seed always gives the same parts. Nothing here knows the
 * evaluator's answer: `valid` follows from how the part was drawn, and the areas are checked elsewhere.
 *
 *   npx tsx scripts/native-cad/planar-corpus.ts out.json 400
 *   python scripts/native-cad/judge-planar-corpus.py out.json      # needs shapely
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { evaluatePlanarCad, type PlanarCad } from "../../shared/native-cad/planar";

type P = [number, number];
export type PlanarCase = { family: string; valid: boolean; spec: PlanarCad };

const close = (loop: P[]): P[] => [...loop, loop[0]].map(([x, y]) => [x, y]);
const rect = (x: number, y: number, w: number, h: number): P[] => [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
const turned = (loop: P[], a: number, cx: number, cy: number): P[] =>
  loop.map(([x, y]) => [cx + (x - cx) * Math.cos(a) - (y - cy) * Math.sin(a), cy + (x - cx) * Math.sin(a) + (y - cy) * Math.cos(a)]);
const ring = (cx: number, cy: number, r: number, n: number, inner: number): P[] =>
  Array.from({ length: n }, (_, i) => { const a = (2 * Math.PI * i) / n, q = i % 2 ? r : r * inner; return [cx + q * Math.cos(a), cy + q * Math.sin(a)]; });
const flat: PlanarCad["workplane"] = { origin: [0, 0, 0], u: [1, 0, 0], v: [0, 1, 0] };

type Options = { tolerance?: number; workplane?: PlanarCad["workplane"]; thickness?: number; pockets?: P[][] };
const part = (outer: P[], holes: P[][] = [], o: Options = {}): PlanarCad => ({
  version: 2, units: "m", id: "part", revision: 0, tolerance: o.tolerance ?? 1e-7, workplane: o.workplane ?? flat,
  profile: { id: "outline", outer: close(outer), holes: holes.map((loop, i) => ({ id: `hole-${i}`, loop: close(loop) })) },
  extrusion: { id: "thickness", distance: o.thickness ?? 0.1 },
  pockets: (o.pockets ?? []).map((loop, i) => ({ id: `pocket-${i}`, loop: close(loop), depth: 0.03 })),
});

/** Input that has to be refused at any size `m`, in metres. */
const refused = (m: number): Record<string, PlanarCad> => {
  const at = (loop: P[]): P[] => loop.map(([x, y]) => [x * m, y * m]);
  const panel = at(rect(0, 0, 1, 1)), hole = (x: number, y: number, w: number, h: number) => at(rect(x, y, w, h));
  const open = part(panel);
  open.profile.outer.pop();
  return {
    "crossed outline": part(at([[0, 0], [1, 1], [1, 0], [0, 1]])),
    "repeated corner": part(at([[0, 0], [1, 0], [1, 0], [1, 1], [0, 1]])),
    "corners in one line": part(at([[0, 0], [1, 0], [2, 0]])),
    "triangle thinner than the tolerance": part(at([[0, 0], [1, 0], [0.5, 1e-16]])),
    "strip thinner than the tolerance": part([[0, 0], [m, 0], [m, 5e-8], [0, 5e-8]]),
    "outline pinched to one corner": part(at([[0, 0], [1, 1], [2, 0], [2, 2], [1, 1], [0, 2]])),
    "outline touching its own edge": part(at([[0, 0], [2, 0], [2, 2], [1, 0], [0, 2]])),
    "sharp spike": part(at([[0, 0], [1, 0], [1, 1], [0.5, 1], [0.5, 9], [0.5 - 1e-12, 1], [0, 1]])),
    "millimetres": { ...part(panel), units: "mm" as "m" },
    "edge that folds back": part(at([[0, 0], [2, 0], [2, 1], [2, 2], [2, 1], [0, 1]])),
    "opening outside": part(panel, [hole(1.2, 0.2, 0.1, 0.1)]),
    "opening across the edge": part(panel, [hole(0.9, 0.4, 0.3, 0.1)]),
    "opening on the edge": part(panel, [hole(0.5, 0, 0.1, 0.1)]),
    "opening inside an opening": part(panel, [hole(0.2, 0.2, 0.6, 0.6), hole(0.4, 0.4, 0.1, 0.1)]),
    "the same opening twice": part(panel, [hole(0.2, 0.2, 0.2, 0.2), hole(0.2, 0.2, 0.2, 0.2)]),
    "outline left open": open,
    "pocket as deep as the part": { ...part(panel), pockets: [{ id: "pocket", loop: close(hole(0.2, 0.2, 0.1, 0.1)), depth: 0.1 }] },
    "skewed workplane": part(panel, [], { workplane: { origin: [0, 0, 0], u: [1, 0, 0], v: [0.1, 1, 0] } }),
    "coordinate that is not a number": part([[0, 0], [NaN, 0], [1, 1]]),
    "beyond 100 m": part(rect(100, 0, m, 1)),
    "repeated identity": { ...part(panel), extrusion: { id: "outline", distance: 0.1 } },
  };
};

export function planarCorpus(count: number, seed = 20261225): PlanarCase[] {
  let state = seed;
  const random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32; };
  const pick = (a: number, b: number) => a + (b - a) * random();
  const star = (cx: number, cy: number, r: number, n: number): P[] => {
    const from = pick(0, 6.28);
    return Array.from({ length: n }, (_, i) => { const a = from + ((i + pick(-0.3, 0.3)) * 2 * Math.PI) / n, q = r * pick(0.55, 1); return [cx + q * Math.cos(a), cy + q * Math.sin(a)]; });
  };
  const plane = (far: number): PlanarCad["workplane"] => {
    const a = pick(-3, 3), b = pick(-1.5, 1.5);
    return { origin: [pick(-far, far), pick(-far, far), pick(-far, far)], u: [Math.cos(a), Math.sin(a), 0], v: [-Math.sin(a) * Math.cos(b), Math.cos(a) * Math.cos(b), Math.sin(b)] };
  };
  const eitherWay = (loop: P[]) => (random() < 0.5 ? [...loop].reverse() : loop);
  const cases: PlanarCase[] = [];
  const add = (family: string, valid: boolean, spec: PlanarCad) => cases.push({ family, valid, spec });
  for (let i = 0; i < count; i++) {
    // Corners a millimetre to a picometre off a straight edge, or off it by rounding alone.
    const off = random() < 0.2 ? 0 : 10 ** pick(-12, -3) * (random() < 0.5 ? -1 : 1), a = pick(0, 1.5);
    add("nearly collinear", true, part(
      turned([[0, 0], [pick(0.3, 0.9), off], [pick(1.1, 1.7), -off], [2, 0], [2, 1], [pick(0.8, 1.2), 1 + off], [0, 1]], a, 1, 0.5),
      [turned([[0.5, 0.3], [0.8, 0.3 + off], [1.2, 0.3], [1.2, 0.7], [0.5, 0.7]], a, 1, 0.5)]));

    // Two to five openings, each web a little wider than the tolerance; then one a little narrower.
    const tolerance = [1e-7, 1e-6, 1e-5, 1e-4, 1e-3][i % 5], web = tolerance * pick(1.05, 4), lean = i % 2 ? pick(0, 1.5) : 0;
    add("narrow webs", true, part(rect(-1, -1, 4, 3), Array.from({ length: 2 + (i % 4) }, (_, k) => turned(rect(k * (0.2 + web), 0, 0.2, 0.5), lean, 0.5, 0.3)), { tolerance }));
    add("webs under the tolerance", false, part(rect(-1, -1, 4, 3), [rect(0, 0, 0.2, 0.5), rect(0.2 + tolerance * pick(0, 0.9), 0, 0.2, 0.5)], { tolerance }));

    // Two halves joined by a neck, a slot cut into an edge, and a spike: wider than the tolerance builds, narrower is refused.
    for (const [valid, w] of [[true, tolerance * pick(1.05, 4)], [false, tolerance * pick(0, 0.95)]] as const) {
      const h = w / 2, name = valid ? "narrow necks" : "necks under the tolerance";
      const drawn: P[][] = [
        [[0, 0], [1, 0], [1, 0.5 - h], [2, 0.5 - h], [2, 0], [3, 0], [3, 1], [2, 1], [2, 0.5 + h], [1, 0.5 + h], [1, 1], [0, 1]],
        [[0, 0], [1 - h, 0], [1 - h, 0.7], [1 + h, 0.7], [1 + h, 0], [2, 0], [2, 1], [0, 1]],
        // The spike's far end is w across; its sides are never closer than that to anything but each other.
        [[0, 0], [2, 0], [2, 1], [1 + h, 1], [1 + h, 1.6], [1 - h, 1.6], [1 - h, 1], [0, 1]],
      ];
      // Whole-axis drawings, so the drawn width is the real one and rounding cannot decide the answer.
      add(name, valid, part(drawn[i % 3], [], { tolerance }));
      add(name, valid, part(rect(-1, -1, 5, 4), [drawn[(i + 1) % 3]], { tolerance }));
    }

    // Up to eight slanted openings and pockets.
    const cuts: P[][] = [];
    for (let k = 0; k < 8; k++) if (random() < 0.75) {
      const cx = 0.25 + 0.5 * (k % 4), cy = 0.25 + 0.5 * (k >> 2);
      cuts.push(random() < 0.5 ? star(cx, cy, 0.22, 3 + Math.floor(random() * 5)) : turned(rect(cx - 0.12, cy - 0.1, 0.24, 0.2), pick(0, 3), cx, cy));
    }
    const through = Math.floor(random() * (cuts.length + 1));
    add("slanted openings", true, part(random() < 0.5 ? rect(0, 0, 2, 1) : [[-0.2, 0], [2, -0.1], [2.3, 1], [0, 1.2]], cuts.slice(0, through), { pockets: cuts.slice(through) }));

    // Diamonds on a 5 cm grid, so an opening's edge often points straight at another corner.
    const diamonds: P[][] = [], step = (from: number, to: number) => from + Math.floor(random() * (to - from + 1));
    for (let k = 0; k < 1 + (i % 3); k++) {
      const rx = step(1, 9), ry = step(1, 9), cx = 20 * k + step(rx + 1, 19 - rx), cy = step(ry + 1, 19 - ry);
      diamonds.push([[cx - rx, cy], [cx, cy - ry], [cx + rx, cy], [cx, cy + ry]].map(([x, y]) => [x / 20, y / 20]));
    }
    add("edges aimed at corners", true, part(rect(0, 0, 1 + (i % 3), 1), diamonds));

    add("either winding", true, part(eitherWay(star(0, 0, 1, 12)), [eitherWay(rect(-0.2, -0.2, 0.15, 0.3)), eitherWay(star(0.2, 0.05, 0.12, 6))]));

    // Drawn up to 99 m from the sketch origin, on a turned plane up to 100 m away.
    const x = pick(-97, 97), y = pick(-97, 97);
    add("far from the origin", true, part(star(x, y, 2, 14), [star(x - 0.4, y, 0.3, 6), star(x + 0.45, y + 0.1, 0.3, 7)], { workplane: plane(100) }));
    const sx = pick(90, 98), sy = pick(90, 98);
    add("small and far away", true, part(turned(rect(sx, sy, 0.02, 0.01), a, sx, sy), [turned(rect(sx + 0.004, sy + 0.003, 0.004, 0.003), a, sx, sy)], { thickness: 0.002, tolerance: 1e-9, workplane: plane(100) }));

    const teeth = 6 + (i % 9), comb: P[] = [[0, 0], [teeth, 0]];
    for (let k = teeth - 1; k >= 0; k--) comb.push([k + 0.9, 1], [k + 0.5, pick(0.02, 0.2)], [k + 0.1, 1]);
    add("combs", true, part(comb));

    if (i < 40) for (const [why, spec] of Object.entries(refused(pick(0.01, 40)))) add(`refused: ${why}`, false, spec);
  }
  // Up to the 512-corner limit, then past it.
  for (const [corners, holes] of [[16, 1], [32, 2], [64, 2], [64, 4], [64, 6]])
    add("largest parts", true, part(ring(0, 0, 10, corners, 0.95), Array.from({ length: holes }, (_, i) => ring(5 * Math.cos((i * 2 * Math.PI) / holes), 5 * Math.sin((i * 2 * Math.PI) / holes), 1.5, corners, 0.5))));
  add("refused: more than 512 corners", false, part(ring(0, 0, 10, 64, 0.95), Array.from({ length: 8 }, (_, i) => ring(6 * Math.cos((i * Math.PI) / 4), 6 * Math.sin((i * Math.PI) / 4), 1.5, 64, 0.5))));
  return cases;
}

export type PlanarOutcome = { error: string } | { part: ReturnType<typeof evaluatePlanarCad> };
export function evaluateCase(spec: PlanarCad): PlanarOutcome {
  try { return { part: evaluatePlanarCad(spec) }; } catch (error) {
    const issues = (error as { issues?: { message: string }[] }).issues;
    return { error: issues ? `schema: ${issues[0].message}` : (error as Error).message };
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rows = planarCorpus(Number(process.argv[3] ?? 400)).map((item) => {
    const from = performance.now(), first = evaluateCase(item.spec), ms = performance.now() - from, second = evaluateCase(item.spec);
    const built = "part" in first ? first.part : null;
    return { ...item, ms, repeats: JSON.stringify(first) === JSON.stringify(second), error: "error" in first ? first.error : null,
      vertices: built?.vertices, triangles: built?.triangles, volume: built?.volumeM3, area: built?.surfaceAreaM2, bounds: built?.bounds };
  });
  writeFileSync(process.argv[2], JSON.stringify(rows));
  console.log(`${rows.length} parts written to ${process.argv[2]}`);
}
