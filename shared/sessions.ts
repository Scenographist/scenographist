/**
 * What a session is, as an interface (#1368, #1369, #1388, #1389).
 * worker/routes/sessions.ts is its only user. One private session per conversation (#1403), kept on
 * Cloudflare (#1405). docs/sessions.md explains the rules, and
 * worker/test/session-contract.ts tests any storage against them.
 */
import { z } from "zod";
import { toolCallSchema } from "./scene-tools";
import type { ContextManifest } from "./session-context";
import type { LedgerEntry } from "./session-ledger";

const id = z.string().min(1).max(100).regex(/^[\w-]+$/);
const time = z.string().datetime();
const count = z.number().int().nonnegative();

/** A scene does not limit the letters of its objects' ids, so an imported one can hold others. */
const objectId = z.string().min(1).max(100);
/** Names a record; never carries its data. The server looks it up as the owner. */
export const sessionRef = z.object({ kind: z.enum(["scene", "object", "take", "file", "output"]), id: objectId, sceneId: id.optional(), revision: count.optional() }).strict()
  .refine((r) => r.kind !== "object" || r.sceneId, "An object is named with its scene")
  .refine((r) => r.kind === "object" || id.safeParse(r.id).success, "Unknown id");
export type SessionRef = z.infer<typeof sessionRef>;

/** Something still being made. Results come back by `operationId`, never by position. */
export const runningOperation = z.object({
  operationId: z.string().uuid(), kind: z.enum(["reply", "job", "scene-edit"]), startedAt: time,
  /** The scene revision it was based on. The scene service refuses a stale one. */
  baseRevision: count.optional(),
  /** This run of it: new each time it is asked, so a late result of an earlier run is told apart. Another one here means another request does the work. */
  attempt: z.string().uuid().optional(),
  /** Saved, and not started yet. Only `start` lets it run, so one that was cancelled first never does. */
  queued: z.literal(true).optional(),
}).strict();
export type RunningOperation = z.infer<typeof runningOperation>;

/** Longer than any reading of a request takes. After it a "reply" counts as failed and can be asked again. */
export const REPLY_LIMIT_MS = 120_000;

/** Why a turn failed, without what was said in it. */
export type TurnError = "too-long" | "too-large" | "stopped" | "project-deleted";
/** One question and what became of it (#1388). It is asked again under the same `operationId` only after "failed". */
export interface Turn {
  operationId: string;
  state: "queued" | "running" | "completed" | "failed" | "cancelled";
  /** Of the last run, by the storage's own clock. */
  startedAt: string; endedAt: string | null;
  runs: number;
  error: TurnError | null;
  /** The digest of the manifest of what the last run gave a model; null when none was asked. */
  manifest: string | null;
  /** Null until it is completed. */
  usage: Partial<SessionUsage> | null;
}

export const proposalOutcome = z.enum(["applied", "rejected", "set-aside"]);
export type ProposalOutcome = z.infer<typeof proposalOutcome>;
export const objectIds = z.array(objectId).max(50);
/** A change that waits for the person's decision, with what is needed to check it against the scene again. */
export const sessionProposal = z.object({
  id: z.string().uuid(), sceneId: id, baseRevision: count,
  words: z.string().min(1).max(2000),
  mentions: objectIds, selection: objectIds,
  calls: z.array(toolCallSchema).min(1).max(50),
  reader: z.enum(["rules", "model"]), createdAt: time,
}).strict();
export type SessionProposal = z.infer<typeof sessionProposal>;

/** What a message records besides its text. Ids only: the text stays the one private part. */
export const sessionEvent = z.discriminatedUnion("kind", [
  /** The assistant asks something back. */
  z.object({ kind: z.literal("question") }).strict(),
  /** `outcome` is null while the proposal waits. */
  z.object({ kind: z.literal("proposal"), proposalId: z.string().uuid(), outcome: proposalOutcome.nullable() }).strict(),
  z.object({ kind: z.literal("applied"), proposalId: z.string().uuid(), commandId: id }).strict(),
  z.object({ kind: z.literal("undone"), commandId: id }).strict(),
  z.object({ kind: z.literal("scene-changed"), sceneId: id, revision: count }).strict(),
  /** Read from the scene at this revision. `seat` is the one that sees least, by its seating object. */
  z.object({ kind: z.literal("answer"), sceneId: id, revision: count, seat: z.object({ objectId, row: z.string().max(10), number: count }).strict().optional() }).strict(),
]);
export type SessionEvent = z.infer<typeof sessionEvent>;
export type SeatAt = NonNullable<Extract<SessionEvent, { kind: "answer" }>["seat"]>;

export const sessionUsage = z.object({ turns: count, inputTokens: count, outputTokens: count, credits: z.number().nonnegative(), bytes: count }).strict();
export type SessionUsage = z.infer<typeof sessionUsage>;

