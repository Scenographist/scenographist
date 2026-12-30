import { recordedAssistance } from './recorded-assistance';
import { buildSync } from 'esbuild';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { authSlot, fixtureOwner } from './fixture-auth';
import { breakdownRequestFromDraft, type BriefDraft } from '../../shared/brief-draft';
import { briefDestinationKnown, openBrief } from './brief-destination';
import { readBrief } from './new-scene';

// #134 acceptance at the application boundary, without product UI (the First
// project frames await owner sign-off). The merged typed client
// (client/src/lib/brief-draft-client.ts) is bundled as-is and run inside real
// browser pages against the disposable local Worker, D1 and R2. Synthetic text
// and PNG-signed bytes only; no model or provider is called. Public design
// state IDs: 149.FP.{D|P}.{empty|partial|saved|interrupted}.
test.use({ screenshot: 'off', trace: 'off' });

const clientBundle = buildSync({
  entryPoints: ['client/src/lib/brief-draft-client.ts'],
  bundle: true, format: 'iife', globalName: 'BriefDraftClient', platform: 'browser', write: false,
}).outputFiles[0].text + '\nwindow.BriefDraftClient = BriefDraftClient;';

const BRIEF = 'A touring exhibition hall with three rooms, a projection wall, an entry desk and a step-free exit route';
const FIELDS = { audience: 'Families, 200 at a time', units: 'ft', dwell: '20 minutes', access: 'Step-free route throughout', deliverables: 'Plan and AV schedule' };
const png = (marker: string) => [...Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`synthetic ${marker}`)])];

type Result = { kind: string; draft?: BriefDraft; current?: BriefDraft | null; replayed?: boolean; mutationId?: string };

async function openClient(context: BrowserContext) {
  await context.addInitScript({ content: clientBundle });
  const page = await context.newPage();
  await page.goto('/dashboard');
  await expect.poll(() => page.evaluate(() => typeof (window as any).BriefDraftClient)).toBe('object');
  return page;
}
async function newProject(context: BrowserContext, title: string) {
  const res = await context.request.post('/api/projects', { data: { title, category: 'stage-design', chatType: 'concept' } });
  expect(res.status()).toBe(201);
  return ((await res.json()) as { id: string }).id;
}
/** An upload through the browser, as the New scene sheet sends it. */
const uploadAsset = (page: Page, bytes: number[]) => page.evaluate(async (b) => {
  const res = await fetch('/api/assets', { method: 'POST', body: new Uint8Array(b), headers: { 'Content-Type': 'image/png' }, credentials: 'include' });
  if (res.status !== 201) throw new Error(`upload ${res.status}`);
  return ((await res.json()) as { key: string }).key;
}, bytes);
const save = (page: Page, projectId: string, base: number, content: unknown, mutationId?: string) =>
  page.evaluate(([p, b, c, m]) => (window as any).BriefDraftClient.saveBriefDraft(p, b, c, m ?? undefined), [projectId, base, content, mutationId ?? null] as const) as Promise<Result>;
const load = (page: Page, projectId: string) =>
  page.evaluate((p) => (window as any).BriefDraftClient.loadBriefDraft(p), projectId) as Promise<BriefDraft | null>;

test('a draft with two image references and every optional field survives a browser restart mid-upload (149.FP.*.interrupted → saved)', { tag: '@portable-browser' }, async ({ browser }) => {
  const first = await browser.newContext();
  await fixtureOwner(first, 'brief-draft-restart');
  const projectId = await newProject(first, 'Restart recovery');
  const page = await openClient(first);

  // The first reference uploads; the second is cut off before the Worker.
  const firstKey = await uploadAsset(page, png('first'));
  await page.route('**/api/assets', (route) => route.abort('connectionreset'), { times: 1 });
  await expect(uploadAsset(page, png('second'))).rejects.toThrow();
  const saved = await save(page, projectId, 0, {
    brief: BRIEF, discipline: 'stage', references: [{ kind: 'asset', key: firstKey }],
    fixedDimensions: { width: 24, depth: 16, height: 6 }, fields: FIELDS,
  });
  expect(saved).toMatchObject({ kind: 'saved', replayed: false, draft: { version: 1 } });

  // Browser restart: nothing survives but the persisted session cookie.
  const session = await first.storageState();
  await first.close();
  const restarted = await browser.newContext({ storageState: session });
  const again = await openClient(restarted);
  const reopened = (await load(again, projectId))!;
  expect(reopened).toMatchObject({
    version: 1, brief: BRIEF, discipline: 'stage', fixedDimensions: { width: 24, depth: 16, height: 6 }, fields: FIELDS,
    references: [{ ref: { kind: 'asset', key: firstKey }, status: 'ready', key: firstKey }],
  });

  // Retry only the missing reference, then save both over the reopened version.
  const secondKey = await uploadAsset(again, png('second'));
  const both = await save(again, projectId, reopened.version, {
    brief: reopened.brief, discipline: reopened.discipline, fixedDimensions: reopened.fixedDimensions, fields: reopened.fields,
    references: [...reopened.references.map((r) => r.ref), { kind: 'asset', key: secondKey }],
  });
  expect(both).toMatchObject({ kind: 'saved', draft: { version: 2 } });

  // A second restart reopens both references ready, in order, and every field.
  const later = await browser.newContext({ storageState: await restarted.storageState() });
  await restarted.close();
  const final = (await load(await openClient(later), projectId))!;
  expect(final.references.map((r) => [r.key, r.status])).toEqual([[firstKey, 'ready'], [secondKey, 'ready']]);
  expect(final.fields).toEqual(FIELDS);
  expect(breakdownRequestFromDraft(final)).toEqual({
    projectId, brief: BRIEF, discipline: 'stage', referenceKeys: [firstKey, secondKey], fixedDimensions: { width: 24, depth: 16, height: 6 },
  });
  await later.close();
});

