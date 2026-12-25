import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// Speaking and sketching a brief are part of New scene (they were the Voice and Draw pages).
// Speech is a local fixture: no microphone, no upload, no provider call. Synthetic data only.
test.use({ storageState: { cookies: [], origins: [] } });
async function speech(page: Page, mode: 'grant' | 'refuse' | 'none') {
  await page.addInitScript((mode) => {
    const w = window as any;
    delete w.webkitSpeechRecognition;delete w.SpeechRecognition;
    if (mode === 'none') return;
    w.SpeechRecognition = class {
      onerror: any; onend: any; onresult: any;
      constructor() { w.heard = this; }
      start() { if (mode === 'refuse') queueMicrotask(() => this.onerror?.({ error: 'not-allowed' })); }
      stop() { queueMicrotask(() => this.onend?.()); }
    };
  }, mode);
}
/** As the browser reports it: only the results from `from` on are new. */
const say = (page: Page, parts: [string, boolean][], from = 0) => page.evaluate(([parts, from]) => (window as any).heard.onresult({ resultIndex: from, results: parts.map(([transcript, isFinal]) => Object.assign([{ transcript }], { isFinal })) }), [parts, from] as const);

for (const size of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) test(`a brief is spoken and sketched inside New scene at ${size.width}`, async ({ page, context }, info) => {
  test.setTimeout(90_000);
  await page.setViewportSize(size);
  await fixtureOwner(context, `brief-inputs-${size.width}`);
  await speech(page, 'grant');
  const created: string[] = [];
  page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/(projects|scenes)/.test(r.url())) created.push(r.url()); });

  // Neither is a destination any more.
  await page.goto('/dashboard');
  await page.getByTestId('button-more').click();
  const menu = page.getByRole('navigation', { name: 'More' });
  await expect(menu.getByRole('link', { name: /^Apps/ })).toBeVisible();
  for (const name of [/^Draw/, /^Voice/]) await expect(menu.getByRole('link', { name })).toHaveCount(0);
  await page.keyboard.press('Escape');

  // The old address opens New scene on the brief, with Speak in reach.
  await page.goto('/voice');
  await expect(page).toHaveURL(/\/dashboard$/);
  const brief = page.getByRole('textbox', { name: 'Design brief or script page' });
  const speak = page.getByTestId('button-brief-speak'), status = page.getByTestId('brief-speech');
  await expect(speak).toBeFocused();
  await brief.fill('A bare black-box stage.');
  await speak.click();
  await expect(speak).toHaveAccessibleName('Stop');await expect(speak).toHaveAttribute('aria-pressed', 'true');
  await expect(status).toContainText('Listening');
  await say(page, [['Two chairs downstage', true], ['and a tab', false]]);
  // Added to what was written, not in its place.
  await expect(brief).toHaveValue('A bare black-box stage. Two chairs downstage and a tab');
  await say(page, [['Two chairs downstage', true], ['and a table.', true]], 1);
  await speak.click();
  await expect(status).toContainText('Stopped. Your words are in the brief to edit.');
  await expect(brief).toHaveValue('A bare black-box stage. Two chairs downstage and a table.');
  await expect(speak).toHaveAccessibleName('Speak');

  // A sketch becomes one of the brief's reference images.
  await page.getByTestId('button-brief-sketch').click();
  const board = page.getByTestId('brief-sketch'), add = board.getByRole('button', { name: 'Add to brief', exact: true });
  await expect(board.getByRole('heading', { level: 1, name: 'Sketch a reference' })).toBeVisible();
  await expect(add).toBeDisabled();
  // The board slides in: measure the canvas once it has stopped moving.
  let canvas = (await board.getByTestId('canvas-drawing').boundingBox())!;
  await expect.poll(async () => { const was = canvas; canvas = (await board.getByTestId('canvas-drawing').boundingBox())!; return was.x === canvas.x && was.y === canvas.y && was.width === canvas.width; }).toBe(true);
  await page.mouse.move(canvas.x + 20, canvas.y + 20);await page.mouse.down();
  await page.mouse.move(canvas.x + canvas.width - 20, canvas.y + canvas.height - 20, { steps: 8 });await page.mouse.up();
  await info.attach(`sketch-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
  expect((await new AxeBuilder({ page }).include('[data-testid="brief-sketch"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => v.id)).toEqual([]);
  await add.click();
  await expect(board).toHaveCount(0);
  await expect(page.getByText('Reference images · 1/6')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Reference 1' })).toBeVisible();
  await expect(brief).toHaveValue('A bare black-box stage. Two chairs downstage and a table.');
  await info.attach(`brief-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
  // Cancel keeps the brief and adds nothing.
  await page.getByTestId('button-brief-sketch').click();
  await board.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByText('Reference images · 1/6')).toBeVisible();
  // Nothing was created by speaking or sketching: no project, no scene.
  expect(created).toEqual([]);

  // The old Draw address opens the board there too.
  await page.goto('/draw');
  await expect(page).toHaveURL(/\/dashboard$/);
  await expect(board.getByRole('button', { name: 'Add to brief', exact: true })).toBeVisible();
});

for (const mode of ['refuse', 'none'] as const) test(`a microphone that is ${mode === 'refuse' ? 'refused' : 'not there'} says so and leaves the brief to type`, async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixtureOwner(context, `brief-inputs-${mode}`);
  await speech(page, mode);
  await page.goto('/voice');
  const brief = page.getByRole('textbox', { name: 'Design brief or script page' }), speak = page.getByTestId('button-brief-speak');
  await speak.click();
  await expect(page.getByTestId('brief-speech')).toContainText(mode === 'refuse' ? 'Microphone access was refused. Type the brief instead' : "Speech input isn't available in this browser. Type the brief instead.");
  await expect(speak).toHaveAttribute('aria-pressed', 'false');
  await expect(brief).toBeFocused();
  await page.keyboard.type('A raked stage');
  await expect(brief).toHaveValue('A raked stage');
});
