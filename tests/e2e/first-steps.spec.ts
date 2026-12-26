import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// A new browser: no stored workspace, so Studio opens in Guided.
test.use({ storageState: { cookies: [], origins: [] } });

// #362: the first scene's steps go on in Studio, ticked by what was done. Synthetic data only.
for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`a first scene is taken from the empty page to Export at ${size.width}`, async ({ page, context }, info) => {
  test.setTimeout(150_000);
  const phone = size.width < 640;
  await page.setViewportSize(size);
  await fixtureOwner(context, `first-steps-${size.width}`);
  await page.goto('/dashboard');
  await page.getByTestId('first-run').getByRole('button', { name: /^Try a sample/ }).click();
  const sheet = page.getByRole('dialog', { name: 'New scene' });
  await sheet.getByLabel('Project name', { exact: true }).fill('Synthetic first project');
  await sheet.getByRole('button', { name: /^Create project and scene/ }).click();
  await expect(page).toHaveURL(/\/studio\//);
  const id = new URL(page.url()).pathname.split('/').pop()!;
  const steps = page.getByTestId('first-steps'), next = page.getByTestId('first-steps-next');
  await expect(page.getByTestId('guided-scene').locator('canvas')).toHaveCount(1);
  await expect(next).toContainText('First scene · 1 of 6 · Make one edit');
  const canvas = (await page.getByTestId('guided-scene').boundingBox())!;
  await info.attach(`first-steps-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
  if (phone) {
    // In the list's own scroll: the scene keeps its height with and without it.
    for (const button of await steps.getByRole('button').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }

  // One edit, saved on its own; Undo; and a switch of workspace is not a reopening.
  const row = page.getByRole('listbox', { name: 'Scene objects' }).getByRole('option').first();
  await row.focus(); await page.keyboard.press('Enter');
  const height = page.getByLabel('Height', { exact: true });
  await height.fill('2.5'); await height.press('Enter');
  await expect(next).toContainText('Undo it');
  // What the edit did is said by the workspace, and the step beside it.
  await expect(page.getByTestId('guided-announcer')).toContainText('applied');
  await expect(page.getByTestId('first-steps-said')).toContainText('3 of 6 done. Next: Undo it.');
  // Also under a phone's sheet, which takes the strip away: a line that is not drawn is not read out.
  expect(await page.getByTestId('first-steps-said').evaluate((e) => e.checkVisibility())).toBe(true);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Undo scene edit' }).click();
  await expect(next).toContainText('First scene · 4 of 6 · Leave, and open it again');
  await page.getByRole('group', { name: 'Studio workspace' }).getByRole('button', { name: 'Advanced', exact: true }).click();
  await page.getByRole('group', { name: 'Studio workspace' }).getByRole('button', { name: 'Guided', exact: true }).click();
  await expect(next).toContainText('Leave, and open it again');
  await steps.getByRole('button', { name: 'All steps' }).click();
  await expect(steps.getByRole('listitem').filter({ hasText: 'done' })).toHaveCount(4);
  await expect(steps).toContainText('None of these steps costs credits');
  expect((await new AxeBuilder({ page }).include('[data-testid="first-steps"]').analyze()).violations.map((v) => v.id)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(size.width);

  // A reload is not a reopening; going back to Scenes and resuming is.
  await page.reload();
  await expect(next).toContainText('Leave, and open it again');
  if (phone) await page.getByRole('banner').getByRole('button', { name: /Back/ }).or(page.getByRole('banner').getByRole('link', { name: /Back/ })).first().click();
  else await page.getByRole('navigation', { name: 'Primary' }).getByRole('link', { name: 'Scenes', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(page.getByTestId('resume')).toBeVisible();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('scenographist.first-run')), 'no second first run').toBeNull();
  await page.getByTestId('resume').getByRole('link').or(page.getByTestId('resume').getByRole('button')).first().click();
  await expect(page).toHaveURL(new RegExp(`/studio/${id}`));
  await expect(next).toContainText('First scene · 5 of 6 · Open Export to hand it off');
  await page.keyboard.press('ControlOrMeta+Shift+E');
  const dialog = page.getByRole('dialog', { name: 'Export', exact: true });
  // On screen a moment before it listens for keys; once it has the focus, it does.
  await expect.poll(() => dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(next).toContainText('First scene · 6 of 6 · All done');

  // Hidden for good, unless asked for.
  await steps.getByRole('button', { name: 'Hide first scene steps' }).click();
  await expect(steps).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Scene tools', exact: true })).toBeFocused();
  if (phone) expect((await page.getByTestId('guided-scene').boundingBox())!.height).toBe(canvas.height);
  await page.reload();
  await expect(page.getByTestId('guided-scene').locator('canvas')).toHaveCount(1);
  await expect(steps).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByPlaceholder('Find a command').fill('first scene steps');
  await page.keyboard.press('Enter');
  await expect(steps).toBeVisible();
  // On a very short screen the rows come first: the step says to pick one.
  if (phone) for (const small of [{ width: 320, height: 568 }, { width: 844, height: 390 }]) {
    await page.setViewportSize(small);
    const list = (await page.getByTestId('guided-object-list').boundingBox())!, first = (await page.getByRole('listbox', { name: 'Scene objects' }).getByRole('option').first().boundingBox())!;
    expect(first.y, `${small.width}`).toBeLessThan(list.y + list.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(small.width);
  }
});
