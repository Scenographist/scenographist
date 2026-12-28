import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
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

const UNCONFIRMED = 'scenographist:files:unconfirmed';
const unique = (title: string) => `${title} ${Math.random().toString(36).slice(2, 7)}`;

/** A real PNG built from a colour function: synthetic, decodable by the browser. */
function png(width: number, height: number, colour: (x: number, y: number) => [number, number, number]): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer) => {
    let c = 0xffffffff;
    for (const b of bytes) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const rows = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) rows.set(colour(x, y), y * (1 + width * 3) + 1 + x * 3);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]);
}

/** PNG width and height from its IHDR chunk. */
const pngSize = (bytes: Buffer) => ({ width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) });

async function uploadPhoto(request: APIRequestContext, projectId: string, name: string, bytes: Buffer) {
  const response = await request.post(`/api/projects/${projectId}/files`, {
    headers: { 'content-type': 'image/png', 'x-filename': name }, data: bytes,
  });
  expect(response.status()).toBe(201);
  return await response.json() as { id: string; url: string; name: string };
}

/** Screen point for a point of Draw's 800 × 600 document. */
async function docPoint(page: Page, x: number, y: number) {
  const box = (await page.getByTestId('canvas-drawing').boundingBox())!;
  return { x: box.x + x * box.width / 800, y: box.y + y * box.height / 600 };
}

async function stroke(page: Page, from: [number, number], to: [number, number]) {
  const a = await docPoint(page, ...from), b = await docPoint(page, ...to);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 6 });
  await page.mouse.up();
}

type Rgba = number[];
/** Live Draw canvas pixels, in document coordinates. */
const canvasPixels = (page: Page, points: [number, number][]) => page.evaluate(pts => {
  const ctx = document.querySelector<HTMLCanvasElement>('[data-testid="canvas-drawing"]')!.getContext('2d')!;
  return pts.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data));
}, points);
/** Whether the live canvas has a stroke-dark pixel within 3 px of each point. */
const darkNear = (page: Page, points: [number, number][]) => page.evaluate(pts => {
  const ctx = document.querySelector<HTMLCanvasElement>('[data-testid="canvas-drawing"]')!.getContext('2d')!;
  return pts.map(([x, y]) => {
    const d = ctx.getImageData(x - 3, y - 3, 7, 7).data;
    for (let i = 0; i < d.length; i += 4) if (d[i] < 60 && d[i + 1] < 60 && d[i + 2] < 60) return true;
    return false;
  });
}, points);
/** Decode a saved file in the browser and read its size, pixels and dark neighbourhoods. */
const decodeSaved = (page: Page, url: string, points: [number, number][], dark: [number, number][]) =>
  page.evaluate(async ([u, pts, near]) => {
    const bitmap = await createImageBitmap(await (await fetch(u, { credentials: 'include' })).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(bitmap, 0, 0);
    return {
      width: bitmap.width, height: bitmap.height,
      pixels: pts.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data)),
      dark: near.map(([x, y]) => {
        const d = ctx.getImageData(x - 3, y - 3, 7, 7).data;
        for (let i = 0; i < d.length; i += 4) if (d[i] < 60 && d[i + 1] < 60 && d[i + 2] < 60) return true;
        return false;
      }),
    };
  }, [url, points, dark] as const);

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
  const titleA = unique('Venue A'), titleB = unique('Venue B');
  const a = await project(context.request, titleA), b = await project(context.request, titleB);
  await page.goto(`/files?project=${a}`);
  await expect(page.getByTestId('files-empty')).toBeVisible();

  // Cut before the Worker: nothing is stored.
  await page.route(`**/api/projects/${a}/files`, route =>
    route.request().method() === 'POST' ? route.abort('connectionreset') : route.continue());
  await page.getByTestId('input-upload-files').setInputFiles({ name: 'site-a.png', mimeType: 'image/png', buffer: RED_PNG });
  await expect(page.getByTestId('upload-item')).toHaveAttribute('data-status', 'failed');

  // Project B never shows A's item, so its Retry cannot run from B.
  await chooseFilesProject(page, titleB);
  await expect(page.getByTestId('files-empty')).toBeVisible();
  await expect(page.getByTestId('upload-queue')).toHaveCount(0);
  await expect(page.getByTestId('uploads-elsewhere')).toContainText(`1 unconfirmed upload in ${titleA}`);
  expect(await files(context.request, a)).toHaveLength(0);
  expect(await files(context.request, b)).toHaveLength(0);
  await page.getByRole('button', { name: `Open ${titleA}` }).click();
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
  const titleX = unique('Venue X');
  const x = await project(context.request, titleX);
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
  await expect(page.getByTestId('markup-source')).toContainText(`stage-left.png · ${titleX}`);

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
  await expect(state).toHaveText(`Saved to ${titleX}`);
  await expect(page.getByTestId('button-save-markup')).toBeDisabled();
  const saved = await files(context.request, x);
  expect(saved.map(f => f.name).sort()).toEqual(['stage-left-markup.png', 'stage-left.png']);
  expect(Buffer.from(await (await context.request.get(photo.url)).body()).equals(RED_PNG)).toBe(true);
  const markup = saved.find(f => f.name === 'stage-left-markup.png')!;
  expect(markup.contentType).toBe('image/png');

  // Generate uses the saved markup in Venue X; the model request itself is not run here.
  await page.route('**/api/projects/*/chats**', route => route.abort());
  await page.getByTestId('button-generate-image').click();
  await expect(page).toHaveURL(new RegExp(`/projects/${x}/conversations$`));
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
  const titleT = unique('Venue Tasks');
  const x = await project(context.request, titleT);
  await page.goto(`/files?project=${x}`);
  await expect(page.getByTestId('files-empty')).toBeVisible();

  const bodies: Record<string, unknown>[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/tasks') bodies.push(request.postDataJSON());
  });
  await page.goto('/tasks');
  await page.getByTestId('button-create-task').click();
  await expect(page.getByTestId('select-task-project')).toHaveText(titleT);
  await page.getByTestId('input-task-title').fill('Re-hang the left masking');
  await page.getByTestId('button-submit-task').click();
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0]).toMatchObject({ projectId: x, title: 'Re-hang the left masking' });
  const tasks = await (await context.request.get('/api/tasks')).json() as { id: string; title: string; projectId?: string }[];
  const task = tasks.find(t => t.title === 'Re-hang the left masking')!;
  expect(task.projectId).toBe(x);
  await expect(page.getByTestId(`task-project-${task.id}`)).toHaveText(`Project: ${titleT}`);

  // "No project" sends no projectId.
  await page.getByTestId('button-create-task').click();
  await page.getByTestId('select-task-project').click();
  await page.getByRole('option', { name: 'No project' }).click();
  await page.getByTestId('input-task-title').fill('Order spare lamps');
  await page.getByTestId('button-submit-task').click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1]).not.toHaveProperty('projectId');
});

