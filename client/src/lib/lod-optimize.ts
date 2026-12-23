import * as THREE from "three";
import { GLTFExporter } from "three/addons/exporters/GLTFExporter.js";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import { measureGeometry, type GeometryMeasurement } from "./geometry-measure";
import type { LodInput, LodOutput } from "./lod-core";
import { MAX_LOD_VERTICES } from "./lod-limits";
import {
  abortModel,
  loadOwnedModel,
  parseOwnedModel,
} from "@/components/studio/owned-model";

export interface LodLevel {
  level: number;
  target: number;
  measured: GeometryMeasurement;
  fileBytes: number;
  error: number;
  simplifyMs: number;
  verifyMs: number;
  data: ArrayBuffer;
}
export interface LodReport {
  source: GeometryMeasurement;
  sourceBytes: number;
  fetchMs: number;
  decodeMs: number;
  levels: LodLevel[];
}
const supported = new Set([
  "KHR_draco_mesh_compression",
  "EXT_meshopt_compression",
  "KHR_meshopt_compression",
  "KHR_mesh_quantization",
  "EXT_mesh_gpu_instancing",
  "KHR_texture_transform",
  "EXT_texture_webp",
  "KHR_lights_punctual",
  ...[
    "clearcoat",
    "dispersion",
    "emissive_strength",
    "ior",
    "iridescence",
    "sheen",
    "specular",
    "transmission",
    "unlit",
    "volume",
  ].map((x) => `KHR_materials_${x}`),
]);
export function checkLodDocument(data: ArrayBuffer) {
  const view = new DataView(data),
    json = JSON.parse(
      new TextDecoder().decode(data.slice(20, 20 + view.getUint32(12, true))),
    );
  const extensions: string[] = json.extensionsUsed ?? [];
  if (extensions.includes("KHR_texture_basisu"))
    throw new Error(
      "Studio supports KTX2/Basis textures, but this optimizer cannot preserve their texture export yet. Source unchanged.",
    );
  for (const name of extensions) {
    if (!supported.has(name))
      throw new Error(
        `LOD export cannot preserve extension ${name}. Source unchanged.`,
      );
  }
  if (json.animations?.length || json.skins?.length)
    throw new Error(
      "Animated and skinned LODs are unsupported. Source unchanged.",
    );
  for (const mesh of json.meshes ?? [])
    for (const primitive of mesh.primitives ?? []) {
      if (primitive.targets?.length)
        throw new Error("Morph-target LODs are unsupported. Source unchanged.");
      if (![4, 5, 6].includes(primitive.mode ?? 4))
        throw new Error(
          "LOD export supports triangle meshes only. Source unchanged.",
        );
    }
}

/** Source streams are read through Three's accessors (interleaving and
 * normalized quantization included) into independent transferable copies. */
