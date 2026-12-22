import { expect, it } from 'vitest';
import { Q1_FIXTURE } from '../../shared/acceptance/q1-fixture';
import { fixtureTake } from '../../native/render/testing/fixture';
import { buildFrozenNativeTake, compileFrozenNativeTake } from '../../shared/native/frozen-take';

it('derives A/B aperture corners from Q1 dimensions and the historical fixture poses', async () => {
  const { opening, takes, base } = Q1_FIXTURE;
  const results = await Promise.all((['A', 'B'] as const).map(async label => {
    const fixture = fixtureTake({ take: label });
    const source = fixture.manifest.instances.find(instance => instance.id === opening.id)!;
    const height = Number(opening.outer.h);
    const scene = {
      projectId: fixture.manifest.source.projectId,
      sceneId: base.sceneId,
      ...takes[label],
    };
    const sealed = await buildFrozenNativeTake(scene, {
      version: 1, units: 'm', id: base.sceneId, revision: takes[label].sceneRevision,
      definitions: [{
        version: 1, units: 'm', id: opening.id, revision: takes[label].sceneRevision,
        name: 'Framed opening', kind: 'frame', width: Number(opening.outer.w), height,
        depth: Number(opening.outer.d), openingWidth: Number(opening.aperture[label].w),
        openingHeight: Number(opening.aperture[label].h),
      }],
      instances: [{
        id: source.id, definitionId: opening.id, parentId: source.parentId,
        position: [source.position_m.x, source.position_m.y - height / 2, source.position_m.z],
        rotation: [source.rotation_deg.x, source.rotation_deg.y, source.rotation_deg.z],
        locked: false, materialOverrides: {},
      }],
    }, []);
    const compile = () => compileFrozenNativeTake(sealed.manifest, sealed.digest,
      async digest => sealed.files.get(digest) ?? null);
    const result = await compile();
    expect(result.bytes).toEqual((await compile()).bytes);
    const aperture = result.compiled.instances[0].openingCorners!;
    expect(aperture.map(point => point[0])).toEqual(aperture.map(() => source.position_m.x));
    expect(aperture[1][2] - aperture[0][2]).toBeCloseTo(-Number(opening.aperture[label].w), 12);
    expect(aperture[2][1] - aperture[1][1]).toBeCloseTo(Number(opening.aperture[label].h), 12);
    expect(sealed.manifest.definitions[0].volumeM3).toBeCloseTo(Number(opening.volume[label]), 12);
    return result;
  }));
  expect(results[0].digest).not.toBe(results[1].digest);
  expect(results[0].compiled.instances[0].parts).toEqual(results[1].compiled.instances[0].parts);
});
