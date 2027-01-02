/**
 * Asking, checking and applying in a work session (#1368). Requests are read by
 * the fixed rules: no model runs and nothing is charged. The question, the
 * answer and the waiting proposal are saved in the session, so the same request
 * sent again after a lost answer gets the saved result.
 */
import type { ToolCall } from "../../shared/scene-tools";
import type { Env } from "../env";
import { ApiError } from "../lib/errors";
import { now } from "../lib/ids";
import { ownedScene } from "./scene";
import { recheckProposal, type ProposalRecheck } from "./proposalRecheck";
import { appliedCommand, applyCommand, changeName, proposeByRules, sceneLog, sessionCommandId, type AppliedCommand } from "./sceneCommands";
import { answerQuestion, QUESTIONS } from "./sceneAnswers";
import { WorkSessions } from "./sessions";
import { readScene } from "./takes";
import type { AskInput } from "../../shared/session-api";
import type { Scene } from "../../shared/scene";
import { SessionError, type Finish, type NewMessage, type Session, type SessionMessage, type SessionProposal, type SessionRef } from "../../shared/sessions";

export interface CheckedProposal { proposal: SessionProposal; check: ProposalRecheck }
export interface SessionAnswer {
  question: SessionMessage;
  /** Null while another request is still reading the same question. */
  answer: SessionMessage | null;
  /** The proposal this answer made, while it waits. */
  waiting: CheckedProposal | null;
}

const NO_SCENE = "This session has no scene, so nothing can be asked or applied here.";
const SCENE_DELETED = "The scene of this session is in Recently deleted. Restore it first.";
const NOT_WAITING = "This proposal no longer waits for a decision.";
const ALREADY_APPLIED = "This change was already applied.";
const MOVED = "The scene changed since this was checked. Check the proposal again.";

const isLive = (env: Env, userId: string, sceneId: string) => ownedScene(env.DB, sceneId, userId).then(() => true, (e) => {
  if (e instanceof ApiError && e.status === 404) return false;
  throw e;
});
async function sceneOf(env: Env, userId: string, { sceneId }: Session): Promise<string> {
  if (sceneId === null) throw new ApiError(409, NO_SCENE);
  if (!(await isLive(env, userId, sceneId))) throw new ApiError(409, SCENE_DELETED);
  return sceneId;
}
const recheck = (env: Env, userId: string, { sceneId, words, mentions, selection, calls, reader, baseRevision }: SessionProposal) =>
  recheckProposal(env, userId, sceneId, { instruction: words, mentions, selection, calls, reader, baseRevision });

/** What the rules make of a question, as the message that answers it. A change comes first, as in the command rail. */
async function read(env: Env, userId: string, sessionId: string, scene: Scene, input: AskInput, attempt: string): Promise<Finish> {
  const { text, mentions, selection } = input;
  const { rows, message, reason, examples } = proposeByRules(scene, { instruction: text, mentions, selection });
  const [row] = rows;
  const say = (answer: string, more: { refs?: SessionRef[]; question?: boolean; event?: NewMessage["event"]; proposal?: SessionProposal } = {}): Finish => ({
    outcome: "succeeded", usage: {}, ...(more.proposal ? { proposal: more.proposal } : {}),
    message: { id: `answer-${attempt}`, role: "assistant", text: answer, refs: more.refs ?? [], files: [], ...(more.question ? { event: { kind: "question" as const } } : more.event ? { event: more.event } : {}) },
  });
  // The session proposal recheck is single-row; do not silently apply only the first of several edits.
  if (rows.length > 1) return say("Ask for one change at a time in a session.", { question: true });
  if (!row) {
    const known = await answerQuestion(env, userId, sessionId, scene, input, { reason, examples });
    const { answer, ask = [], question, read: from } = known ?? { answer: reason === "not-read" ? `${message} ${QUESTIONS}` : message!, ask: examples, question: reason !== "not-read" };
    return say([answer, ...ask.map((example) => `"${example}"`)].join("\n"), { question, event: from && { kind: "answer", sceneId: scene.id, revision: scene.revision, ...from } });
  }
  // The objects to choose from are the message's refs. The answer comes back in `mentions`.
  if (row.kind === "choice") {
    const names = [...new Set(row.candidates.map((c) => c.name))];
    return say(names.length > 1 ? `Which one: ${names.join(", ")}?` : `Several objects are called ${names[0]}. Which one?`, {
      question: true, refs: row.candidates.map((c) => ({ kind: "object", id: c.id, sceneId: scene.id })),
    });
  }
  if (row.kind === "blocked") return say(row.reason);
  if (!row.changes.length) return say(`${row.objectName} is already like that.`);
  return say(changeName([row]), {
    proposal: { id: crypto.randomUUID(), sceneId: scene.id, baseRevision: scene.revision, words: text, mentions, selection, calls: [row.call as ToolCall], reader: "rules", createdAt: now() },
  });
}

