import { expect, type BrowserContext } from '@playwright/test';
import type { Scene, SceneObjectInput } from '../../shared/scene';
import { fixtureOwner } from '../e2e/fixture-auth';

export async function seedScene(context: BrowserContext, count: number, title: string) {
  await fixtureOwner(context, 'advisory-scene');
  const api = context.request;
  const project = await api.post('/api/projects', { data: { title, category: 'stage-design', chatType: 'concept' } });
  expect(project.status()).toBe(201);
  const created = await api.post(`/api/projects/${(await project.json()).id}/scenes`, {
    data: { title, bounds: { width: 30, depth: 30, height: 6 } },
  });
  expect(created.status()).toBe(201);
  let scene = await created.json() as Scene;
  const objects: SceneObjectInput[] = Array.from({ length: count }, (_, index) => ({
    id: `box-${index}`, parentId: null, name: `Exhibit ${index + 1}`,
    group: 'set', role: 'platform', kind: 'box', params: {},
    position: { x: index % 25 - 12, y: 0.25, z: Math.floor(index / 25) - 9.5 },
    size: { width: 0.5, height: 0.5, depth: 0.5 }, rotation: { x: 0, y: 0, z: 0 },
    status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false,
  }));
  for (let start = 0; start < count; start += 100) {
    const added = await api.post(`/api/scenes/${scene.id}/ops`, {
      data: { baseRevision: scene.revision, ops: objects.slice(start, start + 100).map((object) => ({ type: 'add', object })) },
    });
    expect(added.status()).toBe(200);
    scene = await added.json() as Scene;
  }
  expect(scene.objects).toHaveLength(count);
  return scene;
}
