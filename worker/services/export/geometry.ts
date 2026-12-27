/**
 * Shared geometry for the writers. Scene space is metres, right handed, Y up,
 * positions are box centres and rotation is degrees about X, then Y, then Z
 * (v' = Rz·Ry·Rx·v), matching objectBox in shared/scene.ts.
 */
import type { Scene, SceneObject } from "../../../shared/scene";
import type { WallCut } from "../../../shared/lens/games/doorways";
import type { Fidelity } from "./registry";

export type Vec3 = [number, number, number];
export type Mat3 = [Vec3, Vec3, Vec3]; // rows

/**
 * Objects drawn in geometry files: visible, not a part of another mesh, and
 * not a world (#12), which is a splat copied as its own file, never a box. A
 * cable (#1151) is a line between two objects: its box is only a handle.
 */
export function drawnObjects(scene: Scene): SceneObject[] {
  return scene.objects.filter((o) => o.visible && o.kind !== "part" && o.kind !== "world" && o.kind !== "cable");
}

export function fidelityOf(objects: Pick<SceneObject, "provenance">[]): Fidelity {
  return objects.every((o) => o.provenance === "exact") ? "exact" : "visual_only";
}

export function rotationMatrix(rot: SceneObject["rotation"]): Mat3 {
  const [ax, ay, az] = [rot.x, rot.y, rot.z].map((d) => (d * Math.PI) / 180);
  const [cx, sx, cy, sy, cz, sz] = [
    Math.cos(ax), Math.sin(ax), Math.cos(ay), Math.sin(ay), Math.cos(az), Math.sin(az),
  ];
  const rx: Mat3 = [[1, 0, 0], [0, cx, -sx], [0, sx, cx]];
  const ry: Mat3 = [[cy, 0, sy], [0, 1, 0], [-sy, 0, cy]];
  const rz: Mat3 = [[cz, -sz, 0], [sz, cz, 0], [0, 0, 1]];
  return mul(rz, mul(ry, rx));
}

export function mul(a: Mat3, b: Mat3): Mat3 {
  return [0, 1, 2].map((i) =>
    [0, 1, 2].map((j) => a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j]),
  ) as Mat3;
}

export function apply(m: Mat3, v: Vec3): Vec3 {
  return [0, 1, 2].map((i) => m[i][0] * v[0] + m[i][1] * v[1] + m[i][2] * v[2]) as Vec3;
}

/** Quaternion [x, y, z, w] for a rotation matrix (glTF node rotation). */
export function quaternion(m: Mat3): [number, number, number, number] {
  const t = m[0][0] + m[1][1] + m[2][2];
  let x: number, y: number, z: number, w: number;
  if (t > 0) {
    const s = 0.5 / Math.sqrt(t + 1);
    w = 0.25 / s;
    x = (m[2][1] - m[1][2]) * s;
    y = (m[0][2] - m[2][0]) * s;
    z = (m[1][0] - m[0][1]) * s;
  } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
    const s = 2 * Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]);
    w = (m[2][1] - m[1][2]) / s;
    x = 0.25 * s;
    y = (m[0][1] + m[1][0]) / s;
    z = (m[0][2] + m[2][0]) / s;
  } else if (m[1][1] > m[2][2]) {
    const s = 2 * Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]);
    w = (m[0][2] - m[2][0]) / s;
    x = (m[0][1] + m[1][0]) / s;
    y = 0.25 * s;
    z = (m[1][2] + m[2][1]) / s;
  } else {
    const s = 2 * Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]);
    w = (m[1][0] - m[0][1]) / s;
    x = (m[0][2] + m[2][0]) / s;
    y = (m[1][2] + m[2][1]) / s;
    z = 0.25 * s;
  }
  return [x, y, z, w];
}

/** The eight corners of an object's box in scene space. */
export function boxCorners(o: Pick<SceneObject, "position" | "size" | "rotation">): Vec3[] {
  const m = rotationMatrix(o.rotation);
  const h: Vec3 = [o.size.width / 2, o.size.height / 2, o.size.depth / 2];
  const corners: Vec3[] = [];
  for (const sx of [-1, 1])
    for (const sy of [-1, 1])
      for (const sz of [-1, 1]) {
        const r = apply(m, [sx * h[0], sy * h[1], sz * h[2]]);
        corners.push([o.position.x + r[0], o.position.y + r[1], o.position.z + r[2]]);
      }
  return corners;
}

/** Corner indices (into boxCorners) of the six quads of a box. */
export const BOX_FACES: [number, number, number, number][] = [
  [0, 1, 3, 2], // -x
  [4, 6, 7, 5], // +x
  [0, 4, 5, 1], // -y
  [2, 3, 7, 6], // +y
  [0, 2, 6, 4], // -z
  [1, 5, 7, 3], // +z
];

/** Grid cells above which a wall is written in strips: the grid grows with the square of the openings. */
const MAX_GRID_CELLS = 4096;

/**
 * The faces of a wall box with its openings cut out, in the unit cube's frame,
 * wound outwards, each with three or four corners. Neighbouring faces share
 * whole edges, so the wall is closed.
 */
