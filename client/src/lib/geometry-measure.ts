import * as THREE from "three";

export interface GeometryMeasurement {
  /** Submitted triangle/attribute-vertex counts, including instances. */
  triangles: number;
  vertices: number;
  uniqueVertices: number;
  meshes: number;
  instances: number;
  drawCalls: number;
  /** Union of typed-array byte ranges, not JS heap, WASM or driver memory. */
  geometryBytes: number;
  warnings: string[];
}

/** Geometry in the supplied active scene. Transforms do not change topology.
 * Counts are independent of camera/frustum/shadow passes. Visibility is optional
 * so source-file measurements do not change when Studio hides an edited part. */
export function measureGeometry(
  root: THREE.Object3D,
  visibleOnly = false,
): GeometryMeasurement {
  const result: GeometryMeasurement = {
    triangles: 0,
    vertices: 0,
    uniqueVertices: 0,
    meshes: 0,
    instances: 0,
    drawCalls: 0,
    geometryBytes: 0,
    warnings: [],
  };
  const geometries = new Set<THREE.BufferGeometry>();
  const buffers = new Map<ArrayBufferLike, Array<[number, number]>>();
  const bytes = (array: ArrayBufferView) => {
    const ranges = buffers.get(array.buffer) ?? [];
    ranges.push([array.byteOffset, array.byteOffset + array.byteLength]);
    buffers.set(array.buffer, ranges);
  };
  const visit = (node: THREE.Object3D) => {
    const mesh = node as THREE.Mesh;
    if (!mesh.isMesh) return;
    const g = mesh.geometry,
      position = g.getAttribute("position");
    if (!position) {
      result.warnings.push(`${node.name || "Mesh"} has no position stream`);
      return;
    }
    const instance = (node as THREE.InstancedMesh).isInstancedMesh
      ? (node as THREE.InstancedMesh).count
      : 1;
    if (!Number.isSafeInteger(instance) || instance < 0) {
      result.warnings.push("Invalid instance count");
      return;
    }
    result.meshes++;
    result.instances += instance;
    result.vertices += position.count * instance;
    const capacity = g.index?.count ?? position.count;
    const start = Math.max(0, g.drawRange.start),
      end = Math.min(capacity, start + g.drawRange.count);
    const materials = Array.isArray(mesh.material)
      ? mesh.material
      : [mesh.material];
    const groups = Array.isArray(mesh.material)
      ? g.groups
      : [{ start: 0, count: capacity, materialIndex: 0 }];
    for (const group of groups) {
      const count = Math.max(
        0,
        Math.min(end, group.start + group.count) - Math.max(start, group.start),
      );
      if (
        !materials[group.materialIndex ?? 0] ||
        (visibleOnly && !materials[group.materialIndex ?? 0].visible)
      )
        continue;
      if (count % 3)
        result.warnings.push(
          `${node.name || "Mesh"} has an incomplete triangle range`,
        );
      result.triangles += Math.floor(count / 3) * instance;
      if (count >= 3 && instance > 0) result.drawCalls++;
    }
    if (!geometries.has(g)) {
      geometries.add(g);
      result.uniqueVertices += position.count;
      for (const a of Object.values(g.attributes))
        bytes(
          (a as THREE.InterleavedBufferAttribute).isInterleavedBufferAttribute
            ? (a as THREE.InterleavedBufferAttribute).data.array
            : a.array,
        );
      if (g.index) bytes(g.index.array);
    }
    if ((node as THREE.InstancedMesh).isInstancedMesh) {
      bytes((node as THREE.InstancedMesh).instanceMatrix.array);
      const colors = (node as THREE.InstancedMesh).instanceColor;
      if (colors) bytes(colors.array);
    }
  };
  if (visibleOnly) root.traverseVisible(visit);
  else root.traverse(visit);
  for (const ranges of Array.from(buffers.values())) {
    ranges.sort((a, b) => a[0] - b[0]);
    let end = -1;
    for (const [start, stop] of ranges) {
      result.geometryBytes += Math.max(0, stop - Math.max(start, end));
      end = Math.max(end, stop);
    }
  }
  result.warnings = Array.from(new Set(result.warnings));
  return result;
}
