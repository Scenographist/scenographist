/**
 * Small geometry readers for the exported formats (SCENO-INT-40, #620).
 *
 * Each reads the bytes of one file and returns every drawn box as corners in
 * one shared frame: metres, right-handed, Y up. The units and up axis come from
 * what the FILE declares, so a wrong declaration moves the geometry. Nothing
 * here imports a writer or its geometry helpers. Anything outside the subset
 * the exporters write is refused, not skipped.
 */
import { strFromU8, unzipSync } from "fflate";

export type P3 = [number, number, number];
export interface Solid { id: string | null; corners: P3[] }
/** An oriented origin: `axes` are the images of the shared X, Y and Z axes. */
export interface Frame { id: string; origin: P3; axes: [P3, P3, P3] }

const fail = (what: string): never => { throw new Error(`unreadable export: ${what}`); };
const add = (a: P3, b: P3): P3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: P3, k: number): P3 => [a[0] * k, a[1] * k, a[2] * k];
const cross = (a: P3, b: P3): P3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: P3): P3 => scale(a, 1 / (Math.hypot(...a) || fail("zero-length axis")));
/** Z up to Y up. The inverse of (x, y, z) -> (x, -z, y). */
const yUp = ([x, y, z]: P3): P3 => [x, z, -y];
const finite = (values: number[], count: number, what: string) =>
  values.length === count && values.every(Number.isFinite) ? values : fail(what);

function distinct(points: P3[], tolerance = 1e-9): P3[] {
  const out: P3[] = [];
  for (const p of points) if (!out.some((q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) <= tolerance)) out.push(p);
  return out;
}

// ---------------------------------------------------------------- glTF binary

/** glTF is always metres and Y up. Node transforms are composed down the tree. */
export function readGlb(bytes: Uint8Array): Solid[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 20 || view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== bytes.length) fail("GLB header");
  const jsonLength = view.getUint32(12, true);
  if (view.getUint32(16, true) !== 0x4e4f534a) fail("GLB JSON chunk");
  const gltf = JSON.parse(strFromU8(bytes.subarray(20, 20 + jsonLength)));
  const binary = 20 + jsonLength + 8;
  const positions = (index: number): P3[] => {
    const accessor = gltf.accessors[index], buffer = gltf.bufferViews[accessor.bufferView];
    if (accessor.componentType !== 5126 || accessor.type !== "VEC3" || buffer.byteStride) fail("GLB positions");
    const at = binary + (buffer.byteOffset ?? 0) + (accessor.byteOffset ?? 0);
    return Array.from({ length: accessor.count }, (_, i) => [0, 4, 8].map((k) => view.getFloat32(at + i * 12 + k, true)) as P3);
  };
  const turn = ([x, y, z, w]: number[], v: P3): P3 => {
    const q: P3 = [x, y, z], t = scale(cross(q, v), 2);
    return add(add(v, scale(t, w)), cross(q, t));
  };
  const out: Solid[] = [];
  const walk = (index: number, place: (v: P3) => P3) => {
    const node = gltf.nodes[index];
    if (node.matrix) fail("GLB node matrix");
    const { translation = [0, 0, 0], rotation = [0, 0, 0, 1], scale: size = [1, 1, 1] } = node;
    const here = (v: P3) => place(add(turn(rotation, [v[0] * size[0], v[1] * size[1], v[2] * size[2]]), translation));
    if (node.mesh !== undefined)
      out.push({ id: node.extras?.id ?? null, corners: distinct(gltf.meshes[node.mesh].primitives.flatMap((p: { attributes: { POSITION: number } }) => positions(p.attributes.POSITION)).map(here)) });
    for (const child of node.children ?? []) walk(child, here);
  };
  for (const root of gltf.scenes[gltf.scene].nodes) walk(root, (v) => v);
  return out;
}

// ------------------------------------------------------------------- USD text

const radians = (degrees: number) => (degrees * Math.PI) / 180;
function spin(axis: 0 | 1 | 2, degrees: number, v: P3): P3 {
  const c = Math.cos(radians(degrees)), s = Math.sin(radians(degrees)), a = (axis + 1) % 3, b = (axis + 2) % 3;
  const out = [...v] as P3;
  out[a] = c * v[a] - s * v[b];
  out[b] = s * v[a] + c * v[b];
  return out;
}

