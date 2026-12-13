import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
// #358/#362: Voice control names, recording status, help and the typed path.
// Speech input is a local fixture: no microphone, no upload, no provider call.
test.use({ hasTouch: true, screenshot: 'off', trace: 'off' });
type Mode = 'grant' | 'none';
async function open(page: Page, mode: Mode = 'grant') {
  await page.addInitScript(mode => {
    const w = window as any;
    w.speech = { starts: 0, stops: 0, active: 0 };
    delete w.webkitSpeechRecognition;delete w.SpeechRecognition;
    if (mode === 'none') return;
    w.SpeechRecognition = class {
      onerror: any; onend: any; onresult: any;
      constructor() { w.speech.fixture = this; }
      start() { if (w.speech.active) throw new DOMException('already started', 'InvalidStateError'); w.speech.starts++; w.speech.active = 1; }
      stop() { w.speech.stops++; if (!w.speech.active) return; w.speech.active = 0; queueMicrotask(() => this.onend?.()); }
    };
  }, mode);
  const project = { id: 'voice-controls-fixture', title: 'Typed scene', category: 'set-design', chatType: 'concept',
    designIntent: { styles: [], mood: '', colorPalette: '', budgetLevel: 'medium' }, spatialConstraints: {},
    status: 'draft', createdAt: '2026-01-01', updatedAt: '2026-01-01', humanOutputs: [] };
  const posts: unknown[] = [];
  const control = { refuse: true, release: () => {} };
  await page.route('**/api/**', async route => {
    const request = route.request(), p = new URL(request.url()).pathname;
    if (request.method() === 'POST' && p === '/api/projects') {
      posts.push(request.postDataJSON());
      await new Promise<void>(resolve => { control.release = resolve; });
      return control.refuse ? route.fulfill({ status: 503, json: { error: 'Projects unavailable' } }) : route.fulfill({ status: 201, json: project });
    }
    if (request.method() !== 'GET') return route.fulfill({ status: 503, json: { error: 'Downstream fixture disabled' } });
    if (p === '/api/auth/user') return route.fulfill({ json: { id: 'voice-fixture', email: 'voice@example.test', firstName: 'Voice' } });
    return route.fulfill({ json: p === `/api/projects/${project.id}` ? project : [] });
  });
  await page.goto('/voice');
  await expect(page.getByRole('textbox', { name: 'Scene brief' })).toBeVisible();
  return { posts, control, speech: () => page.evaluate(() => { const s = (window as any).speech; return { starts: s.starts, stops: s.stops, active: s.active }; }) };
}
const noAxe = async (page: Page, state: string) => {
  const result = await new AxeBuilder({ page }).include('main').analyze();
  expect(result.violations.map(v => `${state}: ${v.id}`)).toEqual([]);
};