export const sessionSchema = z.object({
  id, projectId: id,
  /** Null unless a person chose the scene. A chat from before sessions has none, and none is guessed. */
  sceneId: id.nullable(),
  origin: z.enum(["chat", "new", "fork"]),
  title: z.string().max(200),
  state: z.enum(["active", "archived"]),
  createdAt: time, lastActiveAt: time,
  /** Raised by Clear. Messages up to `clearedThrough` stay readable and are never sent to a model again. */
  generation: count, clearedThrough: count,
  /** Where a fork came from. The copy does not need its parent afterwards. */
  parent: z.object({ sessionId: id, through: count }).strict().nullable(),
  selected: z.array(sessionRef).max(50),
  running: z.array(runningOperation).max(20),
  /** Whether a proposal waits for a decision. */
  waiting: z.boolean(),
  /** The model that answers here, by id and exact version; null until one is chosen (#1410). */
  model: z.object({ id: z.string().max(200), version: z.string().max(200) }).strict().nullable(),
  usage: sessionUsage,
}).strict();
/** It has no owner field: a session is only ever read as its owner. */
export type Session = z.infer<typeof sessionSchema>;
/** What a list shows. Reading a list opens no session's private storage. */
export type SessionSummary = Pick<Session, "id" | "projectId" | "sceneId" | "origin" | "title" | "state" | "createdAt" | "lastActiveAt" | "waiting">;

export const sessionMessage = z.object({
  /** 1, 2, 3… within the session. */
  seq: count.min(1), id, role: z.enum(["user", "assistant"]), text: z.string().max(10_000), createdAt: time,
  refs: z.array(sessionRef).max(50),
  operationId: z.string().uuid().nullable(),
  /** Storage keys made for this message, all under the session's own folder. */
  files: z.array(z.string().max(500)).max(20),
  event: sessionEvent.nullable(),
}).strict();
export type SessionMessage = z.infer<typeof sessionMessage>;
/** The store itself marks the message of a proposal. */
export type NewMessage = Pick<SessionMessage, "id" | "role" | "text" | "refs"> & { event?: Exclude<SessionEvent, { kind: "proposal" }> };

/** Something the person wants kept in view (#1383): a message, copied as it was, or a fact in their own words. */
export const sessionPin = z.object({ id, text: z.string().trim().min(1).max(2000), message: z.object({ id, seq: count.min(1) }).strict().nullable(), createdAt: time }).strict();
export type SessionPin = z.infer<typeof sessionPin>;
/** Until limits per plan are decided (#1411). */
export const PIN_LIMITS = { entries: 20, bytes: 8000 };

/** Text not sent yet, for another device (#1389). */
export interface SessionDraft { version: number; text: string; refs: SessionRef[] }

export type SessionProblem =
  /** Missing, deleted, or someone else's. Deliberately one answer. */
  | "not-found"
  /** Archived: open it again first. */
  | "archived"
  /** The draft changed, the proposal was settled another way, or the id was used for something else. */
  | "conflict"
  /** No room for another pin, or this one is too long. */
  | "full"
  /** Something is still running. */
  | "busy";
export class SessionError extends Error { constructor(readonly problem: SessionProblem) { super(problem); } }

export interface SessionPage { after?: Pick<SessionSummary, "id" | "lastActiveAt">; limit?: number; sceneId?: string; name?: string }
export type Finish = { outcome: "succeeded"; message: NewMessage & { files: string[] }; usage: Partial<SessionUsage>; proposal?: SessionProposal } | { outcome: "failed" | "cancelled"; error?: TurnError };

/**
 * `ownerId` always comes from the signed-in request, never from its body.
 * Every call refuses with `not-found` when the session, its project or the
 * owner does not match.
 */
