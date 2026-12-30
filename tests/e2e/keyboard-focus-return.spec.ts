import { expect, test, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { simpleEntry } from './simple-studio';
import type { Scene } from '../../shared/scene';

// #543 (F7): closing a dialog opened by keyboard gives focus back to the
// control the person was on, never to the page body. Real keys throughout; the
// opener is reached with Tab. Synthetic account and scene only.
async function studio(page: Page, context: BrowserContext, key: string) {
  await fixtureOwner(context, key);
  const api = context.request;
  const project = await (await api.post('/api/projects', { data: { title: 'Focus return', category: 'stage-design', chatType: 'concept' } })).json();
  const scene = await (await api.post(`/api/projects/${project.id}/scenes`, { data: { title: 'Focus return hall', bounds: { width: 12, depth: 9, height: 4 } } })).json() as Scene;
  await page.goto(`/studio/${scene.id}`);
  await expect(page.getByRole('heading', { name: scene.title, exact: true })).toBeVisible();
  return scene;
}
const focused = (target: Locator) => target.evaluate(el => el === document.activeElement);
async function tabTo(page: Page, target: Locator, key: 'Tab' | 'Shift+Tab' = 'Tab') {
  for (let i = 0; i < 80 && !(await focused(target)); i++) await page.keyboard.press(key);
  await expect(target).toBeFocused();
}
/** A dialog takes focus a moment after it appears; act once it has, as a person would. */
async function holdsFocus(dialog: Locator) {
  await expect(dialog).toBeVisible();
  await expect.poll(() => dialog.evaluate(el => el.contains(document.activeElement))).toBe(true);
}
const palette = (page: Page) => page.getByRole('dialog', { name: 'Commands', exact: true });
async function run(page: Page, command: string) {
  await page.keyboard.press('ControlOrMeta+k');
  await holdsFocus(palette(page));
  await page.keyboard.type(command);
  await expect(palette(page).getByRole('option').first()).toHaveText(new RegExp(command));
  await page.keyboard.press('Enter');
  await expect(palette(page)).toHaveCount(0);
  // Radix counts open layers when it renders: until the dialog the command
  // opened has rendered once more without the palette, it is not the top layer
  // and ignores Escape. That is milliseconds, but a script can press within it.
  await page.evaluate(() => new Promise<void>(resolve => requestIdleCallback(() => resolve())));
}
async function leave(page: Page, dialog: Locator) {
  await holdsFocus(dialog);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
}

// The phone case also asks for reduced motion, where a closed dialog leaves the
// page at once instead of after its fade, so both orders of events are covered.
for (const { width, height, motion } of [{ width: 1440, height: 900, motion: 'no-preference' }, { width: 390, height: 844, motion: 'reduce' }] as const) {
  test.describe(`${width}x${height}`, () => {
    test.use({ viewport: { width, height }, reducedMotion: motion } as Parameters<typeof test.use>[0]);

    test('the palette and the shortcut list return focus to the control they were opened from', async ({ page, context }) => {
      await studio(page, context, `focus-palette-${width}`);
      const share = page.getByRole('button', { name: 'Share', exact: true });
      await tabTo(page, share);
      await page.keyboard.press('ControlOrMeta+k');
      await leave(page, palette(page));
      await expect(share).toBeFocused();
      // The same keys close it, from the search field and with text typed.
      await page.keyboard.press('ControlOrMeta+k');
      await holdsFocus(palette(page));
      await expect(palette(page).getByRole('combobox')).toBeFocused();
      await page.keyboard.type('scene');
      await page.keyboard.press('ControlOrMeta+k');
      await expect(palette(page)).toHaveCount(0);
      await expect(share).toBeFocused();
      for (const close of ['Escape', 'ControlOrMeta+k']) {
        await page.keyboard.press('?');
        const list = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
        await holdsFocus(list);
        await page.keyboard.press(close);
        await expect(list).toHaveCount(0);
        await expect(share).toBeFocused();
      }
    });

    test('a dialog opened from the palette returns focus to the control before the palette', async ({ page, context }) => {
      await studio(page, context, `focus-second-${width}`);
      const share = page.getByRole('button', { name: 'Share', exact: true });
      await tabTo(page, share);
      for (const [command, name] of [['Export', /export|hand ?off/i], ['New scene', 'New scene'], ['Help: workspace tools', /first editable scene/], ['Find a task', 'Find a task']] as const) {
        await run(page, command);
        await leave(page, page.getByRole('dialog', { name }));
        await expect(share, command).toBeFocused();
      }
    });

    test('a command that moves focus keeps it where it put it', async ({ page, context }) => {
      await studio(page, context, `focus-moved-${width}`);
      await tabTo(page, page.getByRole('button', { name: 'Share', exact: true }));
      await run(page, 'Switch workspace');
      const chooser = page.getByRole('navigation', { name: 'Workspaces' });
      await expect(chooser).toBeVisible();
      await expect.poll(() => chooser.evaluate(el => el.contains(document.activeElement))).toBe(true);
      await page.waitForTimeout(400); // longer than the palette's fade
      await expect(chooser).toBeVisible();
      expect(await chooser.evaluate(el => el.contains(document.activeElement))).toBe(true);
    });

    test('New scene by G then F returns to a control that stays, or to the primary start', async ({ page, context }) => {
      const scene = await studio(page, context, `focus-gf-${width}`);
      const sheet = page.getByRole('dialog', { name: 'New scene' });
      const more = page.getByTestId('button-more');
      let arrive!: () => void;
      const listed = new Promise<void>(resolve => { arrive = resolve; });
      await page.route(/\/api\/dashboard\/scenes(\?|$)/, async route => { await listed; await route.continue(); });
      await tabTo(page, more);
      await page.keyboard.press('g');
      await page.keyboard.press('f');
      await holdsFocus(sheet);
      await page.keyboard.press('Escape');
      arrive(); // Scenes loads as the sheet fades, and does not take the focus due to the opener
      await expect(sheet).toHaveCount(0);
      await expect(page.getByTestId('button-resume')).toBeVisible();
      await expect(more).toBeFocused();
      // Share leaves with the Studio page, so focus goes to where Scenes starts.
      await page.goto(`/studio/${scene.id}`);
      await tabTo(page, page.getByRole('button', { name: 'Share', exact: true }));
      await page.keyboard.press('g');
      await page.keyboard.press('f');
      await leave(page, sheet);
      await expect(page.getByTestId('button-resume')).toBeFocused();
    });

    test('with nothing focused before, focus rests on the page content and Studio keeps its keys', async ({ page, context }) => {
      await studio(page, context, `focus-none-${width}`);
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
      await page.keyboard.press('ControlOrMeta+k');
      await leave(page, palette(page));
      await expect(page.locator('main')).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await page.keyboard.press('Tab');
      expect(await page.locator('main').evaluate(el => el !== document.activeElement && el.contains(document.activeElement) && !el.hasAttribute('tabindex'))).toBe(true);
    });

    test('reading the shortcut list or the palette leaves the Jobs queue its keys', async ({ page, context }) => {
      await fixtureOwner(context, `focus-queue-${width}`);
      const job = { id: 'job-focus-1', kind: 'object', objectId: 'o', objectName: 'Plinth', provider: 'meshy', quality: 'draft', status: 'running', progress: 0.5, durationMs: null, cost: 2, retryCost: 2, superseded: false, supersededBy: null, error: null, createdAt: '2026-12-04T12:00:00Z', triangleCount: null };
      const summary = { objectsDone: 0, objectsTotal: 1, credits: 2, elapsedMs: 1000, progress: 0.5 };
      await page.route('**/api/jobs/tree*', route => route.fulfill({ json: { available: true, active: true, nextCursor: null, scenes: [{ sceneId: 's1', title: 'Focus return hall', summary, jobs: [job] }] } }));
      // A status in the address opens All job details, where the queue and its keys are.
      await page.goto('/queue?status=running');
      const group = page.getByRole('button', { name: 'Toggle Focus return hall' });
      await expect(group).toBeVisible();
      for (const [open, close] of [['?', 'Escape'], ['ControlOrMeta+k', 'Escape'], ['ControlOrMeta+k', 'ControlOrMeta+k']]) {
        await page.keyboard.press(open);
        await holdsFocus(page.getByRole('dialog'));
        await page.keyboard.press(close);
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(page.locator('main')).toBeFocused();
        await page.keyboard.press('ArrowDown');
        await expect(group).toBeFocused();
        await group.evaluate(el => (el as HTMLElement).blur());
      }
    });

    test('Scenes opened from the palette still starts on Resume when its list arrives late', async ({ page, context }) => {
      await studio(page, context, `focus-scenes-${width}`);
      let arrive!: () => void;
      const listed = new Promise<void>(resolve => { arrive = resolve; });
      await page.route(/\/api\/dashboard\/scenes(\?|$)/, async route => { await listed; await route.continue(); });
      await page.goto('/files');
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      await run(page, 'Go to Studio');
      await expect(page).toHaveURL(/\/dashboard$/);
      await expect(page.locator('main')).toBeFocused();
      arrive();
      await expect(page.getByTestId('button-resume')).toBeFocused();
    });

    test('Dismiss on the Back from Field notice returns to Field mode, or to the Guided switch', async ({ page, context }) => {
      await studio(page, context, `focus-dismiss-${width}`);
      const notice = page.getByTestId('field-return-notice');
      const entry = page.getByRole('button', { name: 'Field mode', exact: true });
      const dismiss = notice.getByRole('button', { name: 'Dismiss' });
      const roundTrip = async () => {
        await page.keyboard.press('Shift+B');
        await expect(page.getByTestId('studio-field-mode')).toBeVisible();
        await page.keyboard.press('Shift+B');
        await expect(notice).toBeVisible();
        await tabTo(page, dismiss, 'Shift+Tab');
        await page.keyboard.press('Enter');
        await expect(notice).toHaveCount(0);
      };
      await roundTrip();
      await expect(entry).toBeFocused();
      await page.getByRole('button', { name: 'Simple', exact: true }).press('Enter');
      await expect(page.getByTestId('guided-scene')).toBeVisible();
      await roundTrip();
      await expect(simpleEntry(page)).toBeFocused();
    });

    test('undo and redo with nothing to undo leave earlier typing alone, and text fields keep their own undo', async ({ page, context }) => {
      await studio(page, context, `focus-undo-${width}`);
      await expect(page.getByRole('button', { name: 'Undo scene edit' }).first()).toBeDisabled();
      const field = page.getByLabel('Command', { exact: true });
      await tabTo(page, field);
      await page.keyboard.type('plinth');
      await tabTo(page, page.getByRole('button', { name: 'Share', exact: true }), 'Shift+Tab');
      await page.keyboard.down('ControlOrMeta');
      await page.keyboard.down('z');
      await page.keyboard.down('z'); // held: the repeat is swallowed too
      await page.keyboard.up('z');
      await page.keyboard.up('ControlOrMeta');
      await expect(field).toHaveValue('plinth');
      await tabTo(page, field);
      await page.keyboard.press('ControlOrMeta+z');
      await expect(field).not.toHaveValue('plinth');
      const undone = await field.inputValue();
      await tabTo(page, page.getByRole('button', { name: 'Share', exact: true }), 'Shift+Tab');
      await page.keyboard.press('ControlOrMeta+Shift+z');
      await expect(field).toHaveValue(undone);
      await tabTo(page, field);
      await page.keyboard.press('ControlOrMeta+Shift+z');
      await expect(field).toHaveValue('plinth');
    });
  });
}
