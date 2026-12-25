import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { projectionComparison } from '../fixtures/experience/av';
import { savedPreset } from '../fixtures/experience/saved-preset';
import { AV_COMPARISON_KEY, avOf, avOp } from '../../shared/lens/experience/av-scene';
import { experienceOp } from '../../shared/lens/experience/saved';
import type { Scene } from '../../shared/scene';
import { fixtureOwner } from './fixture-auth';

for (const width of [1440, 390]) {
  test(`compares two saved projection setups and isolates a replacement lens at ${width}px`, async ({ page, context }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await fixtureOwner(context, 'av-setup-comparison');
    const api = context.request;
    const project = await api.post('/api/projects', { data: { title: 'Synthetic projection comparison', category: 'stage-design', chatType: 'concept' } });
    expect(project.ok()).toBe(true);
    const created = await api.post(`/api/projects/${(await project.json()).id}/scenes`, { data: { title: 'Two projection setups', bounds: { width: 20, depth: 20, height: 8 } } });
    expect(created.ok()).toBe(true);
    const initial = await created.json() as Scene;
    const endpoint = `/api/scenes/${initial.id}`;
    const fixture = projectionComparison();
    const seeded = await api.post(`${endpoint}/ops`, { data: { baseRevision: initial.revision, ops: [
      ...fixture.objects.map(({ provenance, ...object }) => ({ type: 'add', object })),
      experienceOp(savedPreset(initial)), avOp(fixture.primary), avOp(fixture.comparison, AV_COMPARISON_KEY),
    ] } });
    expect(seeded.ok(), await seeded.text()).toBe(true);
    const read = async () => {
      const response = await api.get(endpoint);
      expect(response.ok()).toBe(true);
      return await response.json() as Scene;
    };
    const openComparison = async () => {
      await page.getByRole('button', { name: 'AV inspector · evidence and geometry' }).press('Enter');
      await page.getByText('Compare projection setups', { exact: true }).press('Enter');
    };
    const inspector = page.getByRole('dialog', { name: 'AV inspector', exact: true });
    const primary = inspector.getByRole('region', { name: 'Primary setup' });
    const comparison = inspector.getByRole('region', { name: 'Comparison setup' });
    const save = inspector.getByRole('button', { name: 'Save AV setup' });
    const before = await read();
    await page.goto(`/studio/${initial.id}`);
    await openComparison();
    await expect(primary.getByRole('status')).toHaveText('4.800 m – 6.000 m · measured');
    await expect(comparison.getByRole('status')).toHaveText('2.400 m – 3.000 m · measured');
    const scan = await new AxeBuilder({ page }).analyze();
    expect(scan.violations.map(rule => ({ id: rule.id, targets: rule.nodes.map(node => node.target) }))).toEqual([]);
    expect(await inspector.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);

    await comparison.getByRole('button', { name: 'Edit comparison setup' }).press('Enter');
    await expect(inspector.getByRole('button', { name: 'Select Screen Comparison screen in plan' })).toBeVisible();
    await inspector.getByLabel('Projector lens object', { exact: true }).selectOption('unknown-lens');
    await expect(comparison.getByRole('status')).toHaveText('Blocked: missing Lens throw ratio');
    await expect(comparison.getByText('Preview', { exact: true })).toBeVisible();
    await expect(primary.getByRole('status')).toHaveText('4.800 m – 6.000 m · measured');
    expect(await read()).toEqual(before);

    if (width === 1440) {
      let refused = false;
      await page.route(`**${endpoint}/ops`, route => {
        if (!refused && route.request().method() === 'POST') {
          refused = true;
          return route.fulfill({ status: 503, json: { error: 'Synthetic comparison save refused' } });
        }
        return route.fallback();
      });
      await save.press('Enter');
      await expect(inspector.getByRole('alert')).toContainText('Synthetic comparison save refused');
      await expect(comparison.getByRole('status')).toHaveText('Blocked: missing Lens throw ratio');
      expect(await read()).toEqual(before);
    }
    await save.press('Enter');
    await expect(comparison.getByText('Saved setup', { exact: true })).toBeVisible();
    const after = await read();
    expect(avOf(after)).toEqual(avOf(before));
    expect(avOf(after, AV_COMPARISON_KEY)).toMatchObject({ lensObjectId: 'unknown-lens', input: { lensThrowRatio: { state: 'missing' } } });
    expect(after.objects).toEqual(before.objects);
    await page.reload();
    await openComparison();
    await expect(primary.getByRole('status')).toHaveText('4.800 m – 6.000 m · measured');
    await expect(comparison.getByRole('status')).toHaveText('Blocked: missing Lens throw ratio');
    await expect(comparison.getByText('Saved setup', { exact: true })).toBeVisible();
  });
}
