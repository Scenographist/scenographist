/**
 * STEP (ISO 10303-21, AP214 "automotive_design") for rectangular solids.
 *
 * Template pieces are exact: every primitive is an axis-aligned box whose
 * lengths a person entered. A box is six planar faces, so it can be written as
 * a B-rep directly, without a CAD kernel, a provider or a model call. Each
 * primitive becomes one MANIFOLD_SOLID_BREP named after it, in millimetres.
 *
 * Axes: the piece's local frame is x across the width, y up and z from the
 * front (0) to the back. CAD tools expect Z up, so the file writes
 * X = x, Y = z (front to back, away from the viewer) and Z = y (up). That keeps
 * right, back and up in the piece convention, where z runs away from the viewer.
 * It is not the scene map: anything in the right-handed Y-up scene frame has to
 * pass -z, or the file holds its mirror image.
 *
 * Build-sheet routes accept exact template pieces (#33). The separate bounded
 * custom CAD route (#41) labels its dimensional source unreviewed; exporting a
 * valid B-rep does not promote a scene object's provenance or certify a design.
 */
import type { Primitive } from "./templates";

export interface StepInput {
  /** Piece name, used for the product and the file name. */
  name: string;
  primitives: Primitive[];
  /** ISO 8601 timestamp for the header. */
  timestamp: string;
  /** Extra header line: scene, take, unchecked dimensions. */
  description?: string;
  /** Custom workflows must identify their unreviewed source rather than claim template exactness. */
  geometryDescription?: string;
}

/** A STEP real: always with a decimal point, no negative zero, 1e-6 mm. */
export function stepReal(n: number) {
  const r = Math.round(n * 1e6) / 1e6;
  const s = String(Object.is(r, -0) ? 0 : r);
  return /[.eE]/.test(s) ? s : `${s}.`;
}
/** A STEP string: apostrophes doubled; non-ASCII replaced (Part 21 strings are ISO 8859-1 without escapes here). */
export function stepString(s: string) {
  return `'${s.replace(/[^\x20-\x7E]/g, "?").replace(/'/g, "''").replace(/\\/g, "\\\\")}'`;
}

type V3 = [number, number, number];
// Box faces as vertex indices (vertex id = i + 2j + 4k for X, Y, Z bits),
// counter-clockwise seen from outside, with the outward normal and a
// reference direction in the face plane.
const FACES: Array<{ loop: [number, number, number, number]; normal: V3; ref: V3 }> = [
  { loop: [0, 2, 3, 1], normal: [0, 0, -1], ref: [1, 0, 0] }, // bottom
  { loop: [4, 5, 7, 6], normal: [0, 0, 1], ref: [1, 0, 0] }, // top
  { loop: [0, 1, 5, 4], normal: [0, -1, 0], ref: [1, 0, 0] }, // front
  { loop: [2, 6, 7, 3], normal: [0, 1, 0], ref: [1, 0, 0] }, // back
  { loop: [0, 4, 6, 2], normal: [-1, 0, 0], ref: [0, 1, 0] }, // left
  { loop: [1, 3, 7, 5], normal: [1, 0, 0], ref: [0, 1, 0] }, // right
];

