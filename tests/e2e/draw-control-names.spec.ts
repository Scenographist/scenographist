import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #358 (Draw half): every icon-only control on /draw has an accessible action
// name, the selected tool and colour are exposed, and keyboard selection works
// without a pointer. Blank canvas and a photo-backed canvas. Synthetic data only.
test.use({ screenshot: 'off', trace: 'off', viewport: { width: 1280, height: 800 } });

// A real 2 × 1 PNG (opaque red), decodable as a photo.
const RED_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAADUlEQVR4nGP4z8AARAAI/gH/xp559wAAAABJRU5ErkJggg==',
  'base64');

const rail = (page: Page) => page.getByTestId('draw-tool-rail');

/** Accessible names of every button in the rail, in order. */
async function railNames(page: Page): Promise<string[]> {
  const buttons = rail(page).getByRole('button');
  const names: string[] = [];
  for (let i = 0; i < await buttons.count(); i += 1) {
    names.push(await buttons.nth(i).evaluate(el => el.getAttribute('aria-label') ?? (el as HTMLElement).innerText.trim()));
  }
  return names;
}

async function stroke(page: Page) {
  const box = (await page.getByTestId('canvas-drawing').boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.3, { steps: 6 });
  await page.mouse.up();
}

const expectedRail = (photo: boolean) => [
  'Select tool', 'Pen tool', 'Eraser tool', 'Line tool', 'Rectangle tool', 'Circle tool',
  'Stroke colour: Black', 'Stroke width: 3 px', 'Undo', 'Redo',
  photo ? 'Download marked-up photo as PNG to this device' : 'Download drawing as PNG to this device',
  photo ? 'Clear markup, keep photo' : 'Clear drawing',
];

test('blank canvas: names, selected state, keyboard selection, Undo and Redo', async ({ page, context }) => {
  await fixtureOwner(context, 'draw-control-names');
  await page.goto('/draw');
  await expect(page.getByRole('img', { name: 'Drawing canvas' }).or(page.getByLabel('Drawing canvas'))).toBeVisible();

  // 41–42: every rail control has a distinct name.
  const names = await railNames(page);
  expect(names).toEqual(expectedRail(false));
  expect(new Set(names).size).toBe(names.length);
  for (const name of expectedRail(false)) await expect(rail(page).getByRole('button', { name, exact: true })).toHaveCount(1);

  // 43 and 48: the pen starts selected; Eraser is chosen with the keyboard only.
  const pen = page.getByRole('button', { name: 'Pen tool', exact: true });
  const eraser = page.getByRole('button', { name: 'Eraser tool', exact: true });
  await expect(pen).toHaveAttribute('aria-pressed', 'true');
  await expect(eraser).toHaveAttribute('aria-pressed', 'false');
  await eraser.focus();
  await page.keyboard.press('Enter');
  await expect(eraser).toHaveAttribute('aria-pressed', 'true');
  await expect(pen).toHaveAttribute('aria-pressed', 'false');
  await expect(rail(page).locator('[aria-pressed="true"]')).toHaveCount(1);
  await pen.focus();
  await page.keyboard.press('Space');
  await expect(pen).toHaveAttribute('aria-pressed', 'true');

  // 44: colours are named in words; Red is chosen with the keyboard.
  const picker = page.getByTestId('button-color-picker');
  await picker.focus();
  await page.keyboard.press('Enter');
  const red = page.getByRole('button', { name: 'Red', exact: true });
  await expect(red).toBeVisible();
  for (const colour of ['Black', 'White', 'Red', 'Orange', 'Yellow', 'Green', 'Teal', 'Blue', 'Violet', 'Pink'])
    await expect(page.getByRole('button', { name: colour, exact: true })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Black', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await red.focus();
  await page.keyboard.press('Enter');
  await expect(red).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(picker).toHaveAccessibleName('Stroke colour: Red');

  // 45: widths carry their unit; the slider thumb is named and moves by keyboard.
  const width = page.getByTestId('button-stroke-width');
  await width.focus();
  await page.keyboard.press('Enter');
  const slider = page.getByRole('slider', { name: 'Stroke width in px' });
  await expect(slider).toHaveAttribute('aria-valuenow', '3');
  await slider.focus();
  await page.keyboard.press('ArrowRight');
  await expect(slider).toHaveAttribute('aria-valuenow', '4');
  await page.keyboard.press('Escape');
  await expect(width).toHaveAccessibleName('Stroke width: 4 px');

  // 46–47: Undo, Redo, Download and Clear after a synthetic stroke. No Save exists on a blank canvas.
  const undo = rail(page).getByRole('button', { name: 'Undo', exact: true });
  const redo = rail(page).getByRole('button', { name: 'Redo', exact: true });
  const download = rail(page).getByRole('button', { name: 'Download drawing as PNG to this device' });
  const clear = rail(page).getByRole('button', { name: 'Clear drawing' });
  await expect(undo).toBeDisabled();
  await expect(redo).toBeDisabled();
  await expect(download).toBeDisabled();
  await expect(clear).toBeDisabled();
  await stroke(page);
  await expect(undo).toBeEnabled();
  await expect(redo).toBeDisabled();
  await expect(download).toBeEnabled();
  await expect(clear).toBeEnabled();
  await undo.focus();
  await page.keyboard.press('Enter');
  await expect(undo).toBeDisabled();
  await expect(redo).toBeEnabled();
  await redo.focus();
  await page.keyboard.press('Enter');
  await expect(undo).toBeEnabled();
  await expect(redo).toBeDisabled();
  await expect(page.getByTestId('button-save-markup')).toHaveCount(0);
});

test('photo-backed canvas: names say what Download and Clear do and stay apart from Save', async ({ page, context }) => {
  await fixtureOwner(context, 'draw-control-names-photo');
  const created = await page.request.post('/api/projects', { data: { title: 'Synthetic markup names', category: 'stage-design', chatType: 'concept' } });
  expect(created.status()).toBe(201);
  const projectId = (await created.json() as { id: string }).id;
  const uploaded = await page.request.post(`/api/projects/${projectId}/files`, {
    headers: { 'content-type': 'image/png', 'x-filename': 'synthetic-red.png' }, data: RED_PNG,
  });
  expect(uploaded.status()).toBe(201);
  const fileId = (await uploaded.json() as { id: string }).id;

  await page.goto(`/draw?project=${projectId}&file=${fileId}`);
  await expect(page.getByLabel('Markup canvas over photo')).toBeVisible();
  await expect(page.getByTestId('markup-save-state')).toHaveText('No markup yet');
  const names = await railNames(page);
  expect(names).toEqual(expectedRail(true));
  expect(new Set(names).size).toBe(names.length);

  await stroke(page);
  const save = page.getByRole('button', { name: 'Save to project' });
  const download = rail(page).getByRole('button', { name: 'Download marked-up photo as PNG to this device' });
  const clear = rail(page).getByRole('button', { name: 'Clear markup, keep photo' });
  await expect(save).toBeEnabled();
  await expect(download).toBeEnabled();
  await expect(clear).toBeEnabled();
  const distinct = [await save.innerText(), await download.getAttribute('aria-label'), await clear.getAttribute('aria-label')];
  expect(new Set(distinct).size).toBe(3);
  await expect(page.getByRole('button', { name: 'Eraser tool', exact: true })).toHaveAttribute('aria-pressed', 'false');
});
