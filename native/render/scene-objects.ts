/**
 * The scene's own objects in a compiled take v2 (#374, #445): walls with their
 * doors and windows cut out, floors, columns and ramps in their saved shape.
 * An uploaded or generated model is drawn from its file, with the parts that
 * were split from it. Anything else is a box of its saved size, and is listed
 * as one. So is a model whose file cannot be read: it is a stand-in, which a
 * full render refuses.
 */
import { unitCube } from '../../shared/export/box-glb';
import { openingCuts, wallPieces } from '../../shared/lens/games/doorways';
import { objectParts, partOwner, partVisible } from '../../shared/part-tree';
import type { SceneObject } from '../../shared/scene';
import type { FrozenScene } from '../../shared/native/frozen-scene';
import type { MeshFile, TakeInstance, TakeMesh } from './take-manifest';
import { fitUpload, type PartRef, type Upload } from './upload-mesh';

type FrozenObject = FrozenScene['objects'][number];
type Note = { id: string; reason: string };
export interface SceneShapes { meshes: { mesh: TakeMesh; data: MeshFile }[]; instances: TakeInstance[]; notShown: Note[]; /** SHA-256 of each file that is drawn. */ drawn: Set<string> }

/** Kinds whose box is their shape. */
const BOXES = new Set(['wall', 'platform', 'column', 'volume']);
const modelOf = (o: FrozenObject | undefined) => o?.fidelity === 'file' ? o.files.find(f => f.role === 'asset')?.sha256 : undefined;
/** The model files the renderer reads for these objects. */
export const modelFiles = (objects: readonly FrozenObject[]) => new Set(objects.flatMap(o => o.kind !== 'world' ? modelOf(o) ?? [] : []));
export const uploadMaterialId = (sha256: string) => (index: number) => `${sha256}#${index < 0 ? 'none' : index}`;

const cube = unitCube(), corners = Array.from(cube.positions), order = Array.from(cube.indices);
type Box = { center: [number, number, number]; size: [number, number, number] };

const boxes = (list: Box[]): MeshFile => ({
  units: 'metres', uvs: [],
  positions: list.flatMap(({ center, size }) => corners.map((v, i) => v * size[i % 3] + center[i % 3])),
  indices: list.flatMap((_, n) => order.map(i => i + n * (corners.length / 3))),
});
/** Rises along its own +Z, as in Studio's walk and the frozen collision shapes. */
const wedge = ({ width, height, depth }: FrozenObject['size']): MeshFile => {
  const x = width / 2, y = height / 2, z = depth / 2;
  return { units: 'metres', uvs: [],
    positions: [-x, -y, -z, x, -y, -z, x, -y, z, -x, -y, z, -x, y, z, x, y, z],
    indices: [0, 1, 2, 0, 2, 3, 3, 2, 5, 3, 5, 4, 0, 4, 5, 0, 5, 1, 0, 3, 4, 1, 5, 2] };
};