/** Cubes of a .usda layer, honouring metersPerUnit, upAxis and xformOpOrder. */
export function readUsda(text: string): Solid[] {
  const metres = Number(/^\s*metersPerUnit = (\S+)$/m.exec(text)?.[1]);
  const up = /^\s*upAxis = "([YZ])"$/m.exec(text)?.[1];
  if (!text.startsWith("#usda 1.0") || !(metres > 0) || !up) fail("USD stage units or up axis");
  const out: Solid[] = [];
  for (const block of text.split(/^\s*def /m).slice(1)) {
    const type = /^\w+/.exec(block)?.[0];
    if (type !== "Cube") {
      if (/xformOp/.test(block)) fail(`USD transform on ${type}`);
      continue;
    }
    const triple = (name: string) => finite((new RegExp(`xformOp:${name} = \\(([^)]*)\\)`).exec(block)?.[1] ?? "").split(",").map(Number), 3, `USD ${name}`) as P3;
    const half = Number(/double size = (\S+)/.exec(block)?.[1] ?? 2) / 2;
    const order = [...(/xformOpOrder = \[([^\]]*)\]/.exec(block)?.[1] ?? "").matchAll(/"xformOp:(\w+)"/g)].map((m) => m[1]);
    // The first op is outermost, so a point goes through the list backwards.
    const place = (v: P3) => [...order].reverse().reduce((p, op): P3 => {
      const [x, y, z] = triple(op);
      if (op === "translate") return add(p, [x, y, z]);
      if (op === "scale") return [p[0] * x, p[1] * y, p[2] * z];
      const letters = /^rotate([XYZ]{3})$/.exec(op)?.[1] ?? fail(`USD op ${op}`);
      return [...letters].reduce((q, l) => { const axis = "XYZ".indexOf(l) as 0 | 1 | 2; return spin(axis, [x, y, z][axis], q); }, p);
    }, v);
    const corners = [-half, half].flatMap((x) => [-half, half].flatMap((y) => [-half, half].map((z) => place([x, y, z]))));
    out.push({ id: /scenographist:id = "([^"]*)"/.exec(block)?.[1] ?? null,
      corners: corners.map((p) => scale(up === "Z" ? yUp(p) : p, metres)) });
  }
  return out;
}

// ------------------------------------------------------------------------ DXF

const INSUNITS: Record<string, number> = { "1": 0.0254, "4": 0.001, "5": 0.01, "6": 1 };