export async function askInSession(env: Env, userId: string, sessionId: string, input: AskInput): Promise<SessionAnswer> {
  const store = new WorkSessions(env), { operationId } = input;
  const sceneId = await sceneOf(env, userId, await store.get(userId, sessionId));
  // Before a new proposal can take its place: only the waiting one leads to a change that was not recorded.
  const before = await store.proposal(userId, sessionId), applied = before && await earlier(env, userId, sessionId, sceneId, before.id, before);
  if (applied) await settleApplied(store, userId, sessionId, before.id, applied);
  const scene = await readScene(env, userId, sceneId);
  // New each time, so a late result of an earlier request is told apart (docs/sessions.md, "Asking again").
  const attempt = crypto.randomUUID();
  const question = await store.begin(userId, sessionId, { operationId, kind: "reply", startedAt: now(), baseRevision: scene.revision, attempt, queued: true }, {
    id: `question-${operationId}`, role: "user", text: input.text, refs: input.mentions.map((id) => ({ kind: "object", id, sceneId })),
  });
  // Not when another request already does the work, when it is answered, or when the person cancelled it by now.
  if (await store.start(userId, sessionId, operationId, attempt)) {
    let result: Finish;
    try {
      result = await read(env, userId, sessionId, scene, input, attempt);
    } catch (error) {
      await store.finish(userId, sessionId, operationId, { outcome: "failed" }, attempt);
      throw error;
    }
    await store.finish(userId, sessionId, operationId, result, attempt);
  }
  const [last] = await store.messages(userId, sessionId, { limit: 1, operationId });
  if (last.role === "user") {
    const [{ state }] = await store.turns(userId, sessionId, [operationId]);
    if (state === "queued" || state === "running") return { question, answer: null, waiting: null };
    if (state === "cancelled") throw new ApiError(409, "This question was cancelled. Ask it as a new one.", { turn: state });
    throw new ApiError(409, "This question was not answered. Ask it again.", { turn: state });
  }
  const { event } = last;
  const proposal = event?.kind === "proposal" && event.outcome === null ? await store.proposal(userId, sessionId) : null;
  return { question, answer: last, waiting: proposal && { proposal, check: await recheck(env, userId, proposal) } };
}

/**
 * What an earlier request applied for this proposal, or null. With `waiting`, also
 * a change that reached the scene and was not recorded: that is completed here, so
 * the same words are not read a second time on top of it.
 */
async function earlier(env: Env, userId: string, sessionId: string, sceneId: string, proposalId: string, waiting: SessionProposal | null) {
  const commandId = await sessionCommandId(userId, sceneId, sessionId, proposalId);
  const recorded = await appliedCommand(env, userId, commandId);
  if (recorded || !waiting) return recorded;
  const entry = (await sceneLog(env, userId, sceneId, waiting.baseRevision)).find((e) => e.commandId === commandId);
  if (!entry) return null;
  const baseRevision = entry.revision - 1;
  // After a later check the words may have given other calls than the saved ones, so those must not describe it.
  return applyCommand(env, userId, sceneId, { sessionId, guard: { operationId: proposalId, baseRevision }, calls: baseRevision === waiting.baseRevision ? waiting.calls : [] });
}
/** Notes in the session what the scene already did. Repeating it changes nothing. */
async function settleApplied(store: WorkSessions, userId: string, sessionId: string, proposalId: string, { command, takeId, takeName }: AppliedCommand): Promise<Session> {
  try {
    return await store.settleProposal(userId, sessionId, proposalId, "applied", {
      id: `applied-${command.id}`, role: "assistant", text: `Applied: ${takeName ?? command.instruction}`,
      refs: takeId ? [{ kind: "take", id: takeId, sceneId: command.sceneId }] : [], event: { kind: "applied", proposalId, commandId: command.id },
    });
  } catch (error) {
    // Archived from elsewhere in the meantime. The scene did change, so this is not reported as a failure.
    if (error instanceof SessionError && error.problem !== "not-found") return store.get(userId, sessionId);
    throw error;
  }
}