export function sceneShapes(objects: readonly FrozenObject[], materialOf: (id: string) => string | null, plain: string, uploads: ReadonlyMap<string, Upload | string>): SceneShapes {
  const out: SceneShapes = { meshes: [], instances: [], notShown: [], drawn: new Set() }, note = (id: string, reason: string) => { out.notShown.push({ id, reason }); };
  // The cut rules read a wall with a mesh of its own as uncut.
  const cuts = openingCuts(objects.map(o => ({ ...o, asset: o.fidelity === 'authored' ? null : 'file' })) as unknown as SceneObject[]);
  const tree = objects.map(o => ({ ...o, asset: modelOf(o) ?? null })) as unknown as SceneObject[], byId = new Map(objects.map(o => [o.id, o]));
  const place = (o: FrozenObject, fidelity: TakeMesh['fidelity'], data: MeshFile, material: string) => {
    const id = `object:${o.id}`;
    out.meshes.push({ mesh: { id, file: id, fidelity }, data });
    // Saved poses are absolute, so a parent does not move its children a second time.
    out.instances.push({ id: o.id, name: o.name, meshId: id, parentId: null, position_m: o.position, rotation_deg: o.rotation, scale: { x: 1, y: 1, z: 1 }, materialId: material, kind: o.kind });
  };
  const paletteMaterial = (o: FrozenObject) => {
    const material = o.materialId === null ? plain : materialOf(o.materialId);
    if (material === null) note(o.id, 'its material is not in the palette, so it is drawn grey');
    return material ?? plain;
  };
  /** Draws a model, or one part of its owner's. Returns why it could not. */
  const drawModel = (o: FrozenObject, sha256: string, pick: Parameters<typeof fitUpload>[2]): string | null => {
    const upload = uploads.get(sha256) ?? 'it is not a GLB';
    if (typeof upload === 'string') return upload;
    let data: MeshFile;
    try { data = fitUpload(upload, o.size, pick, uploadMaterialId(sha256)); } catch (e) { return (e as Error).message; }
    // As in Studio: a part takes its own scene material when it has one, and a whole model keeps the file's.
    const painted = 'only' in pick && o.materialId !== null;
    if (painted) delete data.faceMaterials;
    place(o, 'exact', data, painted ? paletteMaterial(o) : plain);
    out.drawn.add(sha256);
    for (const reason of upload.notShown) note(o.id, reason);
    return null;
  };
  for (const [n, o] of Array.from(objects.entries())) {
    if (!o.visible || (cuts.doors.has(o.id) && o.fidelity !== 'file')) continue;
    if (o.kind === 'part' && partOwner(tree, tree[n]) && !partVisible(tree, tree[n])) continue;
    const model = modelOf(o);
    if (model && o.kind !== 'world') {
      const problem = drawModel(o, model, { without: objectParts(tree, o.id).map(p => p.params.meshRef as PartRef) });
      if (problem === null) continue;
      note(o.id, `its model is not drawn: ${problem}`);
    }
    if (o.kind === 'part' && o.fidelity === 'authored' && o.params.meshRef !== null && o.params.meshRef !== undefined) {
      const owner = modelOf(byId.get(partOwner(tree, tree[n])?.id ?? ''));
      if (owner) {
        const problem = drawModel(o, owner, { only: o.params.meshRef as PartRef });
        if (problem !== null) note(o.id, `it is a piece of a model that is not drawn: ${problem}`);
        continue;
      }
    }
    if (o.kind === 'world') { note(o.id, 'a scanned or generated world is not drawn'); continue; }
    if (o.kind === 'part' && o.fidelity === 'authored') { note(o.id, 'it is a piece of another object and has no shape of its own'); continue; }
    if (o.kind === 'cable' && o.fidelity !== 'file') { note(o.id, 'a cable is not drawn'); continue; }
    if (o.kind === 'opening' && o.fidelity !== 'file') { note(o.id, 'it does not open a wall, so it is not drawn'); continue; }
    const { width, height, depth } = o.size, exact = o.fidelity === 'authored', cut = exact ? cuts.walls.get(o.id) : undefined;
    const data = cut
      ? boxes(wallPieces(cut).map(r => {
          const s = (r.s0 + r.s1) / 2, y = (r.y0 + r.y1) / 2, length = r.s1 - r.s0, tall = r.y1 - r.y0;
          return cut.along === 'x' ? { center: [s, y, 0], size: [length, tall, depth] } : { center: [0, y, s], size: [width, tall, length] };
        }))
      : exact && o.kind === 'ramp' ? wedge(o.size) : boxes([{ center: [0, 0, 0], size: [width, height, depth] }]);
    if (exact && o.kind !== 'ramp' && !BOXES.has(o.kind)) note(o.id, 'it is drawn as a box of its size');
    place(o, exact ? 'exact' : 'proxy', data, paletteMaterial(o));
  }
  return out;
}
