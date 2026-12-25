/**
 * Hand-written GLB (glTF 2.0 binary) writer for the layout: one shared unit
 * cube and one node per drawn object, scaled to its size in metres. Generated
 * objects are drawn as boxes here too; their meshes are copied as separate
 * files (see models.ts), never merged into this file.
 */
import { surfaceMaterial, linearColor } from "../../../shared/materials";
import type { Scene, SceneObject } from "../../../shared/scene";
import { doorCuts, type WallCut } from "../../../shared/lens/games/doorways";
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

/** The wall box with its doors cut out, in the unit cube's frame so the node keeps the object's size as its scale. */
function cutWall({ along, s, y, solid }: WallCut) {
  const S = s.length - 1, Y = y.length - 1;
  const u = s.map((v) => v / (s[S] - s[0])), v = y.map((h) => h / (y[Y] - y[0]));
  const positions: number[] = [], normals: number[] = [];
  const filled = (i: number, j: number) => i >= 0 && i < S && j >= 0 && j < Y && solid[i][j];
  // Corners are (along, up, across); a wall along z swaps two axes, which reverses the winding.
  const face = (corners: number[][], n: number[]) => {
    const place = ([a, h, c]: number[]) => (along === "x" ? [a, h, c] : [c, h, a]);
    const c = (along === "x" ? corners : [...corners].reverse()).map(place);
    for (const k of [0, 1, 2, 0, 2, 3]) positions.push(...c[k]), normals.push(...place(n));
  };
  for (let i = 0; i < S; i++) for (let j = 0; j < Y; j++) {
    if (!solid[i][j]) continue;
    const [a, b, d, e] = [u[i], u[i + 1], v[j], v[j + 1]], h = 0.5;
    face([[a, d, h], [b, d, h], [b, e, h], [a, e, h]], [0, 0, 1]);
    face([[b, d, -h], [a, d, -h], [a, e, -h], [b, e, -h]], [0, 0, -1]);
    if (!filled(i + 1, j)) face([[b, d, h], [b, d, -h], [b, e, -h], [b, e, h]], [1, 0, 0]);
    if (!filled(i - 1, j)) face([[a, d, -h], [a, d, h], [a, e, h], [a, e, -h]], [-1, 0, 0]);
    if (!filled(i, j + 1)) face([[a, e, h], [b, e, h], [b, e, -h], [a, e, -h]], [0, 1, 0]);
    if (!filled(i, j - 1)) face([[a, d, -h], [b, d, -h], [b, d, h], [a, d, h]], [0, -1, 0]);
  }
  return { positions: new Float32Array(positions), normals: new Float32Array(normals) };
}

/** Exact bounds, as glTF requires: a door that takes a whole end or strip leaves less than the unit box. */
function bounds(positions: Float32Array) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  positions.forEach((v, i) => { min[i % 3] = Math.min(min[i % 3], v); max[i % 3] = Math.max(max[i % 3], v); });
  return { min, max };
}

export function writeLayoutGlb(scene: Scene, engine = false, cutDoors = false): Uint8Array {
  const { positions, normals, indices } = unitCube();
  const cuts = cutDoors ? doorCuts(scene.objects) : null;
  const walls = Array.from(cuts?.walls ?? [], ([id, cut]) => ({ id, ...cutWall(cut) }));
  const cubeBytes = positions.byteLength + normals.byteLength + indices.byteLength;
  const bin = new Uint8Array(cubeBytes + walls.reduce((n, w) => n + w.positions.byteLength * 2, 0));
  bin.set(new Uint8Array(positions.buffer), 0);
  bin.set(new Uint8Array(normals.buffer), positions.byteLength);
  bin.set(new Uint8Array(indices.buffer), positions.byteLength * 2);
  let at = cubeBytes;
  const wallViews = walls.flatMap((w) => [w.positions, w.normals].map((data) => {
    bin.set(new Uint8Array(data.buffer), at);
    const view = { buffer: 0, byteOffset: at, byteLength: data.byteLength, target: 34962 };
    at += data.byteLength;
    return view;
  }));
  const objects = drawnObjects(scene);
  const names = engine ? visualNames(scene) : null;
  const primitive = (material: number) => ({
    attributes: { POSITION: 0, NORMAL: 1 },
    indices: 2,
    material,
  });
  const assigned=Array.from(new Map(objects.flatMap(o=>{const m=surfaceMaterial(scene,o);return m?[[m.id,m] as const]:[];})).values());
  const assignedIndex=new Map(assigned.map((m,i)=>[m.id,i+2]));
  const materialOf = (o: SceneObject) => assignedIndex.get(surfaceMaterial(scene,o)?.id??"") ?? (o.provenance === "exact" ? 0 : 1);
  const wallMesh = new Map(walls.map((w, i) => [w.id, assigned.length + 2 + i]));
  const nodes: Record<string, unknown>[] = objects.map((o) => ({
      name: names?.get(o.id) ?? o.name,
      // A door that cuts its wall is the hole itself: a node with a place and size, and nothing drawn.
      ...(cuts?.doors.has(o.id) ? {} : { mesh: wallMesh.get(o.id) ?? assignedIndex.get(surfaceMaterial(scene,o)?.id??"") ?? (o.provenance === "exact" ? 0 : 1) }),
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
        ...(cuts?.doors.has(o.id) ? { opensWall: cuts.doors.get(o.id) } : {}),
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
      ...walls.map((w, i) => ({ name: "wall with doors", primitives: [{
        attributes: { POSITION: 3 + i * 2, NORMAL: 4 + i * 2 }, material: materialOf(objects.find((o) => o.id === w.id)!),
      }] })),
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
      ...wallViews,
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 24, type: "VEC3", min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
      { bufferView: 1, componentType: 5126, count: 24, type: "VEC3" },
      { bufferView: 2, componentType: 5123, count: 36, type: "SCALAR" },
      ...walls.flatMap((w, i) => [
        { bufferView: 3 + i * 2, componentType: 5126, count: w.positions.length / 3, type: "VEC3", ...bounds(w.positions) },
        { bufferView: 4 + i * 2, componentType: 5126, count: w.normals.length / 3, type: "VEC3" },
      ]),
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
