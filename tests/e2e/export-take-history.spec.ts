import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import type { Scene, SceneObjectInput } from '../../shared/scene';

// #140, #543: a saved take is the frozen source of an export, the scene's
// earlier packages stay reachable, and settings survive closing the sheet.
const box = (id: string, name: string, x: number, status: 'draft' | 'blockout' = 'draft'): SceneObjectInput => ({
  id, parentId: null, name, group: 'set', role: 'platform', kind: 'box', params: {},
  position: { x, y: 0.5, z: 0 }, size: { width: 2, height: 1, depth: 1 }, rotation: { x: 0, y: 0, z: 0 },
  status, asset: null, material: null, notes: null, visible: true, locked: false,
});
/** Take 1 holds "Pyro cue 4"; the live scene has since replaced it with "New riser". */
async function sceneWithTake(context: BrowserContext, group: string) {
  await fixtureOwner(context, group);
  const project = await (await context.request.post('/api/projects', { data: { title: 'Synthetic take export', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await context.request.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Synthetic take export' } })).json() as Scene;
  const ops = async (baseRevision: number, list: object[]) => {
    const res = await context.request.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision, ops: list } });
    expect(res.status()).toBe(200);
    return await res.json() as Scene;
  };
  await ops(scene.revision, [box('truss', 'Truss T1', -3), box('pyro', 'Pyro cue 4', 0, 'blockout')].map(object => ({ type: 'add', object })));
  const saved = await context.request.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Opening night' } });
  expect(saved.status()).toBe(201);
  const take = await saved.json() as { id: string; number: number; sceneRevision: number };
  const now = await (await context.request.get(`/api/scenes/${scene.id}`)).json() as Scene;
  const live = await ops(now.revision, [{ type: 'remove', id: 'pyro' }, ...[box('riser', 'New riser', 2, 'blockout'), box('rail', 'Rail', 4)].map(object => ({ type: 'add', object }))]);
  return { live, take };
}
const settled = (dialog: Locator) => dialog.evaluate(async root => {
  await Promise.all(root.getAnimations({ subtree: true }).map(a => a.finished.catch(() => undefined)));
});
async function openExport(page: Page) {
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export', exact: true });
  await expect(dialog).toBeVisible();
  await settled(dialog);
  return dialog;
}

for (const viewport of [{ name: 'desktop', width: 1440, height: 900 }, { name: 'phone', width: 390, height: 844 }]) {
  test(`a take is exported from Takes, stays named, and its package is found again after closing at ${viewport.name} (#140, #543)`, async ({ page, context }, info) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const { live, take } = await sceneWithTake(context, `export-take-${viewport.name}`);
    const bodies: unknown[] = [];
    page.on('request', r => { if (r.method() === 'POST' && r.url().endsWith(`/api/scenes/${live.id}/exports`)) bodies.push(r.postDataJSON()); });
    const historyReads: string[] = [];
    page.on('request', r => { if (r.url().includes('/export-history')) historyReads.push(r.url()); });
    await page.goto(`/studio/${live.id}`);
    const opener = page.getByRole('button', { name: /^Takes/ });
    await expect(opener).toBeVisible();
    expect(historyReads).toEqual([]);
    await opener.click();
    const takes = page.getByRole('dialog', { name: 'Takes', exact: true });
    await takes.getByRole('listitem').filter({ hasText: 'Opening night' }).getByRole('button', { name: 'Export…', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Export', exact: true });
    await expect(dialog).toBeVisible();
    await expect(takes).toBeHidden();
    await settled(dialog);

    const named = `Take ${take.number} “Opening night”`;
    await expect(dialog.getByRole('combobox', { name: 'Export from' })).toHaveValue(take.id);
    await expect(dialog.getByTestId('export-take')).toContainText(`${named} · revision ${take.sceneRevision} · already frozen`);
    await expect(dialog.getByTestId('export-count')).toContainText('2 objects');
    // Excluding blockout objects names the take's own object, not the live scene's.
    await dialog.getByText('Options', { exact: true }).click();
    await dialog.getByRole('combobox', { name: 'Blockout objects', exact: true }).selectOption('omit');
    await expect(dialog.getByTestId('export-exclusion')).toContainText('Excluded by the package options: Pyro cue 4.');
    await dialog.getByRole('button', { name: 'Keep excluded', exact: true }).click();
    const exportButton = dialog.getByRole('button', { name: 'Export', exact: true });
    await expect(exportButton).toBeEnabled();
    await info.attach(`export-take-${viewport.name}`, { body: await page.screenshot(), contentType: 'image/png' });
    const created = page.waitForResponse(r => r.request().method() === 'POST' && r.url().endsWith(`/api/scenes/${live.id}/exports`));
    await exportButton.click();
    const id = (await (await created).json()).id as string;
    expect(bodies).toEqual([{ kind: 'stage', options: { blockout: 'omit', takeId: take.id } }]);
    await expect(dialog.getByTestId('export-frozen-source')).toHaveText(`Source: ${named}, frozen at revision ${take.sceneRevision}`);
    await expect(dialog.getByTestId('delivery-produced')).toHaveAttribute('data-state', 'produced', { timeout: 40_000 });

    // Closing returns focus to the control that opened Takes, and keeps the settings but not the package or source.
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(opener).toBeFocused();
    await openExport(page);
    await expect(dialog.getByRole('button', { name: 'Download ZIP', exact: true })).toHaveCount(0);
    await expect(dialog.getByTestId('export-take')).toHaveText(`Live scene · revision ${live.revision} · frozen when you export`);
    await dialog.getByText('Options', { exact: true }).click();
    await expect(dialog.getByRole('combobox', { name: 'Blockout objects', exact: true })).toHaveValue('omit');
    // The live scene leaves out a different object, so it asks again.
    await expect(dialog.getByTestId('export-exclusion')).toContainText('New riser');
    await expect(dialog.getByTestId('export-blocking')).toContainText('1 excluded object needs confirming');

    const row = dialog.getByTestId(`export-past-${id}`);
    await expect(row).toContainText(`${named}, frozen at revision ${take.sceneRevision}`);
    await expect(row).toContainText('✓ Produced');
    await expect(row.getByText('Last valid', { exact: true })).toBeVisible();
    await row.scrollIntoViewIfNeeded();
    await info.attach(`export-history-${viewport.name}`, { body: await page.screenshot(), contentType: 'image/png' });
    await row.getByRole('button', { name: `Open package ${id}`, exact: true }).click();
    await expect(dialog.getByTestId('export-earlier')).toContainText('Earlier Stage package, exported');
    await expect(dialog.getByRole('button', { name: 'Download ZIP', exact: true })).toBeEnabled();
    await expect(dialog.getByTestId('readiness-source')).toContainText(`${named}, scene revision ${take.sceneRevision}`);
    await info.attach(`export-earlier-${viewport.name}`, { body: await page.screenshot(), contentType: 'image/png' });
    await dialog.getByRole('button', { name: 'Export again with these settings', exact: true }).click();
    await expect(dialog.getByRole('combobox', { name: 'Export from' })).toHaveValue(take.id);
    await expect(dialog.getByTestId('export-already')).toContainText('Already exported from this take: Stage');
    await expect(dialog.getByTestId('export-exclusion')).toContainText('Pyro cue 4');
    expect(bodies).toHaveLength(1);
    expect(await dialog.evaluate(root => root.scrollWidth <= root.clientWidth)).toBe(true);
  });
}

for (const viewport of [{ name: 'desktop', width: 1440, height: 900 }, { name: 'phone', width: 390, height: 844 }]) {
  test(`the scene as it is now is saved once and exported, although the reply was lost, at ${viewport.name} (#140, #543)`, async ({ page, context }, info) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const { live, take } = await sceneWithTake(context, `export-now-${viewport.name}`);
    const listed = async () => (await (await context.request.get(`/api/scenes/${live.id}/takes`)).json()).takes as { id: string; number: number }[];
    // The server saves the take, then the reply is dropped and the page cannot read the takes either.
    let drop = true, cut = false;
    await page.route(`**/api/scenes/${live.id}/takes`, async route => {
      if (cut) return route.abort();
      if (route.request().method() !== 'POST' || !drop) return route.continue();
      await route.fetch();
      drop = false;
      cut = true;
      await route.abort();
    });
    await page.goto(`/studio/${live.id}`);
    const dialog = await openExport(page), next = take.number + 1;
    await expect(dialog.getByTestId('export-blockout')).toContainText('1 object is still blockout');
    await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
    const save = dialog.getByRole('button', { name: `Save as Take ${next} and export it`, exact: true });
    await expect(save).toBeEnabled();
    await save.scrollIntoViewIfNeeded();
    expect((await save.boundingBox())!.height).toBeGreaterThanOrEqual(viewport.name === 'phone' ? 44 : 36);
    expect(await dialog.evaluate(root => root.scrollWidth <= root.clientWidth)).toBe(true);
    await info.attach(`export-now-${viewport.name}`, { body: await page.screenshot({ path: process.env.SHOT ? `${process.env.SHOT}-now-${viewport.name}.png` : undefined }), contentType: 'image/png' });
    await save.click();
    await expect(dialog.getByRole('alert')).toContainText('Nothing was exported.');
    expect(await listed()).toHaveLength(next);
    cut = false;
    await dialog.getByTestId('export-as-take').click();
    await expect(dialog.getByTestId('export-frozen-source')).toContainText(`Source: Take ${next}, frozen at revision`);
    await expect(dialog.getByTestId('delivery-produced')).toHaveAttribute('data-state', 'produced', { timeout: 40_000 });
    expect(await listed()).toHaveLength(next);
  });
}

test('the sheet’s own controls are 44 px targets on a phone (#140, #148)', async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const { live } = await sceneWithTake(context, 'export-take-phone');
  await page.goto(`/studio/${live.id}`);
  const dialog = await openExport(page);
  /** Visible controls below 44 px, by name. Checkboxes are measured by their label. */
  const small = () => dialog.evaluate(root => Array.from(root.querySelectorAll<HTMLElement>('button, select, summary, a[href], label:has(input[type=checkbox])'))
    .filter(el => el.checkVisibility() && el.textContent !== 'Close')
    .map(el => ({ name: `${el.tagName} ${(el.getAttribute('aria-label') ?? el.textContent ?? '').slice(0, 40)}`, height: el.getBoundingClientRect().height }))
    .filter(el => el.height < 43.99));
  await dialog.getByTestId('pack-engine').click();
  await expect(dialog.getByRole('button', { name: 'Export', exact: true })).toBeEnabled();
  for (const name of ['Check files', 'Options', 'Copy as curl', 'Not sure this is the right file?']) await dialog.getByText(name, { exact: true }).click();
  // Receiving help opens beside the files, and its evidence names a dated receiver record.
  await dialog.getByRole('button', { name: 'How to check the GLB file', exact: true }).click();
  await expect(dialog.getByRole('region', { name: 'GLB help' })).toContainText('Godot 4.7.2 (2026-12-21)');
  await expect(dialog.getByRole('group', { name: 'Your need' })).toBeVisible();
  await expect(dialog.getByRole('combobox', { name: 'Engine', exact: true })).toBeVisible();
  expect(await small()).toEqual([]);
  expect(await dialog.evaluate(root => root.scrollWidth <= root.clientWidth)).toBe(true);
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  await expect(dialog.getByTestId('readiness')).toBeVisible({ timeout: 40_000 });
  expect(await small()).toEqual([]);
});

