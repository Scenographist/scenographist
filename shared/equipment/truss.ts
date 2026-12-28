/** Truss tubes (#1151), with no scene imports so the native geometry can use them too. */
import type { Vec3 } from "../lens/geometry";

type Size = { width: number; height: number; depth: number };
export type Segment = [Vec3, Vec3];
/** Tube radius: 25 mm, or less on a very small section. */
export const tubeRadius = (size: Size) => Math.min(0.025, Math.min(size.width, size.depth, size.height) / 6);
const MOST_BAYS = 200;
/** Centre lines of the tubes, in the object's own frame. Every tube stays inside the object's size. */
export function trussTubes(size: Size, p: { type: "tower" | "corner" | "straight"; section: "square" | "triangle" | "flat" }): Segment[] {
  const r = tubeRadius(size), hx = size.width / 2 - r, hy = size.height / 2 - r, hz = size.depth / 2 - r;
  if (p.type === "corner") {
    const c = (i: number): Vec3 => ({ x: i & 1 ? hx : -hx, y: i & 2 ? hy : -hy, z: i & 4 ? hz : -hz });
    return Array.from({ length: 8 }, (_, i) => i).flatMap((i) => [1, 2, 4].filter((b) => !(i & b)).map((b): Segment => [c(i), c(i | b)]));
  }
  // `along` runs down the length; (a, b) are the two directions of the section.
  const tower = p.type === "tower", half = tower ? hy : hx, ha = tower ? hx : hy, hb = hz;
  const at = (t: number, [a, b]: readonly [number, number]): Vec3 => (tower ? { x: a * ha, y: t, z: b * hb } : { x: t, y: a * ha, z: b * hb });
  const chords: [number, number][] = p.section === "square" ? [[1, -1], [1, 1], [-1, 1], [-1, -1]] : p.section === "triangle" ? [[1, -1], [1, 1], [-1, 0]] : [[1, 0], [-1, 0]];
  const faces = chords.length === 2 ? [[0, 1]] : chords.map((_, i) => [i, (i + 1) % chords.length]);
  const bays = Math.max(1, Math.min(MOST_BAYS, Math.round(half / Math.max(ha, chords.length === 2 ? 0 : hb))));
  const out: Segment[] = chords.map((c) => [at(-half, c), at(half, c)]);
  for (const [i, j] of faces) {
    for (const end of [-half, half]) out.push([at(end, chords[i]), at(end, chords[j])]);
    for (let n = 0; n < bays; n++) { const t0 = -half + (2 * half * n) / bays, t1 = -half + (2 * half * (n + 1)) / bays, [u, v] = n % 2 ? [j, i] : [i, j]; out.push([at(t0, chords[u]), at(t1, chords[v])]); }
  }
  return out;
}
