import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { add, rotateY, vec, type Vec3 } from '../../shared/xr/space';
import { installEmulatedHeadset, type EmulatedHeadset } from '../fixtures/xr/browser-headset';

const set = (page: Page, change: Partial<EmulatedHeadset>) =>
  page.evaluate((next) => { Object.assign((window as unknown as { emulatedHeadset: EmulatedHeadset }).emulatedHeadset, next); }, change);
async function look(page: Page) {
  const frames = () => page.evaluate(() => (window as unknown as { emulatedHeadset: EmulatedHeadset }).emulatedHeadset.frames);
  const from = await frames();
  await expect.poll(frames, { timeout: 20_000 }).toBeGreaterThan(from + 4);
  return page.evaluate(() => (window as unknown as { emulatedHeadset: EmulatedHeadset }).emulatedHeadset.eyes());
}
const drawn = (eye: number[]) => eye.filter((v) => v > 12).length;
const save = async (page: Page, path: string) => writeFileSync(path, Buffer.from(await page.evaluate(() => (window as unknown as { emulatedHeadset: EmulatedHeadset }).emulatedHeadset.png()), 'base64'));

// The site is a quarter turn from the take, and the session starts somewhere else again.
const site = (take: Vec3) => add(rotateY(take, Math.PI / 2), vec(20, 0, -7));
const device = (take: Vec3) => add(rotateY(site(take), -Math.PI / 2), vec(7, 0, 14));
const marks = [vec(0, 0, 0), vec(4, 0, 0), vec(2, 0, 3)];