test('a draft with every optional field empty submits the exact body today\'s New scene sheet sends (149.FP.*.empty)', async ({ page, context }) => {
  await fixtureOwner(context, 'brief-draft-empty');
  await context.addInitScript({ content: clientBundle });
  // Capture the real sheet's request without letting it reach a model.
  let sent: string | null = null;
  await recordedAssistance(page);
  await page.route('**/api/breakdowns', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    sent = route.request().postData();
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'synthetic: not sent to a model' }) });
  });
  await page.goto('/dashboard');
  await briefDestinationKnown(page);
  await page.getByRole('textbox', { name: 'Brief' }).fill(BRIEF);
  // Ctrl/⌘+Enter on the dashboard opens the free review; its paid button sends the brief.
  await page.getByRole('textbox', { name: 'Brief' }).press('ControlOrMeta+Enter');
  await readBrief(page);
  await expect.poll(() => sent).not.toBeNull();
  // The price on the button and the id of this press are the person's agreement, not part of the brief.
  const { prices, operationId, ...today } = JSON.parse(sent!) as { projectId: string; prices: unknown; operationId: unknown };
  expect(prices).toEqual([{ credits: expect.any(Number), provider: expect.any(String) }]);
  expect(operationId).toEqual(expect.any(String));

  // The same brief saved as a draft with blank optional fields, then reopened.
  const saved = await save(page, today.projectId, 0, {
    brief: BRIEF, discipline: 'stage', references: [], fields: { audience: '', dwell: '   ', access: '', deliverables: '' },
  });
  expect(saved.kind).toBe('saved');
  const draft = (await load(page, today.projectId))!;
  expect(draft.fields).toEqual({});
  expect(JSON.stringify(breakdownRequestFromDraft(draft))).toBe(JSON.stringify(today));
});

test('a stale tab is refused with the other tab\'s draft and nothing is overwritten', async ({ context }) => {
  await fixtureOwner(context, 'brief-draft-stale');
  const projectId = await newProject(context, 'Stale tab');
  const tabA = await openClient(context);
  const tabB = await context.newPage();
  await tabB.goto('/dashboard');
  const base = { discipline: 'stage', references: [], fields: {} };
  expect((await save(tabA, projectId, 0, { ...base, brief: `${BRIEF}.` })).kind).toBe('saved');
  // Both tabs open version 1; tab A saves first.
  const [a1, b1] = [await load(tabA, projectId), await load(tabB, projectId)];
  expect([a1!.version, b1!.version]).toEqual([1, 1]);
  expect((await save(tabA, projectId, 1, { ...base, brief: `${BRIEF} (tab A).` })).kind).toBe('saved');
  const stale = await save(tabB, projectId, 1, { ...base, brief: `${BRIEF} (tab B).` });
  expect(stale).toMatchObject({ kind: 'conflict', current: { version: 2, brief: `${BRIEF} (tab A).` } });
  expect((await load(tabA, projectId))!.brief).toBe(`${BRIEF} (tab A).`);
  // Tab B can save once it rebases on the current version.
  expect(await save(tabB, projectId, stale.current!.version, { ...base, brief: `${BRIEF} (tab B, rebased).` }))
    .toMatchObject({ kind: 'saved', draft: { version: 3 } });
  // A discard from a tab still on version 2 is refused too.
  expect(await tabA.evaluate((p) => (window as any).BriefDraftClient.discardBriefDraft(p, 2), projectId)).toBe(false);
  expect((await load(tabA, projectId))!.version).toBe(3);
});

