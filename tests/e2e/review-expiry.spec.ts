import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

test('an open anonymous review loses its viewport when its link expires', { tag: '@portable-browser' }, async ({ context, browser, baseURL }) => {
  await fixtureOwner(context, 'review-expiry');
  const project = await (await context.request.post('/api/projects', { data: { title: 'Expiry fixture', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Expiring review fixture' } })).json();
  const created = await context.request.post(`/api/scenes/${scene.id}/review-links`, { data: { access: 'view', expiresInHours: 10 / 3600 } });
  expect(created.status()).toBe(201);
  const link = await created.json();
  const reviewer = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
  try {
    const page = await reviewer.newPage();
    let connected = false, navigations = 0;
    page.on('websocket', socket => socket.on('framereceived', ({payload}) => {
      if (typeof payload === 'string' && JSON.parse(payload).type === 'presence-state') connected = true;
    }));
    await page.goto(`/review/${link.token}`);
    await expect(page.getByRole('heading', { name: scene.title, exact: true })).toBeVisible();
    const viewport = page.getByRole('group', { name: 'Scene viewport', exact: true });
    await expect(viewport).toBeVisible();
    await expect.poll(() => connected).toBe(true);
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
    await expect(page.getByRole('alert')).toContainText('expired', { timeout: 15000 });
    await expect(viewport).toHaveCount(0);
    await expect(page.getByRole('heading', { name: scene.title, exact: true })).toHaveCount(0);
    expect(navigations).toBe(0);
    expect((await reviewer.request.get(`/api/review/${link.token}`)).status()).toBe(410);
  } finally { await reviewer.close(); }
});
