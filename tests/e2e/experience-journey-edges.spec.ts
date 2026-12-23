import { test, expect, type Page, type TestInfo } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { fixtureOwner } from './fixture-auth';
import { savedPreset } from '../fixtures/experience/saved-preset';
import { experienceOf, experienceOp } from '../../shared/lens/experience/saved';
import type { Scene } from '../../shared/scene';

const stop = (page: Page, id: string) => page.locator(`[data-journey-stop="${id}"]`);
const order = (page: Page) => page.locator('[data-journey-stop]').evaluateAll(nodes => nodes.map(n => n.getAttribute('data-journey-stop')));
const labels = (page: Page) => page.locator('[data-journey-stop]').evaluateAll(nodes => nodes.map(n => n.textContent));
const rail = (page: Page) => page.getByTestId('journey-rail');
async function axe(page: Page, label: string, info: TestInfo) {
  await page.evaluate(async () => { await document.fonts.ready; await new Promise<void>(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))); });
  const result = await new AxeBuilder({ page }).analyze();
  await info.attach(`axe-${label}`, { body: JSON.stringify(result.violations), contentType: 'application/json' });
  expect(result.violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })), label).toEqual([]);
}

for (const width of [1440, 390]) test(`boundary keyboard moves are no-ops and labels follow a reorder at ${width}px`, async ({ page, context }, info) => {
  test.setTimeout(120_000);
  const desktop = width === 1440;
  await page.setViewportSize({ width, height: desktop ? 900 : 844 }); await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, `journey-edges-${width}`); const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic three-room journey', category: 'stage-design', chatType: 'concept' } })).json();
  const initial = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Entry, immersive room and exit', bounds: { width: 20, depth: 20, height: 8 } } })).json() as Scene;
  expect((await api.post(`/api/scenes/${initial.id}/ops`, { data: { baseRevision: initial.revision, ops: [experienceOp(savedPreset(initial))] } })).status()).toBe(200);
  const read = async () => await (await api.get(`/api/scenes/${initial.id}`)).json() as Scene;
  const seeded = await read();
  const writes: number[] = []; page.on('request', r => { if (r.url().endsWith(`/api/scenes/${initial.id}/ops`) && r.method() === 'POST') writes.push(Date.now()); });
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  await page.goto(`/studio/${initial.id}`);
  // Initial rail order equals saved order; nothing is selected yet.
  await expect.poll(() => order(page)).toEqual(experienceOf(seeded)!.routes[0].stopIds);
  await expect(page.locator('[data-journey-stop][aria-pressed="true"]')).toHaveCount(0);
  await expect.poll(() => labels(page)).toEqual(['1.Entry', '2.Immersive room / Exit', '3.Entry']);
  const earlier = (n: number) => desktop ? rail(page).getByRole('button', { name: `Move stop ${n} earlier`, exact: true }) : rail(page).getByRole('button', { name: 'Move selected stop earlier', exact: true });
  const later = (n: number) => desktop ? rail(page).getByRole('button', { name: `Move stop ${n} later`, exact: true }) : rail(page).getByRole('button', { name: 'Move selected stop later', exact: true });

  // First stop: Alt+Up selects it and focuses it but writes nothing; Earlier is unavailable.
  await stop(page, 'stop-arrival').focus(); await page.keyboard.press('Alt+ArrowUp');
  await expect(stop(page, 'stop-arrival')).toHaveAttribute('aria-pressed', 'true'); await expect(stop(page, 'stop-arrival')).toBeFocused();
  await expect(earlier(1)).toBeDisabled(); await expect(later(1)).toBeEnabled();
  // Last stop: Alt+Down likewise.
  await stop(page, 'stop-return').focus(); await page.keyboard.press('Alt+ArrowDown');
  await expect(stop(page, 'stop-return')).toHaveAttribute('aria-pressed', 'true'); await expect(stop(page, 'stop-return')).toBeFocused();
  await expect(later(3)).toBeDisabled(); await expect(earlier(3)).toBeEnabled();
  await expect(page.locator('[data-journey-stop][aria-pressed="true"]')).toHaveCount(1);
  await page.waitForTimeout(500);
  expect(writes, 'boundary moves send no write').toEqual([]);
  expect((await read()).revision).toBe(seeded.revision);
  await expect(page.getByTestId('journey-save-status')).toHaveText('');
  await expect(page.getByRole('button', { name: 'Undo journey edit', exact: true })).toBeDisabled();

  // A real reorder renumbers every visible label, the move-button names and the selection text.
  await page.keyboard.press('Alt+ArrowUp'); await expect(page.getByTestId('journey-save-status')).toHaveText('Planning edit saved');
  expect(writes).toHaveLength(1);
  await expect.poll(() => order(page)).toEqual(['stop-arrival', 'stop-return', 'stop-immersive']);
  await expect.poll(() => labels(page)).toEqual(['1.Entry', '2.EntrySelected', '3.Immersive room / Exit']);
  await expect(page.getByTestId('journey-selection')).toContainText('Stop 2 · Entry selected');
  await expect(stop(page, 'stop-return')).toBeFocused();
  await expect(earlier(2)).toBeEnabled(); await expect(later(2)).toBeEnabled();
  if (desktop) for (const [n, id] of [[1, 'stop-arrival'], [2, 'stop-return'], [3, 'stop-immersive']] as const) {
    const row = page.locator(`li[data-stop-id="${id}"]`);
    await expect(row.getByRole('button', { name: `Move stop ${n} earlier`, exact: true })).toHaveCount(1);
    await expect(row.getByRole('button', { name: `Move stop ${n} later`, exact: true })).toHaveCount(1);
  }
  // The rail list, its hint and each stop keep their names/descriptions after the DOM moves.
  const list = rail(page).getByRole('list', { name: 'Numbered journey stops' });
  await expect(list).toHaveAttribute('aria-describedby', /.+/);
  await expect(stop(page, 'stop-return')).toHaveAccessibleName(/^2\.\s*Entry\s*Selected$/);
  await expect(stop(page, 'stop-return')).toHaveAccessibleDescription('Arrows select; Alt+Up/Down reorders.' + (desktop ? ' Undo/Redo restores planning edits.' : ''));
  expect(experienceOf(await read())!.routes[0].zoneIds).toEqual(['zone-entry', 'zone-entry', 'zone-immersive-exit']);
  // Selection stays legible without colour after the reorder (forced colours keep text/pressed state).
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await expect(stop(page, 'stop-return')).toContainText('Selected'); await expect(stop(page, 'stop-return')).toHaveAttribute('aria-pressed', 'true');
  await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'reduce' });
  await axe(page, `edges-${width}`, info);
  expect(errors).toEqual([]);
});