/** Boxes drawn as six consecutive 3DFACEs. DXF model space is Z up. Faces carry no object id. */
export function readDxf(text: string): Solid[] {
  const lines = text.replace(/\r/g, "").split("\n");
  const pairs: [number, string][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([Number(lines[i]), lines[i + 1]]);
  const at = pairs.findIndex(([code, value]) => code === 9 && value === "$INSUNITS");
  const metres = INSUNITS[pairs[at + 1]?.[1]] ?? fail("DXF units");
  const faces: P3[][] = [];
  let face: Map<number, number> | null = null;
  const close = () => {
    if (face) faces.push([0, 1, 2, 3].map((k) => finite([10, 20, 30].map((c) => face!.get(c + k) ?? NaN), 3, "DXF face") as P3));
    face = null;
  };
  let entities = false;
  for (const [code, value] of pairs) {
    if (code === 0) {
      close();
      if (value === "3DFACE") face = new Map();
      else if (entities && value !== "ENDSEC") fail(`DXF entity ${value}`);
      if (value === "ENDSEC") entities = false;
    } else if (code === 2 && value === "ENTITIES") entities = true;
    else if (face && code >= 10 && code <= 33) face.set(code, Number(value));
  }
  if (faces.length % 6) fail("DXF face count");
  return Array.from({ length: faces.length / 6 }, (_, i) => ({ id: null, corners: distinct(faces.slice(i * 6, i * 6 + 6).flat().map((p) => scale(yUp(p), metres)), 1e-5) }));
}

// ------------------------------------------------------------------------ IFC

const PREFIX: Record<string, number> = { $: 1, ".MILLI.": 1e-3, ".CENTI.": 1e-2 };

/** Extruded rectangles of the building elements, through every nested placement. IFC is Z up. */
export function readIfc(text: string): Solid[] {
  const entities = new Map<string, { type: string; args: string[] }>();
  for (const [, id, type, body] of text.matchAll(/^(#\d+)=(\w+)\((.*)\);$/gm)) {
    const args: string[] = [];
    let depth = 0, quoted = false, start = 0;
    for (let i = 0; i <= body.length; i++) {
      const c = body[i];
      if (c === "'") quoted = !quoted;
      else if (!quoted && c === "(") depth++;
      else if (!quoted && c === ")") depth--;
      if (i === body.length || (!quoted && depth === 0 && c === ",")) { args.push(body.slice(start, i)); start = i + 1; }
    }
    entities.set(id, { type, args });
  }
  const get = (id: string, type: string) => {
    const e = entities.get(id);
    return e?.type === type ? e.args : fail(`IFC ${type} ${id}`);
  };
  const list = (value: string) => value.replace(/^\(|\)$/g, "").split(",");
  const vector = (id: string, type: string) => finite(list(get(id, type)[0]).map(Number), 3, `IFC ${type}`) as P3;
  const lengthUnit = [...entities.values()].find((e) => e.type === "IFCSIUNIT" && e.args[1] === ".LENGTHUNIT.") ?? fail("IFC length unit");
  const metres = lengthUnit.args[3] === ".METRE." ? PREFIX[lengthUnit.args[2]] ?? fail("IFC unit prefix") : fail("IFC unit");
  const axes = (id: string) => {
    const [location, axis, reference] = get(id, "IFCAXIS2PLACEMENT3D");
    const z = axis === "$" ? [0, 0, 1] as P3 : unit(vector(axis, "IFCDIRECTION"));
    const near = reference === "$" ? [1, 0, 0] as P3 : vector(reference, "IFCDIRECTION");
    const x = unit(add(near, scale(z, -dot(near, z)))), y = cross(z, x), origin = vector(location, "IFCCARTESIANPOINT");
    return (v: P3) => add(origin, add(scale(x, v[0]), add(scale(y, v[1]), scale(z, v[2]))));
  };
  const placed = (id: string): ((v: P3) => P3) => {
    const [parent, relative] = get(id, "IFCLOCALPLACEMENT");
    const own = axes(relative);
    if (parent === "$") return own;
    const outer = placed(parent);
    return (v) => outer(own(v));
  };
  const out: Solid[] = [];
  for (const { type, args } of entities.values()) {
    if (!["IFCBUILDINGELEMENTPROXY", "IFCWALL", "IFCSLAB"].includes(type)) continue;
    const shapes = list(get(args[6], "IFCPRODUCTDEFINITIONSHAPE")[2]).flatMap((s) => list(get(s, "IFCSHAPEREPRESENTATION")[3]));
    if (shapes.length !== 1) fail("IFC element with several solids");
    const [profile, position, direction, depth] = get(shapes[0], "IFCEXTRUDEDAREASOLID");
    const [, , centre, width, length] = get(profile, "IFCRECTANGLEPROFILEDEF");
    const [middle, turned] = get(centre, "IFCAXIS2PLACEMENT2D");
    if (turned !== "$" || list(get(middle, "IFCCARTESIANPOINT")[0]).some((v) => Number(v) !== 0)) fail("IFC profile placement");
    const inner = axes(position), outer = placed(args[5]);
    const sweep = scale(unit(vector(direction, "IFCDIRECTION")), finite([Number(depth)], 1, "IFC depth")[0]);
    const [w, l] = finite([Number(width) / 2, Number(length) / 2], 2, "IFC profile");
    const corners = [-w, w].flatMap((x) => [-l, l].flatMap((y) => [[x, y, 0] as P3, add([x, y, 0], sweep)]));
    out.push({ id: args[7].replace(/^'|'$/g, ""), corners: corners.map((p) => scale(yUp(outer(inner(p))), metres)) });
  }
  return out;
}

// ------------------------------------------------------------------------ MVR

/**
 * Origins and axes of rig groups and fixtures. MVR is millimetres and Z up,
 * with each matrix local to its parent. It carries no box, so this gives a
 * frame, not corners.
 */
export function readMvrFrames(bytes: Uint8Array): Frame[] {
  const xml = strFromU8(unzipSync(bytes)["GeneralSceneDescription.xml"] ?? fail("MVR scene description"));
  const ids = new Map([...xml.matchAll(/<SourceObject uuid="([^"]+)" id="([^"]+)"/g)].map((m) => [m[1], m[2]]));
  type Place = (v: P3) => P3;
  const identity: Place = (v) => v;
  const out: Frame[] = [];
  const stack: { tag: string; uuid: string; place: Place; parent: Place }[] = [];
  for (const m of xml.matchAll(/<(GroupObject|Fixture|FocusPoint)\b[^>]*uuid="([^"]+)"[^>]*>|<\/(GroupObject|Fixture|FocusPoint)>|<Matrix>([^<]*)<\/Matrix>/g)) {
    if (m[1]) {
      const parent = stack.at(-1)?.place ?? identity;
      stack.push({ tag: m[1], uuid: m[2], place: parent, parent });
    } else if (m[3]) {
      if (stack.pop()?.tag !== m[3]) fail("MVR nesting");
    } else {
      const top = stack.at(-1) ?? fail("MVR matrix outside an object");
      const rows = [...m[4].matchAll(/\{([^}]*)\}/g)].map((r) => finite(r[1].split(",").map(Number), 3, "MVR matrix") as P3);
      if (rows.length !== 4) fail("MVR matrix");
      const { parent } = top;
      top.place = (v) => parent(add(rows[3], add(scale(rows[0], v[0]), add(scale(rows[1], v[1]), scale(rows[2], v[2])))));
      if (top.tag === "FocusPoint") continue;
      const world = (v: P3) => yUp(top.place(v)), origin = world([0, 0, 0]);
      // Shared X, Y and Z are MVR X, Z and -Y.
      const axis = (v: P3) => add(world(v), scale(origin, -1));
      out.push({ id: ids.get(top.uuid) ?? fail("MVR object without a source id"), origin: scale(origin, 0.001), axes: [axis([1, 0, 0]), axis([0, 0, 1]), axis([0, -1, 0])] });
    }
  }
  return out;
}
