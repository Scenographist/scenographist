import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #158 site-visit hand-offs, owner decisions of 10 December:
// D8 in-memory retry with each upload tied to its project; D9 markup saved as a
// flattened PNG in the photo's project; Generate stays in that project; D10
// step 1, the New Task dialog sends and shows the project. Synthetic data only.
test.use({ screenshot: 'off', trace: 'off', viewport: { width: 390, height: 844 } });

// A real 2 × 1 PNG (opaque red), so the browser can decode it as a photo.
const RED_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4z8AARAAI/gH/xp559wAAAABJRU5ErkJggg==',
  'base64');

async function project(request: APIRequestContext, title: string): Promise<string> {
  const created = await request.post('/api/projects', { data: { title, category: 'stage-design', chatType: 'concept' } });
  expect(created.status()).toBe(201);
  return (await created.json() as { id: string }).id;
}

async function files(request: APIRequestContext, projectId: string) {
  const response = await request.get(`/api/projects/${projectId}/files`);
  expect(response.status()).toBe(200);
  return await response.json() as { id: string; name: string; url: string; contentType: string }[];
}

async function chooseFilesProject(page: Page, title: string) {
  await page.getByTestId('select-files-project').click();
  await page.getByRole('option', { name: title }).click();
}

test('D8: a failed upload stays with its project, warns before unload and is named after a reload', async ({ page, context }) => {
  await fixtureOwner(context, 'site-visit-handoff');
  const a = await project(context.request, 'Venue A'), b = await project(context.request, 'Venue B');
  await page.goto(`/files?project=${a}`);
  await expect(page.getByTestId('files-empty')).toBeVisible();

  // Cut before the Worker: nothing is stored.
  await page.route(`**/api/projects/${a}/files`, route =>
    route.request().method() === 'POST' ? route.abort('connectionreset') : route.continue());
  await page.getByTestId('input-upload-files').setInputFiles({ name: 'site-a.png', mimeType: 'image/png', buffer: RED_PNG });
  await expect(page.getByTestId('upload-item')).toHaveAttribute('data-status', 'failed');

  // Project B never shows A's item, so its Retry cannot run from B.
  await chooseFilesProject(page, 'Venue B');
  await expect(page.getByTestId('files-empty')).toBeVisible();
  await expect(page.getByTestId('upload-queue')).toHaveCount(0);
  await expect(page.getByTestId('uploads-elsewhere')).toContainText('1 unconfirmed upload in Venue A');
  expect(await files(context.request, a)).toHaveLength(0);
  expect(await files(context.request, b)).toHaveLength(0);
  await page.getByRole('button', { name: 'Open Venue A' }).click();
  await expect(page.getByTestId('upload-item')).toContainText('site-a.png');

  // The browser asks before a reload drops the unconfirmed photo.
  const dialogs: string[] = [];
  page.on('dialog', dialog => { dialogs.push(dialog.type()); void dialog.accept(); });
  await page.reload();
  expect(dialogs).toContain('beforeunload');
  const notice = page.getByTestId('unconfirmed-notice');
  await expect(notice).toContainText('site-a.png');
  await expect(page.getByTestId('upload-queue')).toHaveCount(0);
  expect(await files(context.request, a)).toHaveLength(0);

  // Only names are kept, for this tab; a project this account does not own is never shown.
  const kept = await page.evaluate(() => sessionStorage.getItem('scenographist:files:unconfirmed'));
  expect(kept).not.toContain('base64');
  await page.evaluate(() => sessionStorage.setItem('scenographist:files:unconfirmed', JSON.stringify([
    ...JSON.parse(sessionStorage.getItem('scenographist:files:unconfirmed') ?? '[]'),
    { projectId: 'someone-elses-project', name: 'foreign-secret.png', size: 9 },
  ])));
  await page.reload();
  await expect(notice).toContainText('site-a.png');
  await expect(page.getByText('foreign-secret.png')).toHaveCount(0);
  await page.getByTestId('button-dismiss-unconfirmed').click();
  await expect(notice).toHaveCount(0);
  await page.reload();
  await expect(page.getByTestId('files-empty')).toBeVisible();
  await expect(notice).toHaveCount(0);

  // A lost upload that did save (same name and size now listed) is not reported.
  await page.unroute(`**/api/projects/${a}/files`);
  await page.getByTestId('input-upload-files').setInputFiles({ name: 'site-a.png', mimeType: 'image/png', buffer: RED_PNG });
  await expect(page.getByTestId('files-summary')).toContainText('1 file');
  await expect(page.getByTestId('upload-queue')).toHaveCount(0);
  await page.evaluate(([projectId, size]) => sessionStorage.setItem('scenographist:files:unconfirmed', JSON.stringify([
    { projectId, name: 'site-a.png', size },
  ])), [a, RED_PNG.length] as const);
  await page.reload();
  await expect(page.getByTestId('files-summary')).toContainText('1 file');
  await expect(notice).toHaveCount(0);
});

