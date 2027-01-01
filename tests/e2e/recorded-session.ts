import type { BrowserContext, Page } from '@playwright/test';
import type { Scene } from '../../shared/scene';

/** Answers in a session with rows that the fixed rules never give, such as several at once. Only the answer is
 * recorded: the session is real, and Apply commits the recorded calls through the scene's own route. */
export async function recordAnswers(page: Page, context: BrowserContext, rows: () => object[]) {
  const sceneId = () => new URL(page.url()).pathname.split('/')[2];
  const read = async () => await (await context.request.get(`/api/scenes/${sceneId()}`)).json() as Scene;
  type Waiting = { id: string; words: string; calls: object[] };
  let waiting: Waiting | null = null, last: Waiting | null = null, lose = false;
  await page.route(/\/api\/sessions\/[^/?]+$/, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), proposal: waiting } });
  });
  await page.route('**/api/sessions/*/ask', async (route) => {
    const { text, mentions, selection } = route.request().postDataJSON() as { text: string; mentions: string[]; selection: string[] };
    const [first, ...more] = rows() as { kind: string; candidates?: { id: string }[]; call?: object }[], { revision } = await read();
    const answer = { seq: 2, id: 'recorded', role: 'assistant', createdAt: new Date().toISOString(), files: [], operationId: null };
    if (first.kind === 'choice') return route.fulfill({ json: { answer: { ...answer, text: 'Which one?', event: { kind: 'question' }, refs: first.candidates!.map(({ id }) => ({ kind: 'object', id, sceneId: sceneId() })) }, waiting: null } });
    waiting = last = { id: crypto.randomUUID(), words: text, calls: [first, ...more].filter((r) => r.kind === 'operation').map((r) => r.call!) };
    return route.fulfill({ json: { answer: { ...answer, text: 'Recorded', refs: [], event: { kind: 'proposal', proposalId: waiting.id, outcome: null } },
      waiting: { proposal: { ...waiting, sceneId: sceneId(), baseRevision: revision, mentions, selection, reader: 'rules', createdAt: answer.createdAt }, check: { answer: 'same', revision, message: null, rows: [first, ...more] } } } });
  });
  await page.route('**/api/sessions/*/proposal/apply', async (route) => {
    const { proposalId, revision } = route.request().postDataJSON() as { proposalId: string; revision: number };
    const reply = await context.request.post(`/api/scenes/${sceneId()}/commands/apply`, { data: { instruction: last!.words, calls: last!.calls, guard: { operationId: proposalId, baseRevision: revision } } });
    if (reply.ok()) waiting = null;
    if (lose) { lose = false; return route.abort(); }
    await route.fulfill({ status: reply.status(), json: reply.ok() ? { applied: await reply.json() } : await reply.json() });
  });
  await page.route('**/api/sessions/*/proposal/reject', async (route) => { waiting = null; await route.fulfill({ json: { session: {} } }); });
  return { loseNextApply: () => { lose = true; } };
}
