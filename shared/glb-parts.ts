/**
 * Parts of a segmented GLB (#32), read from the glTF JSON chunk alone: each
 * mesh node with its name and its bounding box in model space. glTF requires
 * min and max on every POSITION accessor, so no vertex data is read. Node
 * transforms (matrix or TRS) are applied down the hierarchy.
 */
export interface GlbPart {
  /** Index into the GLB's meshes array: the part's meshRef. */
  meshIndex: number;
  /** Node name, else mesh name, else "Part n". */
  name: string;
  /** Name of the nearest named ancestor node, if any (hierarchy). */
  parentName: string | null;
  /** Per-file node identity (distinct instances can share a mesh index). */
  nodeIndex?: number;
  /** Nearest mesh-bearing ancestor; non-mesh groups remain in the source path. */
  parentNodeIndex?: number | null;
  /** Present only for unique declared IDs or an unambiguous named path. */
  sourcePath?: string;
  min: [number, number, number];
  max: [number, number, number];
}
type Mat = number[]; // column-major 4x4
const IDENTITY: Mat = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function multiply(a: Mat, b: Mat): Mat {
  const out = new Array(16).fill(0);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      for (let k = 0; k < 4; k++) out[c * 4 + r] += a[k * 4 + r] * b[c * 4 + k];
  return out;
}
function trs(t = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1]): Mat {
  const [x, y, z, w] = q;
  const [sx, sy, sz] = s;
  return [
    (1 - 2 * (y * y + z * z)) * sx, 2 * (x * y + z * w) * sx, 2 * (x * z - y * w) * sx, 0,
    2 * (x * y - z * w) * sy, (1 - 2 * (x * x + z * z)) * sy, 2 * (y * z + x * w) * sy, 0,
    2 * (x * z + y * w) * sz, 2 * (y * z - x * w) * sz, (1 - 2 * (x * x + y * y)) * sz, 0,
    t[0], t[1], t[2], 1,
  ];
}
function apply(m: Mat, p: number[]) {
  return [0, 1, 2].map((r) => m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r]);
}

interface GltfJson {
  scene?: number;
  scenes?: { nodes?: number[] }[];
  nodes?: { name?: string; mesh?: number; children?: number[]; matrix?: number[]; translation?: number[]; rotation?: number[]; scale?: number[]; extras?:{id?:unknown} }[];
  meshes?: { name?: string; primitives?: { attributes?: { POSITION?: number } }[] }[];
  accessors?: { min?: number[]; max?: number[] }[];
}

/** The JSON chunk of a binary glTF; throws on anything else. */
export function glbJson(bytes: Uint8Array): GltfJson {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 20 || view.getUint32(0, true) !== 0x46546c67) throw new Error("Not a GLB file");
  const length = view.getUint32(12, true);
  if (view.getUint32(16, true) !== 0x4e4f534a) throw new Error("GLB has no JSON chunk");
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + length))) as GltfJson;
}

export function glbParts(json: GltfJson): GlbPart[] {
  const nodes = json.nodes ?? [];
  const roots = json.scenes?.[json.scene ?? 0]?.nodes ?? nodes.map((_, i) => i);
  const parts: GlbPart[] = [];
  const seen = new Set<number>();
  const label=(index:number)=>nodes[index]?.name || json.meshes?.[nodes[index]?.mesh ?? -1]?.name || '';
  const counts=(values:string[])=>{const map=new Map<string,number>();values.forEach(v=>map.set(v,(map.get(v)??0)+1));return map;};
  const declared=counts(nodes.map(n=>typeof n.extras?.id==='string'?n.extras.id:''));
  const visit = (index: number, parent: Mat, parentName: string | null, depth: number, path:string|null, siblings:Map<string,number>, parentMesh:number|null) => {
    const node = nodes[index];
    if (!node || depth > 64 || seen.has(index)) return;
    seen.add(index);
    const local = node.matrix?.length === 16 ? node.matrix : trs(node.translation, node.rotation, node.scale);
    const world = multiply(parent, local);
    const name=label(index).toLowerCase(), sourceId=node.extras?.id;
    const namedPath=path!==null && name && siblings.get(name)===1 ? `${path}/${encodeURIComponent(name)}` : null;
    const identity=typeof sourceId==='string' && sourceId && declared.get(sourceId)===1 ? `id:${encodeURIComponent(sourceId)}` : namedPath;
    if (node.mesh !== undefined) {
      const mesh = json.meshes?.[node.mesh];
      const min = [Infinity, Infinity, Infinity],
        max = [-Infinity, -Infinity, -Infinity];
      for (const primitive of mesh?.primitives ?? []) {
        const accessor = json.accessors?.[primitive.attributes?.POSITION ?? -1];
        if (!accessor?.min || !accessor.max) continue;
        for (let corner = 0; corner < 8; corner++) {
          const p = [0, 1, 2].map((a) => ((corner >> a) & 1 ? accessor.max![a] : accessor.min![a]));
          const q = apply(world, p);
          for (let a = 0; a < 3; a++) {
            min[a] = Math.min(min[a], q[a]);
            max[a] = Math.max(max[a], q[a]);
          }
        }
      }
      if (Number.isFinite(min[0]))
        parts.push({
          meshIndex: node.mesh,
          name: (node.name || mesh?.name || `Part ${parts.length + 1}`).slice(0, 120),
          parentName,
          nodeIndex:index,
          parentNodeIndex:parentMesh,
          ...(identity && identity.length<=2000 ? {sourcePath:identity} : {}),
          min: min as [number, number, number],
          max: max as [number, number, number],
        });
    }
    const children=node.children??[], names=counts(children.map(i=>label(i).toLowerCase()));
    for (const child of children) visit(child, world, node.name || parentName, depth + 1, identity ?? namedPath,names,node.mesh===undefined?parentMesh:index);
  };
  const rootNames=counts(roots.map(i=>label(i).toLowerCase()));
  for (const root of roots) visit(root, IDENTITY, null, 0, '',rootNames,null);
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
