import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #129: the server decides access to the operations console. An ordinary
// registered user is refused (401/403, or 404 where the admin routes are not
// deployed) and the console shows the denied state with no data.
test('an ordinary registered user opening /admin sees the access-denied state', async ({ context, page }) => {
  await fixtureOwner(context, 'admin-console-denied');
  const adminResponses: { path: string; status: number }[] = [];
  page.on('response', response => {
    const { pathname } = new URL(response.url());
    if (pathname.startsWith('/api/admin/')) adminResponses.push({ path: pathname, status: response.status() });
  });

  await page.goto('/admin');
  await expect(page.getByRole('heading', { level: 1, name: 'Operations' })).toBeVisible();
  const denied = page.getByRole('alert').filter({ hasText: 'You do not have operator access' });
  await expect(denied).toBeVisible();

  // No admin data, no console navigation, nothing to retry, no sidebar link.
  await expect(page.getByTestId('admin-sections')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Operations views' })).toHaveCount(0);
  await expect(page.getByTestId('admin-page').getByRole('button')).toHaveCount(0);
  await expect(page.getByTestId('admin-page').getByRole('table')).toHaveCount(0);
  await expect(page.getByTestId('link-operations')).toHaveCount(0);

  // Exactly one admin request was made and the server refused it.
  expect(adminResponses).toHaveLength(1);
  expect(adminResponses[0].path).toBe('/api/admin/overview');
  expect([401, 403, 404]).toContain(adminResponses[0].status);

  // The denied state holds at phone width without sideways scrolling.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(denied).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
