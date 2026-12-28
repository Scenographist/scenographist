/**
 * What a session is, as an interface (#1368, #1369, #1388, #1389). No route or
 * storage uses it yet: what one session covers (#1403) and where it is kept
 * (#1405) are owner decisions. docs/sessions.md explains the rules, and
 * worker/test/session-contract.ts tests any storage against them.
 */
import { z } from "zod";

const id = z.string().min(1).max(100).regex(/^[\w-]+$/);
const time = z.string().datetime();
const count = z.number().int().nonnegative();

/** Names a record; never carries its data. The server looks it up as the owner. */
export const sessionRef = z.object({ kind: z.enum(["scene", "object", "take", "file", "output"]), id, sceneId: id.optional(), revision: count.optional() }).strict()
  .refine((r) => r.kind !== "object" || r.sceneId, "An object is named with its scene");
export type SessionRef = z.infer<typeof sessionRef>;

/** Something still being made. Results come back by `operationId`, never by position. */
export const runningOperation = z.object({
  operationId: z.string().uuid(), kind: z.enum(["reply", "job", "scene-edit"]), startedAt: time,
  /** The scene revision it was based on. The scene service refuses a stale one. */
  baseRevision: count.optional(),
}).strict();
export type RunningOperation = z.infer<typeof runningOperation>;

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
  /** The model that answers here, by id and exact version; null until one is chosen (#1410). */
  model: z.object({ id: z.string().max(200), version: z.string().max(200) }).strict().nullable(),
  usage: sessionUsage,
}).strict();
/** It has no owner field: a session is only ever read as its owner. */
export type Session = z.infer<typeof sessionSchema>;

export const sessionMessage = z.object({
  /** 1, 2, 3… within the session. */
  seq: count.min(1), id, role: z.enum(["user", "assistant"]), text: z.string().max(10_000), createdAt: time,
  refs: z.array(sessionRef).max(50),
  operationId: z.string().uuid().nullable(),
  /** Storage keys made for this message, all under the session's own folder. */
  files: z.array(z.string().max(500)).max(20),
}).strict();
export type SessionMessage = z.infer<typeof sessionMessage>;
export type NewMessage = Pick<SessionMessage, "id" | "role" | "text" | "refs">;

/** Text not sent yet, for another device (#1389). */
export interface SessionDraft { version: number; text: string; refs: SessionRef[] }

export type SessionProblem =
  /** Missing, deleted, or someone else's. Deliberately one answer. */
  | "not-found"
  /** Archived: open it again first. */
  | "archived"
  /** The draft changed, or the operation id was used for something else. */
  | "conflict"
  /** Something is still running. */
  | "busy";
export class SessionError extends Error { constructor(readonly problem: SessionProblem) { super(problem); } }

export type Finish = { outcome: "succeeded"; message: NewMessage & { files: string[] }; usage: Partial<SessionUsage> } | { outcome: "failed" | "cancelled" };

/**
 * `ownerId` always comes from the signed-in request, never from its body.
 * Every call refuses with `not-found` when the session, its project or the
 * owner does not match.
 */
export interface SessionStore {
  create(ownerId: string, input: { id: string; projectId: string; sceneId: string | null; title: string }): Promise<Session>;
  get(ownerId: string, sessionId: string): Promise<Session>;
  list(ownerId: string, projectId: string, state: Session["state"]): Promise<Session[]>;
  /** Newest first, below `before`. */
  messages(ownerId: string, sessionId: string, page: { before?: number; limit: number }): Promise<SessionMessage[]>;
  select(ownerId: string, sessionId: string, refs: SessionRef[]): Promise<Session>;
  /** A note: saved, and nothing runs. */
  note(ownerId: string, sessionId: string, message: NewMessage): Promise<SessionMessage>;
  /** Saves the question and marks the work as running. Asking again with the same id and text changes nothing. */
  begin(ownerId: string, sessionId: string, operation: RunningOperation, message: NewMessage): Promise<SessionMessage>;
  /**
   * False when nothing waits for this result any more: the operation ended, or
   * the session is gone. The caller then removes the files it made.
   */
  finish(ownerId: string, sessionId: string, operationId: string, result: Finish): Promise<boolean>;
  draft(ownerId: string, sessionId: string): Promise<SessionDraft>;
  saveDraft(ownerId: string, sessionId: string, draft: SessionDraft): Promise<SessionDraft>;
  /** Hidden from the list and read-only. Nothing is removed, and it can be opened again. */
  archive(ownerId: string, sessionId: string): Promise<Session>;
  reopen(ownerId: string, sessionId: string): Promise<Session>;
  /** A fresh context in the same session. The messages stay readable. */
  clear(ownerId: string, sessionId: string): Promise<Session>;
  /** A new session with its own copy of the messages up to `through`, without running work or draft. */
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
    createdAt: chat.createdAt, lastActiveAt: chat.updatedAt, generation: 0, clearedThrough: 0, parent: null, selected: [], running: [], model: null,
    // What earlier replies used was never recorded. Only the turns are known.
    usage: { turns, inputTokens: 0, outputTokens: 0, credits: 0, bytes: 0 },
  };
}
