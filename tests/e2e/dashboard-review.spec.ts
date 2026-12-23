import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { openAllScenes } from './brief-destination';

// #163: the dashboard card's "Open review" and "Share a take" open Studio's
// share sheet; review moves focus to the owner's Review section, share does not.
test('Open review and Share a take open the share sheet in Studio', async ({ page, context }) => {
  await fixtureOwner(context, 'dashboard-review');
  const project = await (await context.request.post('/api/projects', { data: { title: 'Dashboard review fixture', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Review fixture scene' } })).json();
  expect((await context.request.post(`/api/scenes/${scene.id}/review-links`, { data: { access: 'comment', expiresInHours: 24 } })).status()).toBe(201);

  await page.goto('/dashboard');
  // #362: cards sit under All scenes (N), below Resume.
  await openAllScenes(page);
  const card = page.getByTestId(`scene-card-${scene.id}`);
  await expect(card.getByTestId('review-state')).toHaveText('In review');
  await card.getByRole('link', { name: 'Open review' }).click();
  await expect(page).toHaveURL(new RegExp(`/studio/${scene.id}\\?review=1$`));
  const sheet = page.getByRole('dialog', { name: 'Share for review' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('heading', { name: 'Review', exact: true })).toBeFocused();

  await page.goto('/dashboard');
  await openAllScenes(page);
  await page.getByTestId(`scene-card-${scene.id}`).getByRole('link', { name: 'Share a take' }).click();
  await expect(page).toHaveURL(new RegExp(`/studio/${scene.id}\\?share=1$`));
  await expect(page.getByRole('dialog', { name: 'Share for review' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Review', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Review', exact: true })).not.toBeFocused();
});
