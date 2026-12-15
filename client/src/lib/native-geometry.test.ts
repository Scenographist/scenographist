import { describe, expect, it } from 'vitest';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { Box3, Mesh } from 'three';
import { validateBytes } from 'gltf-validator';
import { compileNativeRecipe, nativeRecipeSchema } from '../../../shared/native/recipe';
import { nativeArtifacts, writeNativeGlb } from '../../../shared/native/glb';
import { glbJson, glbParts } from '../../../shared/glb-parts';

const frame = { version: 1, units: 'm', id: 'entry', revision: 7, name: 'Entrance', kind: 'frame',
  width: 3, height: 2, depth: .1, openingWidth: 2, openingHeight: 1.5 };

describe('native starter geometry', () => {
  it('independently decodes the 0.300 m³ frame with correct bounds, UVs, normals and outward faces', async () => {
    const out = writeNativeGlb(frame);
    expect(out.volumeM3).toBeCloseTo(.3, 12);
    const report = await validateBytes(out.bytes, {});
    expect(report.issues.numErrors).toBe(0);
    const gltf = await new GLTFLoader().parseAsync(out.bytes.slice().buffer, '');
    const bounds = new Box3().setFromObject(gltf.scene);
    expect(bounds.min.toArray()).toEqual([-1.5, 0, expect.closeTo(-.05, 6)]);
    expect(bounds.max.toArray()).toEqual([1.5, 2, expect.closeTo(.05, 6)]);
    let volume = 0, triangles = 0;
    const ids: string[] = [];
    gltf.scene.traverse(node => {
      if (!(node instanceof Mesh)) return;
      ids.push(node.userData.featureId);
      const p = node.geometry.attributes.position, n = node.geometry.attributes.normal, uv = node.geometry.attributes.uv;
      const index = node.geometry.index!;
      expect(uv.count).toBe(24); expect(n.count).toBe(24);
      for (let i = 0; i < index.count; i += 3) {
        const points = [0,1,2].map(j => [p.getX(index.getX(i+j)),p.getY(index.getX(i+j)),p.getZ(index.getX(i+j))]);
        const [a,b,c] = points, u = b.map((v,k) => v-a[k]), v = c.map((v,k) => v-a[k]);
        const cross = [u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];
        const k = index.getX(i);
        expect(cross[0]*n.getX(k)+cross[1]*n.getY(k)+cross[2]*n.getZ(k)).toBeGreaterThan(0);
        volume += (a[0]*(b[1]*c[2]-b[2]*c[1])+a[1]*(b[2]*c[0]-b[0]*c[2])+a[2]*(b[0]*c[1]-b[1]*c[0]))/6;
        triangles++;
      }
    });
    expect(volume).toBeCloseTo(.3, 7); expect(triangles).toBe(48);
    expect(ids.sort()).toEqual(out.features.map(f => f.id).sort());
    expect(glbParts(glbJson(out.bytes)).map(p => p.sourcePath)).toEqual(out.features.map(f => `id:${encodeURIComponent(f.id)}`));
    gltf.scene.traverse(o => { if (o instanceof Mesh) {o.geometry.dispose();o.material.dispose();} });
  });

  it('pins deterministic separate source/mesh hashes and retains feature/material IDs through regeneration', async () => {
    const a = await nativeArtifacts(frame), replay = await nativeArtifacts({...frame});
    expect(replay.bytes).toEqual(a.bytes); expect(replay.recipeSha256).toBe(a.recipeSha256);
    expect(replay.meshSha256).toBe(a.meshSha256); expect(a.meshSha256).toMatch(/^[a-f0-9]{64}$/);
    const b = await nativeArtifacts({...frame, revision: 8, openingWidth: 2.2});
    expect(b.features.map(f => [f.id,f.materialSlotId])).toEqual(a.features.map(f => [f.id,f.materialSlotId]));
    expect(b.meshSha256).not.toBe(a.meshSha256); expect(b.recipeSha256).not.toBe(a.recipeSha256);
    expect(b.volumeM3).toBeCloseTo(.27, 12);
  });

  it.each(['panel','platform'] as const)('builds a dimensioned %s without model or provider dependencies', kind => {
    const {openingWidth,openingHeight,...rest} = frame;
    const out = writeNativeGlb({...rest,kind});
    expect(out.features).toHaveLength(1); expect(out.volumeM3).toBeCloseTo(.6);
    expect(out.bounds).toEqual({min: [-1.5,0,-.05],max:[1.5,2,.05]});
  });

  it.each([
    {width: NaN}, {depth: Infinity}, {height: 0}, {width: 101}, {openingWidth: 3},
    {openingHeight: 2.1}, {units: 'mm'}, {id: '../foreign'}, {revision: -1}, {kind: 'unknown'},
  ])('refuses invalid native input before generating any bytes: %o', patch => {
    expect(() => writeNativeGlb({...frame,...patch})).toThrow();
    expect(nativeRecipeSchema.safeParse({...frame,...patch}).success).toBe(false);
  });

  it('does not mutate source geometry or claim reviewed fabrication fidelity', () => {
    const input = structuredClone(frame), out = compileNativeRecipe(input);
    expect(input).toEqual(frame); expect(out.fidelity).toBe('unreviewed');
    expect(out.provenance).toBe('authored');
  });
});
