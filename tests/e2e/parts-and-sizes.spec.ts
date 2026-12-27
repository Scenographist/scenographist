import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { chooseProject, listParts, openForm, openSceneButton, sheet } from './new-scene';

// One step from the parts to the scene (#353): what each size says about itself, and
// that a size typed and never left is saved or stops the way on, at a desk and on a phone.
type Size = { width: number; depth: number; height: number };
type Row = { element: string; size: Size; assumedSize?: Partial<Size>; source?: unknown; assumed?: unknown };
const VIEWS = [[1440, 900], [390, 844]] as const;
const newProject = async (page: Page, title: string) => await (await page.request.post('/api/projects', { data: { title, category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
const scenes = async (page: Page, id: string) => await (await page.request.get(`/api/projects/${id}/scenes`)).json() as { id: string }[];
/** A recording of a server that keeps `assumedSize`: the marks are laid over this Worker's own answers, and never reach it. */
async function recordMarks(page: Page, id: string, marks: (Partial<Size> | undefined)[]) {
  await page.route(`**/api/breakdowns/${id}`, async (route) => {
    const body = route.request().postDataJSON() as { rows?: Row[] } | null;
    if (body?.rows) marks = body.rows.map((row) => row.assumedSize);
    const response = await route.fetch(body?.rows ? { postData: { ...body, rows: body.rows.map(({ assumedSize: _mark, ...row }) => row) } } : {});
    const json = await response.json() as { rows: Row[] };
    await route.fulfill({ response, json: { ...json, rows: json.rows.map((row, i) => ({ ...row, assumedSize: marks[i] })) } });
  });
  return () => marks;
}
/** The project's unfinished list, as the sheet opens it again. */
async function openList(page: Page, project: string, list: string) {
  await openForm(page);
  await page.evaluate(([key, value]) => sessionStorage.setItem(key, value), [`breakdown-draft:${project}`, list]);
  await chooseProject(page, project);
}
async function sound(page: Page) {
  expect(await sheet(page).evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(0);
  const { violations } = await new AxeBuilder({ page }).include('[role=dialog]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
  expect(violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) }))).toEqual([]);
}

for (const [width, height] of VIEWS) test(`a size still being typed is saved by ⌘/Ctrl+Enter, and one that cannot be read opens nothing, at ${width}px`, async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width, height });
  await fixtureOwner(context, `parts-typed-${width}`);
  const { id } = await newProject(page, 'Synthetic gallery study');
  await openForm(page);
  await chooseProject(page, id);
  await listParts(page, 'manual');
  const wide = sheet(page).getByLabel('width 1', { exact: true });
  await expect(wide).toHaveValue('1');
  // This version's server records nothing about a size, so nothing is said.
  await expect(page.getByTestId('size-source')).toHaveText(/Not recorded$/);
  await sound(page);
  const confirms: string[] = [];
  page.on('request', (r) => { if (r.url().endsWith('/confirm')) confirms.push(r.url()); });

  await wide.fill('wide');
  await wide.press('ControlOrMeta+Enter');
  await expect(wide).toBeFocused();
  await expect(sheet(page).getByRole('alert')).toContainText('Enter a valid length');
  await openSceneButton(page).click();
  await expect(wide).toBeFocused();
  await expect(wide).toHaveValue('wide');
  expect(confirms).toEqual([]);
  expect(await scenes(page, id)).toEqual([]);

  await wide.fill('2.4');
  await wide.press('ControlOrMeta+Enter');
  await expect(page).toHaveURL(/\/studio\//);
  const made = await scenes(page, id);
  expect(made).toHaveLength(1);
  expect(confirms).toHaveLength(1);
  const scene = await (await page.request.get(`/api/scenes/${made[0].id}`)).json() as { objects: { size: Size }[] };
  expect(scene.objects.map((o) => o.size)).toEqual([{ width: 2.4, depth: 1, height: 1 }]);
});