export function stepFile(input: StepInput): string {
  const lines: string[] = [];
  let next = 1;
  const add = (entity: string) => {
    const id = next++;
    lines.push(`#${id}=${entity};`);
    return `#${id}`;
  };
  const point = (p: V3) => add(`CARTESIAN_POINT('',(${p.map(stepReal).join(",")}))`);
  const dir = (d: V3) => add(`DIRECTION('',(${d.map(stepReal).join(",")}))`);

  const appContext = add("APPLICATION_CONTEXT('core data for automotive mechanical design processes')");
  add(`APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,${appContext})`);
  const productContext = add(`PRODUCT_CONTEXT('',${appContext},'mechanical')`);
  const product = add(`PRODUCT(${stepString(input.name)},${stepString(input.name)},'Scenographist build sheet piece',(${productContext}))`);
  add(`PRODUCT_RELATED_PRODUCT_CATEGORY('part',$,(${product}))`);
  const formation = add(`PRODUCT_DEFINITION_FORMATION('','',${product})`);
  const defContext = add(`PRODUCT_DEFINITION_CONTEXT('part definition',${appContext},'design')`);
  const definition = add(`PRODUCT_DEFINITION('design','',${formation},${defContext})`);
  const shapeDef = add(`PRODUCT_DEFINITION_SHAPE('','',${definition})`);
  const mm = add("(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.))");
  const rad = add("(NAMED_UNIT(*) PLANE_ANGLE_UNIT() SI_UNIT($,.RADIAN.))");
  const sr = add("(NAMED_UNIT(*) SI_UNIT($,.STERADIAN.) SOLID_ANGLE_UNIT())");
  const uncertainty = add(`UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-03),${mm},'distance_accuracy_value','confusion accuracy')`);
  const context = add(
    `(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${uncertainty})) GLOBAL_UNIT_ASSIGNED_CONTEXT((${mm},${rad},${sr})) REPRESENTATION_CONTEXT('Context3D','3D'))`,
  );
  const origin = add(`AXIS2_PLACEMENT_3D('',${point([0, 0, 0])},${dir([0, 0, 1])},${dir([1, 0, 0])})`);

  const solids: string[] = [];
  for (const prim of input.primitives) {
    // Metres in the piece frame to millimetres in the Z-up file frame.
    const lo: V3 = [
      (prim.center.x - prim.size.width / 2) * 1000,
      (prim.center.z - prim.size.depth / 2) * 1000,
      (prim.center.y - prim.size.height / 2) * 1000,
    ];
    const hi: V3 = [
      (prim.center.x + prim.size.width / 2) * 1000,
      (prim.center.z + prim.size.depth / 2) * 1000,
      (prim.center.y + prim.size.height / 2) * 1000,
    ];
    const corner = (v: number): V3 => [v & 1 ? hi[0] : lo[0], v & 2 ? hi[1] : lo[1], v & 4 ? hi[2] : lo[2]];
    const vertices = Array.from({ length: 8 }, (_, v) => add(`VERTEX_POINT('',${point(corner(v))})`));
    // One edge per vertex pair, running from the lower id to the higher, which
    // is always the positive direction of the axis the pair differs on.
    const edges = new Map<string, string>();
    const edge = (a: number, b: number) => {
      const [s, e] = a < b ? [a, b] : [b, a];
      const key = `${s}-${e}`;
      if (!edges.has(key)) {
        const p0 = corner(s),
          p1 = corner(e);
        const axis = p0.findIndex((c, i) => c !== p1[i]);
        const d: V3 = [0, 0, 0];
        d[axis] = 1;
        const line = add(`LINE('',${point(p0)},${add(`VECTOR('',${dir(d)},${stepReal(p1[axis] - p0[axis])})`)})`);
        edges.set(key, add(`EDGE_CURVE('',${vertices[s]},${vertices[e]},${line},.T.)`));
      }
      return { id: edges.get(key)!, sense: a < b ? ".T." : ".F." };
    };
    const faces = FACES.map(({ loop, normal, ref }) => {
      const oriented = loop.map((a, i) => {
        const { id, sense } = edge(a, loop[(i + 1) % 4]);
        return add(`ORIENTED_EDGE('',*,*,${id},${sense})`);
      });
      const edgeLoop = add(`EDGE_LOOP('',(${oriented.join(",")}))`);
      const bound = add(`FACE_OUTER_BOUND('',${edgeLoop},.T.)`);
      const plane = add(`PLANE('',${add(`AXIS2_PLACEMENT_3D('',${point(corner(loop[0]))},${dir(normal)},${dir(ref)})`)})`);
      return add(`ADVANCED_FACE('',(${bound}),${plane},.T.)`);
    });
    const shell = add(`CLOSED_SHELL('',(${faces.join(",")}))`);
    solids.push(add(`MANIFOLD_SOLID_BREP(${stepString(prim.name || input.name)},${shell})`));
  }
  const representation = add(`ADVANCED_BREP_SHAPE_REPRESENTATION(${stepString(input.name)},(${[origin, ...solids].join(",")}),${context})`);
  add(`SHAPE_DEFINITION_REPRESENTATION(${shapeDef},${representation})`);

  return [
    "ISO-10303-21;",
    "HEADER;",
    `FILE_DESCRIPTION((${stepString(input.geometryDescription ?? 'Scenographist build sheet: exact template primitives, millimetres, Z up')}${input.description ? `,${stepString(input.description)}` : ""}),'2;1');`,
    `FILE_NAME(${stepString(`${input.name}.step`)},${stepString(input.timestamp)},('Scenographist'),('Scenographist'),'Scenographist build sheet','Scenographist','');`,
    "FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));",
    "ENDSEC;",
    "DATA;",
    ...lines,
    "ENDSEC;",
    "END-ISO-10303-21;",
    "",
  ].join("\n");
}
