import { expect, type Page } from '@playwright/test';

/** Where the simple Studio keeps the object list, an object's sizes and the ways out, for the specs that only pass
 * through. Its layout can change here, instead of in each of them. */
const list = (page: Page) => page.getByRole('listbox', { name: 'Scene objects' });
export const objectRow = (page: Page, name: string) => list(page).getByRole('option', { name, exact: true });
/** The object list, in reach of a pointer and the keyboard. */
export async function openObjects(page: Page) {
  await expect(list(page)).toBeVisible();
  return list(page);
}
export async function pickObject(page: Page, name: string) {
  await openObjects(page);
  await objectRow(page, name).click();
  return sizePanel(page, name);
}
/** By its name alone: it is a panel on a wide screen and a sheet on a phone. */
export const sizePanel = (page: Page, name: string) => page.getByLabel(`${name} size and position`, { exact: true });
export const closeSizes = (page: Page, name: string) => sizePanel(page, name).getByRole('button', { name: 'Close', exact: true }).click();
export const toolsButton = (page: Page) => page.getByRole('button', { name: 'Scene tools', exact: true });
/** Everything that has no place on the first screen. */
export async function openTools(page: Page) {
  await toolsButton(page).click();
  return page.getByRole('region', { name: 'Scene tools' });
}
const workspace = (page: Page, name: 'Guided' | 'Advanced') => page.getByRole('group', { name: 'Studio workspace' }).getByRole('button', { name, exact: true });
export const toAdvanced = (page: Page) => workspace(page, 'Advanced').click();
export const toSimple = (page: Page) => workspace(page, 'Guided').click();
/** What has the focus after a change to the simple Studio. */
export const simpleEntry = (page: Page) => workspace(page, 'Guided');
