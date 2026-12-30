import { expect, type Page } from '@playwright/test';

/** Where the simple Studio keeps the object list, an object's sizes and the ways out, for the specs that only pass
 * through: in Precision on a wide screen, under the scene and in sheets on a phone. Its layout can change here, instead
 * of in each of them. */
const list = (page: Page) => page.getByRole('listbox', { name: 'Scene objects' });
const precision = (page: Page) => page.getByRole('button', { name: 'Precision', exact: true });
export const objectRow = (page: Page, name: string) => list(page).getByRole('option', { name, exact: true });
/** One row of Precision, or of a phone's Scene tools, which it opens first. */
export async function openRow(page: Page, name: string) {
  for (const button of [toolsButton(page), page.getByRole('button', { name: new RegExp(`^${name}`) })])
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
/** The simple Studio itself. */
export const simpleStudio = (page: Page) => page.getByRole('region', { name: 'Studio', exact: true });
/** The row at the bottom of a phone. */
export const studioActions = (page: Page) => page.getByRole('navigation', { name: 'Studio actions' });
/** The one thing to do next: on the scene, or at the top of a phone's Scene tools. */
export async function nextAction(page: Page, name: string | RegExp) {
  const button = page.getByRole('button', { name });
  await expect(toolsButton(page)).toBeVisible();
  if (!await button.isVisible()) await openTools(page);
  return button;
}
/** Into the scene at eye height: from the bar over the scene on a wide screen, from Scene tools on a phone.
 * There it is called "Walk the stage" or "Walk the scene" while it is the next thing to do. */
export async function startWalk(page: Page) {
  const visitor = page.getByRole('button', { name: 'Visitor', exact: true });
  await expect(visitor.or(toolsButton(page)).first()).toBeVisible();
  if (await visitor.isVisible()) await visitor.click();
  else await (await openTools(page)).getByRole('button', { name: /^Walk( the (stage|scene))?$/ }).first().click();
}
/** The switch is in the full workspace's header. In the simple Studio it is the last row of its tools, and the key. */
export async function toAdvanced(page: Page) {
  await page.locator('body').press('Shift+G');
  await expect(simpleStudio(page)).toHaveCount(0);
}
export const simpleButton = (page: Page) => page.getByRole('group', { name: 'Studio workspace' }).getByRole('button', { name: 'Simple', exact: true });
export const toSimple = (page: Page) => simpleButton(page).click();
/** What has the focus after a change to the simple Studio. */
export const simpleEntry = toolsButton;

/** Share of the browser viewport where the scene canvas shows with nothing
 * painted over it: the canvas is clipped to the window, and every visible
 * overlay (a background, border, text, control or image), captions included,
 * counts. Transparent layout wrappers do not. */
export async function unobstructedScene(page: Page) {
  return page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="guided-scene"] canvas')!;
    const painted = (element: Element) => {
      const style = getComputedStyle(element);
      if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return false;
      const alpha = (colour: string) => colour === 'transparent' ? 0 : Number(colour.match(/rgba?\(([^)]+)\)/)?.[1].split(/[ ,/]+/)[3] ?? 1);
      return alpha(style.backgroundColor) > 0 || parseFloat(style.borderTopWidth) > 0 || parseFloat(style.borderLeftWidth) > 0
        || ['BUTTON', 'INPUT', 'IMG', 'svg', 'SELECT', 'TEXTAREA'].includes(element.tagName)
        || [...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && node.textContent!.trim());
    };
    const overlays = [...document.querySelectorAll('body *')]
      .filter(element => element !== canvas && !element.contains(canvas) && painted(element))
      .map(element => element.getBoundingClientRect())
      .filter(rect => rect.width > 0 && rect.height > 0);
    const area = canvas.getBoundingClientRect();
    let hits = 0, total = 0;
    for (let y = 2.5; y < innerHeight; y += 5) for (let x = 2.5; x < innerWidth; x += 5) {
      total++;
      if (x < area.left || x > area.right || y < area.top || y > area.bottom) continue;
      if (!overlays.some(rect => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom)) hits++;
    }
    return hits / total;
  });
}
