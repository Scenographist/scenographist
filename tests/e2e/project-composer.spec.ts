import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';

// #837 and #838 (production QA, 23 December 2026): the project list and the
// composer had unnamed buttons, two outputs could look selected at once, and a
// message asked for a hosted image with no price or confirmation. Every message
// request is stubbed or counted here; none reaches a model.
const violations = async (page: Page) => (await new AxeBuilder({ page }).analyze()).violations.map(v => `${v.id}: ${v.nodes.map(n => n.target).join(' ')}`);
const unnamed = (page: Page) => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('main button, header button')]
  .filter(b => b.offsetParent && !(b.getAttribute('aria-label') ?? b.textContent ?? '').trim() && !b.getAttribute('aria-labelledby')).map(b => b.outerHTML.slice(0, 120)));

// Eight cases in half a minute spent one account's 100 requests a minute, and
// the last upload was refused. The last three cases use an account of their own.
async function open(page: Page, stored?: string, owner = 'composer') {
  await fixtureOwner(page.context(), owner);
  const project = await (await page.context().request.post('/api/projects', { data: { title: 'Composer check', category: 'stage-design', chatType: 'concept' } })).json();
  const sent: string[] = [];
  await page.route('**/api/chats/*/messages', route => {
    if (route.request().method() !== 'POST') return route.continue();
    sent.push(route.request().postData() ?? '');
    return route.fulfill({ status: 201, json: { userMessage: {}, assistantMessage: {} } });
  });
  page.on('request', r => { if (r.method() === 'POST' && /\/api\/(iterate|generate)/.test(r.url())) sent.push(r.url()); });
  if (stored) await page.addInitScript(([key, text]) => { if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); sessionStorage.setItem(key, text); } }, [`project_${project.id}_initial_prompt`, stored]);
  return { project, sent };
}
/** A synthetic price for the stub only; the product declares none. */
async function declareImage(page: Page, credits: () => number | undefined) {
  await page.route('**/api/capabilities', route => route.fulfill({ json: { contract: 'scenographist.capabilities/v1', environment: 'test', checkedAt: new Date().toISOString(),
    capabilities: [{ id: 'generation.image', area: 'generation', label: 'Image', state: 'available', reason: 'ok', message: 'Image is available.', since: null, credits: credits() }] } }));
}

