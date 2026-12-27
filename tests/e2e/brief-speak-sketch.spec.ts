import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { briefField, projectPicker } from './new-scene';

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
      start() { w.starts = (w.starts ?? 0) + 1; if (mode === 'refuse') queueMicrotask(() => this.onerror?.({ error: 'not-allowed' })); }
      stop() { w.stops = (w.stops ?? 0) + 1; queueMicrotask(() => this.onend?.()); }
    };
  }, mode);
}
/** The sheet and the board slide in, and the board cancels a stroke that begins while it is still moving. */
const settled = async (panel: Locator) => {
  await expect(panel).toBeVisible();
  await expect.poll(() => panel.evaluate((el) => el.getAnimations({ subtree: true }).every((a) => a.playState === 'finished'))).toBe(true);
};
/** Typed once the command list has the keyboard; before that the keys go to the page under it. */
const find = async (page: Page, text: string) => {
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByPlaceholder('Find a command')).toBeFocused();
  await page.keyboard.type(text);
};
/** The first press in a visit says where speech goes; this answers it, and the note goes away. */
const startListening = async (page: Page) => {
  const note = page.getByRole('alertdialog', { name: 'Where your speech goes' });
  await note.getByRole('button', { name: 'Start listening' }).click();
  await expect(note).toHaveCount(0);
};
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
  const brief = briefField(page);
  const speak = page.getByTestId('button-brief-speak'), status = page.getByTestId('brief-speech');
  await expect(speak).toBeFocused();
  await brief.fill('A bare black-box stage.');
  await speak.click();
  // The first press says where speech goes. Nothing listens until Start listening.
  const note = page.getByRole('alertdialog', { name: 'Where your speech goes' }), start = note.getByRole('button', { name: 'Start listening' });
  const starts = () => page.evaluate(() => (window as any).starts ?? 0);
  await expect(note).toContainText('Your browser turns speech into text and may send what you say to the company that makes the browser. Scenographist keeps only the words.');
  await expect(start).toBeFocused();
  await settled(note);
  await info.attach(`speech-note-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
  // Cancel and Escape close the note alone, and the next press shows it again.
  await note.getByRole('button', { name: 'Cancel' }).click();
  await expect(note).toHaveCount(0);await expect(speak).toBeFocused();
  await speak.click();
  await expect(start).toBeFocused();
  // It handles Esc only once it is the top layer; Radix sets this style in the same step.
  await expect.poll(() => note.evaluate((el) => el.style.pointerEvents)).toBe('auto');
  await page.keyboard.press('Escape');
  await expect(note).toHaveCount(0);await expect(speak).toBeFocused();
  await expect(status).toHaveText('');expect(await starts()).toBe(0);
  // Enter held on Voice repeats on Start listening; only a new press agrees.
  await page.keyboard.down('Enter');
  await expect(start).toBeFocused();
  for (let repeat = 0; repeat < 4; repeat++) await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  // An agreed note keeps focus while it fades out, so ask whether it is still open.
  await expect(note).toHaveAttribute('data-state', 'open');expect(await starts()).toBe(0);
  await page.keyboard.press('Enter');
  await expect(note).toHaveCount(0);await expect(speak).toBeFocused();
  expect(await starts()).toBe(1);
  // The name is the next action; no pressed state is read out beside it.
  await expect(speak).toHaveAccessibleName('Stop');expect(await speak.getAttribute('aria-pressed')).toBeNull();
  await expect(status).toContainText('Listening');
  const heard = page.getByRole('textbox', { name: 'What was heard. Change it before you add it' });
  await say(page, [['Two chairs downstage', true], ['and a tab', false]]);
  await expect(heard).toHaveValue('Two chairs downstage and a tab');
  await say(page, [['Two chairs downstage', true], ['and a tabel.', true]], 1);
  await speak.click();
  await expect(status).toContainText('Stopped. What was heard is not in the brief yet.');
  await expect(heard).toBeFocused();
  // Nothing goes into the brief without a press.
  await expect(brief).toHaveValue('A bare black-box stage.');
  // All of it is on screen, clear of the row of buttons that stays at the bottom.
  const row = (await page.getByTestId('creation-actions').boundingBox())!, box = (await page.getByTestId('voice-box').boundingBox())!;
  if (size.width < 640) expect(box.y + box.height).toBeLessThanOrEqual(row.y);
  await info.attach(`voice-heard-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
  expect((await new AxeBuilder({ page }).include('[role="dialog"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => v.id)).toEqual([]);
  // The review names them, and going back finds them as they were.
  await page.getByRole('button', { name: 'Review brief · free' }).click();
  await expect(page.getByRole('row', { name: /From your voice/ })).toContainText('Not in the brief yet');
  await page.getByRole('button', { name: 'Back to the brief' }).click();
  await heard.fill('Two chairs downstage and a table.');
  await page.getByRole('button', { name: 'Add to the brief' }).click();
  await expect(brief).toBeFocused();
  await expect(status).toHaveText('Added to the brief.');
  await expect(heard).toHaveCount(0);
  await expect(brief).toHaveValue('A bare black-box stage. Two chairs downstage and a table.');
  await expect(speak).toHaveAccessibleName('Voice');
  // Said once in a visit: the next press listens at once.
  await speak.click();
  await expect(status).toContainText('Listening');await expect(note).toHaveCount(0);
  await speak.click();
  await expect(status).toContainText('Stopped.');

  // A sketch becomes one of the brief's reference images.
  await page.getByTestId('button-brief-sketch').click();
  const board = page.getByTestId('brief-sketch'), add = board.getByRole('button', { name: 'Add to brief', exact: true });
  await expect(board.getByRole('heading', { level: 1, name: 'Draw a reference' })).toBeVisible();
  await expect(add).toBeDisabled();
  await settled(board);
  const canvas = (await board.getByTestId('canvas-drawing').boundingBox())!;
  await page.mouse.move(canvas.x + 20, canvas.y + 20);await page.mouse.down();
  await page.mouse.move(canvas.x + canvas.width - 20, canvas.y + canvas.height - 20, { steps: 8 });await page.mouse.up();
  await expect(add).toBeEnabled();
  // Undo keys act on the drawing, and the page behind finds them already handled.
  await page.evaluate(() => window.addEventListener('keydown', (e) => { if (e.key.toLowerCase() === 'z') ((window as any).zKeys ??= []).push(e.defaultPrevented); }));
  await page.keyboard.press('Control+z');
  await expect(add).toBeDisabled();
  await page.keyboard.press('Control+Shift+z');
  await expect(add).toBeEnabled();
  expect(await page.evaluate(() => (window as any).zKeys)).toEqual([true, true]);
  await info.attach(`sketch-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
  expect((await new AxeBuilder({ page }).include('[data-testid="brief-sketch"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => v.id)).toEqual([]);
  await add.click();
  await expect(board).toHaveCount(0);
  await expect(page.getByText('Reference images · 1/6')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Reference 1' })).toBeVisible();
  // Edit opens the same strokes. Unchanged, the board closes without a question; changed, the picture takes the old one's place.
  const edit = page.getByRole('button', { name: 'Edit', exact: true });
  const source = await page.getByRole('img', { name: 'Reference 1' }).getAttribute('src');
  await edit.click();
  await expect(board.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  await expect(board.getByTestId('button-undo')).toBeEnabled();
  await settled(board);
  await page.keyboard.press('Escape');
  await expect(board).toHaveCount(0);
  await edit.click();
  await settled(board);
  await page.mouse.move(canvas.x + 20, canvas.y + canvas.height - 20);await page.mouse.down();
  await page.mouse.move(canvas.x + canvas.width - 20, canvas.y + 20, { steps: 8 });await page.mouse.up();
  await board.getByRole('textbox', { name: 'What it shows, in words' }).fill('Two paths that cross');
  await info.attach(`draw-words-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
  await board.getByRole('button', { name: 'Save changes' }).click();
  await expect(board).toHaveCount(0);
  await expect(edit).toBeFocused();
  await expect(page.getByText('Reference images · 1/6')).toBeVisible();
  await expect(page.getByRole('img', { name: 'Two paths that cross' })).not.toHaveAttribute('src', source!);
  await expect(brief).toHaveValue('A bare black-box stage. Two chairs downstage and a table.');
  await info.attach(`brief-${size.width}`, { body: await page.screenshot(), contentType: 'image/png' });
  // Cancel keeps the brief and adds nothing.
  await page.getByTestId('button-brief-sketch').click();
  await board.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByText('Reference images · 1/6')).toBeVisible();
  // Words written with nothing drawn go into the brief instead.
  await page.getByTestId('button-brief-sketch').click();
  await board.getByRole('textbox', { name: 'What it shows, in words' }).fill('A door upstage.');
  await board.getByRole('button', { name: 'Add these words to the brief' }).click();
  await expect(board).toHaveCount(0);
  await expect(brief).toHaveValue('A bare black-box stage. Two chairs downstage and a table. A door upstage.');
  await expect(status).toHaveText('Added to the brief.');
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
  const brief = briefField(page), speak = page.getByTestId('button-brief-speak');
  await speak.click();
  // Without speech in the browser the note would be untrue, so the answer comes on the first press.
  if (mode === 'none') await expect(page.getByRole('alertdialog')).toHaveCount(0);
  else await startListening(page);
  await expect(page.getByTestId('brief-speech')).toContainText(mode === 'refuse' ? 'Microphone access was refused. Type the brief instead' : "Speech input isn't available in this browser. Type the brief instead.");
  await expect(speak).toHaveAccessibleName('Voice');
  await expect(brief).toBeFocused();
  await page.keyboard.type('A raked stage');
  await expect(brief).toHaveValue('A raked stage');
});

test('what is typed while listening stays: typing, Clear and the board each end the recording, at 320 px', async ({ page, context }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await fixtureOwner(context, 'brief-inputs-typed');
  await speech(page, 'grant');
  await page.goto('/voice');
  const brief = briefField(page);
  const speak = page.getByTestId('button-brief-speak'), status = page.getByTestId('brief-speech');
  const sheet = page.getByRole('dialog', { name: 'New scene' });
  const stops = () => page.evaluate(() => (window as any).stops ?? 0);
  const scan = async () => (await new AxeBuilder({ page }).include('[role="dialog"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => v.id);

  // The row of buttons wraps: none is cut off or pushed out of a 320 px window.
  await expect(speak).toBeFocused();
  await settled(sheet);
  expect(await sheet.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  for (const name of ['Attach', 'Voice', 'Draw', 'Clear']) {
    const box = (await sheet.getByRole('button', { name, exact: true }).boundingBox())!;
    expect([name, box.x >= 0, box.x + box.width <= 320]).toEqual([name, true, true]);
  }
  // The status is in the page before it has anything to say, so its first message is announced.
  await expect(status).toBeAttached();await expect(status).toHaveText('');
  expect(await scan()).toEqual([]);

  await brief.fill('Typed before.');
  await speak.click();
  // The note fits a 320 px window with full-size targets.
  const note = page.getByRole('alertdialog', { name: 'Where your speech goes' });
  await settled(note);
  for (const name of ['Start listening', 'Cancel']) {
    const box = (await note.getByRole('button', { name, exact: true }).boundingBox())!;
    expect([name, box.x >= 0, box.x + box.width <= 320, box.y >= 0, box.y + box.height <= 568, box.height >= 44]).toEqual([name, true, true, true, true, true]);
  }
  expect((await new AxeBuilder({ page }).include('[role="alertdialog"]').withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze()).violations.map((v) => v.id)).toEqual([]);
  await startListening(page);
  await say(page, [['spoken one', true]]);
  const heard = sheet.getByRole('textbox', { name: 'What was heard. Change it before you add it' });
  await expect(heard).toHaveValue('spoken one ');
  await expect(brief).toHaveValue('Typed before.');
  expect(await scan()).toEqual([]);
  // Typing ends the recording, and what is heard afterwards does not take the typing's place.
  await brief.press('End');
  await page.keyboard.type('TYPED');
  await expect(status).toContainText('Stopped.');
  await expect(speak).toHaveAccessibleName('Voice');
  expect(await stops()).toBe(1);
  await say(page, [['spoken one', true], ['two', true]], 1);
  await expect(brief).toHaveValue('Typed before.TYPED');
  await expect(heard).toHaveValue('spoken one');
  expect(await sheet.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await sheet.getByRole('button', { name: 'Discard', exact: true }).click();
  await expect(heard).toHaveCount(0);
  await expect(brief).toHaveValue('Typed before.TYPED');

  // A line that was ended stays ended: speech begins on the next one.
  await brief.fill('Line one.\n');
  await speak.click();
  await say(page, [['line two', true]]);
  await speak.click();
  await sheet.getByRole('button', { name: 'Add to the brief' }).click();
  await expect(brief).toHaveValue('Line one.\nline two');
  // Clear while listening stays cleared.
  await speak.click();
  await say(page, [['line three', true]]);
  await sheet.getByRole('button', { name: 'Clear', exact: true }).click();
  expect(await stops()).toBe(3);
  await say(page, [['line three', true], ['back again', true]], 1);
  await expect(brief).toHaveValue('');
  // It clears the brief, not what was heard.
  await expect(heard).toHaveValue('line three');
  await sheet.getByRole('button', { name: 'Discard', exact: true }).click();

  // The board covers Stop, so opening it ends the recording too.
  await brief.fill('Base text.');
  await speak.click();
  await expect(speak).toHaveAccessibleName('Stop');
  // An earlier refusal belongs to the sheet: the board opens without it.
  await sheet.locator('input[type="file"]').setInputFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('not an image') });
  await expect(sheet.getByRole('alert').filter({ hasText: 'Use PNG, JPEG or WebP images' })).toBeVisible();
  await page.getByTestId('button-brief-sketch').click();
  const board = page.getByTestId('brief-sketch');
  await expect(board.getByRole('heading', { level: 1, name: 'Draw a reference' })).toBeVisible();
  await expect(board).toHaveAccessibleName('Draw a reference');
  await expect(board.getByRole('alert')).toHaveCount(0);
  expect(await stops()).toBe(4);
  await say(page, [['said under the board', true]]);
  await board.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(brief).toHaveValue('Base text.');
  await expect(speak).toHaveAccessibleName('Voice');
});

for (const size of [{ width: 1024, height: 768 }, { width: 844, height: 390 }, { width: 320, height: 568 }]) test(`nothing more can be said, typed or drawn once Start blank is sent at ${size.width}`, async ({ page, context }) => {
  await page.setViewportSize(size);
  await fixtureOwner(context, `brief-inputs-sent-${size.width}`);
  await speech(page, 'grant');
  let answer = () => {};
  const held = new Promise<void>((done) => { answer = done; });
  await page.route('**/api/scenes/create', async (route) => { await held; await route.fulfill({ status: 422, json: { error: 'Not this time' } }); });
  await page.goto('/voice');
  const brief = briefField(page), speak = page.getByTestId('button-brief-speak'), blank = page.getByRole('button', { name: 'Start blank · free' });
  await expect(blank).toBeEnabled();
  await speak.click();
  await startListening(page);
  await expect(speak).toHaveAccessibleName('Stop');
  await blank.click();
  await expect(page.getByRole('button', { name: 'Creating…' })).toBeDisabled();
  expect(await page.evaluate(() => (window as any).stops)).toBe(1);
  await say(page, [['words that go', true]]);
  await expect(page.getByRole('textbox', { name: /^What was heard/ })).toHaveCount(0);
  for (const control of [brief, speak, page.getByTestId('button-brief-sketch'), page.getByRole('button', { name: 'Attach' })]) await expect(control).toBeDisabled();
  // Refused, the form is as it was and can be used again.
  answer();
  await expect(page.getByRole('alert').filter({ hasText: 'Not this time' })).toBeVisible();
  await expect(speak).toHaveAccessibleName('Voice');
  await brief.fill('A raked stage.');
  await expect(brief).toHaveValue('A raked stage.');
});

test('leaving a board that holds a drawing asks first; an empty one just closes', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, 'brief-sketch-leave');
  await page.goto('/draw');
  const board = page.getByTestId('brief-sketch'), canvas = board.locator('canvas').first(), ask = page.getByRole('alertdialog', { name: 'Discard this sketch?' });
  const use = page.getByTestId('button-use-sketch');
  await expect(canvas).toBeVisible();
  await settled(board);
  const at = (await canvas.boundingBox())!;
  await page.mouse.move(at.x + 80, at.y + 80);await page.mouse.down();await page.mouse.move(at.x + 180, at.y + 140, { steps: 5 });await page.mouse.up();
  await expect(use).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(ask.getByRole('button', { name: 'Keep drawing' })).toBeFocused();
  await settled(ask);
  // Escape answers the question with the safe choice, and the drawing is still there.
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);
  await expect(use).toBeEnabled();
  await board.getByRole('button', { name: 'Cancel', exact: true }).click();
  await ask.getByRole('button', { name: 'Discard sketch' }).click();
  await expect(board).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'New scene' })).toBeVisible();
  // The next board starts empty and closes without a question.
  await page.getByTestId('button-brief-sketch').click();
  await expect(use).toBeDisabled();
  // It handles Esc only once it is the top layer; Radix sets this style in the same step.
  await expect.poll(() => board.evaluate((el) => el.style.pointerEvents)).toBe('auto');
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);
  await expect(board).toHaveCount(0);
});

