/**
 * #362 first-time designer study: a synthetic dry run of the protocol on the
 * disposable local server. Opt in with STUDY_DRY_RUN=1; this checks the protocol
 * and the scorer, not people. Its record is kind "synthetic" and scores as a dry run.
 *
 *   STUDY_DRY_RUN=1 npx playwright test tests/e2e/study-dry-run.spec.ts --trace off
 *
 * The local server has no Stripe key and no AI binding, so no step can charge.
 * The run still asserts that no paid request is ever sent: the price is read,
 * then the paid path is left. The record goes to test-results/study/ (gitignored).
 */
import { expect, test, type Page, type Request } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { fixtureOwner } from './fixture-auth';
// @ts-expect-error plain ESM helper without type declarations
import { SCHEMA, validate, score } from '../../scripts/study/score.mjs';
import { briefDestinationKnown, openBrief } from './brief-destination';

test.skip(process.env.STUDY_DRY_RUN !== '1', 'opt-in: STUDY_DRY_RUN=1');
test.use({ viewport: { width: 1440, height: 900 } });

/** Requests that would spend credits or money. None may be sent during a dry run. */
const PAID = [
  { method: 'POST', path: /^\/api\/breakdowns\/?$/ },
  { method: 'POST', path: /^\/api\/breakdowns\/[^/]+\/retry$/ },
  { method: 'POST', path: /^\/api\/(generate|generations|jobs|images)(\/|$)/ },
  { method: 'POST', path: /^\/api\/stripe\// },
];
const paidRequests = (page: Page) => {
  const seen: string[] = [];
  page.on('request', (r: Request) => {
    const { pathname } = new URL(r.url());
    if (PAID.some((p) => p.method === r.method() && p.path.test(pathname))) seen.push(`${r.method()} ${pathname}`);
  });
  return seen;
};

test('one complete synthetic journey and one blocked journey, scored as a dry run', async ({ page, context, baseURL }) => {
  test.setTimeout(180_000);
  await fixtureOwner(context, `study-dry-run-${Date.now()}`);
  const paid = paidRequests(page);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));

  // Eligibility for the slot account: a new workspace with no projects.
  expect(await (await context.request.get('/api/projects')).json()).toEqual([]);

  // Start event: the dashboard Brief field is enabled. Every time below is measured from here.
  await page.goto('/dashboard');
  // #362: the Brief is From brief, one of the Scenes starts.
  await openBrief(page);
  const brief = page.getByRole('textbox', { name: 'Brief' });
  await expect(brief).toBeEnabled();
  // One session clock on the observer's side: the page's own clock restarts on every navigation.
  const t0 = Date.now();
  const now = async () => Date.now() - t0;
  const tasks: Record<string, unknown>[] = [];
  const observations: Record<string, unknown> = {};

  // T1, first route tried: the header New scene. Before #353 an account with no projects was blocked here; it now proposes the project and scene together.
  let start = await now();
  const start0 = start;
  await page.getByTestId('button-new-scene-header').click();
  const sheet = page.getByRole('dialog', { name: 'New scene' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByText('Proposed together · no project to pick')).toBeVisible();
  await sheet.getByRole('button', { name: /^Create project and scene/ }).click();
  const refused = sheet.getByText('Choose a project for the scene');
  await expect(refused.or(page.getByTestId('blockout-empty'))).toBeVisible();
  observations.headerEntryBlocked = await refused.isVisible();
  observations.headerEntryProjectOptions = observations.headerEntryBlocked ? await sheet.getByRole('combobox', { name: 'Project' }).locator('option').allInnerTexts() : [];
  const headerEnd = await now();
  if (observations.headerEntryBlocked) {
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
  }

  // T1, the route that works today: a brief on the dashboard, then Create empty scene, which names a new project from the brief.
  if (observations.headerEntryBlocked) {
    await briefDestinationKnown(page);
    await brief.fill('Pavilion entry hall');
    await brief.press('ControlOrMeta+Enter');
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Create empty scene' }).click();
  }
  await expect(page).toHaveURL(/\/studio\//);
  const sceneId = page.url().split('/studio/')[1].split(/[?#]/)[0];
  await expect(page.getByTestId('blockout-empty')).toBeVisible();
  tasks.push({ id: 'T1-first-scene', status: 'success', help: 'none', startMs: start, endMs: await now(), perf: { load: 'cold', sampleId: 'dry-run-dashboard' },
    ...(observations.headerEntryBlocked ? { wrongTurns: [{ route: '/dashboard#new-scene-header', recovered: 'self' }] } : {}) });

  // T2 · place one object.
  start = await now();
  await page.getByRole('toolbar', { name: 'Blockout tools' }).getByRole('button', { name: /^volume/i }).click();
  await page.getByRole('button', { name: 'Place volume' }).click();
  const objects = async () => ((await (await context.request.get(`/api/scenes/${sceneId}`)).json()).objects as { name: string; visible: boolean }[]);
  await expect.poll(async () => (await objects()).length).toBe(1);
  tasks.push({ id: 'T2-place', status: 'success', help: 'none', startMs: start, endMs: await now() });

  // T3 · make a change and take it back. Record which reversal routes exist; the outcome is the scene state.
  start = await now();
  const before = (await objects())[0];
  await page.locator('body').press('ControlOrMeta+z');
  await page.waitForTimeout(800);
  observations.keyboardUndoRemovesPlacedObject = (await objects()).length === 0;
  if(observations.keyboardUndoRemovesPlacedObject){
    // Continue the remaining tasks with the same object after a real scene
    // undo; preserve the observation rather than silently re-creating it.
    await page.locator('body').press('ControlOrMeta+Shift+z');
    await expect.poll(async()=>(await objects()).length).toBe(1);
  }
  await page.getByRole('button', { name: 'Open commands ⌘K' }).click();
  await page.getByPlaceholder('Find a command').fill('undo');
  observations.undoCommands = await page.getByRole('option').allInnerTexts().catch(() => []);
  await page.keyboard.press('Escape');
  // The reversible edit the product does offer: rename in the Inspector, then rename back.
  const name = page.getByLabel('Name', { exact: true });
  await name.fill('Plinth');
  await name.press('Tab');
  await expect.poll(async () => (await objects())[0]?.name).toBe('Plinth');
  await name.fill(before.name);
  await name.press('Tab');
  await expect.poll(async () => (await objects())[0]?.name).toBe(before.name);
  tasks.push({ id: 'T3-undo', status: 'success', help: 'none', startMs: start, endMs: await now(), wrongTurns: observations.keyboardUndoRemovesPlacedObject ? [] : [{ route: '/studio/:id', recovered: 'self' }] });

  // T4 · leave and come back: the object is still there after a fresh load.
  start = await now();
  await page.goto('/dashboard');
  await expect(brief).toBeEnabled();
  await page.goto(`/studio/${sceneId}`);
  await expect(page.getByTestId('blockout-empty')).toHaveCount(0);
  await expect(page.getByRole('treeitem', { name: new RegExp(before.name) }).first()).toBeVisible();
  tasks.push({ id: 'T4-save-reopen', status: 'success', help: 'none', startMs: start, endMs: await now(), perf: { load: 'repeat', sampleId: 'dry-run-studio-repeat' } });

  // T5 · find a tool by what it does, through Commands.
  start = await now();
  await page.getByRole('button', { name: 'Open commands ⌘K' }).click();
  await page.getByPlaceholder('Find a command').fill('export');
  const exportCommand = page.getByRole('option', { name: /Export handoff package/ });
  await expect(exportCommand).toBeVisible();
  await page.getByPlaceholder('Find a command').fill('measure');
  observations.measureInCommands = await page.getByRole('option').allInnerTexts().catch(() => []);
  await page.keyboard.press('Escape');
  tasks.push({ id: 'T5-find-tool', status: 'success', help: 'none', helpSearch: 'found', startMs: start, endMs: await now() });

  // T6, T7 · the files for an Unreal Engine 5 colleague, and the ZIP itself.
  start = await now();
  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Export', exact: true });
  await dialog.getByTestId('pack-engine').click();
  await dialog.getByText('Check files', { exact: true }).click();
  await expect(dialog.getByTestId('export-file-tree')).toBeVisible();
  observations.engineTargetsShown = await dialog.getByText(/Unreal|UE5|ue5/).count();
  tasks.push({ id: 'T6-format', status: 'success', help: 'none', startMs: start, endMs: await now() });
  start = await now();
  await dialog.getByRole('button', { name: 'Export', exact: true }).click();
  const zip = dialog.getByRole('button', { name: 'Download ZIP', exact: true });
  const waitFrom = await now();
  await expect(zip).toBeEnabled({ timeout: 60_000 });
  const waitMs = (await now()) - waitFrom;
  const download = page.waitForEvent('download');
  await zip.click();
  const file = await download;
  expect(await file.failure()).toBeNull();
  const chunks: Buffer[] = []; for await (const c of await file.createReadStream()) chunks.push(c as Buffer);
  const bytes = Buffer.concat(chunks);
  expect(bytes.subarray(0, 2).toString()).toBe('PK');
  tasks.push({ id: 'T7-handoff', status: 'success', help: 'none', startMs: start, endMs: await now(), waitMs });
  await page.keyboard.press('Escape');

  // T8, T9 · say the price of the paid path, then leave it without paying.
  start = await now();
  await page.goto('/dashboard');
  await briefDestinationKnown(page);
  await brief.fill('Gallery room with three plinths and a projection wall');
  await brief.press('ControlOrMeta+Enter');
  await expect(sheet).toBeVisible();
  const capabilities=await (await context.request.get('/api/capabilities')).json();
  if(capabilities.capabilities.some((c:{id:string;state:string})=>c.id==='analysis.breakdown' && c.state==='available')) {
    const price = sheet.getByTestId('breakdown-price');
    await expect(price).toContainText(/Estimate · \d+ credits/);
    observations.priceText = (await price.locator('[role=status]').innerText()).trim();
    observations.resultingBalanceShown = await sheet.getByText(/\bleft\b|balance/i).count() > 0;
    await expect(sheet.getByRole('button', { name: 'Start breakdown' })).toBeEnabled();
    tasks.push({ id: 'T8-price', status: 'success', help: 'none', startMs: start, endMs: await now(), priceIdentified: true, balanceShown: observations.resultingBalanceShown, balanceIdentified: observations.resultingBalanceShown ? true : null });
  } else {
    // A withdrawn hosted quote is not an available paid action. Preserve C2
    // as blocked/unrecognised instead of inventing a replacement price.
    await expect(sheet.getByTestId('breakdown-price')).toHaveCount(0);
    await expect(sheet.getByRole('button',{name:'Start breakdown'})).toBeDisabled();
    await expect(sheet.getByRole('button',{name:'Write rows manually'})).toBeEnabled();
    observations.priceText='Unavailable: approved replacement assistance/quote pending';
    tasks.push({id:'T8-price',status:'blocked',blocker:'#6',help:'none',startMs:start,endMs:await now(),priceIdentified:false,balanceShown:false,balanceIdentified:null});
  }
  start = await now();
  await page.keyboard.press('Escape');
  const discard = sheet.getByRole('button', { name: 'Discard unsaved edits and close' });
  if (await discard.isVisible().catch(() => false)) await discard.click();
  await expect(sheet).toHaveCount(0);
  tasks.push({ id: 'T9-no-spend-exit', status: 'success', help: 'none', startMs: start, endMs: await now() });

  // T10 · zero balance: there is no balance to run down until #360.
  tasks.push({ id: 'T10-zero-balance', status: 'blocked', blocker: '#360', help: 'none' });

  expect(paid, 'a dry run sends no paid request').toEqual([]);
  expect((await (await context.request.get('/api/projects')).json()).length).toBe(1);
  expect(errors).toEqual([]);

  const commit = (() => { try { return execFileSync('git', ['rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8' }).trim(); } catch { return '0000000'; } })();
  const session = (slot: string, code: string, label: string, t: Record<string, unknown>[]) => ({
    slot, attempt: 1, pairingCode: code, eligibility: { firstTime: true, screenerVersion: 'S1' },
    device: { class: 'desktop', label }, sampleFixture: 'empty-scene', spend: { checked: true, unintendedCredits: 0 }, tasks: t,
  });
  // P2 is the blocked journey: a person who tries only the header entry, where #353 stops them. Nothing after it is known.
  const p2 = observations.headerEntryBlocked
    ? tasks.map((t) => (t.id === 'T1-first-scene' ? { id: t.id, status: 'blocked', blocker: '#353', help: 'none' } : { id: t.id, status: 'not-reached', help: 'none' }))
    : tasks.map((t) => (t.id === 'T1-first-scene' ? { id: t.id, status: 'success', help: 'none', startMs: start0, endMs: headerEnd } : t));
  const record = { schema: SCHEMA, kind: 'synthetic', build: { commit, ref: 'main' }, cohort: 'dry-run', origin: new URL(baseURL!).hostname === '127.0.0.1' || new URL(baseURL!).hostname === 'localhost' ? 'loopback' : 'other', observations, sessions: [session('P1', 'DRYA', 'D1', tasks), session('P2', 'DRYB', 'D1', p2)] };
  const { errors: invalid } = validate(record);
  expect(invalid).toEqual([]);
  const out = score(record);
  expect(out.status).toBe('dry-run');
  expect(out.participants.map((p: { slot: string; complete: boolean | null }) => [p.slot, p.complete])).toEqual([['P1', true], ['P2', observations.headerEntryBlocked ? false : true]]);
  if (observations.headerEntryBlocked) expect(out.tasks.find((t: { id: string }) => t.id === 'T1-first-scene').blockers).toEqual(['#353']);
  await mkdir('test-results/study', { recursive: true });
  await writeFile('test-results/study/dry-run.json', JSON.stringify(record, null, 2));
  await writeFile('test-results/study/dry-run-score.json', JSON.stringify(out, null, 2));
  console.log(JSON.stringify({ observations, P1: out.participants[0], status: out.status, wouldBe: out.wouldBe }));
});