export function cutWallFaces({ along, s, y, solid }: WallCut): { corners: Vec3[]; normal: Vec3 }[] {
  const S = s.length - 1, Y = y.length - 1;
  const u = s.map((v) => v / (s[S] - s[0])), v = y.map((h) => h / (y[Y] - y[0]));
  const faces: { corners: Vec3[]; normal: Vec3 }[] = [];
  const filled = (i: number, j: number) => i >= 0 && i < S && j >= 0 && j < Y && solid[i][j];
  // Corners are (along, up, across); a wall along z swaps two axes, which reverses the winding.
  const place = ([a, h, c]: number[]): Vec3 => (along === "x" ? [a, h, c] : [c, h, a]);
  const face = (corners: number[][], n: number[]) =>
    faces.push({ corners: (along === "x" ? corners : [...corners].reverse()).map(place), normal: place(n) });
  if (S * Y > MAX_GRID_CELLS) {
    // Neighbouring columns that are the same become one, and each is cut into the runs that are still wall.
    const columns: { from: number; to: number; runs: [number, number][] }[] = [];
    for (let i = 0; i < S; i++) {
      const last = columns[columns.length - 1];
      if (last && solid[i].every((c, j) => c === solid[last.from][j])) { last.to = i + 1; continue; }
      const runs: [number, number][] = [];
      solid[i].forEach((c, j) => { if (c) { if (j && solid[i][j - 1]) runs[runs.length - 1][1] = j + 1; else runs.push([j, j + 1]); } });
      columns.push({ from: i, to: i + 1, runs });
    }
    // Both sides of the line between two columns get the same points on it, or the wall would have cracks.
    const lines = [...columns, null].map((c, k) => Array.from(new Set([...(columns[k - 1]?.runs ?? []), ...(c?.runs ?? [])].flat())).sort((a, b) => a - b));
    const h = 0.5;
    columns.forEach(({ from, to, runs }, k) => {
      const a = u[from], b = u[to];
      for (const [low, high] of runs) {
        const left = lines[k].filter((j) => j >= low && j <= high), right = lines[k + 1].filter((j) => j >= low && j <= high);
        for (let l = 0, r = 0; l + 1 < left.length || r + 1 < right.length; ) {
          const nl = left[l + 1] ?? Infinity, nr = right[r + 1] ?? Infinity;
          const ring = [[a, v[left[l]]], [b, v[right[r]]]];
          if (nr <= nl) ring.push([b, v[nr]]), r++;
          if (nl <= nr) ring.push([a, v[nl]]), l++;
          face(ring.map(([x, z]) => [x, z, h]), [0, 0, 1]);
          face([...ring].reverse().map(([x, z]) => [x, z, -h]), [0, 0, -1]);
        }
        right.slice(1).forEach((j, n) => { if (!filled(to, right[n])) face([[b, v[right[n]], h], [b, v[right[n]], -h], [b, v[j], -h], [b, v[j], h]], [1, 0, 0]); });
        left.slice(1).forEach((j, n) => { if (!filled(from - 1, left[n])) face([[a, v[left[n]], -h], [a, v[left[n]], h], [a, v[j], h], [a, v[j], -h]], [-1, 0, 0]); });
        face([[a, v[high], h], [b, v[high], h], [b, v[high], -h], [a, v[high], -h]], [0, 1, 0]);
        face([[a, v[low], -h], [b, v[low], -h], [b, v[low], h], [a, v[low], h]], [0, -1, 0]);
      }
    });
    return faces;
  }
  for (let i = 0; i < S; i++) for (let j = 0; j < Y; j++) {
    if (!solid[i][j]) continue;
    const [a, b, d, e] = [u[i], u[i + 1], v[j], v[j + 1]], h = 0.5;
    face([[a, d, h], [b, d, h], [b, e, h], [a, e, h]], [0, 0, 1]);
    face([[b, d, -h], [a, d, -h], [a, e, -h], [b, e, -h]], [0, 0, -1]);
    if (!filled(i + 1, j)) face([[b, d, h], [b, d, -h], [b, e, -h], [b, e, h]], [1, 0, 0]);
    if (!filled(i - 1, j)) face([[a, d, -h], [a, d, h], [a, e, h], [a, e, -h]], [-1, 0, 0]);
    if (!filled(i, j + 1)) face([[a, e, h], [b, e, h], [b, e, -h], [a, e, -h]], [0, 1, 0]);
    if (!filled(i, j - 1)) face([[a, d, -h], [b, d, -h], [b, d, h], [a, d, h]], [0, -1, 0]);
  }
  return faces;
}

/** Scene (Y up) to Z-up CAD/BIM space: (x, y, z) -> (x, -z, y). Proper rotation. */
export function toZUp(v: Vec3): Vec3 {
  return [v[0], -v[2], v[1]];
}

export function num(v: number, digits = 6): string {
  const s = (Math.abs(v) < 1e-12 ? 0 : v).toFixed(digits);
  return s.replace(/\.?0+$/, "") || "0";
}