test('a save whose response is lost after the Worker commits is retried once, not twice', async ({ context }) => {
  await fixtureOwner(context, 'brief-draft-lost-ack');
  const projectId = await newProject(context, 'Lost acknowledgement');
  const page = await openClient(context);
  const endpoint = new RegExp(`/api/projects/${projectId}/brief-draft(\\?.*)?$`);
  let committed = 0;
  await page.route(endpoint, async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    // The actual local Worker writes R2, then the browser loses the response.
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    committed++;
    await route.abort('connectionreset');
  }, { times: 1 });
  const content = { brief: BRIEF, discipline: 'stage', references: [], fields: { audience: 'Families' } };
  const lost = await save(page, projectId, 0, content);
  expect(lost.kind).toBe('uncertain');
  expect(committed).toBe(1);
  const retry = await save(page, projectId, 0, content, lost.mutationId);
  expect(retry).toMatchObject({ kind: 'saved', replayed: true, draft: { version: 1, fields: { audience: 'Families' } } });
  expect((await load(page, projectId))!.version).toBe(1);

  // A discard whose response is lost is also safe to retry.
  await page.route(endpoint, async (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    expect((await route.fetch()).status()).toBe(204);
    await route.abort('connectionreset');
  }, { times: 1 });
  await expect(page.evaluate((p) => (window as any).BriefDraftClient.discardBriefDraft(p, 1), projectId)).rejects.toThrow();
  expect(await page.evaluate((p) => (window as any).BriefDraftClient.discardBriefDraft(p, 1), projectId)).toBe(true);
  expect(await load(page, projectId)).toBeNull();
});

