/** What the session routes take and answer (#1368, #1389). docs/sessions.md lists the routes. */
import { z } from "zod";
import { objectIds, proposalOutcome, sessionPin, sessionRef, sessionSchema, type Session, type SessionMessage, type SessionProposal, type SessionSummary, type Turn } from "./sessions";

const id = z.string().min(1).max(100);
const title = z.string().trim().min(1, "A session needs a name").max(200);
const count = z.number().int().nonnegative();
const limit = z.coerce.number().int().min(1).max(100).default(50);

/** The last row of a page, as text that the next request sends back. */
const position = z.tuple([z.string().datetime(), id]);
export const sessionCursor = ({ lastActiveAt, id }: Pick<SessionSummary, "id" | "lastActiveAt">) => btoa(JSON.stringify([lastActiveAt, id]));
const cursor = z.string().max(400).transform((text, context) => {
  try {
    const [lastActiveAt, id] = position.parse(JSON.parse(atob(text)));
    return { lastActiveAt, id };
  } catch {
    context.addIssue({ code: "custom", message: "Unknown cursor" });
    return z.NEVER;
  }
});

export const listSessionsQuery = z.object({
  state: sessionSchema.shape.state.default("active"), projectId: id.optional(), sceneId: id.optional(),
  /** Part of the session's name. What was said in it is not searched. */
  q: z.string().trim().max(200).optional(),
  /** Also the project chats from before sessions (`origin` "chat"). They open on their project's page. */
  chats: z.literal("1").optional(),
  limit, cursor: cursor.optional(),
});
/** `operationId` is new for each session a person starts, and the same when the request is sent again. */
export const createSessionInput = z.object({ operationId: z.string().uuid(), projectId: id, sceneId: id.nullable(), title }).strict();
/** One change at a time, so none is half done. */
export const changeSessionInput = z.union([z.object({ title }).strict(), z.object({ state: sessionSchema.shape.state }).strict()]);
export const listMessagesQuery = z.object({ limit, cursor: z.coerce.number().int().min(1).optional() });
/** `id` is new for each pin, and the same when it is sent again. */
export const pinInput = z.union([z.object({ id: z.string().uuid(), text: sessionPin.shape.text }).strict(), z.object({ id: z.string().uuid(), messageId: id }).strict()]);
/** Longer than a question may be, so that nothing typed is lost. */
export const saveDraftInput = z.object({ version: count, text: z.string().max(10_000), refs: z.array(sessionRef).max(50) }).strict();
/** `operationId` is new for each question, and the same when it is sent again. */
export const askInput = z.object({
  operationId: z.string().uuid(), text: z.string().trim().min(1).max(2000),
  /** Picked in the text, or as the answer to "which one?". */
  mentions: objectIds.default([]),
  /** Selected in the Studio: what "it" means. */
  selection: objectIds.default([]),
}).strict();
export type AskInput = z.infer<typeof askInput>;
export const proposalInput = z.object({ proposalId: z.string().uuid() }).strict();
/** `set-aside`: the person changed the object by hand instead, and turned nothing down. */
export const rejectProposalInput = proposalInput.extend({ outcome: proposalOutcome.exclude(["applied"]).default("rejected") }).strict();
/** `revision` is the one the person saw the change for: the proposal's own, or that of the last check. */
export const applyProposalInput = proposalInput.extend({ revision: count }).strict();

/** `generation` is the one on the page, so that sending it again clears once. */
export const clearSessionInput = z.object({ generation: count }).strict();
/** Copies the messages up to `through`. `operationId` is new for each copy, and the same when it is sent again. */
export const forkSessionInput = z.object({ operationId: z.string().uuid(), through: count }).strict();

/** `sceneDeleted`: the scene is in Recently deleted. Deleted for good, it has no id and no title here. */
export interface ListedSession extends SessionSummary { projectTitle: string; sceneTitle: string | null; sceneDeleted: boolean;
  /** The session this one was copied from. Without a title when that one was deleted since. */
  parent: { id: string; title: string | null } | null;
}
/** `next` is the cursor of the next page, and null on the last one. `counts` are of all pages, in each state. */
export interface SessionList { items: ListedSession[]; counts: Record<Session["state"], number>; next: string | null }
/** The newest page first, each in reading order. `total` counts all messages, and `turns` are those of the questions on this page. */
export interface MessageList { items: SessionMessage[]; turns: Turn[]; next: string | null; total: number }
export interface OpenSession { session: Session; proposal: SessionProposal | null }
/** What a deletion removed and what stays, without any of the text. The same again when asked again. */
export interface DeletedSession { sessionId: string; removed: { messages: number; files: number }; kept: { what: "scene-changes" | "recovery-copies"; why: string }[] }