// ---- Dec 11 continuation: ownership, reload evidence, markup geometry, save and Generate, tasks ----

const BLUE_PNG = png(2, 1, () => [0, 0, 255]);

test('D8 ownership: same-named photos in two projects, one failing, keep their own Retry', async ({ page, context }) => {
  await fixtureOwner(context, 'svh-upload');
  const titleA = unique('Owner A'), titleB = unique('Owner B');
  const a = await project(context.request, titleA), b = await project(context.request, titleB);
  let mode: 'fail' | 'hold' | 'pass' = 'fail';
  let release = () => {};
  const posted: string[] = [];
  page.on('request', request => {
    const match = request.method() === 'POST' && /\/api\/projects\/([^/]+)\/files$/.exec(new URL(request.url()).pathname);
    if (match) posted.push(match[1]);
  });
  await page.route(`**/api/projects/${a}/files`, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    if (mode === 'fail') return route.abort('connectionreset');
    if (mode === 'hold') await new Promise<void>(resolve => { release = resolve; });
    return route.continue();
  });
  const item = page.getByTestId('upload-item');

  // 1–2: the same name in A (fails) and in B (succeeds).
  await page.goto(`/files?project=${a}`);
  await expect(page.getByTestId('files-empty')).toBeVisible();
  await page.getByTestId('input-upload-files').setInputFiles({ name: 'site.png', mimeType: 'image/png', buffer: RED_PNG });
  await expect(item).toHaveAttribute('data-status', 'failed');
  await chooseFilesProject(page, titleB);
  await page.getByTestId('input-upload-files').setInputFiles({ name: 'site.png', mimeType: 'image/png', buffer: BLUE_PNG });
  await expect(page.getByTestId('files-summary')).toContainText('1 file');
  // 3: B shows no queue row and no Retry for A.
  await expect(page.getByTestId('upload-queue')).toHaveCount(0);
  await expect(page.getByTestId('button-retry-upload')).toHaveCount(0);
  await expect(page.getByTestId('uploads-elsewhere')).toContainText(`1 unconfirmed upload in ${titleA}`);

  // 4: the link returns to A, where its own row waits.
  await page.getByRole('button', { name: `Open ${titleA}` }).click();
  await expect(page.getByTestId('select-files-project')).toHaveText(titleA);
  await expect(item).toHaveCount(1);
  await expect(item).toContainText('site.png');

  // 10: repeated failing retries keep one row.
  for (let i = 0; i < 3; i++) {
    await item.getByTestId('button-retry-upload').click();
    await expect(item).toHaveAttribute('data-status', 'failed');
  }
  await expect(item).toHaveCount(1);

  // 5: after switching away and back, Retry still submits to A.
  await chooseFilesProject(page, titleB);
  await page.getByRole('button', { name: `Open ${titleA}` }).click();
  mode = 'pass';
  const before = posted.length;
  await item.getByTestId('button-retry-upload').click();
  await expect(page.getByTestId('upload-queue')).toHaveCount(0);
  expect(posted.slice(before)).toEqual([a]);
  const inA = await files(context.request, a), inB = await files(context.request, b);
  expect(inA.map(f => f.name)).toEqual(['site.png']);
  expect(inB.map(f => f.name)).toEqual(['site.png']);
  expect(inA[0].id).toBe(createHash('sha256').update(RED_PNG).digest('hex'));
  expect(inB[0].id).toBe(createHash('sha256').update(BLUE_PNG).digest('hex'));

  // 6–7: change project while A is uploading; A resolves after B has loaded.
  mode = 'hold';
  await page.getByTestId('input-upload-files').setInputFiles({ name: 'later.png', mimeType: 'image/png', buffer: png(3, 1, () => [9, 9, 9]) });
  await expect(item).toHaveAttribute('data-status', 'uploading');
  await expect.poll(() => posted.length).toBe(before + 2);
  await chooseFilesProject(page, titleB);
  await expect(page.getByTestId('files-summary')).toContainText('1 file');
  await expect(page.getByTestId('uploads-elsewhere')).toContainText(`1 unconfirmed upload in ${titleA}`);
  release();
  await expect(page.getByTestId('uploads-elsewhere')).toHaveCount(0);
  await expect(page.getByTestId('files-summary')).toContainText('1 file');
  expect((await files(context.request, a)).map(f => f.name).sort()).toEqual(['later.png', 'site.png']);
  expect(await files(context.request, b)).toHaveLength(1);
  await page.getByTestId('select-files-project').click();
  await page.getByRole('option', { name: titleA }).click();
  await expect(page.getByTestId('files-summary')).toContainText('2 files');
});