test('a frozen take is placed on site from two surveyed marks, checked at a third, and dropped when tracking is lost', async ({ context, browser, baseURL }, info) => {
  test.setTimeout(180_000);
  await fixtureOwner(context, 'review-ar');
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic AR review', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Marked floor' } })).json();
  const setup = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [{ type: 'add', object: { id: 'plinth', name: 'Plinth', kind: 'box', group: 'set', role: '', parentId: null, params: {},
    position: { x: 2, y: 0.75, z: -2 }, size: { width: 2, height: 1.5, depth: 1 }, rotation: { x: 0, y: 0, z: 0 }, status: 'blockout', asset: null, material: null, notes: null, visible: true, locked: false } }] } });
  expect(setup.status(), await setup.text()).toBe(200);
  const take = await (await api.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Site check' } })).json();
  const link = await (await api.post(`/api/scenes/${scene.id}/review-links`, { data: { access: 'view', takeId: take.id } })).json();

  const reviewer = await browser.newContext({ baseURL, viewport: { width: 412, height: 915 } });
  try {
    await reviewer.addInitScript(installEmulatedHeadset);
    const page = await reviewer.newPage();
    const writes: string[] = [], errors: string[] = [];
    page.on('request', (request) => { if (request.method() !== 'GET') writes.push(request.url()); });
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(link.path);
    await page.getByText('AR on site', { exact: true }).click();
    const survey = page.getByRole('region', { name: 'Survey' });
    await expect(page.getByRole('button', { name: 'Open AR' })).toHaveCount(0);
    await survey.getByLabel('Measured with').selectOption('total-station');
    await survey.getByLabel('Survey accuracy, ± m').fill('0.005');
    await survey.getByLabel('Pointing accuracy, ± m').fill('0.02');
    for (const [i, name] of ['First mark', 'Second mark', 'Check mark'].entries()) {
      const box = survey.getByRole('group', { name }), at = site(marks[i]);
      await box.getByLabel('Take x').fill(String(marks[i].x));
      await box.getByLabel('Take z').fill(String(marks[i].z));
      await box.getByLabel('Site x').fill(at.x.toFixed(3));
      await box.getByLabel('Site z').fill(at.z.toFixed(3));
    }
    await survey.getByLabel('I checked these numbers against the survey').check();

    const panel = page.getByTestId('ar-calibration'), open = panel.getByRole('button', { name: 'Open AR' });
    // A headset without AR leaves the plan in charge.
    await open.click();
    await expect(panel.getByTestId('ar-plan')).toContainText('does not support AR');
    await set(page, { mode: 'immersive-ar', refuse: true });
    await open.click();
    await expect(panel.getByTestId('ar-plan')).toContainText('was not allowed');

    // Standing 4 m back from the plinth, facing it.
    const eye = device(vec(2, 1.6, 3));
    await set(page, { refuse: false, floor: null, head: { ...eye, yaw: 0 } });
    await open.click();
    await expect(panel.getByTestId('ar-mode')).toBeVisible();
    await panel.getByLabel(/First mark/).check();
    await panel.getByLabel(/Second mark/).check();
    await panel.getByLabel('Intended use').selectOption('visual-review');
    const calibrate = panel.getByRole('button', { name: 'Calibrate' });
    await calibrate.click();
    await expect(panel.getByTestId('ar-error')).toBeVisible();

    // Nothing of the take is drawn before it is placed: only the ring on the floor.
    await set(page, { floor: device(marks[0]) });
    await look(page);
    await calibrate.click();
    await panel.getByRole('button', { name: 'Use this alignment' }).click();
    const before = await look(page);
    // Two wrong marks are refused by their distance.
    await panel.getByRole('button', { name: 'Mark First mark' }).click();
    await set(page, { floor: device(marks[2]) });
    await look(page);
    await panel.getByRole('button', { name: 'Mark Second mark' }).click();
    await expect(panel.getByTestId('ar-error')).toContainText('4.00 m apart in the survey');
    await set(page, { floor: device(marks[0]) });
    await look(page);
    await panel.getByRole('button', { name: 'Mark First mark' }).click();
    await set(page, { floor: device(marks[1]) });
    await look(page);
    await panel.getByRole('button', { name: 'Mark Second mark' }).click();
    await expect(panel.getByTestId('ar-place')).toContainText('agree with the survey to 0 mm, and to 0 mm in height');
    const placed = await look(page);
    await save(page, info.outputPath('ar-placed.png'));
    // The camera supplies the background, so an empty picture is black here.
    expect(drawn(before.left)).toBeLessThan(4);
    expect(drawn(placed.left)).toBeGreaterThan(20);
    await page.screenshot({ path: info.outputPath('ar-panel.png') });

    // The third mark, 30 mm off, is outside neither the pointing accuracy nor the tolerance.
    const off = (mm: number) => device(add(marks[2], vec(mm / 1000, 0, 0)));
    await set(page, { floor: off(30) });
    await look(page);
    await panel.getByRole('button', { name: 'Check Check mark' }).click();
    await expect(panel.getByTestId('ar-confidence')).toContainText('within the 0.1 m tolerance');
    await set(page, { floor: off(70) });
    await look(page);
    await panel.getByRole('button', { name: 'Check Check mark after walking' }).click();
    await expect(panel.getByTestId('ar-drift')).toContainText('40 mm');
    await panel.getByRole('button', { name: 'Check heading' }).click();
    for (const i of [0, 1]) {
      await set(page, { floor: device(marks[i]) });
      await look(page);
      await panel.getByRole('button', { name: i ? 'Mark Second mark' : 'Mark First mark' }).click();
    }
    await expect(panel.getByTestId('ar-heading')).toContainText('0.00°');
    const download = page.waitForEvent('download');
    await panel.getByRole('button', { name: 'Download record' }).click();
    const receipt = JSON.parse(readFileSync(await (await download).path(), 'utf8'));
    // No device or operator was named, so this can't pass as a device run.
    expect(receipt).toMatchObject({ kind: 'fixture', takeId: take.id, use: 'visual-review', trackingLossEvents: 0, realignments: 0 });
    expect(receipt.driftM).toBeCloseTo(0.04, 3);

    // Without a pose the placement goes, and the old alignment is only a reference.
    await set(page, { head: null });
    await expect(panel.getByTestId('ar-status')).toContainText('Stale');
    await expect(panel.getByTestId('ar-place')).toHaveCount(0);
    await set(page, { head: { ...eye, yaw: 0 } });
    await expect(panel.getByTestId('ar-status')).toContainText('realign before relying');
    const after = await look(page);
    await save(page, info.outputPath('ar-lost.png'));
    expect(drawn(after.left)).toBeLessThan(4);

    // The device moving its origin counts as a loss too, though the pose never stopped.
    await panel.getByRole('button', { name: 'Realign' }).click();
    await panel.getByRole('button', { name: 'Use this alignment' }).click();
    await expect(panel.getByTestId('ar-status')).toContainText('Aligned to take');
    await page.evaluate(() => (window as unknown as { emulatedHeadset: EmulatedHeadset }).emulatedHeadset.resetSpace());
    await expect(panel.getByTestId('ar-status')).toContainText('realign before relying');

    await panel.getByRole('button', { name: 'Return to plan' }).click();
    await expect(panel.getByTestId('ar-plan')).toContainText('AR ended');
    await expect(page.getByRole('group', { name: 'Scene viewport', exact: true }).locator('canvas')).toBeVisible();
    // The survey is still here after a reload, and must be checked again.
    await page.reload();
    await page.getByText('AR on site', { exact: true }).click();
    await expect(survey.getByLabel('Survey accuracy, ± m')).toHaveValue('0.005');
    await expect(survey.getByLabel('I checked these numbers against the survey')).not.toBeChecked();
    expect(writes).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await reviewer.close();
  }
});