// #134: one draft, first saved in an existing project, followed through the
// running application: a second tab, the dashboard Brief's project selector,
// the sidebar's Sign Out and the login page, and recovery after one of two
// uploads is cut off. The draft never leaves its original project, a replayed
// save applies once, and the completed reference lands in that project.
test('a draft keeps its project across tabs, project switching and sign-out/sign-in, then completes its interrupted reference', async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext();
  const email = `brief-draft-nav-${crypto.randomUUID()}@example.test`, password = 'test-password-123';
  await authSlot(); // the local edge's auth pacing, shared with fixtureOwner across workers (#460)
  expect((await context.request.post('/api/auth/register', { data: { email, password } })).status()).toBe(201);
  const original = await newProject(context, 'Original project');
  const other = await newProject(context, 'Other project');
  // Draft requests per tab, to show what the shipped UI sends on its own.
  const draftCalls = new Map<Page, number>();
  const countDrafts = (page: Page) => { draftCalls.set(page, 0); page.on('request', (r) => { if (r.url().includes('/brief-draft')) draftCalls.set(page, draftCalls.get(page)! + 1); }); };

  // Tab one: the shipped Brief, typed with the original project selected.
  const tabA = await openClient(context);
  countDrafts(tabA);
  await openBrief(tabA);
  const briefA = tabA.getByRole('region', { name: 'Brief' });
  await briefA.getByRole('combobox', { name: 'Project' }).selectOption(original);
  await briefA.getByRole('textbox', { name: 'Brief' }).fill(BRIEF);
  await tabA.waitForTimeout(1_500);
  expect(draftCalls.get(tabA)).toBe(0); // typing with a project chosen saves nothing

  // One of two references uploads; the second is cut off before the Worker.
  const firstKey = await uploadAsset(tabA, png('nav first'));
  await tabA.route('**/api/assets', (route) => route.abort('connectionreset'), { times: 1 });
  await expect(uploadAsset(tabA, png('nav second'))).rejects.toThrow();
  const content = { brief: BRIEF, discipline: 'stage', references: [{ kind: 'asset', key: firstKey }], fixedDimensions: { width: 24, depth: 16, height: 6 }, fields: FIELDS };
  const mutationId = 'nav-draft-first-save';
  expect(await save(tabA, original, 0, content, mutationId)).toMatchObject({ kind: 'saved', replayed: false, draft: { projectId: original, version: 1 } });

  // Tab two switches the Brief to the other project: it has no draft, and a
  // draft saved there stays there.
  const tabB = await context.newPage();
  countDrafts(tabB);
  await tabB.goto('/dashboard');
  await openBrief(tabB);
  const briefB = tabB.getByRole('region', { name: 'Brief' });
  // #514: a tab restores what this account typed on this device, and still
  // nothing from the server draft (no draft request, checked below).
  await expect(briefB.getByRole('textbox', { name: 'Brief' })).toHaveValue(BRIEF);
  await expect(briefB.getByRole('combobox', { name: 'Project' })).toHaveValue(original);
  await briefB.getByRole('combobox', { name: 'Project' }).selectOption(other);
  await tabB.waitForTimeout(1_000);
  expect(draftCalls.get(tabB)).toBe(0); // switching projects loads nothing
  expect(await load(tabB, other)).toBeNull();
  expect(await save(tabB, other, 0, { brief: 'A second room', discipline: null, references: [], fields: {} })).toMatchObject({ kind: 'saved', draft: { projectId: other, version: 1 } });
  await briefB.getByRole('combobox', { name: 'Project' }).selectOption(original);
  expect(await load(tabB, original)).toMatchObject({ projectId: original, version: 1, brief: BRIEF, references: [{ key: firstKey, status: 'ready' }] });

  // Sign out from More › Account (#149, formerly the sidebar) in tab two: tab one's session is gone too.
  await tabB.getByTestId('button-more').click();
  await tabB.getByTestId('menu-signout').click();
  await expect(tabB).toHaveURL(/\/$/);
  const status = () => tabA.evaluate((p) => fetch(`/api/projects/${p}/brief-draft`, { credentials: 'include' }).then((r) => r.status), original);
  expect(await status()).toBe(401);
  expect(await save(tabA, original, 1, { ...content, brief: `${BRIEF}, signed out` })).toMatchObject({ kind: 'refused', status: 401 });

  // Sign back in through the login page.
  await tabB.goto('/login');
  await tabB.getByTestId('button-login-email').click();
  await tabB.getByTestId('input-email').fill(email);
  await tabB.getByTestId('input-password').fill(password);
  await tabB.getByTestId('button-submit-email').click();
  await expect(tabB).toHaveURL(/\/dashboard$/);
  expect(await status()).toBe(200);

  // The signed-out save never landed; replaying the first save applies once.
  expect(await load(tabA, original)).toMatchObject({ projectId: original, version: 1, brief: BRIEF });
  expect(await save(tabA, original, 0, content, mutationId)).toMatchObject({ kind: 'saved', replayed: true, draft: { projectId: original, version: 1 } });

  // Complete the interrupted reference over the recovered version.
  const recovered = (await load(tabA, original))!;
  const secondKey = await uploadAsset(tabA, png('nav second'));
  expect(await save(tabA, original, recovered.version, { ...content, references: [...recovered.references.map((r) => r.ref), { kind: 'asset', key: secondKey }] }))
    .toMatchObject({ kind: 'saved', draft: { projectId: original, version: 2 } });
  const final = (await load(tabB, original))!;
  expect(final.references.map((r) => [r.key, r.status])).toEqual([[firstKey, 'ready'], [secondKey, 'ready']]);
  expect(breakdownRequestFromDraft(final)).toEqual({ projectId: original, brief: BRIEF, discipline: 'stage', referenceKeys: [firstKey, secondKey], fixedDimensions: { width: 24, depth: 16, height: 6 } });
  expect(await load(tabB, other)).toMatchObject({ projectId: other, version: 1, brief: 'A second room', references: [] });

  // First unwired UI interaction, recorded above: typing in the shipped Brief
  // with a project chosen saves nothing, and switching projects loads nothing.
  // The dashboard reopens with the text this device kept (#514), beside a saved
  // two-reference draft that it neither loads nor changes.
  const calls = draftCalls.get(tabA);
  await tabA.reload();
  await openBrief(tabA);
  await expect(tabA.getByRole('region', { name: 'Brief' }).getByRole('textbox', { name: 'Brief' })).toHaveValue(BRIEF);
  expect(draftCalls.get(tabA)).toBe(calls);
  await context.close();
});