/** #559: exported from a take, a package gets a receipt that states what people recorded. */
for (const viewport of [{ name: 'desktop', width: 1440, height: 900 }, { name: 'phone', width: 390, height: 844 }]) {
  test(`a package made from a take says whether receipts exist, and keeps one at ${viewport.name} (#543, #559)`, async ({ page, context }, info) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const { live, take } = await sceneWithTake(context, `export-receipt-${viewport.name}`);
    const made = await (await context.request.post(`/api/scenes/${live.id}/exports`, { data: { kind: 'stage', options: { takeId: take.id } } })).json() as { id: string };
    await expect.poll(async () => (await (await context.request.get(`/api/exports/${made.id}`)).json()).status, { timeout: 60_000 }).toBe('succeeded');
    const served = (await context.request.get(`/api/exports/${made.id}/receipts`)).ok();
    await page.goto(`/studio/${live.id}`);
    const dialog = await openExport(page);
    await dialog.getByRole('button', { name: `Open package ${made.id}`, exact: true }).click();
    const section = dialog.getByRole('region', { name: 'Receipt', exact: true });
    await expect(dialog.getByTestId('delivery-validated')).toHaveAttribute('data-state', 'not-yet');
    if (!served) {
      await expect(section).toContainText('Receipts are not available on this server yet.');
      await expect(section.getByRole('button')).toHaveCount(0);
      return;
    }
    await section.getByLabel('Recipient', { exact: true }).fill('Synthetic rigging house');
    await section.getByLabel('Purpose', { exact: true }).fill('Load check');
    await section.getByRole('button', { name: 'Issue receipt', exact: true }).click();
    await expect(section.getByTestId('receipt-digest')).toHaveText(/^sha256 [0-9a-f]{64}$/);
    await expect(section.getByTestId('receipt-disposition')).toHaveText('Receiver result not recorded · production approval not given');
    await section.getByText('Record a check', { exact: true }).click();
    const form = section.getByRole('form', { name: 'Record a check' });
    for (const [label, value] of [['Program it was opened in', 'Synthetic viewer'], ['Program version', '1.0'], ['Operating system or device', 'Test bench'], ['Checked by', 'Synthetic reviewer'], ['Test', 'Opened and measured'], ['Differences or losses seen (write None if none)', 'None']])
      await form.getByLabel(label, { exact: true }).fill(value);
    await form.getByRole('checkbox').first().check();
    await form.getByRole('button', { name: 'Record check', exact: true }).click();
    await expect(dialog.getByTestId('delivery-validated')).toContainText('Check recorded · geometry passed in Synthetic viewer 1.0');
    await expect(dialog.getByTestId('delivery-opened')).toHaveAttribute('data-state', 'recorded');
    await section.scrollIntoViewIfNeeded();
    await info.attach(`export-receipt-${viewport.name}`, { body: await page.screenshot({ path: process.env.SHOT ? `${process.env.SHOT}-${viewport.name}.png` : undefined }), contentType: 'image/png' });
    // It is still there after a reload, read from the server.
    await page.reload();
    await openExport(page);
    await dialog.getByRole('button', { name: `Open package ${made.id}`, exact: true }).click();
    await expect(section.getByTestId('receipt-recipient')).toHaveText('Synthetic rigging house');
    await expect(section.getByRole('list', { name: 'Recorded checks' })).toContainText('geometry passed');
    // Other rights for the same recipient and purpose: the check made before no longer holds.
    await expect(section.getByTestId('receipt-rights')).toHaveText('Not stated');
    await section.getByText('Issue another receipt', { exact: true }).click();
    const issue = section.getByRole('form', { name: 'Issue a receipt' });
    for (const [label, value] of [['Recipient', 'Synthetic rigging house'], ['Purpose', 'Load check'], ['Rights to the media used, for every file (optional)', 'Synthetic licence, one venue'], ['Rights end on (optional)', '2099-06-30']])
      await issue.getByLabel(label, { exact: true }).fill(value);
    await issue.getByRole('button', { name: 'Issue receipt', exact: true }).press('Enter');
    await expect(section.getByTestId('receipt-rights')).toHaveText('Synthetic licence, one venue · until 2099-06-30 · as stated, not checked');
    await section.scrollIntoViewIfNeeded();
    await info.attach(`export-rights-${viewport.name}`, { body: await page.screenshot(), contentType: 'image/png' });
    await section.getByRole('combobox', { name: 'Show' }).selectOption('1');
    await expect(section.getByRole('list', { name: 'Recorded checks' })).toContainText('No longer holds: receipt 2 states other rights for');
    await expect(dialog.getByTestId('delivery-validated')).toHaveAttribute('data-state', 'not-yet');
    await section.getByRole('list', { name: 'Recorded checks' }).scrollIntoViewIfNeeded();
    await info.attach(`export-lapsed-${viewport.name}`, { body: await page.screenshot(), contentType: 'image/png' });
    expect(await dialog.evaluate(root => root.scrollWidth <= root.clientWidth)).toBe(true);
  });
}
