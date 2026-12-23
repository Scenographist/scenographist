/**
 * Synthetic Blender readbacks for the check_blender.py tests (#481, #482).
 *
 *   npx tsx scripts/receiving/blender-synthetic-readbacks.ts <export-fixtures>/contracts <out dir>
 *   npx tsx scripts/receiving/blender-synthetic-readbacks.ts --check <export-fixtures>/contracts
 *   npx tsx scripts/receiving/blender-synthetic-readbacks.ts --rotated-ramp-input <out dir>
 *
 * NOT a Blender run. Blender is not available where the checker's tests run,
 * so this emulates what blender_readback.py dumps, in the same JSON shape,
 * from the bytes the production contributors wrote into contracts/:
 *   - glTF: each node's POSITION accessor through the node's scale, rotation
 *     and translation, then Y-up to Blender's Z-up as (x, -z, y);
 *   - DXF: the 3DFACE corners of each layer as one mesh per layer (already
 *     Z-up metres);
 *   - USD: each layout Cube through its scale, rotateXYZ and translate,
 *     centimetres to metres, Y-up to Z-up; lights, cameras and asset Xforms
 *     as objects at their translation (their rotation is not emulated).
 * Nothing here reads the scene document, so the checker's expectation (which
 * comes only from the scene document) and these vertices meet from two sides.
 * Every dump is marked `"synthetic"`; the checker carries the mark into its
 * record, so a record made from these can never read as a receiver run.
 *
 * Besides the six reference imports, `rotated-ramp/` holds one collision
 * readback of a ramp turned about all three axes, written by the production
 * writeCollisionGlb, with the scene it came from. --rotated-ramp-input writes
 * that same scene and its GLB for a real Blender import.
 *
 * --check regenerates in memory and fails if the committed copies under
 * scripts/receiving/fixtures/blender/ differ (a writer changed; regenerate).
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Scene, SceneObject } from "../../shared/scene";
import { writeCollisionGlb } from "../../worker/services/export/collision";
import { apply, rotationMatrix, type Vec3 } from "../../worker/services/export/geometry";

const MARK = "emulated importer (scripts/receiving/blender-synthetic-readbacks.ts); not a Blender run";
const TOOLS = {
  blender4: { version: "4.0.2", build: { hash: "synthetic", platform: "synthetic" } },
  blender5: { version: "5.3.1", build: { hash: "synthetic", platform: "synthetic" } },
} as const;

const round = (v: number) => {
  const r = Math.round(v * 1e6) / 1e6;
  return r === 0 ? 0 : r;
};
const zUp = (v: Vec3): Vec3 => [v[0], -v[2], v[1]];
/** Unique rounded vertices, sorted as Python sorts tuples. */
function unique(points: Vec3[]): Vec3[] {
  const seen = new Map<string, Vec3>();
  for (const p of points) {
    const r = p.map(round) as Vec3;
    seen.set(r.join(","), r);
  }
  return [...seen.values()].sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
}
const at = (t: Vec3) => [[1, 0, 0, round(t[0])], [0, 1, 0, round(t[1])], [0, 0, 1, round(t[2])], [0, 0, 0, 1]];

interface Dumped {
  name: string;
  type: string;
  parent: string | null;
  properties: Record<string, unknown>;
  materials: string[];
  matrixWorld: number[][];
  vertices?: Vec3[];
  faces?: number;
}

/** Blender keeps object names unique: a second "X" becomes "X.001". */
function namer() {
  const used = new Map<string, number>();
  return (name: string) => {
    const n = used.get(name) ?? 0;
    used.set(name, n + 1);
    return n === 0 ? name : `${name}.${String(n).padStart(3, "0")}`;
  };
}

function quatRotate(q: number[], v: Vec3): Vec3 {
  const [x, y, z, w] = q;
  // v + 2w(u × v) + 2u × (u × v), u = (x, y, z)
  const c1: Vec3 = [y * v[2] - z * v[1], z * v[0] - x * v[2], x * v[1] - y * v[0]];
  const c2: Vec3 = [y * c1[2] - z * c1[1], z * c1[0] - x * c1[2], x * c1[1] - y * c1[0]];
  return [v[0] + 2 * (w * c1[0] + c2[0]), v[1] + 2 * (w * c1[1] + c2[1]), v[2] + 2 * (w * c1[2] + c2[2])];
}