test('Speak, run from Commands, starts in the project last worked in, and a choice made there stands', async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await fixtureOwner(context, 'brief-inputs-commands');
  await speech(page, 'grant');
  const made = await context.request.post('/api/projects', { data: { title: 'Existing hall', category: 'stage-design', chatType: 'concept' } });
  expect(made.status()).toBe(201);
  const project = (await made.json()) as { id: string };

  await page.goto('/dashboard');
  await expect(page.getByTestId('button-more')).toBeVisible();
  await find(page, 'speak a brief');
  await page.getByRole('option', { name: /Voice: speak a brief \(New scene\)/ }).click();
  await expect(page.getByTestId('button-brief-speak')).toBeFocused();
  const destination = projectPicker(page);
  await expect(destination).toHaveValue(project.id);
  // A choice made here stands, also the new project over the default.
  await destination.selectOption('new');
  await expect(destination).toHaveValue('new');
  await destination.selectOption(project.id);
  await expect(destination).toHaveValue(project.id);
  // That the two commands are off over an open New scene is in app-shell-nav.test.tsx:
  // Commands opened a second time over a sheet does not reliably take the keyboard.
});

test('what was heard is not lost without a question: closing, Start blank and a reload ask first', async ({ page, context }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await fixtureOwner(context, 'brief-heard-leave');
  await speech(page, 'grant');
  await page.goto('/voice');
  const speak = page.getByTestId('button-brief-speak'), sheet = page.getByRole('dialog', { name: 'New scene' }), ask = page.getByRole('alertdialog', { name: 'This would be lost' });
  const heard = sheet.getByRole('textbox', { name: 'What was heard. Change it before you add it' });
  await speak.click();
  await startListening(page);
  await say(page, [['a low ramp', true]]);
  // Held sideways, Stop and then the whole box stay above the row at the bottom.
  const clear = async (control: Locator) => {
    const row = (await page.getByTestId('creation-actions').boundingBox())!, box = (await control.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);expect(box.y + box.height).toBeLessThanOrEqual(row.y);
  };
  await clear(speak);
  await speak.click();
  await expect(heard).toBeFocused();
  for (const name of ['Add to the brief', 'Discard']) await clear(sheet.getByRole('button', { name, exact: true }));
  await clear(speak);
  // Escape in the field asks; the safe answer keeps the words and the focus.
  await page.keyboard.press('Escape');
  await expect(ask).toContainText('a low ramp');
  await expect(ask.getByRole('button', { name: 'Stay here' })).toBeFocused();
  await settled(ask);
  await expect.poll(() => ask.evaluate((el) => el.style.pointerEvents)).toBe('auto');
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);
  await expect(heard).toBeFocused();
  await expect(heard).toHaveValue('a low ramp');
  await sheet.getByRole('button', { name: 'Start blank · free' }).click();
  await expect(ask.getByRole('button', { name: 'Start blank anyway' })).toBeVisible();
  await ask.getByRole('button', { name: 'Stay here' }).click();
  // The browser asks before a reload.
  const asked = page.waitForEvent('dialog');
  await page.evaluate(() => { setTimeout(() => location.reload()); });
  const dialog = await asked;
  expect(dialog.type()).toBe('beforeunload');
  await dialog.dismiss();
  await expect(heard).toHaveValue('a low ramp');
  await sheet.getByRole('button', { name: 'Close', exact: true }).click();
  await ask.getByRole('button', { name: 'Close anyway' }).click();
  await expect(sheet).toHaveCount(0);
});
