import { expect, type Page } from '@playwright/test';

/**
 * #514: the dashboard Brief starts only once its destination is known (a
 * project from the loaded list, or a named new project after the list is
 * confirmed empty). Specs that start a brief right after opening the
 * dashboard wait for that, as a person waits for the project line.
 */
export async function briefDestinationKnown(page: Page) {
  await expect(page.getByRole('region', { name: 'Brief' }).getByTestId('brief-destination')).toHaveAttribute('data-state', /^(chosen|new)$/);
}