test('D8 ownership: an upload answered before the project\'s first list still appears in that project', async ({ page, context }) => {
  await fixtureOwner(context, 'svh-upload');
  const titleA = unique('Late A'), titleB = unique('Late B');
  const a = await project(context.request, titleA), b = await project(context.request, titleB);
  let stored!: () => void;
  const uploaded = new Promise<void>(resolve => { stored = resolve; });
  page.on('response', response => {
    if (response.request().method() === 'POST' && new URL(response.url()).pathname === `/api/projects/${b}/files`) stored();
  });
  // B's first list is read by the server while B is empty, and answered only
  // after the upload's own answer: a slow connection on a site visit.
  let lists = 0;
  await page.route(`**/api/projects/${b}/files`, async route => {
    if (route.request().method() !== 'GET' || lists++ > 0) return route.continue();
    const response = await route.fetch();
    expect(await response.json()).toEqual([]);
    await uploaded;
    // The page may have given this request up by now; either way it is answered late.
    await route.fulfill({ response }).catch(() => {});
  });

  await page.goto(`/files?project=${a}`);
  await expect(page.getByTestId('files-empty')).toBeVisible();
  await chooseFilesProject(page, titleB);
  await page.getByTestId('input-upload-files').setInputFiles({ name: 'site.png', mimeType: 'image/png', buffer: BLUE_PNG });
  await uploaded;
  await expect(page.getByTestId('files-summary')).toContainText('1 file');
  await expect(page.getByTestId('upload-queue')).toHaveCount(0);
  expect(lists).toBeGreaterThan(1);
  expect((await files(context.request, b)).map(f => f.name)).toEqual(['site.png']);
  expect(await files(context.request, a)).toHaveLength(0);
});

test('D8 leaving: cancelling the warning keeps the photo; the warning ends with the last success', async ({ page, context }) => {
  await fixtureOwner(context, 'svh-upload');
  const a = await project(context.request, unique('Leave'));
  let fail = true;
  await page.route(`**/api/projects/${a}/files`, route =>
    route.request().method() === 'POST' && fail ? route.abort('connectionreset') : route.continue());
  await page.goto(`/files?project=${a}`);
  await expect(page.getByTestId('files-empty')).toBeVisible();
  await page.getByTestId('input-upload-files').setInputFiles({ name: 'keep.png', mimeType: 'image/png', buffer: RED_PNG });
  const item = page.getByTestId('upload-item');
  await expect(item).toHaveAttribute('data-status', 'failed');

  // 8: dismissing the browser's question keeps the page and its in-memory File.
  const dialogs: string[] = [];
  page.once('dialog', dialog => { dialogs.push(dialog.type()); void dialog.dismiss(); });
  await page.reload({ timeout: 3_000 }).catch(() => undefined);
  expect(dialogs).toEqual(['beforeunload']);
  await expect(item).toHaveAttribute('data-status', 'failed');
  fail = false;
  await item.getByTestId('button-retry-upload').click();
  await expect(page.getByTestId('files-summary')).toContainText('1 file');

  // 9: with nothing unconfirmed, leaving asks nothing and no name is kept.
  page.on('dialog', dialog => { dialogs.push(dialog.type()); void dialog.accept(); });
  await page.reload();
  await expect(page.getByTestId('files-summary')).toContainText('1 file');
  expect(dialogs).toEqual(['beforeunload']);
  expect(await page.evaluate(key => sessionStorage.getItem(key), UNCONFIRMED)).toBeNull();

  // Adjacent: leaving Files inside the app (no browser question) still names the photo on return.
  fail = true;
  await page.getByTestId('input-upload-files').setInputFiles({ name: 'in-app.png', mimeType: 'image/png', buffer: BLUE_PNG });
  await expect(item).toHaveAttribute('data-status', 'failed');
  await page.evaluate(() => { history.pushState(null, '', '/tasks'); dispatchEvent(new PopStateEvent('popstate')); });
  await expect(page.getByTestId('button-create-task')).toBeVisible();
  await page.evaluate(() => history.back());
  await expect(page.getByTestId('unconfirmed-notice')).toContainText(`in-app.png (${BLUE_PNG.length} B)`);
});