for (const [width, height] of VIEWS) test(`recorded marks fill the column, hold nothing up, and the typed name is kept, at ${width}px`, async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width, height });
  await fixtureOwner(context, `parts-marks-${width}`);
  const { id } = await newProject(page, 'Synthetic gallery study');
  const brief = 'A gallery with two oak benches, each 1.8 m wide, and a tall lamp by the way in.';
  const one = { type: 'prop', quantity: 1, material: 'oak' }, box = { width: 1, depth: 1, height: 1 };
  const made = await page.request.post('/api/breakdowns/manual', { data: { projectId: id, brief, discipline: 'stage', rows: [
    { ...one, element: 'Bench', quantity: 2, size: { width: 1.8, depth: 0.45, height: 1 }, sourcePhrase: 'two oak benches' },
    { ...one, element: 'Lamp', size: box, sourcePhrase: 'a tall lamp' }] } });
  const draft = await made.json() as { id: string };
  const marks = await recordMarks(page, draft.id, [{ height: 1 }, box]);
  await openList(page, id, draft.id);
  const from = page.getByTestId('size-source');
  await expect(from.nth(0).locator('p')).toHaveText(['Width: From your words', 'Depth: Set by you', 'Height: Assumed']);
  await expect(from.nth(1).locator('p')).toHaveText(['Assumed']);
  await expect(page.getByTestId('size-count')).toHaveText('2 parts · 2 with assumed sizes');
  await sound(page);

  await from.nth(0).getByRole('button', { name: 'Keep 1 m, element 1' }).click();
  await expect(from.nth(0)).toBeFocused();
  await expect(from.nth(0).locator('p')).toHaveText(['Width: From your words', 'Depth, height: Set by you']);
  await expect(page.getByTestId('size-count')).toHaveText('2 parts · 1 with assumed sizes');
  await sheet(page).getByLabel('Scene name', { exact: true }).fill('Bench study');
  await openSceneButton(page).click();
  await expect(page).toHaveURL(/\/studio\//);
  expect(marks()).toEqual([{}, box]);
  const all = await scenes(page, id);
  expect(all).toHaveLength(1);
  expect(await (await page.request.get(`/api/scenes/${all[0].id}`)).json()).toMatchObject({ title: 'Bench study', objects: [{ name: 'Bench 1' }, { name: 'Bench 2' }, { name: 'Lamp' }] });
});

/** One press of the mouse at the middle of the button, however the page moves between down and up. */
async function mousePress(page: Page) {
  // At rest: a place read while the sheet slides in is not where the button ends up.
  await sheet(page).evaluate(async (el) => { await Promise.all(el.getAnimations().map((animation) => animation.finished)); });
  const box = (await openSceneButton(page).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(100);
  await page.mouse.up();
}

test('the first mouse press on Open the scene counts, right after typing a size in a list of one part', async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, 'parts-press');
  const { id } = await newProject(page, 'Synthetic gallery study');
  const rows = [{ element: 'Plinth', type: 'prop', quantity: 1, size: { width: 1, depth: 1, height: 1 }, material: 'oak', sourcePhrase: null }];
  const draft = await (await page.request.post('/api/breakdowns/manual', { data: { projectId: id, brief: 'A gallery with one plinth.', discipline: 'stage', rows } })).json() as { id: string };
  // Taking the size also takes its Keep button away, so the page moves the other way.
  await recordMarks(page, draft.id, [{ width: 1 }]);
  await openList(page, id, draft.id);
  const wide = sheet(page).getByLabel('width 1', { exact: true });
  await expect(page.getByRole('button', { name: 'Keep 1 m, element 1' })).toBeVisible();
  await wide.fill('wide');
  await mousePress(page);
  await expect(wide).toBeFocused();
  await expect(sheet(page).getByRole('alert')).toContainText('Enter a valid length');
  expect(await scenes(page, id)).toEqual([]);
  await wide.fill('2.4');
  await mousePress(page);
  await expect(page).toHaveURL(/\/studio\//);
  expect(await scenes(page, id)).toHaveLength(1);
});

for (const [width, height] of VIEWS) test(`a refused save and a refused Close are seen at any place in a long list, at ${width}px`, async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width, height });
  await fixtureOwner(context, `parts-refused-${width}`);
  const { id } = await newProject(page, 'Synthetic gallery study');
  const rows = Array.from({ length: 6 }, (_, i) => ({ element: `Part ${i + 1}`, type: 'prop', quantity: 1, size: { width: 1, depth: 1, height: 1 }, material: 'oak', sourcePhrase: null }));
  const draft = await (await page.request.post('/api/breakdowns/manual', { data: { projectId: id, brief: 'A gallery with six plinths.', discipline: 'stage', rows } })).json() as { id: string; header: object };
  await openList(page, id, draft.id);
  const first = sheet(page).getByLabel('Element 1', { exact: true });
  await expect(first).toHaveValue('Part 1');
  // Another tab changes the same list.
  expect((await page.request.patch(`/api/breakdowns/${draft.id}`, { data: { rows, header: { ...draft.header, mood: 'calm' } } })).ok()).toBe(true);
  await first.fill('Tall plinth');
  const alert = sheet(page).getByRole('alert');
  await expect(alert).toBeInViewport({ ratio: 1 });
  await expect(first).toBeFocused();
  await expect(sheet(page).getByText('The last edits are not saved.')).toBeVisible();
  const discard = alert.getByRole('button', { name: 'Discard unsaved edits and close' });
  for (let i = 0; i < 2; i++) {
    await sheet(page).getByRole('button', { name: 'Close', exact: true }).click();
    await expect(alert).toBeFocused();
    await expect(discard).toBeInViewport({ ratio: 1 });
  }
  await sound(page);
  // A field at the edge of the screen is brought clear of the row, which is higher now.
  const last = sheet(page).getByLabel('Material 6', { exact: true });
  await last.focus();
  const field = (await last.boundingBox())!, bar = (await page.getByTestId('parts-actions').boundingBox())!;
  expect(field.y + field.height).toBeLessThanOrEqual(bar.y);
  await discard.click();
  await expect(sheet(page)).toHaveCount(0);
});
