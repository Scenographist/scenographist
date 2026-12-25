import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { localD1 } from './admin-fixture';
import { authSlot, fixtureOwner } from './fixture-auth';

/**
 * #844 in a real browser. The harness has no mail sender, so asking for a link
 * is answered here; the link itself is a real row and the reset is real.
 */
async function accessible(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).analyze();
  expect(violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(' ')}`)).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

for (const [width, height] of [[390, 844], [1440, 900]]) {
  test(`a person recovers a password by keyboard at ${width}x${height}`, async ({ page, context, browser, baseURL }) => {
    await page.setViewportSize({ width, height });
    await fixtureOwner(context, `password-recovery-${width}`);
    const { id, email } = await (await context.request.get('/api/auth/user')).json() as { id: string; email: string };

    // A signed-out visitor who followed a deep link.
    const visitor = await browser.newContext({ viewport: { width, height }, baseURL });
    const form = await visitor.newPage();
    const asked: unknown[] = [];
    await form.route('**/api/capabilities', route => route.fulfill({ json: { capabilities: [{ id: 'sign-in.recovery', state: 'available' }] } }));
    await form.route('**/api/auth/password/forgot', route => { asked.push(route.request().postDataJSON()); return route.fulfill({ status: 202, json: { message: 'ok' } }); });
    await form.goto('/files');
    await form.getByRole('button', { name: 'Continue with Email' }).press('Enter');
    await accessible(form);
    await form.getByRole('button', { name: 'Forgot your password?' }).press('Enter');
    await expect(form.getByRole('heading', { name: 'Reset your password' })).toBeFocused();
    // The field appears once the availability check answers.
    await expect(form.getByLabel('Email')).toBeVisible();
    await form.keyboard.press('Tab');
    await expect(form.getByLabel('Email')).toBeFocused();
    await form.keyboard.type(email);
    await accessible(form);
    await form.keyboard.press('Enter');
    await expect(form.getByRole('heading', { name: 'Check your email' })).toBeFocused();
    await accessible(form);
    expect(asked).toEqual([{ email, returnTo: { next: 'page', path: '/files' } }]);

    // The link, opened in the browser that is still signed in.
    const token = randomBytes(32).toString('base64url');
    const at = Math.floor(Date.now() / 1000);
    await localD1(`INSERT INTO password_resets (id, user_id, created_at, expires_at) VALUES ('${createHash('sha256').update(token).digest('hex')}', '${id}', ${at}, ${at + 1800})`);
    const link = `/login?next=page&path=%2Ffiles#reset=${token}`;
    const password = `synthetic-${randomUUID()}`;
    await page.goto(link);
    await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeFocused();
    expect(page.url()).not.toContain(token);
    await accessible(page);
    await page.keyboard.press('Tab');
    await page.keyboard.type(password);
    await authSlot();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('status')).toHaveText('Password changed. Sign in with your new password.');
    expect((await context.request.get('/api/auth/user')).status()).toBe(401);

    await page.getByLabel('Email').fill(email);
    await page.getByLabel('Password').fill(password);
    await authSlot();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/files$/);
    expect((await context.request.get('/api/auth/user')).status()).toBe(200);

    // The same link again, in the other browser.
    await form.goto(link);
    await form.getByLabel('New password').fill('another-synthetic-password');
    await authSlot();
    await form.keyboard.press('Enter');
    await expect(form.getByRole('alert')).toContainText('expired or was already used');
    await accessible(form);
    await visitor.close();
  });
}
