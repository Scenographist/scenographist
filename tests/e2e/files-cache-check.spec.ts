import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

test.use({ screenshot: 'off', trace: 'off' });

// No routing/interception here: Playwright routing disables the HTTP cache and
// would hide the original same-browser account-switch regression.
test('saved project file rechecks ownership after a browser account switch', async ({ page, context }) => {
  await fixtureOwner(context, 'files-cache-owner');
  const created = await context.request.post('/api/projects', {
    data: { title: 'Cache ownership', category: 'stage-design', chatType: 'concept' },
  });
  expect(created.status()).toBe(201);
  const project = await created.json() as { id: string };
  const upload = await context.request.post(`/api/projects/${project.id}/files`, {
    data: Buffer.from('\x89PNG\r\n\x1a\nsynthetic private photo', 'latin1'),
    headers: { 'Content-Type': 'image/png', 'X-Filename': 'private.png' },
  });
  expect(upload.status()).toBe(201);
  const file = await upload.json() as { url: string };
  await page.goto(`/files?project=${project.id}`);
  const browserRead = () => page.evaluate(async url => {
    const response = await fetch(url);
    await response.arrayBuffer();
    return response.status;
  }, file.url);
  expect(await browserRead()).toBe(200);
  await context.clearCookies();
  expect(await browserRead()).toBe(401);
  await fixtureOwner(context, 'files-cache-stranger');
  expect((await context.request.get(file.url)).status()).toBe(404);
  expect(await browserRead()).toBe(404);
});