export function lodInput(
  geometry: THREE.BufferGeometry,
  ratio: number,
): LodInput {
  let g = geometry,
    temporary: THREE.BufferGeometry | undefined;
  if (!g.index) g = temporary = mergeVertices(g, 1e-8);
  try {
    const count = g.getAttribute("position")?.count ?? 0;
    if (!count || count > MAX_LOD_VERTICES)
      throw new Error("Geometry exceeds the bounded LOD vertex limit");
    if (Object.keys(g.morphAttributes).length)
      throw new Error("Morph-target LODs are unsupported");
    if (
      g.drawRange.start !== 0 ||
      (Number.isFinite(g.drawRange.count) &&
        g.drawRange.count !== g.index!.count)
    )
      throw new Error("Partial draw ranges are unsupported for LOD export");
    return {
      ratio,
      indices: new Uint32Array(g.index!.array),
      groups: g.groups.map((v) => ({
        start: v.start,
        count: v.count,
        materialIndex: v.materialIndex ?? 0,
      })),
      attributes: Object.entries(g.attributes).map(([name, a]) => {
        const values = new Float32Array(a.count * a.itemSize);
        for (let i = 0; i < a.count; i++)
          for (let k = 0; k < a.itemSize; k++)
            values[i * a.itemSize + k] = a.getComponent(i, k);
        return { name, size: a.itemSize, values };
      }),
    };
  } finally {
    temporary?.dispose();
  }
}
export function lodGeometry(output: LodOutput) {
  const g = new THREE.BufferGeometry();
  for (const a of output.attributes)
    g.setAttribute(a.name, new THREE.BufferAttribute(a.values, a.size));
  g.setIndex(new THREE.BufferAttribute(output.indices, 1));
  for (const group of output.groups)
    g.addGroup(group.start, group.count, group.materialIndex);
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

function workerClient(signal: AbortSignal) {
  const worker = new Worker(new URL("./lod.worker.ts", import.meta.url), {
    type: "module",
  });
  let id = 0,
    closed = false;
  const pending = new Map<
    number,
    { resolve: (value: LodOutput) => void; reject: (error: Error) => void }
  >();
  const close = (
    error: Error = new DOMException("LOD operation cancelled", "AbortError"),
  ) => {
    if (closed) return;
    closed = true;
    worker.terminate();
    pending.forEach((p) => p.reject(error));
    pending.clear();
    signal.removeEventListener("abort", aborted);
  };
  const aborted = () => close();
  signal.addEventListener("abort", aborted, { once: true });
  worker.onmessage = ({
    data,
  }: {
    data: { id: number; output?: LodOutput; error?: string };
  }) => {
    const p = pending.get(data.id);
    if (!p) return;
    pending.delete(data.id);
    if (data.error) p.reject(new Error(data.error));
    else p.resolve(data.output!);
  };
  worker.onerror = () => close(new Error("The geometry worker failed"));
  return {
    close,
    run: (input: LodInput): Promise<LodOutput> => {
      abortModel(signal);
      if (closed) return Promise.reject(new Error("Geometry worker closed"));
      return new Promise((resolve, reject) => {
        const request = ++id;
        pending.set(request, { resolve, reject });
        worker.postMessage({ id: request, input }, [
          input.indices.buffer,
          ...input.attributes.map((a) => a.values.buffer),
        ]);
      });
    },
  };
}

/** Static, attribute-preserving LODs. All files are decoded and measured before
 * callers upload or attach anything. Source resources have separate ownership. */
export async function optimizeLods(
  url: string,
  renderer: THREE.WebGLRenderer,
  signal: AbortSignal,
  progress: (message: string) => void,
): Promise<LodReport> {
  progress("Loading source geometry…");
  const source = await loadOwnedModel(url, renderer, signal, checkLodDocument);
  let client: ReturnType<typeof workerClient> | undefined;
  try {
    const measured = measureGeometry(source.gltf.scene);
    if (!measured.triangles || measured.warnings.length)
      throw new Error("Source contains no valid triangle geometry");
    if (
      measured.geometryBytes > 48 * 1024 * 1024 ||
      measured.uniqueVertices > MAX_LOD_VERTICES
    )
      throw new Error(
        "Source exceeds the 48 MiB / 500,000 unique-vertex LOD processing budget",
      );
    source.gltf.scene.traverse((node) => {
      if ((node as THREE.SkinnedMesh).isSkinnedMesh)
        throw new Error("Skinned LODs are unsupported");
    });
    client = workerClient(signal);
    const levels: LodLevel[] = [];
    for (let level = 1; level <= 3; level++) {
      abortModel(signal);
      progress(`Simplifying LOD ${level} of 3…`);
      const copy = source.gltf.scene.clone(true),
        geometries = new Map<THREE.BufferGeometry, THREE.BufferGeometry>();
      let error = 0;
      const started = performance.now();
      try {
        const meshes: THREE.Mesh[] = [];
        copy.traverse((node) => {
          if ((node as THREE.Mesh).isMesh) meshes.push(node as THREE.Mesh);
        });
        for (const mesh of meshes) {
          const original = mesh.geometry;
          if (!geometries.has(original)) {
            const output = await client.run(lodInput(original, 1 / 2 ** level));
            geometries.set(original, lodGeometry(output));
            error = Math.max(error, output.error);
          }
          mesh.geometry = geometries.get(original)!;
        }
        const simplifyMs = performance.now() - started;
        abortModel(signal);
        progress(`Verifying LOD ${level} of 3…`);
        const copyright = (
          source.gltf.parser.json.asset as { copyright?: string }
        ).copyright;
        const data = (await new GLTFExporter().parseAsync(copy, {
          binary: true,
          onlyVisible: false,
          ...(copyright ? { copyright } : {}),
        })) as ArrayBuffer;
        if (data.byteLength > 25 * 1024 * 1024)
          throw new Error("LOD output exceeds the 25 MiB upload limit");
        abortModel(signal);
        const verified = await parseOwnedModel(data, renderer, signal);
        try {
          const actual = measureGeometry(verified.gltf.scene);
          if (actual.triangles !== measureGeometry(copy).triangles)
            throw new Error(
              "Exported LOD changed the measured instance/triangle count",
            );
          levels.push({
            level,
            target: Math.max(1, Math.floor(measured.triangles / 2 ** level)),
            measured: actual,
            fileBytes: data.byteLength,
            error,
            simplifyMs,
            verifyMs: verified.decodeMs,
            data,
          });
        } finally {
          verified.release();
        }
      } finally {
        geometries.forEach((g) => g.dispose());
        copy.clear();
      }
    }
    return {
      source: measured,
      sourceBytes: source.bytes,
      fetchMs: source.fetchMs,
      decodeMs: source.decodeMs,
      levels,
    };
  } finally {
    client?.close();
    source.release();
  }
}