test('D8 reload evidence: names and sizes only, per project, nothing to retry, safe without storage', async ({ page, context }) => {
  await fixtureOwner(context, 'svh-evidence');
  const titleA = unique('Evidence A'), titleB = unique('Evidence B'), titleGone = unique('Evidence gone');
  const a = await project(context.request, titleA), b = await project(context.request, titleB);
  const gone = await project(context.request, titleGone);
  const marker = Buffer.from('SYNTHETIC-BYTES-MARKER-7f3a');
  const refused = Buffer.concat([RED_PNG.subarray(0, 8), marker]);
  await page.route(`**/api/projects/${a}/files`, route => route.request().method() === 'POST'
    ? route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ error: 'Refused by the server.' }) })
    : route.continue());
  page.on('dialog', dialog => void dialog.accept());
  await page.goto(`/files?project=${a}`);
  await expect(page.getByTestId('files-empty')).toBeVisible();

  // 11–12: a refused upload is named after a reload, with its original name and size.
  await page.getByTestId('input-upload-files').setInputFiles({ name: 'refused.png', mimeType: 'image/png', buffer: refused });
  await expect(page.getByTestId('upload-item')).toContainText('Refused by the server.');
  await page.reload();
  const notice = page.getByTestId('unconfirmed-notice');
  await expect(notice).toContainText(`refused.png (${refused.length} B)`);
  expect(JSON.parse((await page.evaluate(key => sessionStorage.getItem(key), UNCONFIRMED))!))
    .toEqual([{ projectId: a, name: 'refused.png', size: refused.length }]);

  // 13: no image bytes survive the reload, in any browser store.
  const stored = await page.evaluate(async () => ({
    text: JSON.stringify({ ...sessionStorage }) + JSON.stringify({ ...localStorage }),
    databases: (await indexedDB.databases()).map(d => d.name),
  }));
  expect(stored.text).not.toContain('SYNTHETIC-BYTES-MARKER');
  expect(stored.text).not.toContain(refused.toString('base64'));
  expect(stored.databases).toEqual([]);

  // 18: the notice cannot retry: its only control is Dismiss, and nothing is posted.
  const posts: string[] = [];
  page.on('request', request => { if (request.method() === 'POST') posts.push(request.url()); });
  await expect(notice.getByRole('button')).toHaveCount(1);
  await expect(page.getByTestId('button-retry-upload')).toHaveCount(0);

  // 14, 15, 20: equal names with unequal sizes stay distinct; B's same-size name is
  // not cleared by A's listed file; a deleted project's name is dropped, never shown.
  await page.unroute(`**/api/projects/${a}/files`);
  const listed = await uploadPhoto(context.request, a, 'site.png', RED_PNG);
  const ten = Buffer.concat([RED_PNG.subarray(0, 8), Buffer.from('10')]);
  await page.evaluate(([key, entries]) => sessionStorage.setItem(key, JSON.stringify(entries)), [UNCONFIRMED, [
    { projectId: a, name: 'site.png', size: ten.length },
    { projectId: a, name: 'site.png', size: 20 },
    { projectId: a, name: 'site.png', size: RED_PNG.length },
    { projectId: b, name: 'site.png', size: RED_PNG.length },
    { projectId: gone, name: 'gone.png', size: 5 },
  ]] as const);
  await page.reload();
  await expect(notice).toHaveText(new RegExp(`site\\.png \\(${ten.length} B\\), site\\.png \\(20 B\\)\\.`));
  await expect(page.getByTestId('uploads-elsewhere')).toContainText(`1 unconfirmed upload in ${titleB}`);
  await expect(page.getByTestId('uploads-elsewhere')).toContainText(`1 unconfirmed upload in ${titleGone}`);
  expect((await context.request.delete(`/api/projects/${gone}`)).ok()).toBe(true);
  await page.goto(`/files?project=${gone}`);
  // The deleted project falls back to one this account owns, and its name is gone.
  await expect(page.getByTestId('files-summary')).toContainText(/\d+ files?/);
  await expect(page.getByTestId('select-files-project')).not.toHaveText(titleGone);
  await expect.poll(() => page.evaluate(key => sessionStorage.getItem(key), UNCONFIRMED)).not.toContain(gone);
  await expect(page.getByText('gone.png')).toHaveCount(0);
  await expect(page.getByText(titleGone)).toHaveCount(0);

  // 19: confirming one upload clears only its own entry.
  await chooseFilesProject(page, titleA);
  await expect(page.getByTestId('select-files-project')).toHaveText(titleA);
  await expect(page.getByTestId('files-summary')).toContainText('1 file');
  await page.getByTestId('input-upload-files').setInputFiles({ name: 'site.png', mimeType: 'image/png', buffer: ten });
  await expect(page.getByTestId('files-summary')).toContainText('2 files');
  await expect(notice).toHaveText(/site\.png \(20 B\)\./);
  await expect(notice).not.toContainText(`(${ten.length} B)`);
  await chooseFilesProject(page, titleB);
  await expect(notice).toContainText(`site.png (${RED_PNG.length} B)`);
  expect(posts.filter(url => !url.endsWith(`/api/projects/${a}/files`))).toEqual([]);
  expect(listed.id).toBe(createHash('sha256').update(RED_PNG).digest('hex'));
});

test('D8 storage: unreadable or unavailable browser storage never loses the chosen project', async ({ browser }) => {
  // 16: the tab's sessionStorage throws on every access. (localStorage stays: the
  // app shell's theme provider reads it unguarded on main, outside this change.)
  const blocked = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await fixtureOwner(blocked, 'svh-storage');
  const titleA = unique('Blocked'), titleB = unique('Chosen');
  await project(blocked.request, titleA);
  const b = await project(blocked.request, titleB);
  await blocked.addInitScript(() => {
    Object.defineProperty(window, 'sessionStorage', { get() { throw new DOMException('Storage is disabled', 'SecurityError'); } });
  });
  const page = await blocked.newPage();
  await page.goto(`/files?project=${b}`);
  await expect(page.getByTestId('select-files-project')).toHaveText(titleB);
  await page.route(`**/api/projects/${b}/files`, route => route.request().method() === 'POST' ? route.abort('connectionreset') : route.continue());
  await page.getByTestId('input-upload-files').setInputFiles({ name: 'no-storage.png', mimeType: 'image/png', buffer: RED_PNG });
  await expect(page.getByTestId('upload-item')).toHaveAttribute('data-status', 'failed');
  // Without storage the warning still guards the in-memory photo.
  const asked: string[] = [];
  page.once('dialog', dialog => { asked.push(dialog.type()); void dialog.dismiss(); });
  await page.reload({ timeout: 3_000 }).catch(() => undefined);
  expect(asked).toEqual(['beforeunload']);
  await page.unroute(`**/api/projects/${b}/files`);
  await page.getByTestId('button-retry-upload').click();
  await expect(page.getByTestId('files-summary')).toContainText('1 file');
  await blocked.close();

  // 17: unreadable metadata keeps the chosen project; a valid entry beside junk still shows.
  const junk = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await fixtureOwner(junk, 'svh-storage');
  const c = await project(junk.request, unique('Junk'));
  const titleD = unique('Kept'), d = await project(junk.request, titleD);
  const second = await junk.newPage();
  await second.goto(`/files?project=${d}`);
  await expect(second.getByTestId('select-files-project')).toHaveText(titleD);
  await second.evaluate(key => sessionStorage.setItem(key, '{not json'), UNCONFIRMED);
  await second.reload();
  await expect(second.getByTestId('select-files-project')).toHaveText(titleD);
  await expect(second.getByTestId('unconfirmed-notice')).toHaveCount(0);
  await second.evaluate(([key, entries]) => sessionStorage.setItem(key, JSON.stringify(entries)), [UNCONFIRMED, [
    null, 7, { projectId: d, name: 'ok.png', size: 12 }, { projectId: d, name: 42, size: 'x' }, { projectId: c },
  ]] as const);
  await second.reload();
  await expect(second.getByTestId('select-files-project')).toHaveText(titleD);
  await expect(second.getByTestId('unconfirmed-notice')).toHaveText(/ok\.png \(12 B\)\./);
  await junk.close();
});

