import * as THREE from 'three';
import type { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { parseNativeCells, type NativeCells } from '@shared/native-cells/manifest';
import { composeNativeWorld } from '@shared/native/composition';
import type { FrozenNativeManifest } from '@shared/native/frozen-take';
import { NativeCellLoader } from '@/lib/native-cell-loader';
import { disposeObject } from './model-cache';
import { validateGlb } from './glb-validation';

type StreamResource = { root: THREE.Group; dispose(): void };
type MountedInstance = { root: THREE.Group; materials: THREE.Material[] };

export function streamFrozenNativeWorld(input: {
  takeId: string; projectId: string; sceneId: string; revision: number; world: THREE.Scene; manifest: FrozenNativeManifest;
  status: (message: string, failure?: 'manifest' | 'detail') => void;
  summaries: (objects: NativeCells["objects"]) => void;
  readyObjects: (ids: string[]) => void;
}) {
  const stop = new AbortController();
  const endpoint = `/api/takes/${encodeURIComponent(input.takeId)}/native-world/v1`;
  const layer = new THREE.Group();
  input.world.add(layer);
  const mounted = new Map<string, MountedInstance>();
  let loader: NativeCellLoader<StreamResource> | undefined;
  let focus: THREE.Vector3 | undefined;
  let select: ((focus: THREE.Vector3) => void) | undefined;
  let retryCell: (() => void) | undefined;

  function unmount(id: string, entry: MountedInstance) {
    entry.root.removeFromParent();
    entry.materials.forEach(material => material.dispose());
    mounted.delete(id);
  }

  async function get(path: string, signal = stop.signal) {
    const response = await fetch(endpoint + path, { signal, credentials: 'same-origin' });
    if (!response.ok) throw new Error('Frozen native detail could not be read');
    return response;
  }

  async function start() {
    input.status('Loading frozen world summaries…');
    const rawCells = await get('/cells').then(response => response.json());
    const { manifest } = input;
    if (stop.signal.aborted) return;
    const cells = parseNativeCells(rawCells);
    if (manifest.source.projectId !== input.projectId || manifest.source.takeId !== input.takeId ||
      manifest.source.sceneId !== input.sceneId || manifest.source.sceneRevision !== input.revision ||
      input.revision !== cells.worldRevision || manifest.composition.id !== cells.worldId ||
      cells.projectId !== input.projectId || !cells.cells.length) throw new Error('Frozen world scope changed');
    input.summaries(cells.objects);
    const { instances } = composeNativeWorld(manifest.composition);
    const instancesById = new Map(instances.map(instance => [instance.id, instance]));
    const assets = new Map(manifest.definitions.map(definition => [definition.id, definition.mesh.sha256]));
    const palette = new Map(manifest.materials.map(material => [material.id, material]));
    // Only a take with frozen detail needs the reader, so Studio does not start with it.
    let gltf: Promise<GLTFLoader> | undefined;
    const reader = () => gltf ??= import('three/addons/loaders/GLTFLoader.js').then(({ GLTFLoader }) => new GLTFLoader())
      .catch((error: unknown) => { gltf = undefined; throw error; });
    const resources = new NativeCellLoader<StreamResource>(cells, {
      projectId: input.projectId,
      maximumConcurrent: 2,
      maximumPayloadBytes: 16 * 1024 * 1024,
      readAuthorized: async (_projectId, asset, signal) => {
        if (asset.key !== asset.sha256) throw new Error('Invalid frozen asset locator');
        return new Uint8Array(await (await get(`/files/${asset.sha256}`, signal)).arrayBuffer());
      },
      decode: async bytes => {
        validateGlb(bytes);
        const result = await (await reader()).parseAsync(Uint8Array.from(bytes).buffer, '');
        return { root: result.scene, dispose: () => disposeObject(result.scene) };
      },
    });
    loader = resources;
    let current: NativeCells['cells'][number] | undefined;
    let selection = 0;
    const gap = (x: number, low: number, high: number) => Math.max(low - x, x - high, 0);
    select = target => {
      const distance = (cell: NativeCells['cells'][number]) => {
        const { min, max } = cell.bounds;
        return gap(target.x, min[0], max[0]) ** 2 + gap(target.z, min[2], max[2]) ** 2;
      };
      const includes = (cell: NativeCells['cells'][number]) => {
        const { min, max } = cell.bounds;
        return target.x >= min[0] && target.x < max[0] && target.z >= min[2] && target.z < max[2];
      };
      if (stop.signal.aborted || (current && includes(current))) return;
      const cell = cells.cells.find(includes) ??
        cells.cells.reduce((nearest, candidate) => distance(candidate) < distance(nearest) ? candidate : nearest);
      if (current === cell) return;
      try { resources.select([cell.id]); }
      catch {
        selection++;
        current = cell;
        retryCell = undefined;
        resources.select([]);
        for (const [id, entry] of Array.from(mounted)) unmount(id, entry);
        input.readyObjects([]);
        input.status(`Cell ${cell.id} exceeds the detail budget · object summaries available`);
        return;
      }
      current = cell;
      const wanted = new Set(cell.objectIds);
      for (const [id, entry] of Array.from(mounted)) if (!wanted.has(id)) unmount(id, entry);
      input.readyObjects(Array.from(mounted.keys()));
      retryCell = () => {
        resources.retry();
        settle(cell, wanted);
      };
      settle(cell, wanted);
    };
    function settle(cell: NativeCells['cells'][number], wanted: Set<string>) {
      const request = ++selection;
      input.status(`Loading cell ${cell.id} · ${cells.objects.length} world objects`);
      void resources.settled().then(snapshot => {
        if (stop.signal.aborted || request !== selection) return;
        for (const id of Array.from(wanted)) {
          if (mounted.has(id)) continue;
          const instance = instancesById.get(id);
          const digest = instance?.definitionId ? assets.get(instance.definitionId) : undefined;
          const resource = digest ? resources.resource(digest) : undefined;
          if (!instance || !resource) continue;
          const clone = resource.root.clone(true);
          const materials: THREE.Material[] = [];
          clone.traverse(node => {
            const mesh = node as THREE.Mesh;
            const materialId = instance.materialOverrides[node.userData.featureId];
            const override = materialId ? palette.get(materialId) : undefined;
            if (mesh.isMesh && override) {
              const replacement = new THREE.MeshStandardMaterial({ color: override.color, roughness: override.roughness, metalness: override.metalness });
              mesh.material = replacement;
              materials.push(replacement);
            }
          });
          const group = new THREE.Group();
          group.matrix.fromArray(instance.worldMatrix);
          group.matrixAutoUpdate = false;
          group.add(clone);
          layer.add(group);
          mounted.set(id, { root: group, materials });
        }
        input.readyObjects(Array.from(mounted.keys()));
        if (snapshot.assets.some(asset => asset.state === 'error')) {
          input.status(`Cell ${cell.id} has unavailable detail · object summaries available`, 'detail');
        } else {
          input.status(`Frozen cell ${cell.id} · ${mounted.size} visible · ${snapshot.deliveredPayloadBytes} mesh bytes received`);
        }
      });
    }
    if (focus) select(focus);
  }

  void start().catch(() => {
    if (!stop.signal.aborted) input.status('Frozen world summaries are unavailable', 'manifest');
  });
  return {
    update(target: THREE.Vector3) {
      if (select) select(target);
      else focus = target.clone();
    },
    retry() { retryCell?.(); },
    dispose() {
      stop.abort();
      for (const [id, entry] of Array.from(mounted)) unmount(id, entry);
      loader?.dispose();
      layer.removeFromParent();
    },
  };
}
