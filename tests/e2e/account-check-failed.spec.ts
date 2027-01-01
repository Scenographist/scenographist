import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #355: a failed account check is not "signed out". The page someone opened
// waits with a retry, names no account, and comes back in place.
test('a failed account check offers a retry in place, not a sign-in form or a guest', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixtureOwner(page.context(), 'account-check-failed');
  let down = true;
  await page.route('**/api/auth/user', route => down ? route.fulfill({ status: 503, json: { error: 'Synthetic outage' } }) : route.continue());
  await page.goto('/projects');
  const alert = page.getByTestId('account-check-failed');
  await expect(alert).toBeVisible();
  await expect(page.locator('body')).not.toContainText(/guest/i);
  await expect(page.locator('input[type=password]')).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations.map(v => v.id)).toEqual([]);
  // A retry that fails too keeps the focus where it was.
  const answered = page.waitForResponse('**/api/auth/user');
  await alert.getByRole('button', { name: 'Try again' }).press('Enter');
  await answered;
  await expect(alert.getByRole('button', { name: 'Try again' })).toBeFocused();
  down = false;
  await alert.getByRole('button', { name: 'Try again' }).press('Enter');
  await expect(page.getByRole('heading', { name: 'Projects', exact: true, level: 2 })).toBeVisible();
  await expect(page).toHaveURL(/\/dashboard\?show=projects$/);
});

test('the front page says so too, and a retry opens the dashboard', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixtureOwner(page.context(), 'account-check-front');
  let down = true;
  await page.route('**/api/auth/user', route => down ? route.fulfill({ status: 503, json: { error: 'Synthetic outage' } }) : route.continue());
  await page.goto('/');
  const notice = page.getByTestId('account-check-notice'), retry = notice.getByRole('button', { name: 'Try again' });
  await expect(notice).toContainText('could not be checked');
  await info.attach('front-page', { body: await page.screenshot(), contentType: 'image/png' });
  const covered = await retry.evaluate(e => { const r = e.getBoundingClientRect(); return !e.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); });
  expect(covered).toBe(false);
  expect((await new AxeBuilder({ page }).include('[data-testid="account-check-notice"]').analyze()).violations.map(v => v.id)).toEqual([]);
  const answered = page.waitForResponse('**/api/auth/user');
  await retry.press('Enter');
  await answered;
  await expect(retry).toBeFocused();
  down = false;
  await retry.press('Enter');
  await expect(notice).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Open commands' }).or(page.getByRole('link', { name: 'Projects' })).first()).toBeVisible();
});

// The account is fine, but the project's own read fails or never arrives.
test('a project that cannot be read says why and never that it is gone', async ({ page, context }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixtureOwner(context, 'project-read-failed');
  const { id } = await (await context.request.post('/api/projects', { data: { title: 'Synthetic harbour', category: 'stage-design', chatType: 'concept' } })).json();
  let answer: 'down' | 'lost' | 'ok' = 'down';
  await page.route(`**/api/projects/${id}`, route => answer === 'ok' ? route.continue()
    : answer === 'lost' ? route.abort() : route.fulfill({ status: 503, json: { error: 'Synthetic outage' } }));
  await page.goto(`/projects/${id}`);
  const failed = page.getByRole('alert').filter({ has: page.getByRole('heading', { name: 'Project could not be opened' }) });
  await expect(failed).toContainText('Synthetic outage');
  await info.attach('project-read-failed', { body: await page.screenshot(), contentType: 'image/png' });
  answer = 'lost';
  await failed.getByRole('button', { name: 'Retry' }).click();
  await expect(failed).toContainText('Scenographist could not be reached');
  await expect(page.locator('main')).not.toContainText(/deleted|not found|cannot open this/i);
  expect((await new AxeBuilder({ page }).analyze()).violations.map(v => v.id)).toEqual([]);
  answer = 'ok';
  await failed.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('heading', { name: 'Synthetic harbour' })).toBeVisible();
  await expect(failed).toHaveCount(0);
});

test('a signed-out visitor sees the front page without the notice', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByTestId('account-check-notice')).toHaveCount(0);
});

test('someone who is signed out still gets the sign-in form', async ({ page }) => {
  await page.goto('/projects');
  await expect(page.getByRole('button', { name: /email/i }).first()).toBeVisible();
  await expect(page.getByTestId('account-check-failed')).toHaveCount(0);
});