// A portrait photo: green top half, blue bottom half. 30 × 40 letterboxes to
// 450 × 600 inside the 800 × 600 document, from x = 175 to 625.
const PORTRAIT = png(30, 40, (_x, y) => y < 20 ? [0, 255, 0] : [0, 0, 255]);
const GREEN = [0, 255, 0, 255], BLUE = [0, 0, 255, 255], WHITE = [255, 255, 255, 255];

test('D9 markup geometry: a portrait photo, edges, resize, rotation, undo, clear and the flattened PNG', async ({ page, context }) => {
  await fixtureOwner(context, 'svh-draw');
  const title = unique('Portrait');
  const x = await project(context.request, title);
  const photo = await uploadPhoto(context.request, x, 'portrait.png', PORTRAIT);
  const digest = createHash('sha256').update(PORTRAIT).digest('hex');
  expect(photo.id).toBe(digest);

  // 21: opened through Files.
  await page.goto(`/files?project=${x}`);
  await page.getByTestId(`button-file-actions-${photo.id}`).click();
  await page.getByTestId(`link-markup-${photo.id}`).click();
  const state = page.getByTestId('markup-save-state');
  await expect(state).toHaveText('No markup yet');
  expect(await canvasPixels(page, [[176, 1], [624, 598], [174, 300], [626, 300], [400, 100], [400, 500]]))
    .toEqual([GREEN, BLUE, WHITE, WHITE, GREEN, BLUE]);

  // 26: Clear removes markup only; with nothing to flatten, Save stays off.
  await stroke(page, [300, 100], [500, 100]);
  await expect(state).toHaveText('Not saved');
  await page.getByTestId('button-clear').click();
  await expect(state).toHaveText('No markup yet');
  await expect(page.getByTestId('button-save-markup')).toBeDisabled();
  expect(await canvasPixels(page, [[400, 100]])).toEqual([GREEN]);
  expect(await darkNear(page, [[400, 100]])).toEqual([false]);

  // 22: a stroke along the photo's top-left edge.
  await stroke(page, [180, 8], [230, 8]);
  expect(await darkNear(page, [[205, 8]])).toEqual([true]);
  // 23: after a resize, a stroke along the lower-right edge lands there.
  await page.setViewportSize({ width: 768, height: 1024 });
  await expect.poll(async () => (await page.getByTestId('canvas-drawing').boundingBox())!.width).toBeGreaterThan(400);
  await stroke(page, [570, 590], [620, 590]);
  expect(await darkNear(page, [[205, 8], [595, 590]])).toEqual([true, true]);

  // 24: rotating mid-stroke cancels that stroke only (#151); earlier strokes and the photo stay.
  const start = await docPoint(page, 300, 450), mid = await docPoint(page, 330, 450);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(mid.x, mid.y, { steps: 3 });
  const portraitWidth = (await page.getByTestId('canvas-drawing').boundingBox())!.width;
  await page.setViewportSize({ width: 844, height: 390 });
  await expect.poll(async () => (await page.getByTestId('canvas-drawing').boundingBox())!.width).not.toBe(portraitWidth);
  const after = await docPoint(page, 360, 450);
  await page.mouse.move(after.x, after.y, { steps: 3 });
  await page.mouse.up();
  expect(await darkNear(page, [[315, 450], [205, 8], [595, 590]])).toEqual([false, true, true]);
  expect(await canvasPixels(page, [[315, 450]])).toEqual([BLUE]);
  await stroke(page, [300, 450], [400, 450]);
  expect(await darkNear(page, [[350, 450]])).toEqual([true]);

  // 25: Undo restores the photo beneath, never white; Redo brings the stroke back.
  await page.getByTestId('button-undo').click();
  expect(await canvasPixels(page, [[350, 450]])).toEqual([BLUE]);
  await page.getByTestId('button-redo').click();
  expect(await darkNear(page, [[350, 450]])).toEqual([true]);

  // 27–29: one flattened 800 × 600 PNG with photo, margins and strokes; the photo is unchanged.
  await page.getByTestId('button-save-markup').click();
  await expect(state).toHaveText(`Saved to ${title}`);
  const saved = (await files(context.request, x)).find(f => f.name === 'portrait-markup.png')!;
  const bytes = Buffer.from(await (await context.request.get(saved.url)).body());
  expect(pngSize(bytes)).toEqual({ width: 800, height: 600 });
  expect(saved.id).toBe(createHash('sha256').update(bytes).digest('hex'));
  const decoded = await decodeSaved(page, saved.url, [[176, 30], [624, 598], [174, 300], [626, 300], [315, 420]],
    [[205, 8], [595, 590], [350, 450], [315, 300]]);
  expect(decoded).toMatchObject({ width: 800, height: 600 });
  expect(decoded.pixels).toEqual([GREEN, BLUE, WHITE, WHITE, BLUE]);
  expect(decoded.dark).toEqual([true, true, true, false]);
  const original = Buffer.from(await (await context.request.get(photo.url)).body());
  expect(createHash('sha256').update(original).digest('hex')).toBe(digest);
  expect((await files(context.request, x)).map(f => f.id).sort()).toEqual([digest, saved.id].sort());
});

test('D9 failed background: a broken or unreachable photo never saves a blank image', async ({ page, context }) => {
  await fixtureOwner(context, 'svh-draw');
  const x = await project(context.request, unique('Broken'));
  const corrupt = await uploadPhoto(context.request, x, 'corrupt.png', Buffer.concat([RED_PNG.subarray(0, 8), Buffer.from('not image data')]));
  const good = await uploadPhoto(context.request, x, 'good.png', PORTRAIT);
  const writes: string[] = [];
  page.on('request', request => { if (request.method() !== 'GET') writes.push(request.url()); });

  // 30: bytes that do not decode, then bytes that cannot be fetched.
  await page.goto(`/draw?project=${x}&file=${corrupt.id}`);
  await expect(page.getByTestId('markup-photo-unavailable')).toBeVisible();
  await page.route(`**/api/projects/${x}/files/${good.id}`, route => route.fulfill({ status: 503, body: 'unavailable' }));
  await page.goto(`/draw?project=${x}&file=${good.id}`);
  await expect(page.getByTestId('markup-photo-unavailable')).toBeVisible();
  await stroke(page, [100, 100], [200, 120]);
  await expect(page.getByTestId('button-save-markup')).toHaveCount(0);
  await expect(page.getByTestId('button-generate-image')).toBeDisabled();
  expect(writes).toEqual([]);
  expect((await files(context.request, x)).map(f => f.name).sort()).toEqual(['corrupt.png', 'good.png']);
});

