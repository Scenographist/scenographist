import { expect, it } from 'vitest';
import { isOwnerSceneMedia } from '../lib/scene-media-access';

const sha = 'a1'.repeat(32);
const mesh = `users/owner/projects/project-1/cad/${sha}.glb`;

it('admits a saved CAD display mesh for its owner only', () => {
  expect(isOwnerSceneMedia('owner', mesh)).toBe(true);
  expect(isOwnerSceneMedia('other', mesh)).toBe(false);
});

it.each([
  `users/owner/projects/project-1/files/${sha}.glb`,
  `users/owner/projects/project-1/${sha}.glb`,
  `users/owner/projects/cad/${sha}.glb`,
  `users/owner/projects/project-1/files/cad/${sha}.glb`,
  `users/owner/projects/project-1/cad/nested/${sha}.glb`,
  `users/owner/projects/project-1/cad/../files/${sha}.glb`,
  `users/owner/projects/../cad/${sha}.glb`,
  'users/owner/projects/project-1/cad/notes.glb',
  `users/owner/projects/project-1/cad/${sha.toUpperCase()}.glb`,
  `users/owner/projects/project-1/cad/${sha}.json`,
  `users/owner/projects/project-1/cad/${sha}.glb.json`,
  `users/owner/projects/project-1/cad/${sha}.glb\n`,
  `users/owner/exports/project-1/cad/${sha}.glb`,
  `users/owner/publications/project-1/cad/${sha}.glb`,
  `users/owner/quarantine/project-1/cad/${sha}.glb`,
  'users/owner/',
  'users/owner//exports/pack.zip',
])('keeps %j private', key => {
  expect(isOwnerSceneMedia('owner', key)).toBe(false);
});
