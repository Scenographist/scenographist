import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #841 (production QA, 23 December 2026): a scene with four free boxes showed
// "Objects 0" beside a card reading four. Nothing here queues or prices a job.
for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test(`the cost table names what it counts at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await fixtureOwner(page.context(), `cost-table-${width}`);
    const api = page.context().request;
    const project = await (await api.post('/api/projects', { data: { title: 'Cost table', category: 'stage-design', chatType: 'concept' } })).json();
    const scene = await (await api.post('/api/scenes/create', { data: {
      requestId: crypto.randomUUID(), project: { kind: 'existing', id: project.id }, title: 'Four boxes', discipline: 'stage',
      bounds: { width: 24, depth: 18, height: 12 }, sample: 'three-room' } })).json();
    const count = scene.objects.length;
    expect(count).toBeGreaterThan(0);
    await page.goto('/dashboard');
    const table = page.getByRole('table', { name: 'Cost per scene' });
    await page.getByText('Scene options').click({ timeout: 10_000 });
    const cells = table.getByRole('row', { name: /Four boxes/ }).getByRole('cell');
    await expect(cells).toHaveText(['Four boxes', String(count), '0', '0', '0 credits · no jobs']);
    await expect(page.getByTestId('resume-preview')).toContainText(`${count} objects`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const box = (await table.boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect((await new AxeBuilder({ page }).analyze()).violations.map(v => v.id)).toEqual([]);
    await table.scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath('table.png') });
  });
}