for (const [width, height] of [[1440, 900], [390, 844]] as const) {
  test(`the project list and composer are named and work from the keyboard at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const { project, sent } = await open(page);
    await page.goto('/projects');
    const layout = page.getByRole('group', { name: 'Project layout' }), grid = layout.getByRole('button', { name: 'Grid view' }), list = layout.getByRole('button', { name: 'List view' });
    await expect(grid).toHaveAttribute('aria-pressed', 'true');
    await list.focus();
    await page.keyboard.press('Enter');
    await expect(list).toHaveAttribute('aria-pressed', 'true');
    await expect(grid).toHaveAttribute('aria-pressed', 'false');
    expect(await unnamed(page)).toEqual([]);

    await page.goto(`/projects/${project.id}/conversations`);
    const message = page.getByRole('textbox', { name: 'Message' }), send = page.getByRole('button', { name: 'Send message' });
    for (const name of ['Add attachment', 'Send message', 'Dictate the message', 'Parameters', 'Project options']) await expect(page.getByRole('button', { name, exact: true })).toBeVisible();
    expect(await unnamed(page)).toEqual([]);

    const outputs = page.getByRole('radiogroup', { name: 'Output' });
    await outputs.getByRole('radio', { name: 'Image' }).focus();
    for (const name of ['Video', '3D', 'CAD']) { await page.keyboard.press('ArrowRight'); await expect(outputs.getByRole('radio', { name })).toBeChecked(); }
    await expect(outputs.getByRole('radio', { checked: true })).toHaveCount(1);
    await expect(page.getByTestId('composer-output-status')).toContainText("1 output · CAD · can't be sent.");

    // Without an approved price neither the button nor Enter sends anything.
    await outputs.getByRole('radio', { name: 'Image' }).click();
    await message.fill('A temporary 8 × 6 m stage with a ring truss and two stairs');
    await expect(page.getByTestId('composer-output-status')).toContainText('Image generation from a message is not offered yet.');
    await expect(send).toBeDisabled();
    await message.press('Enter');
    await expect(message).toHaveValue(/ring truss/);
    expect(await violations(page)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    // The free way on carries the same text and project.
    await page.getByRole('button', { name: 'Build it as a free scene' }).click();
    const sheet = page.getByRole('dialog', { name: /New scene/ });
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('textarea').first()).toHaveValue(/ring truss/);
    await page.keyboard.press('Escape');

    const parameters = page.getByRole('button', { name: 'Parameters', exact: true });
    await parameters.press('Enter');
    const panel = page.getByRole('dialog', { name: 'Parameters' });
    for (const section of ['section-spatial', 'section-materials', 'section-lighting']) await panel.getByTestId(section).click();
    const type = panel.getByRole('group', { name: 'Type' }).getByRole('button').first();
    await type.press('Enter');
    await expect(type).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => panel.evaluate(el => el.getAnimations({ subtree: true }).every(a => a.playState === 'finished'))).toBe(true);
    expect(await violations(page)).toEqual([]);
    await page.keyboard.press('Escape');
    await expect(parameters).toBeFocused();
    expect(sent).toEqual([]);
  });
}

test('a priced image is confirmed once, can be declined, and a changed price asks again', async ({ page }) => {
  const { project, sent } = await open(page);
  let price: number | undefined = 3;
  await declareImage(page, () => price);
  await page.goto(`/projects/${project.id}/conversations`);
  const message = page.getByRole('textbox', { name: 'Message' }), confirm = page.getByRole('alertdialog', { name: 'Make 1 image?' });
  await expect(page.getByTestId('composer-output-status')).toHaveText('1 output · Image · 3 credits, asked before it runs');
  await message.fill('A ring truss over an empty stage');
  await message.press('Enter');
  await expect(confirm).toContainText('This uses 3 credits.');
  await confirm.getByRole('button', { name: 'Cancel' }).press('Enter');
  await expect(confirm).toHaveCount(0);
  await expect(message).toBeFocused();
  await expect(message).toHaveValue('A ring truss over an empty stage');
  expect(sent).toEqual([]);

  // The price rises while the dialog is open: nothing is sent at the old one.
  await message.press('Enter');
  price = 5;
  await confirm.getByRole('button', { name: 'Use 3 credits' }).click();
  await expect(confirm.getByRole('button', { name: 'Use 5 credits' })).toBeVisible();
  expect(sent).toEqual([]);
  await confirm.getByRole('button', { name: 'Use 5 credits' }).dblclick();
  await expect.poll(() => sent.length).toBe(1);
  await page.waitForTimeout(500);
  expect(sent).toHaveLength(1);
  // The server refuses a message without the agreed price and an operation id.
  expect(JSON.parse(sent[0])).toMatchObject({ content: 'A ring truss over an empty stage', confirm: { credits: 5, operationId: expect.stringMatching(/^[A-Za-z0-9_-]{16,100}$/) } });

  // Withdrawn while the dialog is open: closed, with the reason, and not sent.
  await message.fill('Second picture');
  await message.press('Enter');
  price = undefined;
  await confirm.getByRole('button', { name: 'Use 5 credits' }).click();
  await expect(confirm).toHaveCount(0);
  await expect(page.getByTestId('composer-output-status')).toContainText('no approved price');
  expect(sent).toHaveLength(1);
});

test('Cancel stops a send whose price check is still running', async ({ page }) => {
  const { project, sent } = await open(page);
  await declareImage(page, () => 3);
  await page.goto(`/projects/${project.id}/conversations`);
  const message = page.getByRole('textbox', { name: 'Message' }), confirm = page.getByRole('alertdialog', { name: 'Make 1 image?' });
  await message.fill('A ring truss over an empty stage');
  await message.press('Enter');
  await expect(confirm).toBeVisible();
  let release = () => {}, asked = 0;
  const held = new Promise<void>(done => { release = done; });
  await page.route('**/api/capabilities', async route => { asked++; await held; await route.fallback(); });
  await confirm.getByRole('button', { name: 'Use 3 credits' }).click();
  await expect.poll(() => asked).toBe(1);
  await page.keyboard.press('Escape');
  await expect(confirm).toHaveCount(0);
  const answered = page.waitForResponse('**/api/capabilities');
  release();
  await answered;
  await page.waitForTimeout(500);
  expect(sent).toEqual([]);
  await expect(confirm).toHaveCount(0);
  await expect(message).toHaveValue('A ring truss over an empty stage');

  // The next confirmation still works, once.
  await message.press('Enter');
  await confirm.getByRole('button', { name: 'Use 3 credits' }).click();
  await expect.poll(() => sent.length).toBe(1);
  await expect(message).toHaveValue('');
  await page.reload();
  await expect(message).toHaveValue('');
});

test('text handed over from Draw or Voice waits in the composer and survives a reload', async ({ page }) => {
  const { project, sent } = await open(page, 'Generate a CAD file based on my attached sketch.');
  await page.addInitScript(key => { if (!sessionStorage.getItem('asked')) { sessionStorage.setItem('asked', '1'); sessionStorage.setItem(key, 'cad'); } }, `project_${project.id}_initial_output`);
  await page.goto(`/projects/${project.id}/conversations`);
  const message = page.getByRole('textbox', { name: 'Message' }), cad = page.getByRole('radiogroup', { name: 'Output' }).getByRole('radio', { name: 'CAD' });
  await expect(message).toHaveValue('Generate a CAD file based on my attached sketch.');
  await expect(cad).toBeChecked();
  await message.press('End');
  await message.pressSequentially(' With two stairs.');
  await page.reload();
  await expect(message).toHaveValue('Generate a CAD file based on my attached sketch. With two stairs.');
  await expect(cad).toBeChecked();
  await message.fill('');
  await page.reload();
  await expect(message).toHaveValue('');
  expect(sent).toEqual([]);
});

test('an attachment is saved to the project first, sent as its address, and listed in another browser', async ({ page, browser }) => {
  const { project, sent } = await open(page, undefined, 'composer-send');
  await declareImage(page, () => 2);
  await page.goto(`/projects/${project.id}/conversations`);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  await page.locator('input[type=file]').first().setInputFiles({ name: 'hall-plan.png', mimeType: 'image/png', buffer: png });
  const list = async () => (await (await page.context().request.get(`/api/projects/${project.id}/files`)).json()) as { id: string; url: string; origin: string; thumbnailUrl?: string }[];
  await expect.poll(async () => (await list()).length).toBe(1);
  await expect.poll(async () => (await list())[0].thumbnailUrl).toContain('?variant=thumb');
  const [file] = await list();
  expect(file.origin).toBe('chat-attachment');
  await page.getByRole('textbox', { name: 'Message' }).fill('Describe this plan.');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await page.getByRole('button', { name: 'Use 2 credits' }).click();
  await expect.poll(() => sent.length).toBe(1);
  expect(JSON.parse(sent[0]).attachments).toEqual([expect.objectContaining({ id: file.id, url: file.url, name: 'hall-plan.png' })]);
  expect(sent[0]).not.toContain('data:');
  expect(await page.evaluate(() => Object.keys(localStorage).filter(key => /_(human_outputs|uploaded_files)$/.test(key)))).toEqual([]);

  const second = await browser.newContext({ storageState: await page.context().storageState({}) });
  const other = await second.newPage();
  await other.goto(`/projects/${project.id}/conversations`);
  await other.getByRole('button', { name: /Composer check/ }).first().click();
  await other.getByTestId('tab-resources').click();
  await expect(other.getByTestId(`uploaded-file-${file.id}`)).toBeVisible();
  await second.close();
});

test('dictation says where speech goes before it first listens', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const w = window as any;
    w.starts = 0;
    w.SpeechRecognition = class { onend: any; start() { w.starts++; } stop() { queueMicrotask(() => this.onend?.()); } };
  });
  const { project } = await open(page);
  await page.goto(`/projects/${project.id}/conversations`);
  const dictate = page.getByTestId('button-voice-record'), message = page.getByRole('textbox', { name: 'Message' });
  const note = page.getByRole('alertdialog', { name: 'Where your speech goes' }), starts = () => page.evaluate(() => (window as any).starts);
  await message.fill('A bare stage');
  await dictate.click();
  await expect(note.getByRole('button', { name: 'Start listening' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(note).toHaveCount(0);
  await expect(dictate).toBeFocused();
  expect(await starts()).toBe(0);
  await dictate.click();
  await note.getByRole('button', { name: 'Start listening' }).click();
  await expect(dictate).toHaveAccessibleName('Stop dictation');
  await expect(dictate).toBeFocused();
  expect(await starts()).toBe(1);
  await dictate.click();
  await expect(dictate).toHaveAccessibleName('Dictate the message');
  await expect(message).toHaveValue('A bare stage');
  // Agreed once in a visit: the next press listens at once.
  await dictate.click();
  await expect(dictate).toHaveAccessibleName('Stop dictation');
  await expect(note).toHaveCount(0);
  expect(await starts()).toBe(2);
});

test('sending again after a lost answer repeats the operation; a new message starts another', async ({ page }) => {
  const { project } = await open(page, undefined, 'composer-send');
  await declareImage(page, () => 3);
  const ids: string[] = [];
  let answer: 'lost' | 'timeout' | 'refused' | 'saved' = 'lost';
  await page.route('**/api/chats/*/messages', route => {
    if (route.request().method() !== 'POST') return route.fallback();
    ids.push(route.request().postDataJSON().confirm.operationId);
    if (answer === 'lost') return route.abort('connectionreset');
    if (answer === 'timeout') return route.fulfill({ status: 524, body: 'timeout' });
    return answer === 'refused' ? route.fulfill({ status: 409, json: { error: 'This request was already submitted. It was not run again.' } })
      : route.fulfill({ status: 201, json: { userMessage: {}, assistantMessage: {} } });
  });
  await page.goto(`/projects/${project.id}/conversations`);
  const message = page.getByRole('textbox', { name: 'Message' }), use = page.getByRole('button', { name: 'Use 3 credits' });
  const send = async (n: number) => { await message.press('Enter'); await use.click(); await expect.poll(() => ids.length).toBe(n); await expect(use).toHaveCount(0); };
  await message.fill('A ring truss over an empty stage');
  await send(1);
  // Nobody knows yet how it ended, so the page does not call it failed.
  await expect(page.getByText('Result not known yet', { exact: true }).first()).toBeVisible();
  await expect(page.getByText(/Send it again to see its result\. It is not paid twice\./).first()).toBeVisible();
  await expect(page.getByText('Generation failed')).toHaveCount(0);
  await expect(message).toHaveValue('A ring truss over an empty stage');
  answer = 'timeout';
  await send(2);
  answer = 'refused';
  await send(3);
  expect(new Set(ids).size).toBe(1);
  // The server has now answered, so asking once more is a new, separately confirmed action.
  await expect(page.getByText(/was not run again/).first()).toBeVisible();
  answer = 'saved';
  await send(4);
  expect(ids[3]).not.toBe(ids[0]);
});

test('the first message of a project keeps its attachments, and repeating a lost one is the same request', async ({ page }) => {
  const { project } = await open(page, undefined, 'composer-send');
  await declareImage(page, () => 3);
  expect(await (await page.context().request.get(`/api/projects/${project.id}/chats`)).json()).toEqual([]);
  const bodies: { content: string; attachments?: { name: string }[]; confirm: { operationId: string } }[] = [];
  await page.route('**/api/chats/*/messages', route => {
    if (route.request().method() !== 'POST') return route.continue();
    bodies.push(route.request().postDataJSON());
    return route.abort();
  });
  await page.goto(`/projects/${project.id}/conversations`);
  const message = page.getByRole('textbox', { name: 'Message' }), use = page.getByRole('button', { name: 'Use 3 credits' });
  await page.getByTestId('input-file-upload').setInputFiles({ name: 'plan.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 synthetic') });
  const attached = page.locator('[data-testid^="pending-attachment-"]');
  await expect(attached).toHaveCount(1);
  await message.fill('A ring truss');
  const send = async (count: number) => {
    await message.press('Enter');
    await use.click();
    await expect.poll(() => bodies.length).toBe(count);
  };
  await send(1);
  expect(bodies[0].attachments).toMatchObject([{ name: 'plan.pdf' }]);
  await send(2);
  expect(bodies[1]).toEqual(bodies[0]);
  // Without the file it is another request, so it needs an id of its own.
  await attached.getByRole('button').click();
  await send(3);
  expect(bodies[2].attachments).toBeUndefined();
  expect(bodies[2].confirm.operationId).not.toBe(bodies[0].confirm.operationId);
});
