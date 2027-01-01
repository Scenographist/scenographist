import { expect, test, type Page } from '@playwright/test';
import { deflateSync, crc32 } from 'node:zlib';
import { fixtureOwner } from './fixture-auth';

// #1231: a saved drawing opens again with strokes that can be changed. Synthetic data only.
const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4); return out; };
const photo = () => { const head = Buffer.alloc(13); head.writeUInt32BE(80, 0); head.writeUInt32BE(60, 4); head.set([8, 2, 0, 0, 0], 8); const rows = Buffer.alloc(60 * 241, 200); for (let y = 0; y < 60; y++) rows[y * 241] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]); };
async function stroke(page: Page, from: [number, number], to: [number, number]) {
  const box = (await page.getByTestId('canvas-drawing').boundingBox())!, at = ([x, y]: [number, number]) => [box.x + x * box.width / 800, box.y + y * box.height / 600] as const;
  await page.mouse.move(...at(from)); await page.mouse.down(); await page.mouse.move(...at(to), { steps: 5 }); await page.mouse.up();
}
/** Whether something dark is drawn within 3 px of each point. */
const dark = (page: Page, points: [number, number][]) => page.evaluate((pts) => { const ctx = document.querySelector<HTMLCanvasElement>('[data-testid="canvas-drawing"]')!.getContext('2d')!;
  return pts.map(([x, y]) => { const d = ctx.getImageData(x - 3, y - 3, 7, 7).data; for (let i = 0; i < d.length; i += 4) if (d[i] < 60) return true; return false; }); }, points);