export interface SessionStore {
  /** Asking again with the same id and input gives the session already made, so a lost answer makes one. A new one needs a scene that is not deleted. */
  create(ownerId: string, input: { id: string; projectId: string; sceneId: string | null; title: string }): Promise<Session>;
  get(ownerId: string, sessionId: string): Promise<Session>;
  /**
   * Newest first, of one project or, with null, of all. The next page starts after the last row of this one.
   * `sceneId` keeps the sessions of one scene, and `name` those with these letters in their title.
   */
  list(ownerId: string, projectId: string | null, state: Session["state"], page?: SessionPage): Promise<SessionSummary[]>;
  /** Newest first, below `before`. With `operationId`, only its question and answer. */
  messages(ownerId: string, sessionId: string, page: { before?: number; limit: number; operationId?: string }): Promise<SessionMessage[]>;
  /** The name only. A repeated creation still gives this session, under its new name. */
  rename(ownerId: string, sessionId: string, title: string): Promise<Session>;
  select(ownerId: string, sessionId: string, refs: SessionRef[]): Promise<Session>;
  /** A note: saved, and nothing runs. */
  note(ownerId: string, sessionId: string, message: NewMessage): Promise<SessionMessage>;
  /**
   * Saves the question and marks the work as running. Asking again with the same
   * id and text changes nothing, except that work that failed, or a reply that
   * took longer than REPLY_LIMIT_MS, runs again.
   */
  begin(ownerId: string, sessionId: string, operation: RunningOperation, message: NewMessage): Promise<SessionMessage>;
  /** Lets queued work run, and keeps the manifest of what it gives a model. True once, for the attempt that began last; false when it was cancelled, or runs or ran already. */
  start(ownerId: string, sessionId: string, operationId: string, attempt: string, manifest?: ContextManifest): Promise<boolean>;
  /** What the last run of this operation gave a model, without the text. Null when no model was asked. */
  manifest(ownerId: string, sessionId: string, operationId: string): Promise<ContextManifest | null>;
  /** Those of these operations that this session knows, in the same order. */
  turns(ownerId: string, sessionId: string, operationIds: string[]): Promise<Turn[]>;
  /** Stops a reply that is queued or running; its result is not kept. One that ended stays as it is. A job is stopped where jobs are. */
  cancel(ownerId: string, sessionId: string, operationId: string): Promise<Turn>;
  /**
   * `attempt` is the one it began with. False when nothing waits for this
   * result any more: the operation ended, runs again as another attempt, or the
   * session is gone. The caller then removes the files it made. Asking again
   * after a lost answer gives true when this same message, with these files, is
   * saved. Work of a session whose project is closed still ends, so nothing
   * runs for ever once the project is back; its result is not kept.
   */
  finish(ownerId: string, sessionId: string, operationId: string, result: Finish, attempt?: string): Promise<boolean>;
  /** The one proposal that waits for a decision. */
  proposal(ownerId: string, sessionId: string): Promise<SessionProposal | null>;
  /**
   * Saves a proposal that no running work made, with the message that shows it.
   * One that waited before is set aside; its message stays. `finish` does the
   * same with the proposal of its result. Asking again with the same id changes nothing.
   */
  keepProposal(ownerId: string, sessionId: string, proposal: SessionProposal, message: NewMessage): Promise<SessionMessage>;
  /**
   * The decision, and the message about it, if any. Asking again changes
   * nothing; another decision is refused. Only "applied" may follow "set-aside" or
   * "rejected": the scene did change, whatever arrived here in between.
   */
  settleProposal(ownerId: string, sessionId: string, proposalId: string, outcome: ProposalOutcome, message?: NewMessage): Promise<Session>;
  /**
   * The person's pins, oldest first. Only they add or remove one. Clear leaves them, and a copy of the session gets those
   * up to its last message. Pinning again under the same id changes nothing.
   */
  pins(ownerId: string, sessionId: string): Promise<SessionPin[]>;
  pin(ownerId: string, sessionId: string, pin: { id: string; text: string } | { id: string; messageId: string }): Promise<SessionPin>;
  unpin(ownerId: string, sessionId: string, pinId: string): Promise<void>;
  /** Everything in the ledger, oldest first, as the exact text it was saved as. For the server only: no request can add to it. */
  ledger(ownerId: string, sessionId: string): Promise<string[]>;
  /** Adding the same entry again changes nothing; another one under its id is refused. */
  record(ownerId: string, sessionId: string, entry: LedgerEntry): Promise<void>;
  /** Uses an approval, once. True again for the same operation, after a lost answer. False when it is unknown, used, expired or for something else. */
  useApproval(ownerId: string, sessionId: string, use: { approvalId: string; operationId: string; digest: string; revision: number }): Promise<boolean>;
  draft(ownerId: string, sessionId: string): Promise<SessionDraft>;
  saveDraft(ownerId: string, sessionId: string, draft: SessionDraft): Promise<SessionDraft>;
  /** Hidden from the list and read-only. Nothing is removed, and it can be opened again. */
  archive(ownerId: string, sessionId: string): Promise<Session>;
  reopen(ownerId: string, sessionId: string): Promise<Session>;
  /**
   * A fresh context in the same session. The messages stay readable. `generation` is the one the person cleared:
   * asking again after a lost answer clears nothing more, and a page that is further behind is refused.
   */
  clear(ownerId: string, sessionId: string, generation?: number): Promise<Session>;
  /** A new session with its own copy of the messages up to `through`, without running work, waiting proposal or draft. It names the same scene, also a recently deleted one. */
  fork(ownerId: string, sessionId: string, input: { id: string; through: number }): Promise<Session>;
  /**
   * Everything of this session, for good. Its scene and project stay. Returns
   * the files to remove, and the same list when asked again after a lost
   * answer. Also works once the project is gone, for the final deletion.
   */
  remove(ownerId: string, sessionId: string): Promise<string[]>;
}

/** The messages a model may be given: this generation's, oldest first. */
export const sendable = (session: Pick<Session, "clearedThrough">, messages: readonly SessionMessage[]) =>
  messages.filter((m) => m.seq > session.clearedThrough).sort((a, b) => a.seq - b.seq);

/** A chat from before sessions, as a session. It keeps its id, so old links open. */
export function sessionFromChat(chat: { id: string; projectId: string; title: string; createdAt: string; updatedAt: string }, turns: number): Session {
  return {
    id: chat.id, projectId: chat.projectId, sceneId: null, origin: "chat", title: chat.title, state: "active",
    createdAt: chat.createdAt, lastActiveAt: chat.updatedAt, generation: 0, clearedThrough: 0, parent: null, selected: [], running: [], waiting: false, model: null,
    // What earlier replies used was never recorded. Only the turns are known.
    usage: { turns, inputTokens: 0, outputTokens: 0, credits: 0, bytes: 0 },
  };
}
