import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #152: real uploads through the local Worker and R2, with synthetic bytes only.
test.use({ isMobile: true, hasTouch: true, screenshot: 'off', trace: 'off' });

const photo = (marker: string) => ({
  name: `site-${marker}.png`,
  mimeType: 'image/png',
  buffer: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`synthetic ${marker}`)]),
});

async function expectNothingOffScreen(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  for (const id of ['button-upload', 'button-take-photo', 'tab-all', 'tab-images', 'tab-documents', 'tab-cad', 'button-view-grid', 'button-view-list', 'select-files-project']) {
    const box = (await page.getByTestId(id).boundingBox())!;
    const width = page.viewportSize()!.width;
    expect(box.x, id).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, id).toBeLessThanOrEqual(width);
    expect(Math.min(box.width, box.height), id).toBeGreaterThanOrEqual(24);
  }
}

test('Files reconciles a lost response after R2 commit, cancellation, retry and reopening', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixtureOwner(context, 'files-response-loss');
  const created = await context.request.post('/api/projects', { data: { title: 'Response loss', category: 'stage-design', chatType: 'concept' } });
  expect(created.status()).toBe(201);
  const { id } = await created.json() as { id: string };
  const endpoint = `/api/projects/${id}/files`;
  await page.goto(`/files?project=${id}`);
  await expect(page.getByTestId('files-empty')).toBeVisible();
  let loseResponse = true;
  await page.route(`**${endpoint}`, async route => {
    if (route.request().method() === 'POST' && loseResponse) {
      loseResponse = false;
      // The actual local Worker writes the complete body to R2 first. Only its
      // response is lost; this is different from the pre-Worker interruption above.
      const response = await route.fetch();
      expect(response.status()).toBe(201);
      await route.abort('connectionreset');
    } else await route.continue();
  });
  const file = photo('committed-response-lost');
  await page.getByTestId('input-upload-files').setInputFiles(file);
  const item = page.getByTestId('upload-item');
  await expect(item).toHaveAttribute('data-status', 'failed');
  await expect(item).toContainText('The server may have received this file. Retry is safe.');
  await expect(page.getByTestId('files-summary')).toContainText('1 file');
  await item.getByTestId('button-retry-upload').tap();
  await expect(page.getByTestId('upload-queue')).toHaveCount(0);
  await expect(page.getByText('Already in this project').first()).toBeVisible();
  const saved = await (await context.request.get(endpoint)).json() as { id: string; url: string }[];
  expect(saved).toHaveLength(1);
  expect(Buffer.from(await (await context.request.get(saved[0].url)).body()).equals(file.buffer)).toBe(true);

  // Hold the next request before forwarding it. Abort the browser transfer, then
  // retry the exact same File against the actual Worker. Mid-body truncation is
  // covered separately in the Worker stream tests.
  await page.unroute(`**${endpoint}`);
  let held = false;
  let release!: () => void;
  const released = new Promise<void>(resolve => { release = resolve; });
  await page.route(`**${endpoint}`, async route => {
    if (route.request().method() === 'POST' && !held) {
      held = true;
      await released;
      await route.abort('aborted');
    } else await route.continue();
  });
  const second = photo('cancel-and-retry');
  await page.getByTestId('input-upload-files').setInputFiles(second);
  await expect.poll(() => held).toBe(true);
  await page.getByTestId('button-cancel-upload').tap();
  await expect(item).toHaveAttribute('data-status', 'cancelled');
  await expect(item).toContainText('The server may have received this file. Retry is safe.');
  release();
  await item.getByTestId('button-retry-upload').tap();
  await expect(page.getByTestId('upload-queue')).toHaveCount(0);
  await expect(page.getByTestId('files-summary')).toContainText('2 files');
  await page.reload();
  await expect(page.getByText(file.name)).toBeVisible();
  await expect(page.getByText(second.name)).toBeVisible();
  expect(await (await context.request.get(endpoint)).json()).toHaveLength(2);
});

for (const width of [320, 390]) {
  test(`Files uploads, survives an interrupted transfer and reopens at ${width}px`, async ({ page, context, browser }) => {
    await page.setViewportSize({ width, height: 844 });
    await fixtureOwner(context, `files-${width}`);
    const created = await context.request.post('/api/projects', { data: { title: `Site visit ${width}`, category: 'stage-design', chatType: 'concept' } });
    expect(created.status()).toBe(201);
    const project = (await created.json()) as { id: string };

    await page.goto(`/files?project=${project.id}`);
    await expect(page.getByTestId('files-empty')).toBeVisible();
    await expectNothingOffScreen(page);

    // The first transfer is cut off before it reaches the Worker.
    let interrupted = false;
    await page.route(`**/api/projects/${project.id}/files`, (route) => {
      if (route.request().method() === 'POST' && !interrupted) {
        interrupted = true;
        return route.abort('connectionreset');
      }
      return route.continue();
    });
    const file = photo(`${width}`);
    await page.getByTestId('input-upload-files').setInputFiles(file);
    const item = page.getByTestId('upload-item');
    await expect(item).toHaveAttribute('data-status', 'failed');
    await expect(item).toContainText('The server may have received this file. Retry is safe.');
    expect((await (await context.request.get(`/api/projects/${project.id}/files`)).json())).toEqual([]);

    await item.getByTestId('button-retry-upload').tap();
    await expect(page.getByText(file.name)).toBeVisible();
    await expect(page.getByTestId('upload-queue')).toHaveCount(0);

    // The same bytes again (a duplicate retry) stay one file.
    await page.getByTestId('input-upload-files').setInputFiles({ ...file, name: `copy of ${file.name}` });
    await expect(page.getByText('Already in this project').first()).toBeVisible();

    // Reopening the project lists it from the server.
    await page.goto('/files');
    await expect(page).toHaveURL(new RegExp(`project=${project.id}`));
    await expect(page.getByText(file.name)).toBeVisible();
    await expect(page.getByTestId('files-summary')).toContainText('1 file');
    const files = (await (await context.request.get(`/api/projects/${project.id}/files`)).json()) as { id: string; url: string }[];
    expect(files).toHaveLength(1);
    const bytes = await context.request.get(files[0].url);
    expect(Buffer.from(await bytes.body()).equals(file.buffer)).toBe(true);
    await expectNothingOffScreen(page);

    // Another account cannot list, read or delete it.
    const stranger = await browser.newContext();
    try {
      await fixtureOwner(stranger, `files-stranger-${width}`);
      expect((await stranger.request.get(`/api/projects/${project.id}/files`)).status()).toBe(404);
      expect((await stranger.request.get(files[0].url)).status()).toBe(404);
      expect((await stranger.request.delete(files[0].url)).status()).toBe(404);
    } finally {
      await stranger.close();
    }
  });
}
