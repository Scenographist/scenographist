import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { briefField, listParts, openForm, openScene, sheet } from './new-scene';

// #1231: a plan drawn in New scene becomes parts of the scene. One length and each height come from the person.
test.use({ storageState: { cookies: [], origins: [] } });

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`a drawn plan becomes parts with the sizes given for it at ${size.width}`, async ({ page, context }, info) => {
  test.setTimeout(90_000);
  await page.setViewportSize(size);
  await fixtureOwner(context, `drawn-rooms-${size.width}`);
  await openForm(page);
  await briefField(page).fill('Two rooms from my plan.');
  await page.getByTestId('button-brief-sketch').click();
  const board = page.getByTestId('brief-sketch');
  await expect.poll(() => board.evaluate((el) => el.getAnimations({ subtree: true }).every((a) => a.playState === 'finished'))).toBe(true);
  await board.getByRole('button', { name: 'Rectangle' }).click();
  const canvas = (await board.getByTestId('canvas-drawing').boundingBox())!;
  const at = (x: number, y: number) => [canvas.x + canvas.width * x, canvas.y + canvas.height * y] as const;
  for (const [from, to] of [[at(.1, .1), at(.5, .5)], [at(.6, .1), at(.9, .5)]]) {
    await page.mouse.move(...from); await page.mouse.down(); await page.mouse.move(...to, { steps: 6 }); await page.mouse.up();
  }
  await board.getByRole('button', { name: 'Add to brief', exact: true }).click();
  await expect(board).toHaveCount(0);
  await listParts(page, 'manual');

  const rooms = sheet(page).getByTestId('drawn-rooms'), part = sheet(page).getByTestId('part');
  await expect(rooms).toContainText('2 rooms found');
  await rooms.getByLabel(/real length/).fill('8');
  await expect(rooms.getByLabel('Sizes with this length')).toContainText('Room 1 · 8.0 m');
  const clean = async (name: string) => {
    await rooms.scrollIntoViewIfNeeded();
    await info.attach(`${name}-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
    expect((await new AxeBuilder({ page }).include('[data-testid="drawn-rooms"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => v.id)).toEqual([]);
    expect(await sheet(page).evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
  };
  await clean('rooms-found');
  await rooms.getByRole('button', { name: 'Add these 2 rooms' }).click();
  // Drawn, but not a part: nobody has said how high it is.
  await expect(part).toHaveCount(1);
  await expect(rooms.getByLabel('Height of Drawn room 1')).toBeFocused();
  await page.keyboard.type('3');
  await page.keyboard.press('Enter');
  await expect(part).toHaveCount(2);
  await expect(rooms.getByLabel('Height of Drawn room 2')).toBeFocused();
  await clean('rooms-added');

  await rooms.getByRole('button', { name: /^Take back/ }).click();
  await expect(part).toHaveCount(1);
  await rooms.getByRole('button', { name: 'Add these 2 rooms' }).click();
  await rooms.getByLabel('Height of Drawn room 1').fill('3');
  await page.keyboard.press('Enter');
  await expect(part).toHaveCount(2);
  // The part above it goes, and the room keeps its own. The last height is typed and never left.
  await sheet(page).getByRole('button', { name: /^Delete element 1/ }).click();
  await expect(rooms.getByTestId('room-drawn-1-row')).toHaveText('Part 1');
  await rooms.getByLabel('Height of Drawn room 2').fill('4');
  await openScene(page);
  // The picture itself is not in a list made by hand. The draft on this device keeps it, so nothing is lost and nothing is asked.
  await expect(page).toHaveURL(/\/studio\//);
  const kept = await page.evaluate(() => Object.entries(localStorage).find(([key]) => key.startsWith('scenographist:brief:kept:'))?.[1]);
  expect(JSON.parse(kept ?? 'null')).toMatchObject({ brief: '', references: [{ name: 'Reference 1', ref: { kind: 'asset' } }] });
  const id = new URL(page.url()).pathname.split('/')[2];
  const scene = await page.evaluate(async (id) => (await fetch(`/api/scenes/${id}`)).json(), id);
  const objects = scene.objects.filter((o: { name: string }) => o.name.startsWith('Drawn room'));
  expect(objects.map((o: { name: string }) => o.name)).toEqual(['Drawn room 1', 'Drawn room 2']);
  expect(scene.objects.some((o: { name: string }) => o.name === 'New element')).toBe(false);
});