test('D9 and Generate: markup opens over the photo, saves a PNG to the same project and creates no project', async ({ page, context }) => {
  await fixtureOwner(context, 'site-visit-handoff');
  const x = await project(context.request, 'Venue X');
  const upload = await context.request.post(`/api/projects/${x}/files`, {
    headers: { 'content-type': 'image/png', 'x-filename': 'stage-left.png' }, data: RED_PNG,
  });
  expect(upload.status()).toBe(201);
  const photo = await upload.json() as { id: string; url: string };
  const projectsBefore = (await (await context.request.get('/api/projects')).json() as unknown[]).length;
  const posts: string[] = [];
  page.on('request', request => { if (request.method() !== 'GET') posts.push(`${request.method()} ${new URL(request.url()).pathname}`); });

  await page.goto(`/files?project=${x}`);
  await page.getByTestId(`button-file-actions-${photo.id}`).click();
  await page.getByTestId(`link-markup-${photo.id}`).click();
  await expect(page).toHaveURL(new RegExp(`/draw\\?project=${x}&file=${photo.id}$`));
  const state = page.getByTestId('markup-save-state');
  await expect(state).toHaveText('No markup yet');
  await expect(page.getByTestId('markup-source')).toContainText('stage-left.png · Venue X');

  // The photo is letterboxed under the markup: red in the middle, white margin above.
  const pixel = (x: number, y: number) => page.evaluate(([px, py]) =>
    Array.from(document.querySelector<HTMLCanvasElement>('[data-testid="canvas-drawing"]')!
      .getContext('2d')!.getImageData(px, py, 1, 1).data), [x, y]);
  expect(await pixel(400, 300)).toEqual([255, 0, 0, 255]);
  expect(await pixel(400, 10)).toEqual([255, 255, 255, 255]);

  const canvas = page.getByTestId('canvas-drawing');
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.55, { steps: 5 });
  await page.mouse.up();
  await expect(state).toHaveText('Not saved');

  // The eraser removes markup only, never the photo.
  await page.getByTestId('button-tool-eraser').click();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.52, box.y + box.height * 0.32, { steps: 3 });
  await page.mouse.up();
  expect(await pixel(400, 240)).toEqual([255, 0, 0, 255]);

  await page.getByTestId('button-save-markup').click();
  await expect(state).toHaveText('Saved to Venue X');
  await expect(page.getByTestId('button-save-markup')).toBeDisabled();
  const saved = await files(context.request, x);
  expect(saved.map(f => f.name).sort()).toEqual(['stage-left-markup.png', 'stage-left.png']);
  expect(Buffer.from(await (await context.request.get(photo.url)).body()).equals(RED_PNG)).toBe(true);
  const markup = saved.find(f => f.name === 'stage-left-markup.png')!;
  expect(markup.contentType).toBe('image/png');

  // Generate uses the saved markup in Venue X; the model request itself is not run here.
  await page.route('**/api/projects/*/chats**', route => route.abort());
  await page.getByTestId('button-generate-image').click();
  await expect(page).toHaveURL(new RegExp(`/projects/${x}$`));
  const outputs = await page.evaluate(id => localStorage.getItem(`project_${id}_human_outputs`), x);
  expect(JSON.parse(outputs!)).toEqual([expect.objectContaining({ id: markup.id, url: markup.url })]);
  expect((await (await context.request.get('/api/projects')).json() as unknown[]).length).toBe(projectsBefore);
  expect(posts.filter(p => p === 'POST /api/projects')).toEqual([]);
  expect(posts.filter(p => p === `POST /api/projects/${x}/files`)).toHaveLength(1);
  expect(await files(context.request, x)).toHaveLength(2);
});

test('D9 refusal: an unknown photo or project shows "Photo unavailable" and writes nothing', async ({ page, context }) => {
  await fixtureOwner(context, 'site-visit-handoff');
  const x = await project(context.request, 'Venue Missing');
  const writes: string[] = [];
  page.on('request', request => { if (request.method() !== 'GET') writes.push(request.url()); });
  for (const query of [`project=${x}&file=${'0'.repeat(64)}`, `project=no-such-project&file=${'0'.repeat(64)}`]) {
    await page.goto(`/draw?${query}`);
    await expect(page.getByTestId('markup-photo-unavailable')).toBeVisible();
    await expect(page.getByTestId('button-save-markup')).toHaveCount(0);
    const canvas = page.getByTestId('canvas-drawing');
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + 40, box.y + 40);
    await page.mouse.down();
    await page.mouse.move(box.x + 120, box.y + 80, { steps: 4 });
    await page.mouse.up();
    await expect(page.getByTestId('button-generate-image')).toBeDisabled();
    await expect(page.getByTestId('button-generate-vector')).toBeDisabled();
  }
  expect(writes).toEqual([]);
  expect(await files(context.request, x)).toHaveLength(0);
});

test('D10 step 1: New Task defaults to the Files project, sends it and shows it on the card', async ({ page, context }) => {
  await page.setViewportSize({ width: 768, height: 1024 });
  await fixtureOwner(context, 'site-visit-handoff');
  const x = await project(context.request, 'Venue Tasks');
  await page.goto(`/files?project=${x}`);
  await expect(page.getByTestId('files-empty')).toBeVisible();

  const bodies: Record<string, unknown>[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/tasks') bodies.push(request.postDataJSON());
  });
  await page.goto('/tasks');
  await page.getByTestId('button-create-task').click();
  await expect(page.getByTestId('select-task-project')).toHaveText('Venue Tasks');
  await page.getByTestId('input-task-title').fill('Re-hang the left masking');
  await page.getByTestId('button-submit-task').click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0]).toMatchObject({ projectId: x, title: 'Re-hang the left masking' });
  const tasks = await (await context.request.get('/api/tasks')).json() as { id: string; title: string; projectId?: string }[];
  const task = tasks.find(t => t.title === 'Re-hang the left masking')!;
  expect(task.projectId).toBe(x);
  await expect(page.getByTestId(`task-project-${task.id}`)).toHaveText('Project: Venue Tasks');

  // "No project" sends no projectId.
  await page.getByTestId('button-create-task').click();
  await page.getByTestId('select-task-project').click();
  await page.getByRole('option', { name: 'No project' }).click();
  await page.getByTestId('input-task-title').fill('Order spare lamps');
  await page.getByTestId('button-submit-task').click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1]).not.toHaveProperty('projectId');
});
