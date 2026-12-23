/**
 * Split into parts (#32): turn the parts of a segmented GLB into part nodes of
 * one object. Pure, so the Worker and tests share it.
 *
 * - The segmented GLB becomes the object's asset; each part's meshRef is its
 *   mesh index in that GLB.
 * - Unique source identities, then same-file node indices, then unambiguous
 *   legacy names match existing parts, retaining owner labels and overrides.
 *   Existing parts that match nothing are kept (their meshRef stays null).
 * - Part boxes are placed the way the viewport fits a GLB into its object box:
 *   uniform scale, centred, resting on the base, then the object's rotation.
 */
import { meshPartsOf, type SceneObject, type SceneObjectInput, type SceneOp } from "./scene";
import { modelBounds, type GlbPart } from "./glb-parts";

const MIN_SIZE = 0.001;
/** Most parts one split may add; a finer segmentation is refused. */
export const MAX_PARTS = 200;

/** Rotate a vector by Euler degrees in three.js "ZYX" order (Rz · Ry · Rx · v). */
function rotate(v: number[], r: { x: number; y: number; z: number }) {
  const [x, y, z] = v;
  const [a, b, c] = [r.x, r.y, r.z].map((d) => (d * Math.PI) / 180);
  // Rx
  const y1 = y * Math.cos(a) - z * Math.sin(a),
    z1 = y * Math.sin(a) + z * Math.cos(a);
  // Ry
  const x2 = x * Math.cos(b) + z1 * Math.sin(b),
    z2 = -x * Math.sin(b) + z1 * Math.cos(b);
  // Rz
  const x3 = x2 * Math.cos(c) - y1 * Math.sin(c),
    y3 = x2 * Math.sin(c) + y1 * Math.cos(c);
  return [x3, y3, z2];
}

/** Position and size, in scene metres, of each part inside its object box. */
export function placeParts(object: Pick<SceneObject, "position" | "size" | "rotation">, parts: GlbPart[]) {
  const { min, max } = modelBounds(parts);
  const extent = [0, 1, 2].map((a) => max[a] - min[a]);
  if (extent.some((e) => !(e > 0))) throw new Error("The segmented model has an empty bounding box");
  const centre = [0, 1, 2].map((a) => (min[a] + max[a]) / 2);
  const s = Math.min(object.size.width / extent[0], object.size.height / extent[1], object.size.depth / extent[2]);
  const lift = -object.size.height / 2 + (extent[1] * s) / 2;
  return parts.map((part) => {
    const pc = [0, 1, 2].map((a) => (part.min[a] + part.max[a]) / 2);
    const local = [(pc[0] - centre[0]) * s, (pc[1] - centre[1]) * s + lift, (pc[2] - centre[2]) * s];
    const [x, y, z] = rotate(local, object.rotation);
    const round = (v: number) => Math.round(v * 10000) / 10000;
    return {
      part,
      position: { x: round(object.position.x + x), y: round(object.position.y + y), z: round(object.position.z + z) },
      size: {
        width: Math.max(MIN_SIZE, round((part.max[0] - part.min[0]) * s)),
        height: Math.max(MIN_SIZE, round((part.max[1] - part.min[1]) * s)),
        depth: Math.max(MIN_SIZE, round((part.max[2] - part.min[2]) * s)),
      },
    };
  });
}

interface PartParams {
  name: string;
  meshRef: number | string | null;
  source: "manual" | "automatic";
  confidence: number | null;
  hidden: boolean;
  materialId: string | null;
  sourcePath?: string;
  sourceNodeIndex?: number;
}

