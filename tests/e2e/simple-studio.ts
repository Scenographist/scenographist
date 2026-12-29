import { expect, type Page } from '@playwright/test';

/** Where the simple Studio keeps the object list, an object's sizes and the ways out, for the specs that only pass
 * through: in Precision on a wide screen, under the scene and in sheets on a phone. Its layout can change here, instead
 * of in each of them. */
const list = (page: Page) => page.getByRole('listbox', { name: 'Scene objects' });
const precision = (page: Page) => page.getByRole('button', { name: 'Precision', exact: true });
export const objectRow = (page: Page, name: string) => list(page).getByRole('option', { name, exact: true });
/** One row of Precision, which it opens first. */
export async function openRow(page: Page, name: string) {
  for (const button of [precision(page), page.getByRole('button', { name: new RegExp(`^${name}`) })])
    if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
}
/** The object list, in reach of a pointer and the keyboard. */
export async function openObjects(page: Page) {
  await expect(list(page).or(precision(page)).first()).toBeVisible();
  if (!await list(page).isVisible()) await openRow(page, 'Objects and layers');
  await expect(list(page)).toBeVisible();
  return list(page);
}
export async function pickObject(page: Page, name: string) {
  await openObjects(page);
  await objectRow(page, name).click();
  return sizePanel(page, name);
}
/** By its name alone: it is a part of Precision on a wide screen and a sheet on a phone. */
export const sizePanel = (page: Page, name: string) => page.getByLabel(`${name} size and position`, { exact: true });
/** What the sizes are in: on a wide screen that is Precision, with the object list. */
export const closeSizes = (page: Page, name: string) =>
  page.getByRole('button', { name: 'Close Precision' }).or(sizePanel(page, name).getByRole('button', { name: 'Close', exact: true })).click();
export const toolsButton = (page: Page) => page.getByRole('button', { name: /^(Precision|Scene tools)$/ });
/** Everything that has no place on the first screen. */
export async function openTools(page: Page) {
  if (await toolsButton(page).getAttribute('aria-expanded') !== 'true') await toolsButton(page).click();
  return page.getByRole('complementary', { name: 'Precision' }).or(page.getByRole('region', { name: 'Scene tools' }));
}
/** Into the scene at eye height: from the bar over the scene on a wide screen, from Scene tools on a phone. */
export async function startWalk(page: Page) {
  const visitor = page.getByRole('button', { name: 'Visitor', exact: true });
  await expect(visitor.or(toolsButton(page)).first()).toBeVisible();
  if (await visitor.isVisible()) await visitor.click();
  else await (await openTools(page)).getByRole('button', { name: 'Walk', exact: true }).click();
}
const workspace = (page: Page, name: 'Guided' | 'Advanced') => page.getByRole('group', { name: 'Studio workspace' }).getByRole('button', { name, exact: true });
/** A phone has the switch on the scene; a wide screen has the last row of Precision, and the key everywhere. */
export async function toAdvanced(page: Page) {
  if (await workspace(page, 'Advanced').isVisible()) await workspace(page, 'Advanced').click();
  else await page.locator('body').press('Shift+G');
  await expect(page.getByRole('region', { name: 'Guided Studio' })).toHaveCount(0);
}
export const toSimple = (page: Page) => workspace(page, 'Guided').click();
/** What has the focus after a change to the simple Studio. */
export const simpleEntry = (page: Page) => page.getByRole('region', { name: 'Guided Studio' }).getByRole('button', { name: /^(Precision|Guided)$/ });
