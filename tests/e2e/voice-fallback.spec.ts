import { expect, test, type Page } from '@playwright/test';
test.use({ channel: 'chromium', isMobile: true, hasTouch: true, deviceScaleFactor: 2, screenshot: 'off', trace: 'off' });
const sizes = [[320, 844], [390, 844], [844, 390]] as const;
async function open(page: Page, path: string, liveRead = false) {
  await page.addInitScript(() => {
    class Refusal {
      onerror: any; onend: any; onresult: any;
      constructor() { (window as any).speechFixture = this; }
      start() { queueMicrotask(() => this.onerror?.({ error: 'not-allowed' })); }
      stop() {}
    }
    (window as any).SpeechRecognition = Refusal;
    const original = Storage.prototype.setItem;
    (window as any).promptWrites = [];
    Storage.prototype.setItem = function(key, value) {
      if (key.endsWith('_initial_prompt')) (window as any).promptWrites.push({ key, value });
      return original.call(this, key, value);
    };
  });
  const project = { id: 'voice-typed-fixture', title: 'Typed scene', category: 'set-design', chatType: 'concept',
    designIntent: { styles: [], mood: '', colorPalette: '', budgetLevel: 'medium' }, spatialConstraints: {},
    status: 'draft', createdAt: '2026-01-01', updatedAt: '2026-01-01', humanOutputs: [] };
  const submissions: any[] = [];
  await page.route('**/api/**', route => {
    const request = route.request(), p = new URL(request.url()).pathname;
    if (liveRead) return request.method() === 'GET' ? route.continue() : route.fulfill({ status: 503, json: { error: 'No writes in hit probe' } });
    if (request.method() === 'POST' && p === '/api/projects') {
      submissions.push(request.postDataJSON());
      return route.fulfill({ status: 201, json: project });
    }
    // Downstream generation is outside this UI contract and never reaches a service.
    if (request.method() !== 'GET') return route.fulfill({ status: 503, json: { error: 'Downstream fixture disabled' } });
    if (p === '/api/auth/user') return path === '/' ? route.fulfill({ status: 401, json: {} })
      : route.fulfill({ json: { id: 'target-fixture', email: 'target@example.test', firstName: 'Target' } });
    return route.fulfill({ json: p === `/api/projects/${project.id}` ? project : [] });
  });
  await page.goto(path);
  return submissions;
}

async function bounds(page: Page, id: string) {
  const r = (await page.getByTestId(id).boundingBox())!, v = page.viewportSize()!;
  expect(r.x, id).toBeGreaterThanOrEqual(0);
  expect(r.y, id).toBeGreaterThanOrEqual(0);
  expect(r.x + r.width, id).toBeLessThanOrEqual(v.width);
  expect(r.y + r.height, id).toBeLessThanOrEqual(v.height);
}


for (const [width,height] of sizes) {
  test(`S08 Voice keeps typed fallback after denial and late events ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const submissions = await open(page, '/voice');
    await page.getByRole('button', { name: 'Start voice input' }).tap();
    await expect(page.getByRole('status')).toContainText('Microphone access was refused');
    const brief = page.getByRole('textbox', { name: 'Scene brief' });
    await expect(brief).toBeFocused();
    await brief.fill('A raked stage');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.insertText('with a stair');
    const text = 'A raked stage\nwith a stair';
    expect(submissions).toHaveLength(0);
    for (const id of ['textarea-voice-transcript', 'button-voice-record', 'button-voice-send']) await bounds(page,id);
    await page.evaluate(() => (window as any).speechFixture.onend());
    await expect(brief).toHaveValue(text);
    await page.evaluate(() => (window as any).speechFixture.onresult({ resultIndex: 0,
      results: [Object.assign([{ transcript: 'Stale speech result' }], { isFinal: true })] }));
    await expect(brief).toHaveValue(text);
    await brief.press('Enter');
    await expect(page).toHaveURL(/\/projects\/voice-typed-fixture$/);
    expect(submissions).toHaveLength(1);
    expect(submissions[0].title).toBe(text);
    expect(await page.evaluate(() => (window as any).promptWrites)).toContainEqual({ key: 'project_voice-typed-fixture_initial_prompt', value: text });
  });
}
