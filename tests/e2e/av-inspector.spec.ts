import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { fixtureOwner } from './fixture-auth';
import { avObjects, avSetup } from '../fixtures/experience/av';
import { experienceOp } from '../../shared/lens/experience/saved';
import { savedPreset } from '../fixtures/experience/saved-preset';
import { AV_KEY, type SavedAv } from '../../shared/lens/experience/av-scene';
import type { Scene } from '../../shared/scene';

test('links AV plan/elevation selection, hand-checked metres and missing lens evidence through save/reload', async ({ page, context }, info) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 'av-inspector');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic AV fixture', category: 'stage-design', chatType: 'concept' } })).json();
  const created = await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'AV hand calculations', bounds: { width: 20, depth: 20, height: 8 } } });
  expect(created.status()).toBe(201); const initial = await created.json() as Scene;
  const added = await api.post(`/api/scenes/${initial.id}/ops`, { data: { baseRevision: initial.revision, ops: [
    ...avObjects().map(({ provenance, ...object }) => ({ type: 'add', object })), experienceOp(savedPreset(initial)),
  ] } });
  expect(added.status()).toBe(200);
  const read = async () => await (await api.get(`/api/scenes/${initial.id}`)).json() as Scene;
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto(`/studio/${initial.id}`);
    await expect(page.getByText('AV inspector · evidence and geometry', { exact: true })).toBeVisible();
    if (viewport.width === 1440) {
      await page.keyboard.press('ControlOrMeta+k');
      await page.getByPlaceholder('Find a command').fill('AV: open evidence inspector');
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog', { name: 'AV inspector', exact: true })).toBeVisible();
    } else await page.getByText('AV inspector · evidence and geometry', { exact: true }).click();
    await page.getByLabel('Screen object', { exact: true }).selectOption('screen');
    await page.getByLabel('Projector lens object', { exact: true }).selectOption('lens');
    await page.getByLabel('Viewer eye object', { exact: true }).selectOption('viewer');
    await page.getByLabel('AV zone', { exact: true }).selectOption('zone-entry');
    await page.getByLabel('AV route', { exact: true }).selectOption('route-journey');
    if (viewport.width === 1440) {
      // The ordinary Studio Plan renderer shares selection with both AV views.
      await page.getByRole('dialog', { name: 'AV inspector', exact: true }).getByRole('button', { name: 'Close', exact: true }).click();
      const nativePlan = page.getByLabel('Scene viewport', { exact: true }).first();
      await expect(nativePlan.getByText(/fps/).first()).toBeVisible();
      const canvas = nativePlan.locator('canvas'); await canvas.scrollIntoViewIfNeeded();
      const box = (await canvas.boundingBox())!;
      await canvas.click({ position: { x: box.width / 2, y: box.height / 2 } });
      await page.getByRole('button', { name: 'AV inspector · evidence and geometry', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Select Screen Fixture screen in plan', exact: true })).toHaveAttribute('aria-pressed', 'true');
    }
    await page.getByRole('button', { name: 'Mark lens ratio missing', exact: true }).click();
    await expect(page.getByTestId('av-throwDistanceMinM')).toContainText('Blocked: missing Lens throw ratio');
    await page.getByLabel('Lens minimum ratio', { exact: true }).fill('1.5');
    await page.getByLabel('Lens maximum ratio', { exact: true }).fill('2');
    await page.getByLabel('Ceiling height (m)', { exact: true }).fill('3.2');
    await page.getByLabel('Ceiling height reference', { exact: true }).fill(`Authored ceiling estimate ${viewport.width}; not a site survey`);
    await expect(page.getByTestId('av-throwDistanceMinM')).toContainText('6.000 m');
    await expect(page.getByTestId('av-throwDistanceMaxM')).toContainText('8.000 m');
    await expect(page.getByTestId('av-viewerDistanceM')).toContainText('6.053 m');
    await expect(page.getByTestId('av-viewerHorizontalSpanDeg')).toContainText('36.870 degrees');
    await expect(page.getByTestId('av-screenTopCeilingClearanceM')).toContainText('75.00 mm');
    await expect(page.getByTestId('av-screenTopCeilingClearanceM')).toContainText('assumed');
    // A different lens has no inherited optical specification, even at a known pose.
    await page.getByLabel('Projector lens object', { exact: true }).selectOption('unknown-lens');
    await expect(page.getByTestId('av-throwDistanceMinM')).toContainText('Blocked: missing Lens throw ratio');
    await page.getByLabel('Projector lens object', { exact: true }).selectOption('lens');
    await expect(page.getByTestId('av-throwDistanceMaxM')).toContainText('Blocked: missing Lens throw ratio');
    await page.getByLabel('Lens minimum ratio', { exact: true }).fill('1.5');
    await page.getByLabel('Lens maximum ratio', { exact: true }).fill('2');
    for (const view of ['plan', 'elevation']) {
      const marker = page.getByRole('button', { name: `Select Screen Fixture screen in ${view}`, exact: true });
      await marker.focus(); await page.keyboard.press('Enter'); await expect(marker).toHaveAttribute('aria-pressed', 'true');
    }
    const save = page.getByRole('button', { name: 'Save AV setup', exact: true });
    if (viewport.width === 1440) {
      let interrupted = false;
      await page.route(`**/api/scenes/${initial.id}/ops`, async route => {
        if (route.request().method() === 'POST' && !interrupted) {
          interrupted = true;
          return route.fulfill({ status: 503, json: { error: 'Recorded AV persistence unavailable' } });
        }
        return route.continue();
      });
      await save.focus(); await page.keyboard.press('Enter');
      await expect(page.getByTestId('av-inspector').getByRole('alert')).toContainText('Recorded AV persistence unavailable');
      await expect(page.getByTestId('av-inspector').getByRole('status')).toHaveText('AV changes are not saved');
      await expect(page.getByLabel('Screen object', { exact: true })).toHaveValue('screen');
      expect((await read()).settings[AV_KEY]).toBeUndefined();
    }
    await save.focus(); await page.keyboard.press('Enter');
    await expect(page.getByTestId('av-inspector').getByRole('status')).toHaveText('AV setup saved');
    const saved = (await read()).settings[AV_KEY] as SavedAv;
    expect(saved.input.ceilingHeightM).toMatchObject({ state: 'assumed', value: 3.2 });
    expect(saved).toMatchObject({ zoneId: 'zone-entry', routeId: 'route-journey' });
    const violations = (await new AxeBuilder({ page }).include('[data-testid="av-inspector"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations;
    expect(violations.map(v => ({ id: v.id, nodes: v.nodes.length }))).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole('group', { name: 'AV plan (X/Z) · metres', exact: true }).scrollIntoViewIfNeeded();
    await info.attach(`av-${viewport.width}-synthetic-fixture`, { body: await page.screenshot(), contentType: 'image/png' });
    await page.reload(); await page.getByText('AV inspector · evidence and geometry', { exact: true }).click();
    expect((await read()).settings[AV_KEY]).toEqual(saved);
    await expect(page.getByTestId('av-throwDistanceMinM')).toContainText('6.000 m');
  }
  const canonical = (await read()).settings[AV_KEY];
  await page.getByRole('dialog', { name: 'AV inspector', exact: true }).getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByLabel('Display units', { exact: true }).selectOption('imperial');
  await page.getByRole('button', { name: 'AV inspector · evidence and geometry', exact: true }).click();
  await expect(page.getByTestId('av-throwDistanceMinM')).toContainText(`19' 8 1/4"`);
  expect((await read()).settings[AV_KEY]).toEqual(canonical);
  expect(errors).toEqual([]);
});

test('a measured fit survives reload, is withdrawn after a direct rebind and returns on take restore', async ({ page, context }) => {
  test.setTimeout(120_000);
  await fixtureOwner(context, 'av-measured-take');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic measured AV fixture', category: 'stage-design', chatType: 'concept' } })).json();
  const initial = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'AV measured take', bounds: { width: 20, depth: 20, height: 8 } } })).json() as Scene;
  const read = async () => await (await api.get(`/api/scenes/${initial.id}`)).json() as Scene;
  const ops = async (list: unknown[]) => {
    const current = await read();
    const response = await api.post(`/api/scenes/${initial.id}/ops`, { data: { baseRevision: current.revision, ops: list } });
    expect(response.status()).toBe(200);
  };
  await ops([...avObjects().map(({ provenance, ...object }) => ({ type: 'add', object })), experienceOp(savedPreset(initial))]);
  const measured = avSetup(await read()); // synthetic survey labels, not a real venue
  await ops([{ type: 'set scene setting', key: AV_KEY, value: measured }]);
  const take = await (await api.post(`/api/scenes/${initial.id}/takes`, { data: { name: 'Surveyed AV' } })).json() as { id: string };
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  const open = async () => {
    await page.goto(`/studio/${initial.id}`);
    await page.getByText('AV inspector · evidence and geometry', { exact: true }).click();
  };
  const fit = page.getByTestId('av-lensWithinThrowRange');
  const expectMeasuredFit = async () => {
    await expect(page.getByLabel('Screen width evidence', { exact: true })).toHaveValue('measured');
    await expect(page.getByTestId('av-throwDistanceMinM')).toContainText(`· measured${(4 * 1.5).toFixed(3)} m`);
    await expect(fit).toContainText('Lens within throw range · measuredYes');
  };
  await open(); await expectMeasuredFit();
  await page.reload(); await page.getByText('AV inspector · evidence and geometry', { exact: true }).click();
  await expectMeasuredFit();

  // Another client (REST/MCP) rebinds the projector and keeps every claim in the payload.
  await ops([{ type: 'set scene setting', key: AV_KEY, value: { ...measured, lensObjectId: 'unknown-lens' } }]);
  await open();
  await expect(fit).toContainText('Lens within throw range · blockedBlocked: missing Lens throw ratio');
  await expect(fit).not.toContainText('Yes');
  await expect(page.getByRole('list', { name: 'Unresolved AV questions', exact: true })).toContainText('Lens throw ratio (ratio) is missing');

  // Restoring the frozen take brings back exactly the surveyed payload and its measured fit.
  expect((await api.post(`/api/takes/${take.id}/restore`, { data: {} })).status()).toBe(200);
  expect((await read()).settings[AV_KEY]).toEqual(measured);
  await open(); await expectMeasuredFit();
  expect(errors).toEqual([]);
});

