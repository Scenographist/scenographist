/**
 * Split into parts (#32): turn the parts of a segmented GLB into part nodes of
 * one object. Pure, so the Worker and tests share it.
 *
 * - The segmented GLB becomes the object's asset; each part's meshRef is its
 *   mesh index in that GLB.
 * - A part whose name matches an existing part (case-insensitive) updates that
 *   node, keeping its id, name, hidden state and material; new names add nodes.
 *   Existing parts that match nothing are kept (their meshRef stays null).
 * - Part boxes are placed the way the viewport fits a GLB into its object box:
 *   uniform scale, centred, resting on the base, then the object's rotation.
 */
import type { SceneObject, SceneObjectInput, SceneOp } from "./scene";
import { objectParts } from "./part-tree";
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
export function placeParts(
  object: Pick<SceneObject, "position" | "size" | "rotation">,
  parts: GlbPart[],
) {
  const { min, max } = modelBounds(parts);
  const extent = [0, 1, 2].map((a) => max[a] - min[a]);
  if (extent.some((e) => !(e > 0)))
    throw new Error("The segmented model has an empty bounding box");
  const centre = [0, 1, 2].map((a) => (min[a] + max[a]) / 2);
  const s = Math.min(
    object.size.width / extent[0],
    object.size.height / extent[1],
    object.size.depth / extent[2],
  );
  const lift = -object.size.height / 2 + (extent[1] * s) / 2;
  return parts.map((part) => {
    const pc = [0, 1, 2].map((a) => (part.min[a] + part.max[a]) / 2);
    const local = [
      (pc[0] - centre[0]) * s,
      (pc[1] - centre[1]) * s + lift,
      (pc[2] - centre[2]) * s,
    ];
    const [x, y, z] = rotate(local, object.rotation);
    const round = (v: number) => Math.round(v * 10000) / 10000;
    return {
      part,
      position: {
        x: round(object.position.x + x),
        y: round(object.position.y + y),
        z: round(object.position.z + z),
      },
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
  if (parts.length > MAX_PARTS)
    throw new Error(`The segmentation returned more than ${MAX_PARTS} parts`);
  const existing = objectParts(objects, object.id);
  const byName = new Map<string, SceneObject[]>();
  for (const part of existing) {
    const name = String(
      (part.params as unknown as PartParams).name,
    ).toLowerCase();
    byName.set(name, [...(byName.get(name) ?? []), part]);
  }
  const ops: SceneOp[] = [];
  if (object.asset !== assetKey)
    ops.push({ type: "set asset", id: object.id, asset: assetKey });
  const used = new Set<string>();
  const mapped = parts.map((part, index) => {
    const match = byName
      .get(part.name.toLowerCase())
      ?.find((candidate) => !used.has(candidate.id));
    if (match) used.add(match.id);
    return { part, match, id: match?.id ?? newId(index) };
  });
  placeParts(object, parts).forEach(({ part, position, size }, index) => {
    const { match, id } = mapped[index];
    const parentId =
      mapped.find(
        (entry) =>
          entry.part.nodeIndex !== undefined &&
          entry.part.nodeIndex === part.parentNodeIndex,
      )?.id ?? object.id;
    const meshRef =
      part.nodeIndex === undefined ? part.meshIndex : `node:${part.nodeIndex}`;
    if (match) {
      if (match.parentId !== parentId)
        ops.push({ type: "reparent", id: match.id, parentId });
      const params = match.params as unknown as PartParams;
      ops.push(
        {
          type: "set params",
          id: match.id,
          params: { ...params, meshRef, source: "automatic" } as never,
        },
        { type: "move", id: match.id, position },
        { type: "resize", id: match.id, size },
      );
      return;
    }
    const node: SceneObjectInput = {
      id,
      parentId,
      name: part.name,
      group: object.group,
      role: part.parentName ?? part.name,
      kind: "part",
      params: {
        name: part.name,
        meshRef,
        source: "automatic",
        confidence: null,
        hidden: false,
        materialId: null,
      },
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
  for (const stale of existing) {
    if (!used.has(stale.id) && stale.params.meshRef !== null)
      ops.push({ type: "set params", id: stale.id, params: { ...stale.params, meshRef: null } });
  }
  return ops;
}