test('D9 save and Generate: source project, failures, retry, double activation and a mocked Generate', async ({ page, context }) => {
  await fixtureOwner(context, 'svh-save');
  const titleX = unique('Save X'), titleY = unique('Save Y');
  const x = await project(context.request, titleX), y = await project(context.request, titleY);
  const photo = await uploadPhoto(context.request, x, 'wall.png', PORTRAIT);
  const projectsBefore = (await (await context.request.get('/api/projects')).json() as unknown[]).length;
  const requests: string[] = [];
  page.on('request', request => { if (request.method() !== 'GET') requests.push(`${request.method()} ${new URL(request.url()).pathname}`); });
  const markupPosts = () => requests.filter(r => r === `POST /api/projects/${x}/files`).length;
  let filesMode: 'fail' | 'hold' | 'pass' = 'hold';
  let release = () => {};
  await page.route(`**/api/projects/${x}/files`, async route => {
    if (route.request().method() !== 'POST') return route.continue();
    if (filesMode === 'fail') return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Storage is busy."}' });
    if (filesMode === 'hold') await new Promise<void>(resolve => { release = resolve; });
    return route.continue();
  });
  const chats: string[] = [];
  // Generate is mocked: the chat request is answered as unavailable, no model runs.
  await page.route('**/api/projects/*/chats**', route => {
    chats.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"Generation unavailable."}' });
  });

  await page.goto(`/draw?project=${x}&file=${photo.id}`);
  const state = page.getByTestId('markup-save-state'), save = page.getByTestId('button-save-markup');
  await expect(state).toHaveText('No markup yet');
  await stroke(page, [200, 200], [500, 200]);

  // 31–32: while the save is held, another tab makes Y the active Files project.
  await save.click();
  await expect(state).toHaveText('Saving…');
  await expect(page.getByTestId('button-generate-image')).toBeDisabled();
  const other = await context.newPage();
  await other.goto(`/files?project=${y}`);
  await expect(other.getByTestId('select-files-project')).toHaveText(titleY);
  await other.close();
  release();
  await expect(state).toHaveText(`Saved to ${titleX}`);
  expect((await files(context.request, x)).map(f => f.name).sort()).toEqual(['wall-markup.png', 'wall.png']);
  expect(await files(context.request, y)).toHaveLength(0);

  // 33–34: a failed save keeps the strokes on screen; Retry save succeeds.
  filesMode = 'fail';
  await stroke(page, [200, 400], [500, 400]);
  await save.click();
  await expect(state).toHaveText('Not saved. Storage is busy.');
  await expect(save).toHaveText('Retry save');
  expect(await darkNear(page, [[350, 200], [350, 400]])).toEqual([true, true]);
  // 39 (save half): Generate with a failing save stays on Draw and sends no chat.
  await page.getByTestId('button-generate-image').click();
  await expect(state).toHaveText('Not saved. Storage is busy.');
  await expect(page).toHaveURL(/\/draw\?/);
  expect(chats).toEqual([]);
  filesMode = 'pass';
  await save.click();
  await expect(state).toHaveText(`Saved to ${titleX}`);
  expect(await files(context.request, x)).toHaveLength(3);

  // 35: Save pressed twice, and Save then Generate, in the same frame: one upload.
  await stroke(page, [250, 300], [450, 300]);
  const beforeDouble = markupPosts();
  await page.evaluate(() => {
    const button = document.querySelector<HTMLButtonElement>('[data-testid="button-save-markup"]')!;
    button.click();
    button.click();
    document.querySelector<HTMLButtonElement>('[data-testid="button-generate-image"]')!.click();
  });
  await expect(state).toHaveText(`Saved to ${titleX}`);
  expect(markupPosts() - beforeDouble).toBe(1);
  await expect(page).toHaveURL(/\/draw\?/);

  // 38, 36, 37, 39: change saved markup, then Generate: it saves the new version
  // and attaches that file; the mocked generation fails without losing it.
  await stroke(page, [600, 500], [700, 500]);
  await expect(state).toHaveText('Not saved');
  const beforeGenerate = markupPosts();
  await page.getByTestId('button-generate-vector').click();
  await expect(page).toHaveURL(new RegExp(`/projects/${x}/conversations$`));
  expect(markupPosts() - beforeGenerate).toBe(1);
  const all = await files(context.request, x);
  const outputs = JSON.parse((await page.evaluate(id => localStorage.getItem(`project_${id}_human_outputs`), x))!) as { id: string; url: string }[];
  const latest = outputs[outputs.length - 1];
  expect(all.map(f => f.id)).toContain(latest.id);
  const latestPixels = await decodeSaved(page, latest.url, [], [[650, 500], [350, 300]]);
  expect(latestPixels.dark).toEqual([true, true]);
  await expect.poll(() => chats.length).toBeGreaterThan(0);
  expect(new Set(chats)).toEqual(new Set([`/api/projects/${x}/chats`]));
  expect(requests.filter(r => r === 'POST /api/projects')).toEqual([]);
  expect((await (await context.request.get('/api/projects')).json() as unknown[]).length).toBe(projectsBefore);
  expect(await files(context.request, x)).toHaveLength(all.length);

  // 40: back in Files, the saved markup is listed, opens, and can be drawn on further.
  await page.goto(`/files?project=${x}`);
  await expect(page.getByTestId(`file-card-${latest.id}`)).toBeVisible();
  await page.getByTestId(`button-file-actions-${latest.id}`).click();
  await expect(page.getByRole('menuitem', { name: 'Open' })).toHaveAttribute('href', latest.url);
  const opened = await context.request.get(latest.url);
  expect(opened.status()).toBe(200);
  expect(opened.headers()['content-type']).toBe('image/png');
  await page.getByTestId(`link-markup-${latest.id}`).click();
  // It opens with its own strokes, over the photo it was made on (#1231).
  await expect(page.getByTestId('markup-save-state')).toHaveText(`Saved to ${titleX}`);
  expect(await darkNear(page, [[650, 500]])).toEqual([true]);
  await page.getByTestId('button-undo').click();
  expect(await darkNear(page, [[650, 500], [350, 300]])).toEqual([false, true]);
});

