/**
 * Hand-written GLB (glTF 2.0 binary) writer for the layout: one shared unit
 * cube and one node per drawn object, scaled to its size in metres. Generated
 * objects are drawn as boxes here too; their meshes are copied as separate
 * files (see models.ts), never merged into this file.
 */
import { surfaceMaterial, linearColor } from "../../../shared/materials";
import type { Scene } from "../../../shared/scene";
import { drawnObjects, quaternion, rotationMatrix } from "./geometry";
import { fileStem } from "./paths";
import { visualNames } from "./engine-profile";

function unitCube() {
  const faces: { n: [number, number, number]; c: [number, number, number][] }[] = [
    { n: [1, 0, 0], c: [[0.5, -0.5, 0.5], [0.5, -0.5, -0.5], [0.5, 0.5, -0.5], [0.5, 0.5, 0.5]] },
    { n: [-1, 0, 0], c: [[-0.5, -0.5, -0.5], [-0.5, -0.5, 0.5], [-0.5, 0.5, 0.5], [-0.5, 0.5, -0.5]] },
    { n: [0, 1, 0], c: [[-0.5, 0.5, 0.5], [0.5, 0.5, 0.5], [0.5, 0.5, -0.5], [-0.5, 0.5, -0.5]] },
    { n: [0, -1, 0], c: [[-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5]] },
    { n: [0, 0, 1], c: [[-0.5, -0.5, 0.5], [0.5, -0.5, 0.5], [0.5, 0.5, 0.5], [-0.5, 0.5, 0.5]] },
    { n: [0, 0, -1], c: [[0.5, -0.5, -0.5], [-0.5, -0.5, -0.5], [-0.5, 0.5, -0.5], [0.5, 0.5, -0.5]] },
  ];
  const positions = new Float32Array(72),
    normals = new Float32Array(72),
    indices = new Uint16Array(36);
  faces.forEach((f, i) => {
    f.c.forEach((p, j) => {
      positions.set(p, (i * 4 + j) * 3);
      normals.set(f.n, (i * 4 + j) * 3);
    });
    indices.set([0, 1, 2, 0, 2, 3].map((k) => i * 4 + k), i * 6);
  });
  return { positions, normals, indices };
}

