import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #151 (production QA, 23 December 2026): at 390 px the canvas ran to x=473 and
// Generate Image to x=463. Each size must hold the whole canvas and both
// actions (Cancel and Add to brief, since the board became part of New scene), and a stroke must land where the pointer is at each edge.
for (const [width, height] of [[320, 568], [390, 844], [430, 932], [568, 320], [844, 390], [932, 430]] as const) {
  test(`Draw fits and draws edge to edge at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await fixtureOwner(page.context(), `draw-fit-${width}`);
    await page.goto('/draw');
    const canvas = page.getByTestId('canvas-drawing');
    await expect(canvas).toBeVisible();
    const inside = async (label: string, target = canvas) => {
      await target.scrollIntoViewIfNeeded();
      const b = (await target.boundingBox())!;
      expect(b.x, label).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width, label).toBeLessThanOrEqual(width);
      return b;
    };
    for (const name of [/^Cancel$/, /^Add to brief$/]) {
      const b = await inside(String(name), page.getByRole('button', { name }));
      expect(b.height).toBeGreaterThanOrEqual(24);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const box = await inside('canvas');
    expect(box.height, 'the whole canvas can be on screen at once').toBeLessThanOrEqual(height);
    // A line 3 px inside each edge, on the part of the canvas that is on screen.
    const ink = () => canvas.evaluate((el: HTMLCanvasElement) => {
      const { data } = el.getContext('2d')!.getImageData(0, 0, el.width, el.height); let l = el.width, t = el.height, r = 0, b = 0;
      for (let y = 0; y < el.height; y++) for (let x = 0; x < el.width; x++) { const i = (y * el.width + x) * 4; if (data[i + 3] && data[i] + data[i + 1] + data[i + 2] < 600) { l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y); } }
      return [l / el.width, t / el.height, r / el.width, b / el.height];
    });
    const at = (x: number, y: number) => [box.x + x, box.y + y] as const, w = box.width - 3, h = box.height - 3;
    await page.mouse.move(...at(3, 3)); await page.mouse.down();
    for (const [x, y] of [[w, 3], [w, h], [3, h], [3, 3]] as const) await page.mouse.move(...at(x, y), { steps: 6 });
    await page.mouse.up();
    const [l, t, r, b] = await ink();
    for (const [value, want, size] of [[l, 3, box.width], [t, 3, box.height], [r, w, box.width], [b, h, box.height]] as const) expect(Math.abs(value * size - want)).toBeLessThanOrEqual(4);
    await expect(page.getByRole('button', { name: 'Add to brief', exact: true })).toBeEnabled();
  });
}