test('D10 step 1: the photo project, an explicit change, a stale memory, reload and no attachment fields', async ({ page, context }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await fixtureOwner(context, 'svh-tasks');
  const titleX = unique('Photo project'), titleY = unique('Other project'), titleZ = unique('Removed later');
  const x = await project(context.request, titleX), y = await project(context.request, titleY);
  const photo = await uploadPhoto(context.request, x, 'rig.png', PORTRAIT);
  const bodies: Record<string, unknown>[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/tasks') bodies.push(request.postDataJSON());
  });

  // 41: Files remembers Y, then Draw opens X's photo: New Task shows X.
  await page.goto(`/files?project=${y}`);
  await expect(page.getByTestId('select-files-project')).toHaveText(titleY);
  await page.goto(`/draw?project=${x}&file=${photo.id}`);
  await expect(page.getByTestId('markup-save-state')).toHaveText('No markup yet');
  await page.goto('/tasks');

  // 48: keyboard only at 844 × 390: open, fill, reach Create Task and submit.
  await page.getByTestId('button-create-task').focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('select-task-project')).toHaveText(titleX);
  await expect(page.getByTestId('input-task-title')).toBeFocused();
  await page.keyboard.type('Check the rig points');
  const submit = page.getByTestId('button-submit-task');
  for (let i = 0; i < 8 && !(await submit.evaluate(el => el === document.activeElement)); i++) await page.keyboard.press('Tab');
  await expect(submit).toBeFocused();
  const box = (await submit.boundingBox())!;
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.y + box.height).toBeLessThanOrEqual(390);
  await page.keyboard.press('Enter');
  await expect.poll(() => bodies.length).toBe(1);
  // 45: only the approved fields: no photo, markup, take or attachment references.
  expect(Object.keys(bodies[0]).sort()).toEqual(['description', 'priority', 'projectId', 'status', 'tags', 'title']);
  expect(bodies[0]).toMatchObject({ projectId: x, tags: [] });

  // 42: an explicit change sends that project.
  await page.getByTestId('button-create-task').click();
  await page.getByTestId('select-task-project').click();
  await page.getByRole('option', { name: titleY }).click();
  await page.getByTestId('input-task-title').fill('Measure the other wall');
  await page.getByTestId('button-submit-task').click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1].projectId).toBe(y);

  // 44: after a reload both cards still name their projects.
  await page.reload();
  const tasks = await (await context.request.get('/api/tasks')).json() as { id: string; title: string; projectId?: string }[];
  const rig = tasks.find(t => t.title === 'Check the rig points')!, wall = tasks.find(t => t.title === 'Measure the other wall')!;
  await expect(page.getByTestId(`task-project-${rig.id}`)).toHaveText(`Project: ${titleX}`);
  await expect(page.getByTestId(`task-project-${wall.id}`)).toHaveText(`Project: ${titleY}`);

  // 43: a remembered project that is gone falls back to "No project", never another project.
  const z = await project(context.request, titleZ);
  expect((await context.request.delete(`/api/projects/${z}`)).ok()).toBe(true);
  await page.evaluate(id => localStorage.setItem('scenographist:files:project', id), z);
  await page.reload();
  await page.getByTestId('button-create-task').click();
  await expect(page.getByTestId('select-task-project')).toHaveText('No project');
  await page.getByTestId('input-task-title').fill('Nothing to attach');
  await page.getByTestId('button-submit-task').click();
  await expect.poll(() => bodies.length).toBe(3);
  expect(bodies[2]).not.toHaveProperty('projectId');
});