// #134 lifecycle through the typed client in two tabs: a lost acknowledgement,
// a discard, a fresh draft and a project switch. A stale tab's save or discard
// never erases an acknowledged edit, and no draft text crosses projects.
test('after a discard and a fresh draft, a stale tab cannot erase an acknowledged edit or reach another project', async ({ context }) => {
  await fixtureOwner(context, 'brief-draft-lifecycle');
  const first = await newProject(context, 'Lifecycle first');
  const second = await newProject(context, 'Lifecycle second');
  const tabA = await openClient(context);
  const tabB = await context.newPage();
  await tabB.goto('/dashboard');
  const discard = (page: Page, p: string, v: number) => page.evaluate(([id, version]) => (window as any).BriefDraftClient.discardBriefDraft(id, version), [p, v] as const) as Promise<boolean>;
  const draft = (brief: string) => ({ brief, discipline: 'stage', references: [], fields: { audience: 'Synthetic audience' } });

  expect(await save(tabA, first, 0, draft('Original'))).toMatchObject({ kind: 'saved', draft: { version: 1 } });
  expect((await load(tabB, first))!.version).toBe(1); // tab B now holds version 1

  // Tab A's edit commits but its response is lost; the retry replays it once.
  const endpoint = new RegExp(`/api/projects/${first}/brief-draft(\\?.*)?$`);
  await tabA.route(endpoint, async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    expect((await route.fetch()).status()).toBe(200);
    await route.abort('connectionreset');
  }, { times: 1 });
  const lost = await save(tabA, first, 1, draft('Acknowledged edit'));
  expect(lost.kind).toBe('uncertain');
  expect(await save(tabA, first, 1, draft('Acknowledged edit'), lost.mutationId)).toMatchObject({ kind: 'saved', replayed: true, draft: { version: 2 } });

  // Tab B, still on version 1, can neither discard nor overwrite the edit.
  expect(await discard(tabB, first, 1)).toBe(false);
  expect(await save(tabB, first, 1, draft('Stale tab B'))).toMatchObject({ kind: 'conflict', current: { version: 2, brief: 'Acknowledged edit' } });
  expect((await load(tabB, first))!.brief).toBe('Acknowledged edit');

  // Tab A discards and starts again: the fresh draft does not reuse version 1 or 2.
  expect(await discard(tabA, first, 2)).toBe(true);
  expect(await load(tabA, first)).toBeNull();
  const fresh = await save(tabA, first, 0, draft('Fresh after discard'));
  expect(fresh).toMatchObject({ kind: 'saved', replayed: false, draft: { version: 4 } });
  // Tab B's earlier versions are now all stale.
  for (const v of [1, 2]) {
    expect(await save(tabB, first, v, draft(`Stale from version ${v}`))).toMatchObject({ kind: 'conflict', current: { version: 4, brief: 'Fresh after discard' } });
    expect(await discard(tabB, first, v)).toBe(false);
  }

  // Tab B switches to the second project: its own version 1, untouched by the first project's tabs.
  expect(await load(tabB, second)).toBeNull();
  expect(await save(tabB, second, 0, draft('Second project only'))).toMatchObject({ kind: 'saved', draft: { projectId: second, version: 1 } });
  expect(await discard(tabA, first, 1)).toBe(false); // a stale discard on the first project
  expect(await load(tabA, second)).toMatchObject({ projectId: second, version: 1, brief: 'Second project only' });
  expect(await load(tabB, first)).toMatchObject({ projectId: first, version: 4, brief: 'Fresh after discard' });
});

// #134: the designer switches project while a save to the first project is
// still in flight. The second project never reads the first one's text, and
// the held save lands only in its own project.
test('a save in flight for one project never shows in a project switched to meanwhile', async ({ context }) => {
  await fixtureOwner(context, 'brief-draft-switch-inflight');
  const first = await newProject(context, 'In-flight first');
  const second = await newProject(context, 'In-flight second');
  const page = await openClient(context);
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  await page.route(new RegExp(`/api/projects/${first}/brief-draft$`), async (route) => {
    if (route.request().method() !== 'PUT') return route.fallback();
    await held; await route.continue();
  }, { times: 1 });
  const content = (brief: string) => ({ brief, discipline: 'stage', references: [], fields: { audience: 'Synthetic audience' }, fixedDimensions: { width: 12, depth: 8, height: 4 } });
  const pending = save(page, first, 0, content('First project, in flight'));
  // Switched to the second project while the first save is held.
  expect(await load(page, second)).toBeNull();
  expect(await save(page, second, 0, content('Second project'))).toMatchObject({ kind: 'saved', draft: { projectId: second, version: 1, brief: 'Second project' } });
  expect(await load(page, first)).toBeNull(); // nothing landed yet
  release();
  expect(await pending).toMatchObject({ kind: 'saved', draft: { projectId: first, version: 1, brief: 'First project, in flight' } });
  expect(await load(page, second)).toMatchObject({ projectId: second, version: 1, brief: 'Second project', fixedDimensions: { width: 12, depth: 8, height: 4 } });
  expect(await load(page, first)).toMatchObject({ projectId: first, version: 1, brief: 'First project, in flight', fields: { audience: 'Synthetic audience' } });
});
