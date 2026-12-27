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
export const briefField = (page: Page) => sheet(page).getByLabel('Design brief or script page');
export const projectPicker = (page: Page) => sheet(page).getByRole('combobox', { name: 'Project', exact: true });
export const projectName = (page: Page) => sheet(page).getByLabel('Project name', { exact: true });
/** The button that makes the empty scene. */
export const blankButton = (page: Page) => sheet(page).getByRole('button', { name: /^Create (project and scene|scene|empty scene)/ });

/** The form from its own address, with nothing filled in. */
export async function openForm(page: Page) {
  await page.goto('/projects/new');
  await expect(form(page)).toBeVisible();
  return sheet(page);
}
async function openMore(page: Page, press: Press = click) {
  const more = form(page).locator('details').filter({ hasText: 'More options' });
  if (!(await more.evaluate((d) => (d as HTMLDetailsElement).open))) await press(more.locator('summary').first());
}
/** Kind and size are under More options, or in the open while the brief shows. */
async function openMoreIfForm(page: Page) {
  await expect(form(page).or(briefField(page)).first()).toBeVisible();
  if (await form(page).isVisible()) await openMore(page);
}
/** The brief, ready to type in. */
export async function brief(page: Page, press: Press = click) {
  await expect(form(page).or(briefField(page)).first()).toBeVisible();
  if (!(await briefField(page).isVisible())) {
    await openMore(page, press);
    await press(sheet(page).getByRole('button', { name: 'Write a brief instead' }));
  }
  return briefField(page);
}
export async function chooseProject(page: Page, id: string, press: Press = click) {
  const change = sheet(page).getByRole('button', { name: 'Change', exact: true });
  await expect(change.or(projectPicker(page)).first()).toBeVisible();
  if (await change.isVisible()) await press(change);
  await projectPicker(page).selectOption(id);
}
/** The project the scene goes to, as it is shown. */
export const expectProject = (page: Page, title: string) => expect(form(page).getByTestId('creation-destination')).toHaveText(title);
export async function sceneName(page: Page) {
  await expect(form(page)).toBeVisible();
  return sheet(page).getByLabel('Scene name', { exact: true });
}
export async function kind(page: Page) {
  await openMoreIfForm(page);
  return sheet(page).getByRole('combobox', { name: 'Discipline', exact: true });
}
export const sizeField = (page: Page, axis: 'width' | 'depth' | 'height') => sheet(page).getByRole('textbox', { name: `Scene ${axis}` });
/** The three size fields, on screen. */
export async function openSizes(page: Page) {
  await openMoreIfForm(page);
  await sheet(page).getByRole('checkbox', { name: /Set scene size|Fixed dimensions/ }).check();
}
/** The form was opened, or filled again, for this start. */
export const expectStart = (page: Page, start: 'blank' | 'sample') =>
  expect(form(page).getByRole('radio', { name: start === 'blank' ? /Start blank/ : /Try a sample/ })).toBeChecked();
export async function startBlank(page: Page, press: Press = click) {
  if (await form(page).isVisible()) await form(page).getByRole('radio', { name: /Start blank/ }).check();
  await press(blankButton(page));
}
export async function trySample(page: Page, press: Press = click) {
  await form(page).getByRole('radio', { name: /Try a sample/ }).check();
  await press(blankButton(page));
}
/** On to the step that offers rows by hand, listed sizes and the assisted run. */
export async function toBreakdown(page: Page, press: Press = click) {
  await brief(page, press);
}
/** Start the parts list: rows by hand, or read from the brief's own lines. */
export async function listParts(page: Page, how: 'manual' | 'listed', press: Press = click) {
  await toBreakdown(page, press);
  await press(sheet(page).getByRole('button', { name: how === 'manual' ? 'Write rows manually' : 'Parse explicit dimensions' }));
}
export async function startBreakdown(page: Page) {
  await toBreakdown(page);
  await sheet(page).getByRole('button', { name: 'Start breakdown', exact: true }).click();
}
/** From the parts list to the button that saves it as a scene. */
export async function reviewParts(page: Page, press: Press = click) {
  await press(sheet(page).getByRole('button', { name: 'Review confirmation' }));
  return sheet(page).getByRole('button', { name: /Draft blockout/ });
}
export async function openScene(page: Page, press: Press = click) {
  await press(await reviewParts(page, press));
}