// One project throughout, including a genuinely frozen take; D10 still carries
// only projectId, not unapproved photo/markup/take attachment fields.
for (const [width, height] of [[320, 568], [390, 844], [768, 1024], [834, 1112], [844, 390]] as const) {
  test(`site-visit chain at ${width}x${height}: photo, markup, save, task, pinned review`, async ({ page, context, browser, baseURL }) => {
    await page.setViewportSize({ width, height });
    // Each longer authoring/review chain keeps its own normal API budget.
    // Registration still uses the shared pacing helper; no limiter is bypassed.
    await fixtureOwner(context, `svh-chain-${width}`);
    const title = unique(`Chain ${width}`);
    const x = await project(context.request, title);
    const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
    const inside = async (id: string) => {
      const box = (await page.getByTestId(id).boundingBox())!;
      expect(box.x, id).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, id).toBeLessThanOrEqual(width);
    };

    await page.goto(`/files?project=${x}`);
    await expect(page.getByTestId('files-empty')).toBeVisible();
    await page.getByTestId('input-take-photo').setInputFiles({ name: 'site-photo.png', mimeType: 'image/png', buffer: PORTRAIT });
    await expect(page.getByTestId('files-summary')).toContainText('1 file');
    expect(await noOverflow()).toBe(true);
    const id = createHash('sha256').update(PORTRAIT).digest('hex');
    await page.getByTestId(`button-file-actions-${id}`).click();
    await page.getByTestId(`link-markup-${id}`).click();

    await expect(page.getByTestId('markup-save-state')).toHaveText('No markup yet');
    await stroke(page, [250, 300], [550, 300]);
    for (const target of ['button-save-markup', 'button-generate-image', 'button-generate-vector', 'markup-save-state', 'canvas-drawing']) await inside(target);
    expect(await noOverflow()).toBe(true);
    await page.getByTestId('button-save-markup').click();
    await expect(page.getByTestId('markup-save-state')).toHaveText(`Saved to ${title}`);

    await page.goto('/tasks');
    await page.getByTestId('button-create-task').click();
    await expect(page.getByTestId('select-task-project')).toHaveText(title);
    await page.getByTestId('input-task-title').fill(`Follow up ${width}`);
    await inside('button-submit-task');
    const created = page.waitForResponse(response => response.request().method() === 'POST' && new URL(response.url()).pathname === '/api/tasks');
    await page.getByTestId('button-submit-task').click();
    const response = await created;
    expect(response.status()).toBe(201);
    const task = await response.json() as { id: string; projectId?: string };
    expect(task.projectId).toBe(x);
    await expect(page.getByTestId(`task-project-${task.id}`)).toHaveText(`Project: ${title}`);
    expect(await noOverflow()).toBe(true);

    // Create a free scene in the same explicitly chosen project. The photograph
    // and flattened markup stay project files, not fabricated scene provenance.
    await page.getByTestId('button-new-scene-header').click();
    const newScene = page.getByRole('dialog', { name: 'New scene', exact: true });
    // #353: the destination is shown with Change; the picker opens from it.
    await newScene.getByRole('button', { name: 'Change', exact: true }).click();
    await newScene.getByRole('combobox', { name: 'Project', exact: true }).selectOption(x);
    await newScene.getByRole('button', { name: /^Create scene/ }).click();
    await expect(page).toHaveURL(/\/studio\//);
    const sceneId = page.url().split('/studio/')[1].split(/[?#]/)[0];
    await page.getByRole('toolbar', { name: 'Blockout tools' }).getByRole('button', { name: /^volume/i }).click();
    await page.getByRole('button', { name: 'Place volume', exact: true }).click();
    const scene = async () => {
      const r = await context.request.get(`/api/scenes/${sceneId}`);
      expect(r.status()).toBe(200);
      return await r.json() as { id: string; projectId: string; revision: number; objects: { id: string; name: string }[] };
    };
    await expect.poll(async () => (await scene()).objects.length).toBe(1);
    expect((await scene()).projectId).toBe(x);
    // Use shortcuts at every size; a small landscape need not expose a desktop
    // toolbar control to support its keyboard equivalent.
    await page.locator('body').press('t');
    const takes = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: /Save take/ }) });
    await takes.getByRole('button', { name: /Save take/ }).click();
    await expect.poll(async () => (await (await context.request.get(`/api/scenes/${sceneId}/takes`)).json()).takes.length).toBe(2);
    const stored = (await (await context.request.get(`/api/scenes/${sceneId}/takes`)).json()).takes as { id: string; current: boolean }[];
    const takeId = stored.find(t => t.current)!.id;
    const saved = await (await context.request.get(`/api/takes/${takeId}`)).json();
    expect(saved.snapshot.projectId).toBe(x);
    expect(saved.snapshot.objects).toHaveLength(1);
    await page.keyboard.press('Escape');
    await expect(takes).toHaveCount(0);
    await page.locator('body').press('ControlOrMeta+Shift+s');
    const share = page.getByRole('dialog', { name: 'Share for review', exact: true });
    await share.getByTestId('share-create').click();
    const reviewUrl = new URL(await share.getByLabel('Created review link').inputValue());
    await page.keyboard.press('Escape');

    // A later edit is real and acknowledged. The public page must still load
    // the saved identity/revision and object values, including after reload.
    await page.locator('body').press('i');
    const name = page.getByLabel('Name', { exact: true });
    await name.fill(`Later field edit ${width}`);
    await name.press('Tab');
    await expect.poll(async () => (await scene()).objects[0].name).toBe(`Later field edit ${width}`);
    expect((await scene()).revision).toBeGreaterThan(saved.sceneRevision);
    const reviewer = await browser.newContext({ baseURL, viewport: { width, height }, reducedMotion: 'reduce' });
    try {
      const review = await reviewer.newPage();
      await review.goto(reviewUrl.pathname);
      await expect(review.getByText('pinned', { exact: false }).first()).toBeVisible();
      await expect(review.getByLabel('Scene viewport')).toBeVisible();
      const snapshot = await reviewer.request.get(`/api${reviewUrl.pathname}`);
      expect(snapshot.status()).toBe(200);
      const sent = await snapshot.json();
      // The link shows the saved geometry. The project, the working title and
      // the designer's own settings stay with the designer.
      const { projectId, title: workingTitle, settings, ...shown } = saved.snapshot;
      expect(projectId).toBe(x);
      expect(workingTitle).not.toBe('');
      expect(settings).toHaveProperty('takes');
      expect(sent).toMatchObject({ link: { takeId }, scene: { ...shown, projectId: '', title: '' } });
      expect(Object.keys(sent.scene.settings)).toEqual(['blockout']);
      expect(JSON.stringify(sent.scene)).not.toContain(x);
      await review.reload();
      await expect(review.getByLabel('Scene viewport')).toBeVisible();
      expect(await review.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const { default: AxeBuilder } = await import('@axe-core/playwright');
      const axe = await new AxeBuilder({ page: review }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
      expect(axe.violations.map(v => v.id)).toEqual([]);
    } finally { await reviewer.close(); }
    const reopenedTasks = await context.request.get('/api/tasks');
    expect(reopenedTasks.status(), 'task reopening must receive an actual successful owner response').toBe(200);
    expect((await reopenedTasks.json() as { id: string }[]).map(t => t.id)).toContain(task.id);
    await page.goto('/tasks');
    await expect(page.getByTestId(`task-project-${task.id}`)).toHaveText(`Project: ${title}`);
    const retained = await files(context.request, x);
    expect(retained).toHaveLength(2);
    expect(retained.map(f => f.id)).toContain(id);
    expect((await context.request.get(`/api/projects/${x}`)).status()).toBe(200);
  });
}
