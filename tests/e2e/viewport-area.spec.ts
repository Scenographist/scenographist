import { mkdirSync, writeFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #5, #156: how much of the window the scene gets. Run by hand; it records numbers and judges none.
//   VIEWPORT_AREA=1 npx playwright test viewport-area
const SIZES = [[320, 568], [568, 320], [390, 844], [844, 390], [430, 932], [932, 430], [768, 1024], [1024, 768], [834, 1112], [1112, 834], [1280, 720], [1280, 800], [1366, 768], [1440, 900]] as const;

test('records the canvas, visible and usable area of each mode', async ({ page }) => {
  test.skip(!process.env.VIEWPORT_AREA, 'Set VIEWPORT_AREA=1 to measure');
  test.setTimeout(150_000);
  await fixtureOwner(page.context(), 'viewport-area');
  const api = page.context().request;
  const project = await (await api.post('/api/projects', { data: { title: 'Viewport area', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Four blocks', bounds: { width: 24, depth: 18, height: 12 } } })).json();
  await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [0, 1, 2, 3].map((i) => ({ type: 'add', object: {
    id: `block-${i}`, parentId: null, name: `Block ${i}`, group: 'set', role: 'platform', kind: 'box', params: {}, position: { x: -6 + i * 4, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 2 },
    rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false } })) } });

  const rows: Record<string, unknown>[] = [];
  for (const mode of ['Advanced', 'Guided', 'Field mode']) {
    await page.setViewportSize({ width: 1440, height: 900 });
    // Field has its own address; Guided offers no button for it.
    await page.goto(`/studio/${scene.id}${mode === 'Field mode' ? '?field=1' : ''}`);
    await expect(page.locator('canvas').first()).toBeVisible({ timeout: 30_000 });
    if (mode !== 'Field mode') await page.getByRole('button', { name: mode, exact: true }).click({ timeout: 10_000 });
    for (const [width, height] of SIZES) {
      await page.setViewportSize({ width, height });
      let last = '';
      // Read once two readings in a row agree: the layout has settled.
      await expect(async () => {
        const now = await page.evaluate(() => [...document.querySelectorAll('canvas')].map((canvas) => {
          const box = canvas.getBoundingClientRect();
          let left = Math.max(0, box.left), top = Math.max(0, box.top), right = Math.min(innerWidth, box.right), bottom = Math.min(innerHeight, box.bottom);
          for (let e = canvas.parentElement; e; e = e.parentElement) {
            const style = getComputedStyle(e), r = e.getBoundingClientRect();
            if (style.overflowX !== 'visible') { left = Math.max(left, r.left); right = Math.min(right, r.right); }
            if (style.overflowY !== 'visible') { top = Math.max(top, r.top); bottom = Math.min(bottom, r.bottom); }
          }
          const w = Math.max(0, right - left), h = Math.max(0, bottom - top);
          let points = 0, reached = 0;
          for (let y = top + 4; y < bottom; y += 8) for (let x = left + 4; x < right; x += 8) { points++; if (document.elementFromPoint(x, y) === canvas) reached++; }
          return { canvas: `${Math.round(box.width)}×${Math.round(box.height)}`, visible: `${Math.round(w)}×${Math.round(h)}`, full: box.width * box.height, seen: w * h, usable: w * h * (points ? reached / points : 0) };
        }));
        const text = JSON.stringify(now), same = text === last && now.length > 0;
        last = text;
        expect(same).toBe(true);
      }).toPass({ timeout: 15_000, intervals: [250] });
      const views = JSON.parse(last) as { canvas: string; visible: string; full: number; seen: number; usable: number }[];
      const share = (key: 'full' | 'seen' | 'usable') => Math.round((views.reduce((n, v) => n + v[key], 0) / (width * height)) * 1000) / 10;
      rows.push({ mode, window: `${width}×${height}`, canvases: views.map((v) => v.canvas), visible: views.map((v) => v.visible), clippedPct: Math.round((share('full') - share('seen')) * 10) / 10, visiblePct: share('seen'), usablePct: share('usable') });
      if (process.env.VIEWPORT_SHOTS && width === 390) await page.screenshot({ path: `${process.env.VIEWPORT_SHOTS}/${mode.replace(' ', '-')}.png` });
    }
  }
  mkdirSync('test-results/viewport-area', { recursive: true });
  writeFileSync('test-results/viewport-area/area.json', JSON.stringify(rows, null, 1));
});
