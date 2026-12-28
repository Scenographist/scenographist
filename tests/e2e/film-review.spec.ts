import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput } from '../../shared/scene';

// #563: two shots, one moved mark, and what it changes. Synthetic scene; nothing is paid for.
for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`a mark is moved, kept through a reload, saved and undone in the shot review at ${viewport.width}px`, async ({ page, context }, info) => {
    test.setTimeout(120_000);
    await page.setViewportSize(viewport);
    await fixtureOwner(context, `film-review-${viewport.width}`);
    const api = context.request;
    const project = await (await api.post('/api/projects', { data: { title: 'Two shots', category: 'film-scenography', chatType: 'concept' } })).json();
    let scene: Scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Two shots', discipline: 'film', bounds: { width: 24, depth: 18, height: 12 } } })).json();
    const object = (id: string, name: string, kind: string, group: 'cameras' | 'set', [x, y, z]: number[], size: number[], params = {}, turn = 0): SceneObjectInput => ({
      id, parentId: null, name, group, role: '', kind, params, position: { x, y, z }, size: { width: size[0], height: size[1], depth: size[2] }, rotation: { x: 0, y: turn, z: 0 },
      status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false,
    });
    const camera = { sensorFormat: 'Full frame', sensorWidth: 36, sensorHeight: 24, focalLength: 35, focusDistance: 5, aperture: 2.8, aspect: '2.39:1' };
    const shot = (number: number, cameraId: string, performer: string, look: string) => ({ id: `shot-${number}`, number, cameraId, size: 'MS', lens: 35, cameraHeight: 1.6, movement: '', notes: '', thumbnail: null, dolly: null,
      continuity: { marks: [{ objectId: performer, role: 'performer' }, { objectId: look, role: 'eyeline' }], ledWallId: null, range: null, focusOverride_m: null, framingNotes: '' } });
    const added = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [
      // Two cameras with one name.
      { type: 'add', object: object('cam-1', 'Camera A', 'camera', 'cameras', [0.8, 1.6, 6], [0.5, 0.5, 0.5], camera) },
      { type: 'add', object: object('cam-2', 'Camera A', 'camera', 'cameras', [-0.8, 1.6, 6], [0.5, 0.5, 0.5], camera) },
      { type: 'add', object: object('anna', 'Anna', 'box', 'set', [-1.5, 0.9, 0], [0.5, 1.8, 0.5]) },
      { type: 'add', object: object('ben', 'Ben', 'box', 'set', [1.5, 0.9, 0], [0.5, 1.8, 0.5]) },
      { type: 'set scene setting', key: 'lens-film', value: { shots: [shot(1, 'cam-1', 'anna', 'ben'), shot(2, 'cam-2', 'ben', 'anna')] } },
    ] } });
    expect(added.ok(), await added.text()).toBe(true);
    scene = await added.json();
    const saved = async () => (await (await api.get(`/api/scenes/${scene.id}`)).json()) as Scene;
    const anna = async () => (await saved()).objects.find((o) => o.id === 'anna')!.position;
    const start = await anna();

    await page.goto(`/studio/${scene.id}?workspace=advanced`);
    await page.getByRole('button', { name: 'Shoot 4', exact: true }).click();
    const opener = page.getByRole('button', { name: 'Review shots' });
    const review = page.getByTestId('shot-review');
    await opener.focus();
    await page.keyboard.press('Enter');
    await expect(review.getByRole('heading', { name: 'Shot review' })).toBeVisible();
    // The names are equal; the export names are not.
    await expect(review.getByText(/Camera A \(\S+ in USD\)/).first()).toBeVisible();
    await expect(review.getByText('Unresolved: No wall chosen')).toBeVisible();
    await expect(review.getByText('Field of view')).toBeHidden();
    await expect(review.getByTestId('shot-framing')).toBeInViewport({ ratio: 0.9 });

    const clean = async (name: string) => {
      const { violations } = await new AxeBuilder({ page }).include('[data-testid="shot-review"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
      expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 160)).join(' ')}`), name).toEqual([]);
      expect(await review.evaluate((el) => el.scrollWidth <= el.clientWidth), `${name} scrolls sideways`).toBe(true);
      await review.evaluate((el) => el.scrollTo(0, 0));
      await info.attach(`${name}-${viewport.width}`, { body: await page.screenshot(), contentType: 'image/png' });
      if (process.env.FILM_REVIEW_SHOTS) await page.screenshot({ path: `${process.env.FILM_REVIEW_SHOTS}/${name}-${viewport.width}.png` });
    };
    await clean('before');

    // Studio's keys and command list stay off the scene behind the review.
    await review.getByRole('button', { name: 'Plan', exact: true }).focus();
    for (const key of [']', 'Shift+A', 'ArrowRight', 'Delete', 'ControlOrMeta+z', 'ControlOrMeta+k']) await page.keyboard.press(key);
    await expect(page.getByPlaceholder('Find a command')).toHaveCount(0);
    expect((await saved()).revision).toBe(scene.revision);

    // Moved with the keyboard: the change is said in words, and nothing is saved.
    await review.getByRole('button', { name: /^Front by/ }).focus();
    for (let i = 0; i < 5; i++) await page.keyboard.press('Enter');
    await expect(review.getByText(/Anna moved 0\.50 m\. Not saved\./)).toBeVisible();
    await expect(review.getByRole('region', { name: 'Shot 1 readings' }).getByTestId('reading-focus')).toContainText('Changed');
    await expect(review.getByRole('button', { name: 'Shot 2 · changes' })).toBeVisible();
    await clean('moved');
    expect((await saved()).revision).toBe(scene.revision);

    // The plan moves the same mark with the arrow keys and with a pointer.
    await review.getByRole('button', { name: 'Plan', exact: true }).press('Enter');
    const mark = review.getByTestId('plan-mark');
    await mark.focus();
    await page.keyboard.press('ArrowLeft');
    // Focus is a ring around the mark. The page's outline is in metres here and once covered the plan.
    expect(await mark.evaluate((el) => [getComputedStyle(el).outlineStyle, getComputedStyle(el.querySelector('circle')!).opacity])).toEqual(['none', '1']);
    await expect(mark).toHaveAccessibleName(/^Anna at X -1\.60 m, Z 0\.50 m/);
    const at = (await mark.locator('circle').nth(1).boundingBox())!, [x, y] = [at.x + at.width / 2, at.y + at.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 25, { steps: 4 });
    await page.mouse.up();
    await expect(mark).not.toHaveAccessibleName(/Z 0\.50 m/);
    const name = (await mark.getAttribute('aria-label'))!;
    await clean('plan');

    // The move outlives a closed review and a reload.
    await page.keyboard.press('Escape');
    await expect(review).toHaveCount(0);
    await expect(opener).toBeFocused();
    await page.reload();
    await page.getByRole('button', { name: 'Shoot 4', exact: true }).click();
    await page.getByRole('button', { name: 'Review shots' }).click();
    await review.getByRole('button', { name: 'Plan', exact: true }).click();
    await expect(mark).toHaveAttribute('aria-label', name);
    expect(await anna()).toEqual(start);

    await review.getByRole('button', { name: 'Save move' }).press('Enter');
    await expect(review.getByText('Move saved.')).toBeVisible();
    await expect.poll(async () => (await anna()).x).toBeCloseTo(-1.6, 2);
    expect((await saved()).settings['lens-film']).toEqual(scene.settings['lens-film']);
    await review.getByRole('button', { name: 'Undo move' }).press('Enter');
    await expect.poll(anna).toEqual(start);
  });
}
