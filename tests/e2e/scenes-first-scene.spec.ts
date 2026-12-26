import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { openAllScenes, openSceneOptions } from './brief-destination';
import type { DashboardScene } from '../../shared/schema';

// #362: Scenes has two versions. A newcomer sees Try a sample as the primary
// start, with Start blank and From brief beside it; a returning artist sees
// Resume on the last saved scene, then New scene. Zero counters, usage and
// filters fold into Scene options, and a failed list keeps work reachable.

const sheet = (page: Page) => page.getByRole('dialog', { name: 'New scene' });
function watchPaid(page: Page) {
  const paid: string[] = [];
  page.on('request', (r) => {
    const path = new URL(r.url()).pathname;
    if (r.method() === 'POST' && (/^\/api\/(breakdowns|generate|generations|jobs|images)(\/|$)/.test(path) || path.startsWith('/api/stripe/'))) paid.push(path);
  });
  return paid;
}
async function minTarget(page: Page, scope: ReturnType<Page['getByTestId']>) {
  return scope.locator('button:visible, a:visible, summary:visible').evaluateAll((els) => Math.min(...els.map((e) => e.getBoundingClientRect().height)));
}

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
  test(`newcomer tries the sample with Enter, then returns to Resume at ${viewport.width}px`, async ({ page, context }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(viewport);
    await fixtureOwner(context, `s362-newcomer-${viewport.width}`);
    const paid = watchPaid(page);
    await page.goto('/dashboard');
    const firstRun = page.getByTestId('first-run');
    await expect(firstRun).toBeVisible();
    await expect(page.getByTestId('scenes-status')).toHaveText('No scenes yet · nothing unsaved');

    // Try a sample is the one mint action and has initial focus.
    const sample = firstRun.getByRole('button', { name: /^Try a sample/ });
    await expect(sample).toBeFocused();
    await expect(sample).toHaveCSS('background-color', 'rgb(83, 247, 204)');
    for (const name of [/^Start blank/, /from brief/i]) await expect(firstRun.getByRole('button', { name })).not.toHaveCSS('background-color', 'rgb(83, 247, 204)');
    await expect(firstRun.getByText('Free · 0 credits · Undo kept in Studio')).toBeVisible();
    // The card shows the sample's plan, inside the card at both sizes.
    const plan = firstRun.getByTestId('sample-plan');
    await expect(plan.getByRole('img', { name: /^Harbour light exhibition plan: Arrival, Archive, Reveal/ })).toBeVisible();
    await expect(plan).toContainText('Sample · 3 rooms · 1 route · 3 stops');
    const card = (await firstRun.getByTestId('start-sample').boundingBox())!, drawn = (await plan.boundingBox())!;
    expect(drawn.x).toBeGreaterThanOrEqual(card.x); expect(drawn.x + drawn.width).toBeLessThanOrEqual(card.x + card.width);
    await expect(sample).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('beside-spend')).toContainText('Spend on this path · 0 credits');

    // Zero counters, usage and filters are out of the default view.
    await expect(page.getByRole('region', { name: 'Needs you' })).toBeHidden();
    await expect(page.getByLabel('Filter by discipline')).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Usage' })).toHaveCount(0);
    await expect(page.getByTestId('scene-options')).toContainText('folded while empty');
    await expect(page.getByRole('region', { name: 'Brief', exact: true })).toBeHidden();

    // From brief states its price, or continues free, before anything runs.
    await expect(page.getByTestId('brief-start-price')).toBeVisible();
    if (viewport.width === 390) {
      expect(await minTarget(page, page.getByTestId('first-run'))).toBeGreaterThanOrEqual(44);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    }

    // Enter on the focused primary opens the one sheet on Try a sample.
    await page.keyboard.press('Enter');
    await expect(sheet(page)).toBeVisible();
    await expect(sheet(page).getByRole('radio', { name: /Try a sample/ })).toBeChecked();
    // Esc closes with no write and focus returns to Try a sample.
    await page.keyboard.press('Escape');
    await expect(sheet(page)).toHaveCount(0);
    await expect(sample).toBeFocused();
    expect(await (await context.request.get('/api/projects')).json()).toEqual([]);

    await sample.click();
    await sheet(page).getByLabel('Project name', { exact: true }).fill('Synthetic harbour project');
    await sheet(page).getByRole('button', { name: /^Create project and scene/ }).click();
    await expect(page).toHaveURL(/\/studio\//);
    const sceneId = new URL(page.url()).pathname.split('/').pop()!;

    // Returning: Resume on that scene, with its plan and saved time, then New scene.
    await page.goto('/dashboard');
    const resume = page.getByTestId('resume');
    await expect(resume.getByRole('heading', { name: 'Harbour light exhibition' })).toBeVisible();
    await expect(resume.getByTestId('resume-saved')).toContainText(/^Saved .+ · Studio$/);
    await expect(resume.getByRole('img', { name: /^Plan footprint/ })).toBeVisible();
    const resumeLink = resume.getByRole('link', { name: /^Resume/ });
    await expect(resumeLink).toBeFocused();
    await expect(resumeLink).toHaveAttribute('href', `/studio/${sceneId}`);
    await expect(resume.getByRole('button', { name: /^New scene/ })).toBeVisible();
    await expect(page.getByTestId('first-run')).toHaveCount(0);
    await expect(page.getByTestId('scenes-status')).toContainText(/^1 scene · last saved/);
    await expect(page.getByLabel('Filter by discipline')).toBeHidden();
    if (viewport.width === 390) expect(await minTarget(page, resume)).toBeGreaterThanOrEqual(44);
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(new RegExp(`/studio/${sceneId}$`));
    await expect(page.getByRole('heading', { name: 'Harbour light exhibition', exact: true })).toBeVisible();
    const saved = await (await context.request.get(`/api/scenes/${sceneId}`)).json() as { objects: { name: string }[] };
    for (const room of ['Arrival', 'Archive', 'Reveal', 'Opening A', 'Opening B']) expect(saved.objects.map((o) => o.name).join(' ')).toContain(room);
    expect(paid).toEqual([]);
  });
}

