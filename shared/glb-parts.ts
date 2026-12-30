/**
 * Parts of a segmented GLB (#32), read from the glTF JSON chunk alone: each
 * mesh node with its name and its bounding box in model space. glTF requires
 * min and max on every POSITION accessor, so no vertex data is read. Node
 * transforms (matrix or TRS) are applied down the hierarchy.
 */
import { validateGlb } from "./glb-envelope";
import { z } from "zod";

export interface GlbPart {
  /** Distinguishes repeated instances of the same mesh; legacy parts may omit it. */
  nodeIndex?: number;
  parentNodeIndex?: number;
  /** Unique declared application ID or unambiguous named source path. */
  sourcePath?: string;
  /** Index into the GLB's meshes array: the part's meshRef. */
  meshIndex: number;
  /** Node name, else mesh name, else "Part n". */
  name: string;
  /** Name of the nearest named ancestor node, if any (hierarchy). */
  parentName: string | null;
  min: [number, number, number];
  max: [number, number, number];
}
type Mat = number[]; // column-major 4x4
export const IDENTITY: Mat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export function multiply(a: Mat, b: Mat): Mat {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return out;
}
export function trs(t = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1]): Mat {
  const [x, y, z, w] = q;
  const [sx, sy, sz] = s;
  return [
    (1 - 2 * (y * y + z * z)) * sx,
    2 * (x * y + z * w) * sx,
    2 * (x * z - y * w) * sx,
    0,
    2 * (x * y - z * w) * sy,
    (1 - 2 * (x * x + z * z)) * sy,
    2 * (y * z + x * w) * sy,
    0,
    2 * (x * z + y * w) * sz,
    2 * (y * z - x * w) * sz,
    (1 - 2 * (x * x + y * y)) * sz,
    0,
    t[0],
    t[1],
    t[2],
    1,
  ];
}
export function applyMatrix(m: Mat, p: number[]) {
  return [0, 1, 2].map(
    (r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r],
  );
}

const index = z.number().int().nonnegative();
const vector = (length: number) => z.array(z.number().finite()).length(length);
const documentSchema = z
  .object({
    asset: z
      .object({ version: z.literal("2.0") })
      .passthrough()
      .optional(),
    scene: index.optional(),
    scenes: z
      .array(
        z.object({ nodes: z.array(index).max(5000).optional() }).passthrough(),
      )
      .max(100)
      .optional(),
    nodes: z
      .array(
        z
          .object({
            name: z.string().max(2048).optional(),
            mesh: index.optional(),
            children: z.array(index).max(5000).optional(),
            matrix: vector(16).optional(),
            translation: vector(3).optional(),
            rotation: vector(4).optional(),
            scale: vector(3).optional(),
          })
          .passthrough(),
      )
      .max(5000)
      .optional(),
    meshes: z
      .array(
        z
          .object({
            name: z.string().max(2048).optional(),
            primitives: z
              .array(
                z
                  .object({
                    attributes: z
                      .object({ POSITION: index.optional() })
                      .passthrough()
                      .optional(),
                  })
                  .passthrough(),
              )
              .max(1000)
              .optional(),
          })
          .passthrough(),
      )
      .max(5000)
      .optional(),
    accessors: z
      .array(
        z
          .object({
            min: z.array(z.number().finite()).max(16).optional(),
            max: z.array(z.number().finite()).max(16).optional(),
          })
          .passthrough(),
      )
      .max(10000)
      .optional(),
  })
  .passthrough();
type GltfJson = z.infer<typeof documentSchema>;

/** The JSON chunk of a binary glTF; throws on anything else. */
export function glbJson(bytes: Uint8Array): GltfJson {
  validateGlb(bytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67)
    throw new Error("Not a GLB file");
  if (
    view.getUint32(4, true) !== 2 ||
    view.getUint32(8, true) !== bytes.byteLength
  )
    throw new Error("Invalid GLB version or length");
  const length = view.getUint32(12, true);
  if (
    !length ||
    length % 4 ||
    length > 4 * 1024 * 1024 ||
    20 + length > bytes.length
  )
    throw new Error("Invalid or oversized GLB JSON chunk");
  if (view.getUint32(16, true) !== 0x4e4f534a)
    throw new Error("GLB has no JSON chunk");
  const json = documentSchema.parse(
    JSON.parse(
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(
        bytes.subarray(20, 20 + length),
      ),
    ),
  );
  if (json.asset?.version !== "2.0")
    throw new Error("Invalid glTF asset version");
  return json;
}

