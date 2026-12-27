import { expect, test } from '@playwright/test';
import { CEILING, LIMIT_RANGE, limiterCurve, softLimit } from '../../shared/sound/loudness';

// #1209: the limiter curve in Chromium's own WaveShaper, wired as the preview wires it.
test('a loud mix never clips and a quiet one is unchanged', async ({ page }) => {
  const levels = [0.1, 0.5, 0.69, 1, 2, 6, 20];
  const out = await page.evaluate(async ({ curve, range, levels: given }) => {
    const ctx = new OfflineAudioContext(1, given.length * 128, 48000), source = ctx.createBufferSource(), into = ctx.createGain(), shaper = ctx.createWaveShaper(), buffer = ctx.createBuffer(1, given.length * 128, 48000);
    buffer.copyToChannel(Float32Array.from({ length: given.length * 128 }, (_, i) => (i % 2 ? -1 : 1) * given[Math.floor(i / 128)]), 0);
    source.buffer = buffer; into.gain.value = 1 / range; shaper.curve = Float32Array.from(curve);
    source.connect(into); into.connect(shaper); shaper.connect(ctx.destination); source.start();
    const heard = (await ctx.startRendering()).getChannelData(0);
    return given.map((_, k) => [heard[k * 128 + 64], heard[k * 128 + 65]]);
  }, { curve: Array.from(limiterCurve()), range: LIMIT_RANGE, levels });
  out.forEach(([up, down], k) => {
    expect(up).toBeCloseTo(softLimit(levels[k]), 4);
    expect(down).toBeCloseTo(-softLimit(levels[k]), 4);
    expect(up).toBeLessThanOrEqual(CEILING + 1e-6);
  });
});