export function writeLayoutGlb(scene: Scene, engine = false): Uint8Array {
  const { positions, normals, indices } = unitCube();
  const bin = new Uint8Array(positions.byteLength + normals.byteLength + indices.byteLength);
  bin.set(new Uint8Array(positions.buffer), 0);
  bin.set(new Uint8Array(normals.buffer), positions.byteLength);
  bin.set(new Uint8Array(indices.buffer), positions.byteLength * 2);
  const objects = drawnObjects(scene);
  const names = engine ? visualNames(scene) : null;
  const primitive = (material: number) => ({
    attributes: { POSITION: 0, NORMAL: 1 },
    indices: 2,
    material,
  });
  const assigned=Array.from(new Map(objects.flatMap(o=>{const m=surfaceMaterial(scene,o);return m?[[m.id,m] as const]:[];})).values());
  const assignedIndex=new Map(assigned.map((m,i)=>[m.id,i+2]));
  const nodes: Record<string, unknown>[] = objects.map((o) => ({
      name: names?.get(o.id) ?? o.name,
      mesh: assignedIndex.get(surfaceMaterial(scene,o)?.id??"") ?? (o.provenance === "exact" ? 0 : 1),
      translation: [o.position.x, o.position.y, o.position.z],
      rotation: quaternion(rotationMatrix(o.rotation)),
      scale: [o.size.width, o.size.height, o.size.depth],
      extras: {
        id: o.id,
        kind: o.kind,
        group: o.group,
        status: o.status,
        provenance: o.provenance,
        materialId: surfaceMaterial(scene,o)?.id ?? null,
        materialName: surfaceMaterial(scene,o)?.name ?? null,
        ...(names ? { displayName: o.name, parentId: o.parentId } : {}),
        // A generated object is drawn here as a grey box at its measured size.
        ...(o.asset ? { asset: `models/${fileStem(o.id)}.glb` } : {}),
      },
  }));
  let roots = objects.map((_, i) => i);
  if (names) {
    // SceneObject positions are world-space. Identity containers keep parenting
    // without applying a parent's mesh scale to its children a second time.
    const byId = new Map(objects.map((object, i) => [object.id, i]));
    const childIndexes = new Map<number, number[]>();
    for (const [i, object] of objects.entries()) {
      const parent = object.parentId === null ? undefined : byId.get(object.parentId);
      if (parent === undefined) continue;
      const siblings = childIndexes.get(parent) ?? [];
      siblings.push(i);
      childIndexes.set(parent, siblings);
    }
    const nested = new Set(Array.from(childIndexes.values()).flat());
    const containers = new Map(Array.from(childIndexes.keys(), (parent, offset) => [parent, objects.length + offset]));
    const asNode = (i: number) => containers.get(i) ?? i;
    for (const [owner, members] of childIndexes) {
      nodes.push({ name: names.get(objects[owner].id) + "_group", children: [owner, ...members.map(asNode)],
        extras: { occurrenceGroupFor: objects[owner].id } });
    }
    roots = roots.filter(i => !nested.has(i)).map(asNode);
  }
  const gltf = {
    asset: { version: "2.0", generator: "Scenographist handoff export" },
    extras: { units: "metres", upAxis: "Y", sceneId: scene.id, revision: scene.revision },
    scene: 0,
    scenes: [{ name: scene.title, nodes: roots }],
    nodes,
    meshes: [
      { name: "box exact", primitives: [primitive(0)] },
      { name: "box visual only", primitives: [primitive(1)] },
      ...assigned.map((m,i)=>({name:m.name,primitives:[primitive(i+2)]})),
    ],
    materials: [
      { name: "exact", pbrMetallicRoughness: { baseColorFactor: [0.44, 0.47, 0.46, 1], metallicFactor: 0, roughnessFactor: 0.85 } },
      { name: "visual only", pbrMetallicRoughness: { baseColorFactor: [0.6, 0.6, 0.6, 1], metallicFactor: 0, roughnessFactor: 0.85 } },
      ...assigned.map(m=>({name:m.name,extras:{materialId:m.id},pbrMetallicRoughness:{baseColorFactor:[...linearColor(m.color),1],metallicFactor:m.metalness,roughnessFactor:m.roughness}})),
    ],
      // Assigned palette materials are previews, independent of geometry provenance.
    buffers: [{ byteLength: bin.byteLength }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: positions.byteLength, target: 34962 },
      { buffer: 0, byteOffset: positions.byteLength, byteLength: normals.byteLength, target: 34962 },
      { buffer: 0, byteOffset: positions.byteLength * 2, byteLength: indices.byteLength, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 24, type: "VEC3", min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
      { bufferView: 1, componentType: 5126, count: 24, type: "VEC3" },
      { bufferView: 2, componentType: 5123, count: 36, type: "SCALAR" },
    ],
  };
  return packGlb(gltf, bin);
}

export function packGlb(json: unknown, bin: Uint8Array): Uint8Array {
  const pad = (n: number) => (4 - (n % 4)) % 4;
  let text = new TextEncoder().encode(JSON.stringify(json));
  const jsonPad = pad(text.length);
  const jsonChunk = new Uint8Array(text.length + jsonPad).fill(0x20);
  jsonChunk.set(text);
  text = jsonChunk;
  const binChunk = new Uint8Array(bin.length + pad(bin.length));
  binChunk.set(bin);
  const total = 12 + 8 + jsonChunk.length + 8 + binChunk.length;
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, total, true);
  view.setUint32(12, jsonChunk.length, true);
  view.setUint32(16, 0x4e4f534a, true);
  out.set(jsonChunk, 20);
  const o = 20 + jsonChunk.length;
  view.setUint32(o, binChunk.length, true);
  view.setUint32(o + 4, 0x004e4942, true);
  out.set(binChunk, o + 8);
  return out;
}

/** Read the JSON chunk back out of a GLB (tests and validation). */
export function readGlbJson(glb: Uint8Array): any {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);
  if (view.getUint32(0, true) !== 0x46546c67) throw new Error("Not a GLB");
  const length = view.getUint32(12, true);
  return JSON.parse(new TextDecoder().decode(glb.subarray(20, 20 + length)));
}
