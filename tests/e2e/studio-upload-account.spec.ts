import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene } from '../../shared/scene';

// #514: another tab signs the browser in to a second account while Studio still
// shows the first. The picture must not be stored for the second.
test('an image added in Studio is not stored in an account another tab signed in to', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL: baseURL!, viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  await fixtureOwner(context, 'upload-first');
  const project = await (await context.request.post('/api/projects', { data: { title: 'Upload account', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Reference room', bounds: { width: 24, depth: 18, height: 12 } } })).json() as Scene;
  const page = await context.newPage();
  await page.goto(`/studio/${scene.id}`);
  const picture = page.getByLabel('Reference image');
  await expect(picture).toBeAttached();

  await fixtureOwner(context, 'upload-second');
  const answered = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/assets');
  await picture.setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) });
  expect((await answered).status()).toBe(401);
  await expect(page.getByText('signed in to another account')).toBeVisible();
  await context.close();
});
