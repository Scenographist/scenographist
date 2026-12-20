import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { NativeCells } from '@shared/native-cells/manifest';
import { composeNativeWorld } from '@shared/native/composition';
import type { FrozenNativeManifest } from '@shared/native/frozen-take';
import { NativeCellLoader } from '@/lib/native-cell-loader';
import { disposeObject } from './model-cache';

type StreamResource = { root: THREE.Group; dispose(): void };
type MountedInstance = { root: THREE.Group; materials: THREE.Material[] };

export function streamFrozenNativeWorld(input: {
  takeId: string; projectId: string; world: THREE.Scene;
  status: (message: string) => void;
  summaries: (objects: NativeCells["objects"]) => void;
}) {
  const stop = new AbortController();
  const endpoint = `/api/takes/${encodeURIComponent(input.takeId)}/native-world/v1`;
  const layer = new THREE.Group();
  input.world.add(layer);
  const mounted = new Map<string, MountedInstance>();
  let loader: NativeCellLoader<StreamResource> | undefined;
  let focus: THREE.Vector3 | undefined;
  let select: ((focus: THREE.Vector3) => void) | undefined;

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
    const [data, cells] = await Promise.all([
      get('').then(response => response.json() as Promise<{ manifest: FrozenNativeManifest }>),
      get('/cells').then(response => response.json() as Promise<NativeCells>),
    ]);
    if (stop.signal.aborted) return;
    if (data.manifest.source.projectId !== input.projectId || data.manifest.source.takeId !== input.takeId ||
      data.manifest.source.sceneRevision !== cells.worldRevision || !cells.cells.length) throw new Error('Frozen world scope changed');
    input.summaries(cells.objects);
    const { instances } = composeNativeWorld(data.manifest.composition);
    const instancesById = new Map(instances.map(instance => [instance.id, instance]));
    const assets = new Map(data.manifest.definitions.map(definition => [definition.id, definition.mesh.sha256]));
    const palette = new Map(data.manifest.materials.map(material => [material.id, material]));
    const gltf = new GLTFLoader();
    const resources = new NativeCellLoader<StreamResource>(cells, {
      projectId: input.projectId,
      maximumConcurrent: 2,
      maximumPayloadBytes: 16 * 1024 * 1024,
      readAuthorized: async (_projectId, asset, signal) => {
        if (asset.key !== asset.sha256) throw new Error('Invalid frozen asset locator');
        return new Uint8Array(await (await get(`/files/${asset.sha256}`, signal)).arrayBuffer());
      },
      decode: async bytes => {
        const result = await gltf.parseAsync(Uint8Array.from(bytes).buffer, '');
        return { root: result.scene, dispose: () => disposeObject(result.scene) };
      },
    });
    loader = resources;
    let current: NativeCells['cells'][number] | undefined;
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
      current = cell;
      const wanted = new Set(cell.objectIds);
      for (const [id, entry] of Array.from(mounted)) if (!wanted.has(id)) unmount(id, entry);
      try { resources.select([cell.id]); }
      catch {
        input.status('Frozen cell exceeds the detail budget');
        return;
      }
      input.status(`Loading cell ${cell.id} · ${cells.objects.length} world objects`);
      void resources.settled().then(snapshot => {
        if (stop.signal.aborted || current !== cell) return;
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
        input.status(snapshot.assets.some(asset => asset.state === 'error')
          ? `Cell ${cell.id} has unavailable detail · ${cells.objects.length} world objects`
          : `Frozen cell ${cell.id} · ${mounted.size} visible · ${snapshot.deliveredPayloadBytes} mesh bytes received`);
      });
    };
    if (focus) select(focus);
  }

  void start().catch(() => {
    if (!stop.signal.aborted) input.status('Frozen detail is unavailable. Exit and reopen this take to retry.');
  });
  return {
    update(target: THREE.Vector3) {
      if (select) select(target);
      else focus = target.clone();
    },
    dispose() {
      stop.abort();
      for (const [id, entry] of Array.from(mounted)) unmount(id, entry);
      loader?.dispose();
      layer.removeFromParent();
    },
  };
}
