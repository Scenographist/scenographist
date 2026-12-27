import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { recordedAssistance } from './recorded-assistance';
import { blankButton, brief as briefInSheet, sheet as sheetOf, readButton, sizeField, toReview } from './new-scene';

// #836 (production QA, 23 December 2026): the counter asked for 12 words while
// Start was offered at one, and an invalid fixed size left both routes open.
// Only the paid reading has a minimum: the review that comes first is free at any length.
// Every request that could cost anything is counted and refused here.
const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test(`one brief rule on the dashboard, the sheet and the keyboard at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await fixtureOwner(page.context(), 'brief-rules');
    await page.context().request.post('/api/projects', { data: { title: 'Brief rules', category: 'stage-design', chatType: 'concept' } });
    const posts: string[] = [];
    await page.route('**/api/{breakdowns,scenes/create}', route => {
      if (route.request().method() !== 'POST') return route.continue();
      posts.push(route.request().url());
      return route.fulfill({ status: 503, json: { error: 'Stopped by the test' } });
    });
    await recordedAssistance(page); // Else there is no paid button to hold back.
    await page.goto('/');
    await page.getByRole('main').waitFor();
    await page.keyboard.press('f');
    const brief = page.getByTestId('input-brief'), dashboardStart = page.getByTestId('button-start-breakdown');
    await expect(brief).toBeFocused();
    for (const n of [1, 11]) {
      await brief.fill(words(n));
      await expect(dashboardStart).toBeEnabled();
      for (const key of ['Control+Enter', 'Meta+Enter']) {
        await brief.press(key);
        await expect(readButton(page)).toBeDisabled();
        await expect(readButton(page)).toHaveAccessibleDescription(new RegExp(`^Too short to break down: ${n} word`));
        await expect(page.getByRole('heading', { name: 'Check your brief' })).toBeFocused();
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(brief).toBeFocused();
      }
    }
    await brief.fill(words(12));
    await dashboardStart.click();
    await expect(readButton(page)).toBeEnabled();
    await page.keyboard.press('Escape');

    await page.reload();
    await page.getByTestId('brief-keys').waitFor({ state: 'attached' });
    await page.keyboard.press('n');
    // A bad size typed here must not follow, unseen, into the next step.
    const sheet = sheetOf(page), empty = blankButton(page), size = sizeField(page, 'width');
    await (await briefInSheet(page)).fill('one');
    await size.fill('abc');
    await page.keyboard.press('Tab');
    await expect(sheet.getByRole('button', { name: 'Review brief · free' })).toBeDisabled();
    // Emptied, it is a size that is not known, which holds nothing up.
    await size.fill('');
    await toReview(page);
    await expect(readButton(page)).toBeDisabled();
    expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations.map(v => `${v.id}: ${v.nodes.map(n => n.html).join(' ')}`)).toEqual([]);
    // The free route has no word minimum, but it does need real sizes.
    await expect(empty).toBeEnabled();
    await briefInSheet(page);
    for (const bad of ['-2', '0', 'abc', '10001']) { await size.fill(bad); await expect(empty).toBeDisabled(); }
    await size.press('Tab');
    await expect(size).toHaveAttribute('aria-invalid', 'true');
    await expect.poll(() => sheet.evaluate(el => el.getAnimations({ subtree: true }).every(a => a.playState === 'finished'))).toBe(true);
    expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations.map(v => `${v.id}: ${v.nodes.map(n => n.html).join(' ')}`)).toEqual([]);
    await size.fill('6 m');
    await expect(empty).toBeEnabled();
    expect(posts).toEqual([]);
  });
}

const listed = 'Bench | prop | 2 | 1.8m x 0.4m x 0.4m | oak\nTall screen | set | 1 | 4m x 0.1m x 3m | painted canvas';
for (const [width, height] of [[1440, 900], [700, 900], [390, 844]] as const) {
  test(`a price that arrives late turns no free button into the paid one at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await fixtureOwner(page.context(), 'late-price');
    await page.context().request.post('/api/projects', { data: { title: 'Late price', category: 'stage-design', chatType: 'concept' } });
    await recordedAssistance(page);
    for (const text of [words(12), listed]) {
      let release = () => {};
      const held = new Promise<void>(resolve => { release = resolve; });
      await page.route('**/api/breakdowns/price**', async route => { await held; await route.fallback(); });
      await page.goto('/projects/new');
      await (await briefInSheet(page)).fill(text);
      await toReview(page);
      const free = sheetOf(page).getByTestId('review-step').getByRole('button', { name: /· free$/ });
      await expect(sheetOf(page).getByRole('button', { name: 'List the parts yourself · free' })).toBeEnabled();
      await expect(sheetOf(page).getByText('Estimate · calculating…')).toBeAttached();
      const points = await free.evaluateAll(all => all.map(one => { const { x, y, width: w, height: h } = one.getBoundingClientRect(); return { x, y, w, h }; }));
      expect(points.length).toBeGreaterThan(1);
      release();
      await expect(readButton(page)).toBeEnabled();
      // Every part of each free button, not only its middle.
      const paid = await page.evaluate(rects => rects.flatMap(({ x, y, w, h }) => [.05, .5, .95].flatMap(a => [.1, .5, .9].map(b =>
        document.elementFromPoint(x + a * w, y + b * h)?.closest('button')?.textContent ?? ''))).filter(text => text.startsWith('Read the brief')), points);
      expect(paid).toEqual([]);
      await page.unroute('**/api/breakdowns/price**');
    }
  });
}