test('markup saved over a photo opens again with its strokes, over the untouched photo', async ({ page, context }) => {
  await fixtureOwner(context, 'drawing-reopens');
  const { id } = await (await context.request.post('/api/projects', { data: { title: 'Synthetic drawing', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const files = async () => await (await context.request.get(`/api/projects/${id}/files`)).json() as { id: string; name: string }[];
  const sent = await context.request.post(`/api/projects/${id}/files`, { headers: { 'content-type': 'image/png', 'x-filename': 'hall.png' }, data: photo() });
  const base = (await sent.json() as { id: string }).id, state = page.getByTestId('markup-save-state'), save = page.getByTestId('button-save-markup');
  await page.goto(`/draw?project=${id}&file=${base}`);
  await expect(state).toHaveText('No markup yet');
  await page.getByTestId('button-tool-line').click();
  await stroke(page, [100, 100], [700, 100]);
  await stroke(page, [100, 300], [700, 300]);
  await save.click();
  await expect(state).toHaveAttribute('data-state', 'saved');
  const first = (await files()).find((f) => f.name === 'hall-markup.png')!;

  await page.goto(`/draw?project=${id}&file=${first.id}`);
  await expect(state).toHaveAttribute('data-state', 'saved');
  await expect.poll(() => dark(page, [[400, 100], [400, 300]])).toEqual([true, true]);
  await expect(save).toBeDisabled();
  // The last stroke is taken back: it was a stroke, not a picture of one.
  await page.getByTestId('button-undo').click();
  expect(await dark(page, [[400, 100], [400, 300]])).toEqual([true, false]);
  await expect(state).toHaveText('Not saved');
  await page.getByTestId('button-tool-rectangle').click();
  await stroke(page, [200, 400], [600, 500]);
  await save.click();
  await expect(state).toHaveAttribute('data-state', 'saved');
  const all = await files();
  expect(all.map((f) => f.name).sort()).toEqual(['hall-markup.png', 'hall-markup.png', 'hall.png']);
  const second = all.find((f) => f.name === 'hall-markup.png' && f.id !== first.id)!;

  // Without its photo a drawing is only a picture, and it says so.
  // The drawings made over the photo still use it, so deleting it needs a second yes.
  const refused = await context.request.delete(`/api/projects/${id}/files/${base}`);
  expect(refused.status()).toBe(409);
  expect(await refused.json()).toMatchObject({ details: { reason: 'file_in_use' } });
  expect((await context.request.delete(`/api/projects/${id}/files/${base}?confirm=used`)).ok()).toBe(true);
  await page.goto(`/draw?project=${id}&file=${second.id}`);
  await expect(page.getByTestId('markup-strokes-note')).toContainText('The photo under this drawing is gone');
  await expect(page.getByTestId('button-undo')).toBeDisabled();
  expect(await dark(page, [[400, 100], [400, 300], [400, 400]])).toEqual([true, false, true]);
});

test('what was erased is not in the saved file, and the picture opens again unchanged', async ({ page, context }) => {
  await fixtureOwner(context, 'drawing-erased');
  const { id } = await (await context.request.post('/api/projects', { data: { title: 'Synthetic erased drawing', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const sent = await context.request.post(`/api/projects/${id}/files`, { headers: { 'content-type': 'image/png', 'x-filename': 'hall.png' }, data: photo() });
  const state = page.getByTestId('markup-save-state');
  await page.goto(`/draw?project=${id}&file=${(await sent.json() as { id: string }).id}`);
  await expect(state).toHaveText('No markup yet');
  await page.getByTestId('button-tool-line').click();
  await stroke(page, [100, 100], [700, 100]);
  await stroke(page, [100, 300], [700, 300]);
  await page.getByTestId('button-tool-circle').click();
  await stroke(page, [400, 450], [480, 450]);
  await page.getByTestId('button-tool-eraser').click();
  // All of the first line, the middle of the second, and one side of the circle.
  await stroke(page, [90, 100], [710, 100]);
  await stroke(page, [400, 250], [400, 350]);
  await stroke(page, [480, 420], [480, 480]);
  const look = async () => Buffer.from(await page.evaluate(() => { const d = document.querySelector<HTMLCanvasElement>('[data-testid="canvas-drawing"]')!.getContext('2d')!.getImageData(0, 0, 800, 600).data; let out = ''; for (let i = 0; i < d.length; i += 8192) out += String.fromCharCode(...d.subarray(i, i + 8192)); return btoa(out); }), 'base64');
  const before = await look();
  expect(await dark(page, [[400, 100], [400, 300], [300, 300], [320, 450], [480, 450]])).toEqual([false, false, true, true, false]);
  await page.getByTestId('button-save-markup').click();
  await expect(state).toHaveAttribute('data-state', 'saved');
  const file = (await (await context.request.get(`/api/projects/${id}/files`)).json() as { id: string; name: string; url: string }[]).find((f) => f.name === 'hall-markup.png')!;
  const bytes = (await (await context.request.get(file.url)).body()).toString('latin1');
  const drawing = JSON.parse(bytes.slice(bytes.indexOf('{"version":1'), bytes.lastIndexOf('}') + 1)) as { actions: { erase?: boolean; points: { x: number; y: number }[] }[] };
  const ink = drawing.actions.filter((a) => !a.erase).flatMap((a) => a.points);
  expect(ink.length).toBeGreaterThan(4);
  expect(ink.filter((p) => p.y < 200 || Math.abs(p.x - 400) < 2 && Math.abs(p.y - 300) < 2)).toEqual([]);
  // Undo still has all of it, as long as the page is open.
  await page.getByTestId('button-undo').click();
  expect(await dark(page, [[480, 450]])).toEqual([true]);

  await page.goto(`/draw?project=${id}&file=${file.id}`);
  await expect(state).toHaveAttribute('data-state', 'saved');
  await expect.poll(() => dark(page, [[300, 300]])).toEqual([true]);
  const after = await look();
  let different = 0;
  // An edge pixel may be a shade lighter or darker, because the points are rounded to a tenth of a pixel.
  before.forEach((v, i) => { if (Math.abs(v - after[i]) > 60) different++; });
  expect(different).toBe(0);
});