for (const [width, height] of [[390, 844], [1280, 800]] as const) {
  test(`Voice names every control, announces recording, and keeps help without hover at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const { speech } = await open(page);
    const main = page.getByRole('main');
    const brief = main.getByRole('textbox', { name: 'Scene brief' }), mic = main.getByRole('button', { name: 'Start voice input' });
    const send = main.getByRole('button', { name: 'Send' }), status = page.getByTestId('voice-status');
    // Idle: no attachment control; Send is named apart from the placeholder and says why it is unavailable.
    await expect(main.getByRole('button', { name: /attach/i })).toHaveCount(0);
    await expect(send).toBeDisabled();await expect(send).toHaveAccessibleDescription('Write or dictate a brief to send it.');
    await expect(page.getByTestId('voice-help')).toBeVisible();
    await expect(brief).toHaveAccessibleDescription(/nothing is sent until you choose Send.*Example.*Dictation needs a browser with speech input/);
    await expect(page.getByTestId('voice-help')).not.toContainText(/credit|free|cost|price/i);
    await expect(mic).not.toHaveAttribute('aria-pressed');
    for (const button of await main.getByRole('button').all()) expect((await button.evaluate(b => [...b.querySelectorAll('svg')].every(s => s.getAttribute('aria-hidden') === 'true')))).toBe(true);
    await noAxe(page, 'idle');
    // Start: one recorder, the button's name is its effect, the status region says so.
    await mic.focus();await page.keyboard.press('Space');
    const stop = main.getByRole('button', { name: 'Stop recording' });
    await expect(stop).toBeFocused();await expect(status).toHaveRole('status');await expect(status).toContainText('Recording.');
    await stop.dblclick().catch(() => {});await page.waitForTimeout(100);
    const after = await speech();expect(after.starts).toBeLessThanOrEqual(2);expect(after.active).toBeLessThanOrEqual(1);
    if (after.active === 0) { await main.getByRole('button', { name: 'Start voice input' }).focus();await page.keyboard.press('Space'); }
    await page.evaluate(() => (window as any).speech.fixture.onresult({ resultIndex: 0, results: [Object.assign([{ transcript: 'A raked stage' }], { isFinal: true })] }));
    await expect(brief).toHaveValue('A raked stage ');
    // Stop: focus stays on the same control, now Start again; the words stay in the brief.
    await main.getByRole('button', { name: 'Stop recording' }).focus();await page.keyboard.press('Space');
    await expect(main.getByRole('button', { name: 'Start voice input' })).toBeFocused();
    await expect(status).toContainText('Recording stopped. Your words are in the brief');await expect(brief).toHaveValue('A raked stage');
    expect((await speech()).active).toBe(0);
    await expect(send).toBeEnabled();await expect(send).toHaveAccessibleDescription('Creates a project from this brief and opens it.');
  });
}

test('Voice typed path by keyboard: empty Enter sends nothing, Space sends once, a refusal keeps the draft and focus, retry sends once', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { posts, control } = await open(page, 'none');
  const main = page.getByRole('main'), brief = main.getByRole('textbox', { name: 'Scene brief' }), send = main.getByRole('button', { name: 'Send' });
  // Tab reaches the brief from the top of the page.
  await page.locator('body').focus();
  let reached = false;
  for (let i = 0; i < 40 && !reached; i++) { await page.keyboard.press('Tab');reached = await brief.evaluate(e => e === document.activeElement); }
  expect(reached).toBe(true);
  await page.keyboard.press('Enter');await page.waitForTimeout(200);expect(posts).toHaveLength(0);await expect(brief).toHaveValue('');
  // Unavailable speech: an actionable next step, and the typed path still works.
  await main.getByRole('button', { name: 'Start voice input' }).click();
  await expect(page.getByTestId('voice-mic-problem')).toContainText("isn't available in this browser. Type your brief below instead.");
  await noAxe(page, 'refusal');
  await expect(brief).toBeFocused();await page.keyboard.type('A synthetic question: how wide is the stage?');
  await send.focus();await page.keyboard.press('Space');
  await expect(send).toHaveAttribute('aria-disabled', 'true');await expect(send).toBeFocused();
  await expect(send).toHaveAccessibleDescription('Creating the project from your brief.');
  await page.keyboard.press('Space');await page.keyboard.press('Enter');await page.waitForTimeout(200);expect(posts).toHaveLength(1);
  control.release();
  await expect(page.getByText('Failed to create project. Please try again.').first()).toBeVisible();
  await expect(brief).toHaveValue('A synthetic question: how wide is the stage?');await expect(send).toBeFocused();
  await expect(send).not.toHaveAttribute('aria-disabled');
  control.refuse = false;await page.keyboard.press('Space');await page.keyboard.press('Space');
  await expect.poll(() => posts.length).toBe(2);control.release();
  await expect(page).toHaveURL(/\/projects\/voice-controls-fixture$/);expect(posts).toHaveLength(2);
});

test('Voice interruption offers typing, and leaving the route stops the recorder', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { speech } = await open(page);
  const main = page.getByRole('main');
  await main.getByRole('button', { name: 'Start voice input' }).click();
  await page.evaluate(() => { const f = (window as any).speech.fixture;(window as any).speech.active = 0;f.onerror({ error: 'network' });f.onend?.(); });
  await expect(page.getByTestId('voice-mic-problem')).toContainText('Speech input stopped. Type your brief below, or try the microphone again.');
  await expect(main.getByRole('textbox', { name: 'Scene brief' })).toBeFocused();
  await expect(main.getByRole('button', { name: 'Start voice input' })).toBeVisible();
  await main.getByRole('button', { name: 'Start voice input' }).click();
  await expect(main.getByRole('button', { name: 'Stop recording' })).toBeVisible();
  const before = (await speech()).stops;
  await page.evaluate(() => { history.pushState(null, '', '/projects');dispatchEvent(new PopStateEvent('popstate')); });
  await expect(page.getByRole('textbox', { name: 'Scene brief' })).toHaveCount(0);
  const after = await speech();expect(after.stops).toBeGreaterThan(before);expect(after.active).toBe(0);
});
