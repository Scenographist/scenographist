import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #836 (production QA, 23 December 2026): the counter asked for 12 words while
// Start was offered at one, and an invalid fixed size left both routes open.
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
    await page.goto('/');
    await page.getByRole('main').waitFor();
    await page.keyboard.press('f');
    const brief = page.getByTestId('input-brief'), dashboardStart = page.getByTestId('button-start-breakdown');
    await expect(brief).toBeFocused();
    for (const n of [1, 11]) {
      await brief.fill(words(n));
      await expect(dashboardStart).toBeDisabled();
      await expect(page.getByTestId('brief-start-reason')).toContainText(`Too short to break down: ${n} word`);
      await brief.press('Control+Enter');
      await brief.press('Meta+Enter');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
    await brief.fill(words(12));
    await expect(dashboardStart).toBeEnabled();

    await page.reload();
    await page.getByTestId('brief-keys').waitFor({ state: 'attached' });
    await page.keyboard.press('n');
    await page.getByRole('dialog').getByText('More options').click({ timeout: 10_000 });
    // A bad size typed here must not follow, unseen, into the brief step.
    await page.getByRole('checkbox', { name: 'Set scene size' }).check();
    await page.getByRole('textbox', { name: 'Scene width' }).fill('abc');
    await page.keyboard.press('Tab'); // the error appears on leaving the field and moves the button
    await page.getByRole('button', { name: 'Write a brief instead' }).click({ timeout: 10_000 });
    const sheet = page.getByRole('dialog', { name: /New scene/ }), text = sheet.getByLabel('Design brief or script page'), empty = sheet.getByRole('button', { name: 'Create empty scene' });
    await text.fill('one');
    await expect(sheet.getByRole('button', { name: 'Start breakdown' })).toBeDisabled();
    // The free route has no word minimum, but it does need real sizes.
    await expect(empty).toBeEnabled();
    await sheet.getByRole('checkbox', { name: 'Fixed dimensions' }).setChecked(true);
    await expect(empty).toBeEnabled();
    const size = sheet.getByRole('textbox', { name: 'Scene width' });
    for (const bad of ['-2', '0', 'abc', '', '10001']) { await size.fill(bad); await expect(empty).toBeDisabled(); }
    await size.press('Tab');
    await expect(size).toHaveAttribute('aria-invalid', 'true');
    await expect.poll(() => sheet.evaluate(el => el.getAnimations({ subtree: true }).every(a => a.playState === 'finished'))).toBe(true);
    expect((await new AxeBuilder({ page }).include('[role="dialog"]').analyze()).violations.map(v => `${v.id}: ${v.nodes.map(n => n.html).join(' ')}`)).toEqual([]);
    await size.fill('6 m');
    await expect(empty).toBeEnabled();
    expect(posts).toEqual([]);
  });
}
