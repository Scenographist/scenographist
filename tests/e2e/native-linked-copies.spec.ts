import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { composeNativeWorld, type NativeComposition } from '../../shared/native/composition';

// #379: linked copies, a group that moves as one, and a shared change previewed before it is saved.
for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test(`copies, groups, moves and regenerates linked frames at ${width}x${height}`, async ({ page, context }) => {
    test.setTimeout(120_000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width, height });
    // An owner per size: both sizes together come within a request or two of one account's limit of 100 a minute.
    await fixtureOwner(context, `native-linked-copies-${width}`);
    const posts: string[] = [];
    page.on('request', request => { if (request.method() === 'POST') posts.push(new URL(request.url()).pathname); });
    const project = await (await context.request.post('/api/projects', { data: { title: 'Linked copies', category: 'stage-design', chatType: 'concept' } })).json();
    const { id } = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Two frames', bounds: { width: 40, depth: 40, height: 8 } } })).json();
    const read = async () => (await (await context.request.get(`/api/scenes/${id}`)).json()).settings['native-composition'] as NativeComposition;
    const places = (world: NativeComposition) => composeNativeWorld(world).instances.map(i => [i.id, i.worldMatrix.map(n => Math.round(n * 1e6) / 1e6)]);
    await page.goto(`/studio/${id}`);
    const open = () => page.getByRole('button', { name: 'Native assets' }).click();
    await open();
    const panel = page.getByRole('dialog', { name: 'Native assets' });
    await panel.getByRole('button', { name: 'Add frame' }).click();
    await panel.getByRole('button', { name: 'Duplicate as linked copy' }).click();
    await expect.poll(async () => (await read())?.instances.length).toBe(2);

    // Rename a part of the copy, so there is something local to keep.
    await panel.getByText('Semantic parts', { exact: true }).click();
    await panel.getByLabel('Part name').fill('Copy post');
    await panel.getByRole('button', { name: 'Apply part edit' }).click();
    await expect.poll(async () => Object.values((await read()).instances[1].partEdits ?? {})[0]?.name).toBe('Copy post');

    await panel.getByText('Grouping', { exact: true }).click();
    const before = await read();
    await panel.getByLabel('Group with').selectOption(before.instances[0].id);
    await panel.getByRole('button', { name: 'Group', exact: true }).press('Enter');
    await expect.poll(async () => (await read()).instances.length).toBe(3);
    const grouped = await read();
    expect(places(grouped).slice(0, 2)).toEqual(places(before));
    await panel.getByLabel('Yaw (degrees)').fill('90');
    await panel.getByLabel('Position X (m)').fill('10');
    await panel.getByRole('button', { name: 'Apply native edit' }).click();
    await expect.poll(async () => (await read()).instances[2].rotation[1]).toBe(90);
    const moved = await read();
    // The copy stood 3.5 m along the group's X; after +90° about Y that is world -Z.
    expect(composeNativeWorld(moved).instances[1].worldMatrix.slice(12, 15).map(n => Math.round(n * 1e6) / 1e6)).toEqual([10, 0, -3.5]);

    // Twice, so a second regeneration is as harmless as the first.
    for (const opening of ['2.2', '2.4']) {
      await panel.getByLabel('Native instance').selectOption(moved.instances[0].id);
      await panel.getByLabel('Opening width (m)').fill(opening);
      await panel.getByRole('button', { name: 'Apply native edit' }).click();
      const review = panel.getByRole('region', { name: 'Preview shared change' });
      await expect(review.getByText('2 objects change. Nothing is saved yet.')).toBeVisible();
      expect((await read()).definitions[0]).not.toMatchObject({ openingWidth: Number(opening) });
      expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      const axe = await new AxeBuilder({ page }).include('[role=dialog]').analyze();
      expect(axe.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(' ')}`)).toEqual([]);
      await review.scrollIntoViewIfNeeded();
      await page.screenshot({ path: test.info().outputPath(`native-linked-${width}.png`) });
      await review.getByRole('button', { name: 'Apply to all 2' }).press('Enter');
      await expect.poll(async () => (await read()).definitions[0]).toMatchObject({ openingWidth: Number(opening) });
    }
    const after = await read();
    expect(after.instances).toEqual(moved.instances);
    await page.reload();
    await open();
    await expect(panel.getByLabel('Native instance').getByRole('option')).toHaveCount(3);
    expect(places(await read())).toEqual(places(moved));
    expect(posts.filter(path => !/^\/api\/scenes\/[^/]+\/(ops|estimate|native-composition\/preview)$/.test(path))).toEqual([]);
  });
}
