import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene } from '../../shared/scene';

// #159: a layout job survives a reload, and a closed page stops asking about it.
// The job routes are stubs: no provider runs and nothing is stored.
test('a reload picks the same image layout up again', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL: baseURL!, viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
  await fixtureOwner(context, 'layout-reload');
  const project = await (await context.request.post('/api/projects', { data: { title: 'Layout reload', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Reference room', bounds: { width: 24, depth: 18, height: 12 } } })).json() as Scene;
  const page = await context.newPage();
  let started = 0, checks = 0, done = false;
  await page.route('**/api/assets', (r) => r.fulfill({ status: 201, json: { key: 'users/u/a.png' } }));
  await page.route('**/image-layouts/estimate', (r) => r.fulfill({ json: { configured: true, price: { credits: 16, minutes: 5 }, unit: 'credits' } }));
  await page.route('**/image-layouts', (r) => { started++; return r.fulfill({ status: 202, json: { jobId: 'job-1' } }); });
  await page.route('**/image-layouts/job-1', (r) => {
    checks++;
    return r.fulfill({ json: done
      ? { status: 'succeeded', error: null, objects: [{ sourceId: 'box', objectId: 'img', name: 'Box', size: { width: 1, depth: 1, height: 1 }, confidence: null, asset: null, state: 'ok', violations: [] }] }
      : { status: 'running', error: null, objects: [] } });
  });

  await page.goto(`/studio/${scene.id}`);
  await page.getByLabel('Reference image').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: Buffer.from([1]) });
  await page.getByRole('button', { name: 'Make blockout' }).click();
  await expect(page.getByRole('button', { name: 'Cancel job' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Cancel job' })).toBeVisible();

  // Leaving within the app stops the checks.
  await page.evaluate(() => { history.pushState(null, '', '/dashboard'); dispatchEvent(new PopStateEvent('popstate')); });
  await expect(page.getByRole('button', { name: 'Cancel job' })).toHaveCount(0);
  const left = checks;
  await page.waitForTimeout(4500); // two intervals
  expect(checks).toBe(left);

  done = true;
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByRole('button', { name: 'Apply 1' })).toBeVisible();
  expect(started).toBe(1);
  await context.close();
});
