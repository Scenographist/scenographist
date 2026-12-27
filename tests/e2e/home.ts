import { expect, type Page } from '@playwright/test';

/** The page a person starts from (/dashboard). Specs go through this file, so a new layout changes here and not in every spec. */
export const homeHeading = (page: Page) => page.getByRole('heading', { level: 1, name: 'Scenes', exact: true });

/** #362: scene cards sit under All scenes (N), below Resume and Recent. */
export async function openAllScenes(page: Page) {
  const all = page.getByTestId('all-scenes');
  if (!(await all.evaluate((d) => (d as HTMLDetailsElement).open))) await all.locator('summary').click();
  await expect(all).toHaveJSProperty('open', true);
}

/** #362: Needs you and usage sit in the Scene options disclosure. */
export async function openSceneOptions(page: Page) {
  const options = page.getByTestId('scene-options');
  if (!(await options.evaluate((d) => (d as HTMLDetailsElement).open))) await options.locator('summary').click();
  await expect(options).toHaveJSProperty('open', true);
}
