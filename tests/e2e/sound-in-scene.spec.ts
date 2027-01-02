import { expect, test, type APIResponse } from '@playwright/test';
import type { Scene } from '../../shared/scene';
import { encodeWav16 } from '../../shared/sound/wav';
import { fixtureOwner } from './fixture-auth';
import { simpleStudio, toAdvanced, toolsButton } from './simple-studio';

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1280, height: 900 } });
async function payload<T>(reply: APIResponse, status = 200): Promise<T> {
  const body = await reply.text();
  expect(reply.status(), body).toBe(status);
  return JSON.parse(body) as T;
}
const wav = (level: number) => Buffer.from(encodeWav16([Float32Array.from({ length: 48_000 }, (_, i) => level * Math.sin((i * 2 * Math.PI * 220) / 48_000))], 48_000));

// #1114: a synthetic tone goes from a file on disk to a reviewer's browser, and nothing unreleased does.
test('a sound placed in Studio survives a reload, stays in its take, and plays in the review link once allowed', async ({ page, context, browser }, testInfo) => {
  test.setTimeout(180_000);
  await fixtureOwner(context, 'sound-in-scene');
  const api = context.request;
  const project = await payload<{ id: string }>(await api.post('/api/projects', { data: { title: 'Rain', category: 'stage-design', chatType: 'concept' } }), 201);
  const scene = await payload<Scene>(await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Rain', discipline: 'stage', bounds: { width: 10, depth: 10, height: 6 } } }), 201);
  const saved = async () => ((await payload<Scene>(await api.get(`/api/scenes/${scene.id}`))).settings.sound as { emitters: { id: string; kind: string; position: { x: number }; stem: { assetId: string } }[] } | undefined)?.emitters ?? [];

  await page.goto(`/studio/${scene.id}`);
  const sound = page.getByTestId('studio-sound');
  const openSound = async () => {
    await expect(sound.or(toolsButton(page)).first()).toBeVisible();
    if (await simpleStudio(page).isVisible()) await toAdvanced(page);
    if (!(await sound.evaluate((d) => (d as HTMLDetailsElement).open))) await sound.getByText('Sound', { exact: true }).first().click();
  };
  await openSound();
  await sound.getByLabel(/Upload a WAV file/).setInputFiles({ name: 'rain.wav', mimeType: 'audio/wav', buffer: wav(0.2) });
  await expect(sound.getByText('rain.wav is uploaded.')).toBeVisible();
  await expect(sound.getByRole('button', { name: 'Place rain.wav' })).toHaveCount(0);
  await sound.getByLabel('Made by, or rights held by').fill('Test tone');
  await sound.getByRole('button', { name: 'Allow use of rain.wav' }).click();
  await sound.getByRole('button', { name: 'Place rain.wav' }).click();
  await expect.poll(async () => (await saved()).length).toBe(1);
  await expect(sound.getByText(/^Loudness −17\.\d LUFS\. Peak −14\.0 dBTP\.$/)).toBeVisible();
  const x = sound.getByLabel('X', { exact: true });
  await x.fill('2.5');
  await x.press('Enter');
  await expect.poll(async () => (await saved())[0].position.x).toBe(2.5);

  await page.reload();
  await openSound();
  await expect(sound.getByLabel('X', { exact: true })).toHaveValue('2.5');
  await expect(sound.getByText(/Stem unavailable/)).toHaveCount(0);
  await sound.getByRole('button', { name: 'Play preview' }).click();
  await expect(sound.getByRole('button', { name: 'Stop preview' })).toBeVisible();
  await sound.getByRole('button', { name: 'Stop preview' }).click();
  // One source for many calls (#1208), made and taken out again.
  await sound.getByRole('button', { name: 'Scatter rain.wav' }).click();
  await expect.poll(async () => (await saved()).map((e) => e.kind)).toEqual(['point', 'scatter']);
  await expect(sound.getByText(/^1 recording · about 10 calls a minute/)).toBeVisible();
  await sound.getByRole('button', { name: 'Remove rain' }).last().click();
  await expect.poll(async () => (await saved()).length).toBe(1);
  await testInfo.attach('studio.png', { body: await page.screenshot({ path: testInfo.outputPath('studio.png') }), contentType: 'image/png' });

  const take = await payload<{ id: string }>(await api.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Opening' } }), 201);
  const { token } = await payload<{ token: string }>(await api.post(`/api/scenes/${scene.id}/review-links`, { data: { access: 'view', takeId: take.id } }), 201);
  // The scene moves on; the take must not.
  await sound.getByRole('button', { name: 'Remove rain' }).click();
  await expect.poll(async () => (await saved()).length).toBe(0);

  const visitor = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport: { width: 1280, height: 900 } }), review = await visitor.newPage(), read: string[] = [];
  // #1209: the browser loads the small copy, never the WAV.
  review.on('response', (r) => { const as = /\/api\/review\/[^/]+\/sounds\/.*\/(audio|preview)$/.exec(r.url()); if (as) read.push(`${as[1]} ${r.status()}`); });
  await review.goto(`/review/${token}`);
  const heard = review.getByTestId('review-sound');
  await heard.locator('summary').click();
  await heard.getByRole('button', { name: 'Play preview' }).click();
  await expect(heard.getByRole('button', { name: 'Stop preview' })).toBeVisible();
  expect(read).toEqual(['preview 200']);
  await testInfo.attach('review.png', { body: await review.screenshot({ path: testInfo.outputPath('review.png') }), contentType: 'image/png' });

  await sound.getByRole('button', { name: 'Withdraw rain.wav' }).click();
  await sound.getByRole('button', { name: 'Withdraw rain.wav for good' }).click();
  await expect(sound.getByText('rain.wav is withdrawn.')).toBeVisible();
  await review.reload();
  await heard.locator('summary').click();
  await expect(heard.getByText('rain: not available in this review.')).toBeVisible();
  expect(read).toEqual(['preview 200']);
  await visitor.close();
});