export function glbParts(json: GltfJson): GlbPart[] {
  json = documentSchema.parse(json);
  if (json.scenes && !json.scenes[json.scene ?? 0])
    throw new Error("GLB references no scene");
  const nodes = json.nodes ?? [];
  const children = new Set(nodes.flatMap((node) => node.children ?? []));
  const roots =
    json.scenes?.[json.scene ?? 0]?.nodes ??
    nodes.map((_, i) => i).filter((i) => !children.has(i));
  if (nodes.length && !roots.length)
    throw new Error("GLB hierarchy has no roots");
  const parts: GlbPart[] = [];
  const seen = new Set<number>();
  const sourceId=(n:typeof nodes[number])=>{const extras=n.extras;return extras && typeof extras==='object' && !Array.isArray(extras) && 'id' in extras && typeof extras.id==='string' ? extras.id : '';};
  const label=(i:number)=>nodes[i]?.name || json.meshes?.[nodes[i]?.mesh ?? -1]?.name || '';
  const counts=(values:string[])=>{const map=new Map<string,number>();values.forEach(v=>map.set(v,(map.get(v)??0)+1));return map;};
  const declared=counts(nodes.map(sourceId));
  const visit = (
    index: number,
    parent: Mat,
    parentName: string | null,
    depth: number,
    parentMesh: number | null = null,
    path:string|null = "",
    siblings=counts(roots.map(i=>label(i).toLowerCase())),
  ) => {
    const node = nodes[index];
    if (!node || depth > 64 || seen.has(index))
      throw new Error("Invalid, repeated or too-deep GLB node");
    if (node.matrix && (node.translation || node.rotation || node.scale))
      throw new Error("GLB node mixes matrix and TRS");
    if (
      node.matrix &&
      [3, 7, 11, 15].some(
        (i) => Math.abs(node.matrix![i] - (i === 15 ? 1 : 0)) > 1e-8,
      )
    )
      throw new Error("GLB matrix is not affine");
    if (node.matrix) {
      // glTF local matrices must decompose to TRS. Three's loader decomposes
      // them, so accepting local shear here would produce different part boxes.
      // World shear from valid nested rotation/nonuniform scale remains legal.
      const axes = [0, 4, 8].map(offset => node.matrix!.slice(offset, offset + 3));
      const lengths = axes.map(axis => Math.hypot(...axis));
      if (lengths.some(length => !Number.isFinite(length)))
        throw new Error("GLB matrix has a non-finite scale");
      for (let a = 0; a < 3; a++) {
        for (let b = a + 1; b < 3; b++) {
          if (!lengths[a] || !lengths[b]) continue;
          const dot = axes[a].reduce(
            (sum, value, i) => sum + (value / lengths[a]) * (axes[b][i] / lengths[b]),
            0,
          );
          if (Math.abs(dot) > 1e-5)
            throw new Error("GLB local matrix is not decomposable to TRS");
        }
      }
    }
    if (
      node.rotation &&
      Math.abs(node.rotation.reduce((sum, n) => sum + n * n, 0) - 1) > 0.001
    )
      throw new Error("GLB quaternion is not normalized");
    seen.add(index);
    const local =
      node.matrix?.length === 16
        ? node.matrix
        : trs(node.translation, node.rotation, node.scale);
    const world = multiply(parent, local);
    if (world.some(value => !Number.isFinite(value)))
      throw new Error("GLB hierarchy produces a non-finite transform");
    const name=label(index).toLowerCase(), id=sourceId(node);
    const namedPath=path!==null && name && siblings.get(name)===1 ? `${path}/${encodeURIComponent(name)}` : null;
    const identity=id && declared.get(id)===1 ? `id:${encodeURIComponent(id)}` : namedPath;
    if (node.mesh !== undefined) {
      const mesh = json.meshes?.[node.mesh];
      if (!mesh?.primitives?.length)
        throw new Error("GLB node references no mesh");
      const min = [Infinity, Infinity, Infinity],
        max = [-Infinity, -Infinity, -Infinity];
      for (const primitive of mesh?.primitives ?? []) {
        const accessor = json.accessors?.[primitive.attributes?.POSITION ?? -1];
        if (
          accessor?.min?.length !== 3 ||
          accessor.max?.length !== 3 ||
          accessor.min.some((n, i) => n > accessor.max![i])
        )
          throw new Error("GLB POSITION has invalid bounds");
        for (let corner = 0; corner < 8; corner++) {
          const p = [0, 1, 2].map((a) =>
            (corner >> a) & 1 ? accessor.max![a] : accessor.min![a],
          );
          const q = applyMatrix(world, p);
          if (q.some(value => !Number.isFinite(value)))
            throw new Error("GLB transform produces non-finite bounds");
          for (let a = 0; a < 3; a++) {
            min[a] = Math.min(min[a], q[a]);
            max[a] = Math.max(max[a], q[a]);
          }
        }
      }
      parts.push({
        meshIndex: node.mesh,
        ...(identity && identity.length<=2000 ? {sourcePath:identity} : {}),
        nodeIndex: index,
        ...(parentMesh === null ? {} : { parentNodeIndex: parentMesh }),
        name: (node.name || mesh?.name || `Part ${parts.length + 1}`).slice(
          0,
          120,
        ),
        parentName,
        min: min as [number, number, number],
        max: max as [number, number, number],
      });
    }
    for (const child of node.children ?? [])
      visit(
        child,
        world,
        node.name || parentName,
        depth + 1,
        node.mesh === undefined ? parentMesh : index,
        identity ?? namedPath,
        counts((node.children??[]).map(i=>label(i).toLowerCase())),
      );
  };
  for (const root of roots) visit(root, IDENTITY, null, 0);
  return parts;
}

/** Bounding box of all parts in model space. */
export function modelBounds(parts: GlbPart[]) {
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  for (const p of parts)
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a], p.min[a]);
      max[a] = Math.max(max[a], p.max[a]);
    }
  return { min, max };
}
