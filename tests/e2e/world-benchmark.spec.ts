import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fixtureOwner } from './fixture-auth';
import { rendererInfo } from './renderer-info';

// Opt in on available hardware. This is not a portable CI performance gate.
test('records real-file and synthetic World budgets on the available desktop renderer', async ({ page, context }, info) => {
  test.skip(process.env.WORLD_LAYER_BENCHMARK !== '1', 'Hardware observations require explicit benchmark opt-in');
  test.setTimeout(240_000);
  await fixtureOwner(context, 'world-budget-benchmark');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'World budget observations', category: 'stage-design', chatType: 'concept' } })).json();
  const source = await readFile('tests/fixtures/world/sample.splat');
  const results: unknown[] = [];
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  try { for (const sample of [
    { file: 'cat.spz', points: 105128, phoneEmulation: false, synthetic: false },
    { file: 'synthetic-phone.splat', points: 150000, phoneEmulation: true, synthetic: true },
    { file: 'synthetic-draft.splat', points: 500000, phoneEmulation: false, synthetic: true },
    { file: 'synthetic-reduced.splat', points: 1000000, phoneEmulation: false, synthetic: true },
  ]) {
    const bytes = sample.synthetic ? Buffer.alloc(sample.points * 32) : await readFile(`tests/fixtures/world/${sample.file}`);
    if (sample.synthetic) for (let i = 0; i < sample.points; i++) {
      const at = i * 32;
      source.copy(bytes, at, (i % 10) * 32, (i % 10 + 1) * 32);
      // Distribute source covariances over a regular grid. Identical repeated
      // centres can stall Spark's Tiny LoD builder and are not a useful budget
      // workload. This remains synthetic, not an upsampled captured world.
      bytes.writeFloatLE((i % 500) * 0.02 - 5, at);
      bytes.writeFloatLE(Math.floor(i / 250000) * 0.1, at + 4);
      bytes.writeFloatLE((Math.floor(i / 500) % 500) * 0.02 - 5, at + 8);
    }
    const viewport = sample.phoneEmulation ? { width: 390, height: 844 } : { width: 1440, height: 900 };
    await page.setViewportSize(viewport);
    const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: sample.file } })).json();
    await page.goto(`/studio/${scene.id}`);
    await page.getByRole('button', { name: 'Dress 2', exact: true }).click();
    const stats = page.getByLabel('Scene viewport').getByText(/fps/).last();
    await expect(stats).toBeVisible();
    // Read actual context metadata before the heavy GPU workload.
    const renderer = await rendererInfo(page);
    const started = performance.now();
    const uploaded = await api.put(`/api/worlds/scans/upload?filename=${sample.file}`, { data: bytes });
    expect(uploaded.status()).toBe(201);
    const { key } = await uploaded.json();
    const registered = await api.post(`/api/scenes/${scene.id}/worlds/scans`, { data: { key, name: sample.file } });
    expect(registered.status()).toBe(201);
    expect((await registered.json()).params.pointCount).toBe(sample.points);
    const legend = page.getByLabel('Viewport legend');
    await expect(legend).toContainText(sample.points > 500000
      ? `splats loaded · LOD ready (${sample.points.toLocaleString('en-US')} source points)`
      : `${sample.points.toLocaleString('en-US')} splats loaded`, { timeout: 90000 });
    const uploadRegistrationAndReadyMs = performance.now() - started;
    if (sample.points > 500000) await expect(legend).toContainText('reduced detail');
    // Decode readiness can precede GPU upload/LOD selection. Let three FPS
    // display periods elapse before collecting frame-rate observations.
    await page.waitForTimeout(2250);
    const observed: string[] = [];
    for (let i = 0; i < 4; i++) {
      observed.push((await stats.textContent())!);
      await page.waitForTimeout(850); // Samples the existing 750 ms FPS display.
    }
    const canvas = await page.getByLabel('Scene viewport').locator('canvas').first().evaluate(element => ({ width: (element as HTMLCanvasElement).width, height: (element as HTMLCanvasElement).height }));
    results.push({ ...sample, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), viewport, canvas,
      renderer, uploadRegistrationAndReadyMs, stats: observed, legend: await legend.textContent(),
      physicalPhoneBenchmark: false, gpuMemoryBytes: null, scope: sample.synthetic ? 'Ten source covariances distributed over a synthetic grid; transport/decode/LOD observation, not a captured environment' : 'Unchanged CC0 SPZ; current camera/layout only, not a sustained production-world benchmark' });
    await info.attach(`budget-${sample.file}`, { body: await page.screenshot(), contentType: 'image/png' });
  }
  expect(errors).toEqual([]);
  } finally { await info.attach('world-budget-observations', { body: JSON.stringify({ results, errors, providerCalls: 0, physicalPhoneBenchmark: false }, null, 2), contentType: 'application/json' }); }
});