function glbObjects(glb: Uint8Array): Dumped[] {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error("Not a GLB");
  const jsonLength = view.getUint32(12, true);
  const gltf = JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + jsonLength)));
  const binStart = 20 + jsonLength + 8;
  const positions = (accessor: number): Vec3[] => {
    const a = gltf.accessors[accessor];
    const bv = gltf.bufferViews[a.bufferView];
    if (a.componentType !== 5126 || a.type !== "VEC3") throw new Error("POSITION must be float VEC3");
    const start = binStart + (bv.byteOffset ?? 0) + (a.byteOffset ?? 0);
    return Array.from({ length: a.count }, (_, i) =>
      [0, 1, 2].map((k) => view.getFloat32(start + (i * 3 + k) * 4, true)) as Vec3);
  };
  const name = namer();
  return gltf.nodes.map((node: any): Dumped => {
    const mesh = gltf.meshes[node.mesh];
    const primitive = mesh.primitives[0];
    const local = positions(primitive.attributes.POSITION);
    const s = node.scale ?? [1, 1, 1], q = node.rotation ?? [0, 0, 0, 1], t = node.translation ?? [0, 0, 0];
    const world = local.map((p) => {
      const r = quatRotate(q, [p[0] * s[0], p[1] * s[1], p[2] * s[2]]);
      return zUp([r[0] + t[0], r[1] + t[1], r[2] + t[2]]);
    });
    const count = primitive.indices === undefined ? local.length : gltf.accessors[primitive.indices].count;
    return {
      name: name(node.name),
      type: "MESH",
      parent: null,
      // Extras arrive as custom properties; a null has no ID-property form.
      properties: Object.fromEntries(Object.entries(node.extras ?? {}).filter(([, v]) => v !== null)),
      materials: primitive.material === undefined ? [] : [gltf.materials[primitive.material].name],
      matrixWorld: at(zUp(t)),
      vertices: unique(world),
      faces: count / 3,
    };
  });
}

function dxfObjects(text: string): Dumped[] {
  const lines = text.split("\n");
  const layers = new Map<string, Vec3[]>();
  let layer: string | null = null, inFace = false;
  const point: Record<number, number> = {};
  const flush = () => {
    if (inFace && layer !== null) {
      const list = layers.get(layer) ?? [];
      for (let k = 0; k < 4; k++) list.push([point[10 + k], point[20 + k], point[30 + k]]);
      layers.set(layer, list);
    }
    inFace = false;
    layer = null;
  };
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i]), value = lines[i + 1];
    if (code === 0) {
      flush();
      inFace = value === "3DFACE";
    } else if (inFace && code === 8) layer = value;
    else if (inFace && code >= 10 && code <= 33) point[code] = Number(value);
  }
  flush();
  return [...layers].map(([name, points]): Dumped => ({
    name: `${name}_mesh`,
    type: "MESH",
    parent: null,
    properties: {},
    materials: [],
    matrixWorld: at([0, 0, 0]),
    vertices: unique(points),
    faces: points.length / 4,
  }));
}

/** The prims of one of the writer's layers: `def <Type> "<name>"` with xformOps. */
function usdPrims(text: string) {
  const metres = Number(/metersPerUnit = ([\d.]+)/.exec(text)![1]);
  const scope = /def Scope "(\w+)"/.exec(text)?.[1] ?? null;
  const prims: { type: string; name: string; scope: string | null; t: Vec3; r: Vec3; s: Vec3 }[] = [];
  const triple = (body: string, op: string, fallback: Vec3): Vec3 => {
    const m = new RegExp(`xformOp:${op} = \\(([^)]*)\\)`).exec(body);
    return m ? (m[1].split(",").map(Number) as Vec3) : fallback;
  };
  const re = /def (Cube|SphereLight|Camera|Xform) "(\w+)"[^{]*\{([^}]*)\}/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[2] === "Scene") { re.lastIndex = m.index + 10; continue; }
    const t = triple(m[3], "translate", [0, 0, 0]).map((v) => v * metres) as Vec3;
    const s = triple(m[3], "scale", [1, 1, 1]).map((v) => v * metres) as Vec3;
    prims.push({ type: m[1], name: m[2], scope, t, r: triple(m[3], "rotateXYZ", [0, 0, 0]), s });
  }
  return prims;
}

function usdObjects(layers: string[]): Dumped[] {
  const name = namer();
  const out: Dumped[] = [{ name: name("Scene"), type: "EMPTY", parent: null, properties: {}, materials: [], matrixWorld: at([0, 0, 0]) }];
  for (const text of layers) {
    const prims = usdPrims(text);
    const scope = prims[0]?.scope;
    if (scope) out.push({ name: name(scope), type: "EMPTY", parent: "Scene", properties: {}, materials: [], matrixWorld: at([0, 0, 0]) });
    for (const p of prims) {
      const base = { parent: p.scope, properties: {}, materials: [], matrixWorld: at(zUp(p.t)) };
      if (p.type !== "Cube") {
        out.push({ name: name(p.name), type: { SphereLight: "LIGHT", Camera: "CAMERA", Xform: "EMPTY" }[p.type]!, ...base });
        continue;
      }
      // xformOpOrder translate, rotateXYZ, scale: scale first, then X, Y, Z turns, then move.
      const m = rotationMatrix({ x: p.r[0], y: p.r[1], z: p.r[2] });
      const corners: Vec3[] = [];
      for (const x of [-0.5, 0.5]) for (const y of [-0.5, 0.5]) for (const z of [-0.5, 0.5]) {
        const r = apply(m, [x * p.s[0], y * p.s[1], z * p.s[2]]);
        corners.push(zUp([r[0] + p.t[0], r[1] + p.t[1], r[2] + p.t[2]]));
      }
      out.push({ name: name(p.name), type: "MESH", ...base, vertices: unique(corners), faces: 6 });
    }
  }
  return out;
}