test('many scenes: Resume the last saved, four recent rows, All scenes and filters in Scene options', async ({ page, context }) => {
  test.setTimeout(90_000);
  await fixtureOwner(context, 's362-many');
  const project = await (await context.request.post('/api/projects', { data: { title: 'Synthetic repertory', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  for (const title of ['Mirror pavilion', 'Harbour light exhibition', 'Derelict freighter', 'Orbital Opera', 'Night market alley', 'Skyline terrace'])
    expect((await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title } })).ok()).toBe(true);
  const listed = await (await context.request.get('/api/dashboard/scenes')).json() as DashboardScene[];
  const order = listed.map((s, i) => [s, i] as const)
    .sort((a, b) => Date.parse(b[0].updatedAt) - Date.parse(a[0].updatedAt) || a[1] - b[1]).map(([s]) => s.title);
  await page.goto('/dashboard');
  await expect(page.getByTestId('resume').getByRole('heading', { name: order[0] })).toBeVisible();
  const rows = page.getByTestId('recent-scenes').getByRole('listitem');
  await expect(rows).toHaveCount(4);
  for (const [i, title] of order.slice(1, 5).entries()) await expect(rows.nth(i)).toContainText(title);
  // Status is text plus a mark: Blockout · not handed off.
  await expect(rows.first()).toContainText('not handed off');
  const all = page.getByTestId('all-scenes');
  await expect(all.locator('summary')).toHaveText('All scenes (6)');
  await expect(page.getByTestId(`scene-card-${listed[0].id}`)).toBeHidden();
  await openAllScenes(page);
  await expect(all.locator('[data-testid^="scene-card-"]')).toHaveCount(6);

  // Filters live in Scene options; a filter narrows All scenes, X clears it.
  await openSceneOptions(page);
  await expect(page.getByTestId('scene-count')).toHaveText('6 of 6 scenes');
  await expect(page.getByTestId('needs-empty')).toHaveText('Nothing waiting on you.');
  await page.getByLabel('Filter by stage').selectOption('handed_off');
  await expect(page.getByTestId('scene-count')).toHaveText('0 of 6 scenes');
  await expect(all).toContainText('No scenes match these filters.');
  await page.getByRole('heading', { name: 'Scenes', exact: true }).click();
  await page.keyboard.press('x');
  await expect(page.getByTestId('scene-count')).toHaveText('6 of 6 scenes');
});

test('a failed list keeps the last scene and New scene reachable, keeps the brief, and Retry recovers in place', async ({ page, context }) => {
  test.setTimeout(90_000);
  await fixtureOwner(context, 's362-failed');
  const project = await (await context.request.post('/api/projects', { data: { title: 'Synthetic gallery', category: 'stage-design', chatType: 'concept' } })).json() as { id: string };
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Mirror pavilion' } })).json() as { id: string };
  // A first visit lists the scene on this device.
  await page.goto('/dashboard');
  await expect(page.getByTestId('resume').getByRole('heading', { name: 'Mirror pavilion' })).toBeVisible();

  let fail = true;
  await page.route('**/api/dashboard/scenes', (route) => fail
    ? route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic list outage' }) })
    : route.continue());
  await page.reload();
  const failed = page.getByTestId('scenes-failed');
  await expect(failed).toBeVisible();
  await expect(failed.getByText('Scenes did not load')).toBeVisible();
  await expect(failed).toContainText('No scene was deleted');
  await expect(page.getByTestId('scenes-status')).toHaveText('List not loaded');
  await expect(failed.getByRole('link', { name: 'Open Mirror pavilion' })).toHaveAttribute('href', `/studio/${scene.id}`);
  await expect(failed.getByRole('button', { name: /^New scene/ })).toBeVisible();

  // Work started while the list is down survives the retry.
  await failed.getByRole('button', { name: /From brief/ }).click();
  const brief = page.getByRole('region', { name: 'Brief', exact: true }).getByRole('textbox', { name: 'Brief', exact: true });
  await brief.fill('Three-room harbour exhibition, arrival stays dim');
  fail = false;
  await failed.getByRole('button', { name: /^Retry/ }).click();
  await expect(page.getByTestId('scenes-failed')).toHaveCount(0);
  await expect(page.getByTestId('resume').getByRole('heading', { name: 'Mirror pavilion' })).toBeVisible();
  await expect(brief).toHaveValue('Three-room harbour exhibition, arrival stays dim');
  await expect(page.getByTestId('scenes-status')).toContainText(/^1 scene · last saved/);
});