/** The one batch that applies a segmentation to an object. */
export function splitOps(
  objects: SceneObject[],
  object: SceneObject,
  parts: GlbPart[],
  assetKey: string,
  newId: (index: number) => string,
): SceneOp[] {
  if (!parts.length) throw new Error("The segmentation returned no parts");
  if (parts.length > MAX_PARTS) throw new Error(`The segmentation returned more than ${MAX_PARTS} parts`);
  const existing = meshPartsOf(objects, object.id);
  const unique = <T>(items:T[], key:(item:T)=>string|undefined) => {
    const values=new Map<string,T[]>();
    for(const item of items) { const k=key(item); if(k) values.set(k,[...(values.get(k)??[]),item]); }
    return new Map(Array.from(values).filter(([,v])=>v.length===1).map(([k,v])=>[k,v[0]]));
  };
  const byPath=unique(existing,p=>(p.params as unknown as PartParams).sourcePath);
  const byName=unique(existing,p=>String(p.params.name).toLowerCase());
  const paths=unique(parts,p=>p.sourcePath), names=unique(parts,p=>p.name.toLowerCase());
  const byNode=unique(existing,p=>typeof p.params.sourceNodeIndex==='number'?String(p.params.sourceNodeIndex):typeof p.params.meshRef==='string'?/^node:(\d+)$/.exec(p.params.meshRef)?.[1]:undefined);
  const used = new Set<string>(), allocated = new Set(objects.map(o=>o.id));
  const placed=placeParts(object,parts).map((placement,index)=>{
    const p=placement.part;
    const sameName = names.has(p.name.toLowerCase()) ? byName.get(p.name.toLowerCase()) : undefined;
    // A missing explicit ID leaves an unmapped part with its overrides intact.
    // Import names can migrate legacy records, but cannot replace an explicit ID.
    const previousPath = sameName?.params.sourcePath;
    const match=(p.sourcePath && paths.has(p.sourcePath) ? byPath.get(p.sourcePath) : undefined)
      ?? (object.asset===assetKey && p.nodeIndex!==undefined ? byNode.get(String(p.nodeIndex)) : undefined)
      ?? (typeof previousPath === "string" && previousPath.startsWith("id:") ? undefined : sameName);
    if(match && !used.has(match.id)) { used.add(match.id); return {...placement,id:match.id,match}; }
    const id=newId(index);
    if(allocated.has(id)) throw new Error(`Part identifier already exists: ${id}`);
    allocated.add(id); return {...placement,id,match:undefined};
  });
  const nodeIds=new Map(placed.filter(p=>p.part.nodeIndex!==undefined).map(p=>[p.part.nodeIndex!,p.id]));
  const parents=new Map(objects.map(o=>[o.id,o.parentId]));
  placed.filter(p=>!p.match).forEach(p=>parents.set(p.id,object.id));
  const canParent=(id:string,parent:string)=>{const seen=new Set([id]);let next:string|null|undefined=parent;while(next){if(seen.has(next))return false;seen.add(next);next=parents.get(next);}return true;};
  const ops: SceneOp[] = [];
  if (object.asset !== assetKey) ops.push({ type: "set asset", id: object.id, asset: assetKey });
  placed.forEach(({ part, position, size, id, match }) => {
    const sourceParent=part.parentNodeIndex==null?undefined:nodeIds.get(part.parentNodeIndex);
    const namedParent=part.parentName?byName.get(part.parentName.toLowerCase())?.id:undefined;
    let parentId=match?.parentId ?? sourceParent ?? namedParent ?? object.id;
    // Migrate legacy flattened parts when the source has an unambiguous mesh
    // ancestor, while retaining user-created nested organization and avoiding
    // cycles if the provider hierarchy changed.
    if(match?.parentId===object.id && sourceParent && canParent(id,sourceParent)) parentId=sourceParent;
    if(!parentId || !canParent(id,parentId)) parentId=match?.parentId ?? object.id;
    parents.set(id,parentId);
    const meshRef=part.nodeIndex===undefined?part.meshIndex:`node:${part.nodeIndex}`;
    const identity={...(part.sourcePath?{sourcePath:part.sourcePath}:{}),...(part.nodeIndex===undefined?{}:{sourceNodeIndex:part.nodeIndex})};
    if (match) {
      const {sourcePath,sourceNodeIndex,...params} = match.params as unknown as PartParams;
      ops.push(
        { type: "set params", id, params: { ...params, ...identity, meshRef, source: "automatic" } as never },
        { type: "move", id, position },
        { type: "resize", id, size },
      );
      if(JSON.stringify(match.rotation)!==JSON.stringify(object.rotation)) ops.push({type:'rotate',id,rotation:{...object.rotation}});
      if(parentId!==match.parentId) ops.push({type:'reparent',id,parentId});
      return;
    }
    const node: SceneObjectInput = {
      id,
      parentId,
      name: part.name,
      group: object.group,
      role: part.parentName ?? part.name,
      kind: "part",
      params: { name: part.name, ...identity, meshRef, source: "automatic", confidence: null, hidden: false, materialId: null },
      position,
      size,
      rotation: { ...object.rotation },
      status: object.status,
      asset: null,
      material: null,
      notes: part.parentName ? `In ${part.parentName}` : null,
      visible: true,
      locked: false,
    };
    ops.push({ type: "add", object: node });
  });
  for(const stale of existing) if(!used.has(stale.id) && stale.params.meshRef!==null) {
    const {sourceNodeIndex,...params}=stale.params;
    ops.push({type:'set params',id:stale.id,params:{...params,meshRef:null}});
  }
  return ops;
}
