import { MeshoptSimplifier } from "three/addons/libs/meshopt_simplifier.module.js";
import { MAX_LOD_VERTICES } from "./lod-limits";

export interface LodAttribute {
  name: string;
  size: number;
  values: Float32Array;
}
export interface LodInput {
  attributes: LodAttribute[];
  indices: Uint32Array;
  groups: { start: number; count: number; materialIndex: number }[];
  ratio: number;
}
export interface LodOutput extends Omit<LodInput, "ratio"> {
  error: number;
  targetTriangles: number;
}
export const LOD_ERROR_LIMIT = 0.01;
const weights: Record<string, number> = {
  normal: 0.25,
  uv: 0.5,
  uv1: 0.5,
  uv2: 0.5,
  uv3: 0.5,
  color: 1,
  tangent: 0.25,
};

/** Attribute-aware, index-only collapse: retained positions and attributes are
 * copied together. Material groups simplify independently with locked borders.
 * The error is Meshopt's approximate relative appearance error, not certification. */
export async function simplifyLod(input: LodInput): Promise<LodOutput> {
  await MeshoptSimplifier.ready;
  const p = input.attributes.find((a) => a.name === "position");
  if (!p || p.size !== 3 || p.values.length % 3)
    throw new Error("Invalid position stream");
  const count = p.values.length / 3;
  if (!count || count > MAX_LOD_VERTICES)
    throw new Error(
      `LOD processing supports at most ${MAX_LOD_VERTICES.toLocaleString()} unique vertices per geometry`,
    );
  if (
    !(input.ratio > 0 && input.ratio <= 1) ||
    !input.indices.length ||
    input.indices.length % 3
  )
    throw new Error("Invalid simplification target or triangle indices");
  for (let n = 0; n < input.indices.length; n++)
    if (input.indices[n] >= count)
      throw new Error("Index exceeds the position stream");
  for (const a of input.attributes) {
    if (
      a.values.length !== count * a.size ||
      a.size < 1 ||
      a.size > 4 ||
      (a.name !== "position" && weights[a.name] === undefined)
    )
      throw new Error(`Unsupported vertex stream: ${a.name}`);
    for (let i = 0; i < a.values.length; i++)
      if (!Number.isFinite(a.values[i]))
        throw new Error("Non-finite vertex attribute");
  }
  const attributes = input.attributes.filter((a) => a.name !== "position");
  const stride = attributes.reduce((n, a) => n + a.size, 0);
  if (stride > 24)
    throw new Error("Too many vertex attributes for bounded LOD processing");
  const packed = new Float32Array(count * stride),
    importance = attributes.flatMap((a) => Array(a.size).fill(weights[a.name]));
  for (let i = 0; i < count; i++) {
    let offset = i * stride;
    for (const a of attributes)
      for (let k = 0; k < a.size; k++)
        packed[offset++] = a.values[i * a.size + k];
  }
  const groups = input.groups.length
    ? input.groups
    : [{ start: 0, count: input.indices.length, materialIndex: 0 }];
  let cursor = 0,
    total = 0,
    error = 0,
    targetTriangles = 0;
  const chunks: Uint32Array[] = [],
    outputGroups: LodOutput["groups"] = [];
  for (const group of groups) {
    if (
      group.start !== cursor ||
      group.count % 3 ||
      group.count < 0 ||
      group.start + group.count > input.indices.length
    )
      throw new Error(
        "Overlapping, incomplete or unordered material groups are unsupported",
      );
    cursor += group.count;
    const original = input.indices.slice(
      group.start,
      group.start + group.count,
    );
    const target = Math.min(
      original.length,
      Math.max(3, Math.floor((original.length * input.ratio) / 3) * 3),
    );
    targetTriangles += target / 3;
    const result =
      original.length <= 12
        ? ([original, 0] as [Uint32Array, number])
        : stride
          ? MeshoptSimplifier.simplifyWithAttributes(
              original,
              p.values,
              3,
              packed,
              stride,
              importance,
              null,
              target,
              LOD_ERROR_LIMIT,
              ["LockBorder"],
            )
          : MeshoptSimplifier.simplify(
              original,
              p.values,
              3,
              target,
              LOD_ERROR_LIMIT,
              ["LockBorder"],
            );
    error = Math.max(error, result[1]);
    chunks.push(result[0]);
    outputGroups.push({
      start: total,
      count: result[0].length,
      materialIndex: group.materialIndex,
    });
    total += result[0].length;
  }
  if (cursor !== input.indices.length)
    throw new Error("Material groups do not cover the mesh");
  const indices = new Uint32Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    indices.set(chunk, offset);
    offset += chunk.length;
  }
  const [remap, unique] = MeshoptSimplifier.compactMesh(indices);
  const output = input.attributes.map((a) => {
    const values = new Float32Array(unique * a.size);
    for (let i = 0; i < remap.length; i++)
      if (remap[i] !== 0xffffffff)
        for (let k = 0; k < a.size; k++)
          values[remap[i] * a.size + k] = a.values[i * a.size + k];
    return { name: a.name, size: a.size, values };
  });
  return {
    attributes: output,
    indices,
    groups: outputGroups,
    error,
    targetTriangles,
  };
}