for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`plan selection follows the selected screen's evidence and units through take restore at ${viewport.width}px`, async ({ page, context }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(viewport); await page.emulateMedia({ reducedMotion: 'reduce' });
  await fixtureOwner(context, `av-selected-evidence-${viewport.width}`);
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic selected AV evidence', category: 'stage-design', chatType: 'concept' } })).json();
  const initial = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'AV selected evidence', bounds: { width: 20, depth: 20, height: 8 } } })).json() as Scene;
  const read = async () => await (await api.get(`/api/scenes/${initial.id}`)).json() as Scene;
  const ops = async (list: unknown[]) => {
    const response = await api.post(`/api/scenes/${initial.id}/ops`, { data: { baseRevision: (await read()).revision, ops: list } });
    expect(response.status()).toBe(200);
  };
  // A second, larger screen that was never surveyed.
  const [screenObject] = avObjects();
  const { provenance, ...second } = { ...screenObject, id: 'second-screen', name: 'Unsurveyed screen', position: { x: 6, y: 2, z: 0 }, size: { width: 5, depth: .1, height: 2.8125 } };
  await ops([...avObjects().map(({ provenance, ...object }) => ({ type: 'add', object })), { type: 'add', object: second }, experienceOp(savedPreset(initial))]);
  const measured = avSetup(await read());
  await ops([{ type: 'set scene setting', key: AV_KEY, value: measured }]);
  const take = await (await api.post(`/api/scenes/${initial.id}/takes`, { data: { name: 'Surveyed screen' } })).json() as { id: string };
  const errors: string[] = []; page.on('pageerror', e => errors.push(e.message));
  const dialog = page.getByRole('dialog', { name: 'AV inspector', exact: true });
  const open = async () => { await page.goto(`/studio/${initial.id}`); await page.getByText('AV inspector · evidence and geometry', { exact: true }).click(); await expect(dialog).toBeVisible(); };
  const width = page.getByTestId('av-throwDistanceMinM');

  await open();
  // Select the surveyed screen in plan; elevation follows, and its evidence is measured.
  const plan = page.getByRole('button', { name: 'Select Screen Fixture screen in plan', exact: true });
  await plan.focus(); await page.keyboard.press('Enter');
  await expect(plan).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: 'Select Screen Fixture screen in elevation', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Screen width evidence', { exact: true })).toHaveValue('measured');
  await expect(width).toContainText(`· measured${(4 * 1.5).toFixed(3)} m`);
  await expect(page.getByTestId('av-lensWithinThrowRange')).toContainText('· measuredYes');

  // Choose the other screen: its drawing dimensions are assumptions, not the survey of the first.
  await page.getByLabel('Screen object', { exact: true }).selectOption('second-screen');
  await expect(page.getByLabel('Screen width evidence', { exact: true })).toHaveValue('assumed');
  await expect(width).toContainText(`· assumed${(5 * 1.5).toFixed(3)} m`);
  await expect(page.getByTestId('av-lensWithinThrowRange')).not.toContainText('· measured');
  const secondPlan = page.getByRole('button', { name: 'Select Screen Unsurveyed screen in plan', exact: true });
  await secondPlan.focus(); await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Select Screen Unsurveyed screen in elevation', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Save AV setup', exact: true }).click();
  await expect(dialog.getByRole('status')).toHaveText('AV setup saved');
  expect((await read()).settings[AV_KEY]).toMatchObject({ screenObjectId: 'second-screen', evidenceObjectIds: { screen: 'second-screen' } });

  // Reload keeps the selected screen's assumed evidence; restoring the take brings the survey back.
  await page.reload(); await page.getByText('AV inspector · evidence and geometry', { exact: true }).click();
  await expect(page.getByLabel('Screen object', { exact: true })).toHaveValue('second-screen');
  await expect(width).toContainText('· assumed7.500 m');
  expect((await api.post(`/api/takes/${take.id}/restore`, { data: {} })).status()).toBe(200);
  await open();
  await expect(page.getByLabel('Screen object', { exact: true })).toHaveValue('screen');
  await expect(page.getByLabel('Screen width evidence', { exact: true })).toHaveValue('measured');
  await expect(width).toContainText('· measured6.000 m');

  // Display units follow the preference; the saved payload stays canonical metres.
  if (viewport.width === 1440) {
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByLabel('Display units', { exact: true }).selectOption('imperial');
    await page.getByRole('button', { name: 'AV inspector · evidence and geometry', exact: true }).click();
    await expect(width).toContainText(`· measured19' 8 1/4"`);
    expect((await read()).settings[AV_KEY]).toEqual(measured);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await page.getByLabel('Display units', { exact: true }).selectOption('metric');
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(errors).toEqual([]);
});
