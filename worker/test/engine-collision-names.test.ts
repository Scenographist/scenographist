// Engine collision node names per target (#377). Godot 4.7.2's default glTF
// import makes no collision from UCX_ names (0 shapes for 5 colliders, see
// docs/receiving/2026-12-11-godot.json); a Godot package names each collider
// <id>-convcolonly instead. Unreal and Unity keep UCX_<id>, byte for byte.
import { describe, expect, it } from 'vitest';
import type { Scene } from '../../shared/scene';
import { readGlbJson } from '../services/export/glb';
import { colliderNames, exportColliders, GODOT_COLLISION_HINT, writeCollisionGlb } from '../services/export/collision';
import { contributor, type ExportContext } from '../services/export/registry';
import { loadExtras, planPackage } from '../services/export/manifest';
import '../services/export/contributors';
import { obj } from './lens-helpers';

const scene: Scene = {
  id: 's', projectId: 'p', title: 'Collision names', discipline: 'architecture', revision: 3,
  bounds: { width: 24, depth: 18, height: 12 }, settings: {},
  objects: [
    obj('floor', { name: 'Floor', kind: 'platform', params: { deckThickness: 0.2 }, size: { width: 10, depth: 10, height: 0.2 }, position: { x: 0, y: -0.1, z: 0 } }),
    obj('ramp', { name: 'Ramp-col', kind: 'ramp', params: {}, size: { width: 2, depth: 3, height: 0.6 }, position: { x: 0, y: 0.3, z: 2.5 } }),
    // Two IDs that sanitize alike, and one ending in a Godot hint of its own.
    obj('post-a', { name: 'Post', kind: 'column', params: {} }),
    obj('post_a', { name: 'Post', kind: 'column', params: {} }),
    obj('rig_noimp', { name: 'Rig', kind: 'column', params: {} }),
    obj('door', { name: 'Door', kind: 'opening', params: { type: 'door' }, parentId: 'floor' }),
  ],
};

async function engine(target: string) {
  const ctx = { userId: 'u', sceneId: scene.id, scene, options: { target, engineWriterProfile: 1 }, env: {} } as unknown as ExportContext;
  const files: Record<string, Uint8Array | string> = {};
  for (const id of ['engine-collision', 'engine-manifest']) {
    const writer = contributor(id)!;
    const extra = await writer.load?.(ctx);
    for (const f of writer.plan(scene, extra)) files[f.path] = await writer.write(f.path, scene, extra, ctx);
  }
  const glb = readGlbJson(files['engine/collision.glb'] as Uint8Array);
  const manifest = JSON.parse(files['engine/manifest.json'] as string);
  return { glb, manifest, bytes: files['engine/collision.glb'] as Uint8Array };
}

describe('engine collision names per target (#377)', () => {
  it('plans a Godot visual-only package with no collision resource and explicit receiver notes', async () => {
    const options = { target: 'godot4', engineWriterProfile: 1, collision: false };
    const ctx = { userId: 'u', sceneId: scene.id, scene, options, env: {} } as unknown as ExportContext;
    const extras = await loadExtras(ctx, 'engine');
    const plan = planPackage(scene, 'engine', extras, options);
    const paths = plan.files.map(file => file.path);
    expect(paths).toContain('engine/scene.glb');
    expect(paths).toContain('engine/manifest.json');
    expect(paths).not.toContain('engine/collision.glb');
    expect(plan.warnings).toContain('No collision resource is included. Visual import cannot qualify this package as playable.');
    const bytes = await contributor('engine-manifest')!.write('engine/manifest.json', scene, extras['engine-manifest'], ctx);
    const manifest = JSON.parse(String(bytes));
    expect(manifest).toMatchObject({ engine: 'godot4', collision: null, profile: { collision: 'absent' } });
    expect(manifest.note).toContain('no collision resource');
    expect(manifest.objects.every((object: { collision: unknown }) => object.collision === null)).toBe(true);
  });

  it('names Godot colliders with the convex collision-only hint, one unique node per object', async () => {
    const { glb, manifest } = await engine('godot4');
    const names = glb.nodes.map((n: { name: string }) => n.name);
    expect(names).toEqual(['floor', 'ramp', 'post_a', 'post_a_2', 'rig_noimp'].map((n) => n + GODOT_COLLISION_HINT));
    // The hint is the only suffix Godot reads: an ID ending in _noimp stays a body.
    expect(names.every((n: string) => n.endsWith(GODOT_COLLISION_HINT))).toBe(true);
    // Stable source IDs ride in the extras; the opening has no collider.
    expect(glb.nodes.map((n: { extras: { objectId: string } }) => n.extras.objectId)).toEqual(['floor', 'ramp', 'post-a', 'post_a', 'rig_noimp']);
    // The manifest names the exact node of each collider.
    const declared = manifest.objects.filter((o: { collision: unknown }) => o.collision).map((o: { id: string; collision: { node: string } }) => [o.id, o.collision.node]);
    expect(declared).toEqual(glb.nodes.map((n: { name: string; extras: { objectId: string } }) => [n.extras.objectId, n.name]));
    expect(manifest.objects.find((o: { id: string }) => o.id === 'door').collision).toBeNull();
    expect(manifest.note).toContain('-convcolonly');
    expect(manifest.note).not.toContain('-col import hint');
  });

  it('keeps the UCX convention and disambiguates colliding names for Unreal and Unity', async () => {
    const ue5 = await engine('ue5'), unity = await engine('unity6');
    expect(ue5.glb.nodes.map((n: { name: string }) => n.name)).toEqual(['UCX_floor', 'UCX_ramp', 'UCX_post_a', 'UCX_post_a_2', 'UCX_rig_noimp']);
    expect(ue5.manifest.objects.find((o: { id: string }) => o.id === 'ramp').collision.node).toBe('UCX_ramp');
    expect(unity.bytes).toEqual(ue5.bytes);
    // A direct write with no target is a Godot one, like the package default.
    expect(writeCollisionGlb(scene)).toEqual((await engine('godot4')).bytes);
    expect(writeCollisionGlb(scene, { target: 'ue5', profile: 1 })).toEqual(ue5.bytes);
    expect(readGlbJson(writeCollisionGlb(scene, { target: 'ue5' })).nodes[3].name).toBe('UCX_post_a');
  });

  it('gives Godot the same geometry as Unreal: only node names differ', async () => {
    const godot = await engine('godot4'), ue5 = await engine('ue5');
    const strip = (g: { nodes: { name?: string }[] }) => ({ ...g, nodes: g.nodes.map(({ name: _name, ...rest }) => rest) });
    expect(strip(godot.glb)).toEqual(strip(ue5.glb));
  });

  it('never gives two colliders one Godot name, whatever the IDs', () => {
    const ids = ['a-b', 'a_b', 'a_b_2', 'a.b', 'A_b'];
    const names = [...colliderNames(ids.map((objectId) => ({ objectId }))).values()];
    expect(new Set(names).size).toBe(ids.length);
    expect(names).toEqual(['a_b', 'a_b_2', 'a_b_2_2', 'a_b_3', 'A_b'].map((n) => n + GODOT_COLLISION_HINT));
    expect(exportColliders(scene).map((c) => c.objectId)).not.toContain('door');
  });
});