export async function recheckInSession(env: Env, userId: string, sessionId: string, proposalId: string): Promise<CheckedProposal> {
  const store = new WorkSessions(env), sceneId = await sceneOf(env, userId, await store.get(userId, sessionId));
  const proposal = await store.proposal(userId, sessionId);
  if (proposal?.id !== proposalId) throw new ApiError(409, NOT_WAITING);
  const applied = await earlier(env, userId, sessionId, sceneId, proposalId, proposal);
  if (applied) {
    await settleApplied(store, userId, sessionId, proposalId, applied);
    throw new ApiError(409, ALREADY_APPLIED);
  }
  return { proposal, check: await recheck(env, userId, proposal) };
}

export async function applyInSession(env: Env, userId: string, sessionId: string, proposalId: string, revision: number): Promise<{ session: Session; applied: AppliedCommand }> {
  const store = new WorkSessions(env), session = await store.get(userId, sessionId);
  // Before the scene is touched: an archived session could not record it.
  if (session.state === "archived") throw new SessionError("archived");
  const sceneId = await sceneOf(env, userId, session), saved = await store.proposal(userId, sessionId);
  const waiting = saved?.id === proposalId ? saved : null;
  let applied = await earlier(env, userId, sessionId, sceneId, proposalId, waiting);
  if (!applied) {
    if (!waiting) throw new ApiError(409, NOT_WAITING);
    let { calls } = waiting;
    if (revision !== waiting.baseRevision) {
      // The person saw the check of a later revision. The same scene gives the same check here.
      const check = await recheck(env, userId, waiting);
      if (check.revision !== revision) throw new ApiError(409, MOVED, { revision: check.revision });
      if (check.message !== null) throw new ApiError(409, check.message);
      calls = check.rows.flatMap((row) => (row.kind === "operation" ? [row.call as ToolCall] : []));
    }
    applied = await applyCommand(env, userId, sceneId, { sessionId, calls, guard: { operationId: proposalId, baseRevision: revision } });
  }
  return { session: await settleApplied(store, userId, sessionId, proposalId, applied), applied };
}

export async function rejectInSession(env: Env, userId: string, sessionId: string, proposalId: string, outcome: "rejected" | "set-aside"): Promise<Session> {
  const store = new WorkSessions(env), { sceneId } = await store.get(userId, sessionId);
  // A proposal can be turned down after its scene was deleted; nothing is applied to that scene any more.
  if (sceneId !== null) {
    const saved = await store.proposal(userId, sessionId);
    const waiting = saved?.id === proposalId && await isLive(env, userId, sceneId) ? saved : null;
    const applied = await earlier(env, userId, sessionId, sceneId, proposalId, waiting);
    if (applied) {
      await settleApplied(store, userId, sessionId, proposalId, applied);
      throw new ApiError(409, ALREADY_APPLIED);
    }
  }
  return store.settleProposal(userId, sessionId, proposalId, outcome);
}

/** Adds "Undone" to the conversation. The undo itself is done, so nothing here can fail it. */
export async function noteUndone(env: Env, userId: string, sessionId: string, commandId: string): Promise<void> {
  try {
    await new WorkSessions(env).note(userId, sessionId, { id: `undone-${commandId}`, role: "assistant", text: "Undone", refs: [], event: { kind: "undone", commandId } });
  } catch (error) {
    // An archived session is read-only, and a deleted one has no conversation.
    if (!(error instanceof SessionError)) console.error("An undo was not noted in its session");
  }
}
