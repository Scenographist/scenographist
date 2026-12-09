import { buildSync } from 'esbuild';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { fixtureOwner } from './fixture-auth';
import { breakdownRequestFromDraft, type BriefDraft } from '../../shared/brief-draft';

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

test('a draft with two image references and every optional field survives a browser restart mid-upload (149.FP.*.interrupted → saved)', async ({ browser }) => {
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
  await page.route('**/api/breakdowns', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    sent = route.request().postData();
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'synthetic: not sent to a model' }) });
  });
  await page.goto('/dashboard');
  await page.getByRole('textbox', { name: 'Brief' }).fill(BRIEF);
  // Ctrl/⌘+Enter on the dashboard opens New scene and starts the breakdown.
  await page.getByRole('textbox', { name: 'Brief' }).press('ControlOrMeta+Enter');
  await expect.poll(() => sent).not.toBeNull();
  const today = JSON.parse(sent!) as { projectId: string };

  // The same brief saved as a draft with blank optional fields, then reopened.
  const saved = await save(page, today.projectId, 0, {
    brief: BRIEF, discipline: 'stage', references: [], fields: { audience: '', dwell: '   ', access: '', deliverables: '' },
  });
  expect(saved.kind).toBe('saved');
  const draft = (await load(page, today.projectId))!;
  expect(draft.fields).toEqual({});
  expect(JSON.stringify(breakdownRequestFromDraft(draft))).toBe(sent);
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
