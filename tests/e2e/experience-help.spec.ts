import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

/** #362: Experience help mounted in Blockout. Keyboard only, no hover, no credits. */
const LONG = 'Long-running immersive exhibition for the municipal harbour museum, phase two revision B';
async function emptyScene(page: Page, title = 'Empty room') {
  const api = page.context().request;
  const project = await (await api.post('/api/projects', { data: { title, category: 'stage-design', chatType: 'concept' } })).json();
  return (await api.post(`/api/projects/${project.id}/scenes`, { data: { title, bounds: { width: 20, depth: 20, height: 8 } } })).json();
}
const help = (page: Page) => page.locator('[data-experience-help]');
const unclipped = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).evaluate(el => {
  el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(), hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
  return !!hit && (hit === el || el.contains(hit));
});

test.beforeEach(async ({ context }) => { await fixtureOwner(context, 'experience-help'); });

test('help stays a closed summary without a plan, explains a missing preset, and opens at the empty-plan step', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const scene = await emptyScene(page);
  const writes: string[] = [];
  page.on('request', r => { if (r.method() !== 'GET' && new URL(r.url()).pathname.startsWith('/api/')) writes.push(new URL(r.url()).pathname); });
  await page.goto(`/studio/${scene.id}`);
  const summary = help(page).locator('summary').first();
  await expect(summary).toHaveAccessibleName('Experience help');
  await expect(help(page)).not.toHaveAttribute('open');
  // Missing input without hover: open by keyboard and ask for Draw zone before a preset exists.
  await summary.focus(); await page.keyboard.press('Enter');
  const show = help(page).getByRole('group', { name: 'Next step' }).getByRole('button', { name: 'Show control for Place your first zone' });
  await show.focus(); await page.keyboard.press('Enter');
  await expect(help(page).getByRole('status')).toHaveText('“Draw zone” is not available right now. Choose a Planning preset first.');
  await expect(show).toBeFocused();
  await page.getByRole('button', { name: 'Close help' }).press('Enter');
  await expect(summary).toBeFocused();
  await expect(help(page)).not.toHaveAttribute('open');

  await page.locator('summary', { hasText: 'Experience / Exhibition planning' }).click();
  await page.getByLabel('Planning preset').selectOption('experiential');
  await page.getByRole('button', { name: 'Apply preset', exact: true }).click();
  await expect(help(page)).toHaveAttribute('open', '');
  await expect(help(page).getByRole('group', { name: 'Next step' }).getByRole('heading', { name: 'Place your first zone' })).toBeVisible();
  await help(page).getByRole('group', { name: 'Next step' }).getByRole('button', { name: 'Show control for Place your first zone' }).press('Enter');
  await expect(page.getByRole('button', { name: 'Draw zone', exact: true })).toBeFocused();
  await expect(page.getByRole('button', { name: 'Draw zone', exact: true })).toHaveAttribute('aria-pressed', 'false');

  // Search: synonym to one topic, throw distance to the AV inspector.
  const search = page.getByRole('searchbox', { name: 'Search Experience help' });
  await search.fill('tour');
  await expect(help(page).locator('[data-help-topic]').nth(1)).toHaveAttribute('data-help-topic', 'journey');
  await search.fill('throw distance');
  await help(page).getByRole('button', { name: 'Show control for Throw ratio and throw distance' }).first().press('Enter');
  await expect(page.getByRole('button', { name: 'AV inspector · evidence and geometry', exact: true })).toBeFocused();
  await expect(page.getByTestId('av-inspector')).toHaveCount(0);

  const { default: AxeBuilder } = await import('@axe-core/playwright');
  await search.fill('');
  await help(page).locator('details').evaluateAll(all => all.forEach(d => { (d as HTMLDetailsElement).open = true; }));
  const result = await new AxeBuilder({ page }).include('[data-experience-help]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(result.violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) }))).toEqual([]);
  expect(writes).toEqual([`/api/scenes/${scene.id}/ops`]);
});

test('help waits for the preset write to settle before focusing Draw zone, instead of calling it unavailable', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const scene = await emptyScene(page);
  // The live scene shows the new plan before the write's own reply arrives;
  // Hold the reply until the keyboard action has observed that state.
  let releaseReply!: () => void;
  const replyMayFinish = new Promise<void>(resolve => { releaseReply = resolve; });
  await page.route('**/ops', async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    await replyMayFinish;
    return route.fulfill({ response });
  });
  await page.goto(`/studio/${scene.id}`);
  await page.locator('summary', { hasText: 'Experience / Exhibition planning' }).click();
  await page.getByLabel('Planning preset').selectOption('experiential');
  await page.getByRole('button', { name: 'Apply preset', exact: true }).click();
  const draw = page.getByRole('button', { name: 'Draw zone', exact: true });
  try {
    await expect(help(page)).toHaveAttribute('open', '');
    await expect(draw).toBeDisabled();
    await help(page).getByRole('group', { name: 'Next step' }).getByRole('button', { name: 'Show control for Place your first zone' }).press('Enter');
    await expect(help(page).getByRole('status')).toHaveText('Saving the plan. Focus moves to “Draw zone” when it is ready.');
  } finally {
    releaseReply();
  }
  await expect(draw).toBeFocused();
  await expect(draw).toHaveAttribute('aria-pressed', 'false');
  await expect(help(page).getByRole('status')).toHaveCount(0);
});

// 200% zoom keeps 720 CSS px of width. At 720×450 (a 1440×900 screen) the Studio
// dock leaves the Viewport region 0 px tall with or without help (shell layout,
// reported to its owner), so the zoom case uses a taller window.
for (const [label, width, height, title] of [['320 px', 320, 640, 'Empty room'], ['200% zoom with a long name', 720, 800, LONG]] as const)
test(`open help fits ${label} without covering Plan controls`, async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width, height });
  const scene = await emptyScene(page, title);
  await page.goto(`/studio/${scene.id}`);
  // Keyboard, as the file header says and as experience-first-success does: at
  // 320×640 the Studio shell leaves the Viewport region 35 px at most (the
  // CI failure matches 0 px), so a pointer click on this summary is intercepted
  // by the dock below it with or without help. The hit-tests below scroll each control in.
  await page.locator('summary', { hasText: 'Experience / Exhibition planning' }).press('Enter');
  await page.getByLabel('Planning preset').selectOption('experiential');
  await page.getByRole('button', { name: 'Apply preset', exact: true }).press('Enter');
  await expect(help(page)).toHaveAttribute('open', '');
  // Apply preset saves the plan. Draw zone stays disabled, and so fails the hit-test, until that write finishes.
  await expect(page.getByRole('button', { name: 'Draw zone', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Draw route', exact: true })).toBeEnabled();
  await help(page).locator('details').evaluateAll(all => all.forEach(d => { (d as HTMLDetailsElement).open = true; }));
  // Inline, never an overlay: no horizontal overflow, Plan controls still hit-testable.
  expect(await help(page).evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
  // Enabled controls only: disabled buttons take no pointer events, so hit-testing them proves nothing.
  for (const name of ['Draw zone', 'Draw route', 'Close help', 'Undo journey edit']) expect(await unclipped(page, name), name).toBe(true);
  const box = await page.getByLabel('Planning preset').evaluate(el => { el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el; });
  expect(box).toBe(true);
  await page.getByRole('button', { name: 'Close help' }).press('Enter');
  await expect(help(page).locator('summary').first()).toBeFocused();
});
