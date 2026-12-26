import { expect, test } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { experienceOp, experienceOf } from '../../shared/lens/experience/saved';
import { threeRoomScene } from '../fixtures/playback/three-room';

type Probe = { mode: 'unavailable' | 'failed' | 'detected'; checks: string[]; sessions: number };

test('a frozen review keeps its take and selected visit when the headset check falls back to screen', async ({ context, browser, baseURL }, info) => {
  test.setTimeout(180_000);
  await fixtureOwner(context, 'review-headset');
  const api = context.request;
  const fixture = threeRoomScene();
  const project = await (await api.post('/api/projects', { data: { title: 'Synthetic headset review', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Three-room exhibition', bounds: fixture.bounds } })).json();
  const setup = await api.post(`/api/scenes/${scene.id}/ops`, { data: { baseRevision: scene.revision, ops: [
    ...fixture.objects.filter(object => object.asset === null).map(({ provenance, ...object }) => ({ type: 'add', object })),
    experienceOp(experienceOf(fixture)!),
  ] } });
  expect(setup.status(), await setup.text()).toBe(200);
  const take = await (await api.post(`/api/scenes/${scene.id}/takes`, { data: { name: 'Exhibition walk · Take A' } })).json();
  const link = await (await api.post(`/api/scenes/${scene.id}/review-links`, { data: { access: 'view', takeId: take.id } })).json();

  for (const phone of [false, true]) {
    const viewport = phone ? { width: 390, height: 844 } : { width: 1440, height: 900 };
    const reviewer = await browser.newContext({ baseURL, viewport, hasTouch: phone, reducedMotion: 'reduce' });
    try {
      await reviewer.addInitScript<Probe['mode']>(mode => {
        const probe: Probe = { mode, checks: [], sessions: 0 };
        Object.assign(window, { headsetProbe: probe });
        Object.defineProperty(navigator, 'xr', { value: {
          async isSessionSupported(type: string) {
            probe.checks.push(type);
            if (probe.mode === 'failed') throw new Error('Simulated runtime failure');
            return probe.mode === 'detected';
          },
          async requestSession() { probe.sessions++; throw new Error('Unexpected immersive session'); },
        } });
      }, phone ? 'failed' : 'unavailable');

      const page = await reviewer.newPage();
      const writes: string[] = [];
      page.on('request', request => { if (request.method() !== 'GET') writes.push(request.method()); });
      await page.goto(link.path);
      const visit = page.locator('[data-review-stop="stop-b"]');
      if (phone) await visit.tap();
      else {
        await page.locator('[data-review-stop="stop-a"]').focus();
        await page.keyboard.press('ArrowRight');
      }
      await expect(visit).toHaveAttribute('aria-current', 'step');
      const disclosure = page.getByText('Headset review', { exact: true });
      const readiness = page.getByRole('region', { name: 'Headset readiness' });
      await expect(readiness).toBeHidden();
      const viewportFrame = page.getByRole('group', { name: 'Scene viewport', exact: true });
      const bounds = await viewportFrame.boundingBox();
      expect(bounds).not.toBeNull();
      if (phone) await disclosure.tap();
      else await disclosure.press('Enter');
      await expect(readiness).toContainText('Exhibition walk · Take A · Stop 2 · Room B');
      expect(await viewportFrame.boundingBox()).toEqual(bounds);
      await expect(readiness.getByRole('status')).toHaveText(phone
        ? "The browser couldn't check headset support."
        : 'Immersive VR is unavailable in this browser or on this device.');
      const onScreen = readiness.getByRole('button', { name: 'Continue on screen' });
      if (!phone) {
        await disclosure.press('Tab');
        await expect(onScreen).toBeFocused();
      }
      await page.screenshot({ path: info.outputPath(phone ? 'headset-phone.png' : 'headset-desktop.png') });
      if (phone) await onScreen.tap();
      else await onScreen.press('Enter');
      await expect(readiness).toBeHidden();
      await expect(visit).toBeFocused();
      await expect(visit).toHaveAttribute('aria-current', 'step');
      expect(new URL(page.url()).pathname).toBe(link.path);

      if (phone) {
        await page.evaluate(() => { (window as unknown as { headsetProbe: Probe }).headsetProbe.mode = 'detected'; });
        await disclosure.tap();
        await expect(readiness.getByRole('status')).toHaveText('This browser supports immersive VR. The review also stays on screen.');
      }
      expect(await page.evaluate(() => (window as unknown as { headsetProbe: Probe }).headsetProbe)).toMatchObject({
        // Found once, then asked again by Enter VR itself. Nothing starts a session unasked.
        checks: phone ? ['immersive-vr', 'immersive-vr', 'immersive-vr'] : ['immersive-vr'], sessions: 0,
      });
      expect(writes).toEqual([]);
    } finally {
      await reviewer.close();
    }
  }
});
