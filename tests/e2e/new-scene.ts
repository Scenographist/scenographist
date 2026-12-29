import { expect, type Locator, type Page } from '@playwright/test';

/**
 * The New scene sheet, as a person uses it. Specs go through this file, so a
 * new layout of the sheet changes here and not in every spec (#353, G4).
 * `press` is a click unless a spec works by keyboard or touch.
 */
type Press = (control: Locator) => Promise<unknown>;
const click: Press = (control) => control.click();
export const byEnter: Press = (control) => control.press('Enter');

export const sheet = (page: Page) => page.getByRole('dialog', { name: 'New scene' });
export const form = (page: Page) => sheet(page).getByTestId('creation-panel');
export const briefField = (page: Page) => sheet(page).getByRole('textbox', { name: 'Brief', exact: true });
export const projectPicker = (page: Page) => sheet(page).getByRole('combobox', { name: 'Project', exact: true });
export const projectName = (page: Page) => sheet(page).getByLabel('Name of the new project', { exact: true });
/** The button that makes the empty scene, on the form and on each step after it. */
export const blankButton = (page: Page) => sheet(page).getByRole('button', { name: 'Start blank · free', exact: true });
export const sampleButton = (page: Page) => form(page).getByRole('button', { name: 'Open the free sample', exact: true });

/** The form from its own address, with nothing filled in. */
export async function openForm(page: Page) {
  await page.goto('/projects/new');
  await expect(form(page)).toBeVisible();
  return sheet(page);
}
export async function openMore(page: Page, press: Press = click) {
  const more = form(page).locator('details').filter({ hasText: 'More options' });
  if (!(await more.evaluate((d) => (d as HTMLDetailsElement).open))) await press(more.locator('summary').first());
}
/** The brief, ready to type in: on the form, or one step back. */
export async function brief(page: Page, press: Press = click) {
  const back = sheet(page).getByRole('button', { name: 'Back to the brief' });
  await expect(form(page).or(back).first()).toBeVisible();
  if (await back.isVisible()) await press(back);
  await expect(form(page)).toBeVisible();
  return briefField(page);
}
export async function chooseProject(page: Page, id: string, press: Press = click) {
  await brief(page, press);
  await projectPicker(page).selectOption(id);
}
/** The project the scene goes to, as it is shown. */
export const expectProject = (page: Page, title: string) => expect(projectPicker(page).locator('option:checked')).toHaveText(title);
export async function sceneName(page: Page) {
  await expect(form(page)).toBeVisible();
  await openMore(page);
  return sheet(page).getByLabel('Scene name', { exact: true });
}
export const kind = async (page: Page) => sheet(page).getByRole('combobox', { name: 'Kind of scene', exact: true });
export const sizeField = (page: Page, axis: 'width' | 'depth' | 'height') => sheet(page).getByRole('textbox', { name: `Scene ${axis}` });
/** The form was opened, or filled again, for this start: its button has the focus. */
export const expectStart = (page: Page, start: 'blank' | 'sample') => expect(start === 'blank' ? blankButton(page) : sampleButton(page)).toBeFocused();
export async function startBlank(page: Page, press: Press = click) {
  await press(blankButton(page));
}
export async function trySample(page: Page, press: Press = click) {
  await press(sampleButton(page));
}
/** On to the free review, which offers the parts by hand, listed sizes and, where a model is available, the paid reading. */
export async function toReview(page: Page, press: Press = click) {
  const on = sheet(page).getByRole('button', { name: 'Review brief · free', exact: true }), there = sheet(page).getByRole('heading', { name: 'Check your brief', exact: true });
  await expect(on.or(there).first()).toBeVisible();
  if (await on.isVisible()) await press(on);
}
/** Start the parts list: rows by hand, or read from the brief's own lines. */
export async function listParts(page: Page, how: 'manual' | 'listed', press: Press = click) {
  await toReview(page, press);
  await press(sheet(page).getByRole('button', { name: how === 'manual' ? 'List the parts yourself · free' : 'Read the listed sizes · free' }));
}
/** The one paid button. It carries its price, so it is found by its first words. */
export const readButton = (page: Page) => sheet(page).getByRole('button', { name: /^Read the brief · / });
export async function readBrief(page: Page) {
  await toReview(page);
  await readButton(page).click();
}
/** From the parts list to the button that saves it as a scene. */
export async function reviewParts(page: Page, press: Press = click) {
  await press(sheet(page).getByRole('button', { name: 'Review confirmation' }));
  return sheet(page).getByRole('button', { name: /Draft blockout/ });
}
export async function openScene(page: Page, press: Press = click) {
  await press(await reviewParts(page, press));
}
