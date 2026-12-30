/** Random walls for random_walls_check.py: node --import tsx random_walls.ts TREE OUT. Same walls on every run. */
import { mkdirSync, writeFileSync } from "node:fs";
const [tree, out] = process.argv.slice(2), load = (p: string) => import(`${tree}/${p}`); mkdirSync(out, { recursive: true });
const { writeDxf } = await load("worker/services/export/dxf.ts");
const { writeLayoutGlb } = await load("worker/services/export/glb.ts");
const { writeLayoutUsda } = await load("worker/services/export/usda.ts");
let seed = 20261226;
const rnd = (a = 0, b = 1) => { seed = (seed * 48271) % 2147483647; return a + (b - a) * seed / 2147483647; };
const base: any = { params: {}, visible: true, locked: false, provenance: "exact", asset: null, parentId: null, color: null, materialId: null, material: "timber", label: "" };
const rot = (r: any, v: number[]) => { const d = Math.PI / 180, [cx, sx, cy, sy, cz, sz] = [Math.cos(r.x*d), Math.sin(r.x*d), Math.cos(r.y*d), Math.sin(r.y*d), Math.cos(r.z*d), Math.sin(r.z*d)];
  let [x, y, z] = v; [y, z] = [cx*y - sx*z, sx*y + cx*z]; [x, z] = [cy*x + sy*z, -sy*x + cy*z]; [x, y] = [cz*x - sz*y, sz*x + cz*y]; return [x, y, z]; };
for (let k = 0; k < 24; k++) {
  const W = rnd(20, 200), H = rnd(5, 50), T = rnd(0.1, 0.6), n = [3, 20, 60, 120, 300, 499][k % 6], alongZ = k % 2 === 1;
  const rotation = k % 3 ? { x: rnd(-180, 180), y: rnd(-180, 180), z: rnd(-180, 180) } : { x: 0, y: 0, z: 0 };
  const position = { x: rnd(-50, 50), y: rnd(0, 30), z: rnd(-50, 50) };
  const wall = { ...base, id: "wall", name: "Wall", kind: "wall", size: alongZ ? { width: T, height: H, depth: W } : { width: W, height: H, depth: T }, position, rotation };
  // Anywhere, overlapping each other and running past the edges.
  const windows = Array.from({ length: n }, (_, i) => { const s = rnd(-W/2 - 1, W/2 + 1), y = rnd(-H/2 - 1, H/2 + 1), w = rnd(0.2, 4), h = rnd(0.2, 3), p = rot(rotation, alongZ ? [0, y, s] : [s, y, 0]);
    return { ...base, id: `w${i}`, name: `W${i}`, kind: "opening", parentId: "wall", params: { type: i % 4 ? "window" : "door" }, size: alongZ ? { width: T, height: h, depth: w } : { width: w, height: h, depth: T }, rotation, position: { x: position.x + p[0], y: position.y + p[1], z: position.z + p[2] }, rect: [s - w/2, y - h/2, s + w/2, y + h/2] }; });
  const scene: any = { id: "s", projectId: "p", title: "Walls", discipline: "interior", revision: 1, bounds: { width: 300, depth: 300, height: 100 }, settings: {}, objects: [wall, ...windows] };
  writeFileSync(`${out}/${k}.json`, JSON.stringify({ W, H, T, n, alongZ, position, rotation, rects: windows.map((w) => w.rect) }));
  writeFileSync(`${out}/${k}.glb`, writeLayoutGlb(scene, true, "openings")); writeFileSync(`${out}/${k}.dxf`, writeDxf(scene, true)); writeFileSync(`${out}/${k}.usda`, writeLayoutUsda(scene, false, true));
}
console.log("24 walls");