function dump(tool: keyof typeof TOOLS, format: string, source: string, objects: Dumped[]) {
  return JSON.stringify({
    synthetic: MARK,
    tool: "Blender",
    ...TOOLS[tool],
    importer: { format, options: "defaults" },
    source,
    units: { system: "METRIC", scale_length: 1.0 },
    objects,
  }, null, 1) + "\n";
}

const part = (id: string, over: Partial<SceneObject>): SceneObject => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "box", params: {},
  position: { x: 0, y: 0.5, z: 0 }, size: { width: 1, depth: 1, height: 1 }, rotation: { x: 0, y: 0, z: 0 },
  status: "blockout", provenance: "exact", asset: null, material: null, notes: null, visible: true, locked: false,
  ...over,
});
/** A ramp turned about all three axes, beside a plain slab: synthetic, not the contract scene. */
const rotatedRamp: Scene = {
  id: "synthetic-rotated-ramp", projectId: "synthetic-rotated-ramp", title: "Rotated ramp", discipline: "stage",
  bounds: { width: 10, depth: 10, height: 4 }, revision: 1, settings: {},
  objects: [
    part("slab", { name: "Slab", size: { width: 4, depth: 4, height: 0.2 }, position: { x: 0, y: 0.1, z: 0 } }),
    part("ramp", { name: "Ramp", kind: "ramp", size: { width: 2, depth: 3, height: 1 }, position: { x: 1.5, y: 0.7, z: -2 }, rotation: { x: 10, y: 40, z: -5 } }),
  ],
};

function generate(contracts: string): Map<string, string> {
  const bytes = (file: string) => new Uint8Array(readFileSync(join(contracts, file)));
  const text = (file: string) => readFileSync(join(contracts, file), "utf8");
  const scene = glbObjects(bytes("engine/scene.glb"));
  const collision = glbObjects(bytes("engine/collision.glb"));
  const sublayers = [...text("previs/scene.usda").matchAll(/@\.\/([\w.]+)@/g)].map((m) => text(`previs/${m[1]}`));
  return new Map([
    ["reference/scene-snapshot.json", text("scene-snapshot.json")],
    ["reference/blender4-scene-glb.json", dump("blender4", "gltf", "scene.glb", scene)],
    ["reference/blender4-collision-glb.json", dump("blender4", "gltf", "collision.glb", collision)],
    ["reference/blender4-layout-dxf.json", dump("blender4", "dxf", "layout.dxf", dxfObjects(text("stage/layout.dxf")))],
    ["reference/blender5-scene-glb.json", dump("blender5", "gltf", "scene.glb", scene)],
    ["reference/blender5-collision-glb.json", dump("blender5", "gltf", "collision.glb", collision)],
    ["reference/blender5-previs-usd.json", dump("blender5", "usd", "scene.usda", usdObjects(sublayers))],
    ["rotated-ramp/scene-snapshot.json", JSON.stringify(rotatedRamp)],
    ["rotated-ramp/blender5-collision-glb.json", dump("blender5", "gltf", "collision.glb", glbObjects(writeCollisionGlb(rotatedRamp)))],
  ]);
}

const committed = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "blender");
const args = process.argv.slice(2);
if (args[0] === "--rotated-ramp-input") {
  const out = args[1];
  if (!out) throw new Error("usage: blender-synthetic-readbacks.ts --rotated-ramp-input <out dir>");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "scene-snapshot.json"), JSON.stringify(rotatedRamp));
  writeFileSync(join(out, "collision.glb"), writeCollisionGlb(rotatedRamp));
  console.log(`Rotated-ramp receiver input written to ${out}`);
} else if (args[0] === "--check") {
  if (!args[1]) throw new Error("usage: blender-synthetic-readbacks.ts --check <contracts dir>");
  const files = generate(args[1]);
  const drift = [...files].filter(([rel, body]) => !existsSync(join(committed, rel)) || readFileSync(join(committed, rel), "utf8") !== body).map(([rel]) => rel);
  const extra = ["reference", "rotated-ramp"].flatMap((d) => readdirSync(join(committed, d)).map((f) => `${d}/${f}`)).filter((rel) => !files.has(rel));
  for (const rel of drift) console.error(`differs from the writers' current output: ${rel}`);
  for (const rel of extra) console.error(`not produced by this script: ${rel}`);
  if (drift.length || extra.length) {
    console.error("regenerate: npx tsx scripts/receiving/blender-synthetic-readbacks.ts <contracts dir> scripts/receiving/fixtures/blender");
    process.exit(1);
  }
  console.log(`${files.size} synthetic readback fixtures match the writers' current output`);
} else {
  const [contracts, out] = args;
  if (!contracts || !out) throw new Error("usage: blender-synthetic-readbacks.ts <contracts dir> <out dir>");
  const files = generate(contracts);
  for (const [rel, body] of files) {
    mkdirSync(dirname(join(out, rel)), { recursive: true });
    writeFileSync(join(out, rel), body);
  }
  console.log(`${files.size} synthetic readback fixtures written to ${out}`);
}
