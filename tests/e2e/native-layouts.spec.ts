import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { composeNativeWorld, type NativeComposition } from '../../shared/native/composition';

// #373, #379: a new account starts from a layout, changes one size, copies and turns a group, and finds it again.
for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test(`starts from each layout and edits the corridor at ${width}x${height}`, async ({ page, context }) => {
    test.setTimeout(150_000);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width, height });
    await fixtureOwner(context, `native-layouts-${width}`);
    const posts: string[] = [];
    page.on('request', request => { if (request.method() === 'POST') posts.push(new URL(request.url()).pathname); });
    const project = await (await context.request.post('/api/projects', { data: { title: 'Layouts', category: 'stage-design', chatType: 'concept' } })).json();
    const scene = async (title: string, bounds: object) => (await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title, bounds } })).json()).id as string;
    const read = async (id: string) => (await context.request.get(`/api/scenes/${id}`)).json();
    const panel = page.getByRole('dialog', { name: 'Native assets' });
    const open = async (id: string) => {
      await page.goto(`/studio/${id}`);
      const tools = page.getByText('Object drawing tools'), button = page.getByRole('button', { name: 'Native assets' });
      await expect(tools.or(button).first()).toBeVisible();
      if (await tools.isVisible() && !(await button.isVisible())) await tools.click();
      await button.click();
      await expect(panel).toBeVisible();
    };

    const small = await scene('Too small', { width: 4, depth: 4, height: 3 });
    await open(small);
    await expect(panel.getByRole('button', { name: 'Game corridor' })).toBeDisabled();
    await expect(panel.getByText('Game corridor needs a scene of at least 4.2 × 8.1 m, 2.5 m high.')).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Film flat' })).toBeEnabled();
    const axe = await new AxeBuilder({ page }).include('[role=dialog]').analyze();
    expect(axe.violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(' ')}`)).toEqual([]);
    expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: test.info().outputPath(`choices-${width}.png`) });
    await panel.getByRole('button', { name: 'Film flat' }).press('Enter');
    await expect.poll(async () => (await read(small)).settings['lens-film']?.shots.length).toBe(2);
    expect((await read(small)).objects.map((o: { kind: string }) => o.kind)).toEqual(['camera', 'camera']);
    await page.keyboard.press('Escape');
    await page.screenshot({ path: test.info().outputPath(`film-${width}.png`) });

    const show = await scene('Entrance', { width: 12, depth: 12, height: 6 });
    await open(show);
    await panel.getByRole('button', { name: 'Exhibition entrance' }).click();
    await expect.poll(async () => (await read(show)).settings['lens-experience']?.routes[0].name).toBe('Visitor route');
    // The layout itself is on screen, not the help on drawing a first zone.
    await expect(page.getByText('Place your first zone')).not.toBeVisible();
    await expect(page.getByText('Plan · 1 m grid')).toBeVisible();
    await page.keyboard.press('Escape');
    await page.screenshot({ path: test.info().outputPath(`exhibition-${width}.png`) });

    const game = await scene('Corridor', { width: 40, depth: 40, height: 8 });
    const saved = async () => (await read(game)).settings['native-composition'] as NativeComposition;
    const places = (world: NativeComposition) => composeNativeWorld(world).instances.map(i => [i.id, i.worldMatrix.map(n => Math.round(n * 1e6) / 1e6)]);
    await open(game);
    await panel.getByRole('button', { name: 'Game corridor' }).click();
    await expect.poll(async () => (await saved())?.instances.length).toBe(15);
    const first = await saved(), wall = first.instances.find(i => i.definitionId)!, module = first.instances.find(i => i.id === wall.parentId)!;
    // One wall made taller changes all nine, after a preview.
    await panel.getByLabel('Native instance').selectOption(wall.id);
    await panel.getByLabel('Height (m)').fill('3');
    await panel.getByRole('button', { name: 'Apply native edit' }).click();
    await panel.getByRole('button', { name: 'Apply to all 9' }).click();
    await expect.poll(async () => (await saved()).definitions[0].height).toBe(3);
    expect((await saved()).instances).toEqual(first.instances);
    // A copied module can be turned, and the rest stays where it was.
    await panel.getByLabel('Native instance').selectOption(module.id);
    await panel.getByRole('button', { name: 'Duplicate group' }).click();
    await expect.poll(async () => (await saved()).instances.length).toBe(18);
    await panel.getByLabel('Yaw (degrees)').fill('90');
    await panel.getByLabel('Position X (m)').fill('8');
    await panel.getByRole('button', { name: 'Apply native edit' }).click();
    await expect.poll(async () => (await saved()).instances.some(i => i.position[0] === 8 && i.rotation[1] === 90)).toBe(true);
    const turned = await saved();
    expect(places(turned).slice(0, 15)).toEqual(places(first));
    await page.keyboard.press('Escape');
    await page.screenshot({ path: test.info().outputPath(`corridor-${width}.png`) });
    await open(game);
    expect(places(await saved())).toEqual(places(turned));
    // The whole layout comes out again, and the layouts are offered again.
    await panel.getByLabel('Native instance').selectOption(first.instances[0].id);
    await panel.getByRole('button', { name: 'Remove group' }).click();
    await expect.poll(async () => (await saved()).instances.length).toBe(0);
    await expect(panel.getByRole('button', { name: 'Game corridor' })).toBeVisible();
    expect(posts.filter(path => !/^\/api\/scenes\/[^/]+\/(ops|estimate|native-composition\/preview)$/.test(path))).toEqual([]);
  });
}
