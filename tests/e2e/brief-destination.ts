import { expect, type Page } from '@playwright/test';

/**
 * #362: the dashboard Brief is From brief, one of the Scenes starts. It is
 * folded until opened (the text stays when it is closed again), so specs open
 * it as a person does, once the scene list has arrived.
 */
export async function openBrief(page: Page) {
  const toggle = page.getByTestId('button-from-brief');
  await expect(toggle).toBeVisible();
  // Focus and Enter, so keyboard-only specs stay pointerless.
  if ((await toggle.getAttribute('aria-expanded')) !== 'true') { await toggle.focus(); await toggle.press('Enter'); }
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('region', { name: 'Brief', exact: true })).toBeVisible();
}

/**
 * #514: the dashboard Brief starts only once its destination is known (a
 * project from the loaded list, or a named new project after the list is
 * confirmed empty). Specs that start a brief right after opening the
 * dashboard wait for that, as a person waits for the project line.
 */
export async function briefDestinationKnown(page: Page) {
  await openBrief(page);
  await expect(page.getByRole('region', { name: 'Brief' }).getByTestId('brief-destination')).toHaveAttribute('data-state', /^(chosen|new)$/);
}

/** #362: scene cards sit under All scenes (N), below Resume and Recent. */
export async function openAllScenes(page: Page) {
  const all = page.getByTestId('all-scenes');
  if (!(await all.evaluate((d) => (d as HTMLDetailsElement).open))) await all.locator('summary').click();
  await expect(all).toHaveJSProperty('open', true);
}

/** #362: filters, Needs you and usage sit in the Scene options disclosure. */
export async function openSceneOptions(page: Page) {
  const options = page.getByTestId('scene-options');
  if (!(await options.evaluate((d) => (d as HTMLDetailsElement).open))) await options.locator('summary').click();
  await expect(options).toHaveJSProperty('open', true);
}
