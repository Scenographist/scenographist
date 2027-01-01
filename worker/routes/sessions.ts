/**
 * Work sessions (#1368, #1388, #1389): private conversations about a scene.
 * Every route answers only the session's owner; for anyone else, and for a
 * session that never existed, the answer is the same 404. "Session" here is
 * never the sign-in. docs/sessions.md has the rules.
 */
import { Hono } from "hono";
import type { AppEnv } from "../env";
import { ApiError, notFound, onError } from "../lib/errors";
import { rateLimit } from "../middleware/rateLimit";
import { parseBody } from "./projects";
import { WorkSessions, workSessionId } from "../services/sessions";
import { applyInSession, askInSession, recheckInSession, rejectInSession } from "../services/sessionRequests";
import {
  applyProposalInput, askInput, changeSessionInput, createSessionInput, listMessagesQuery, listSessionsQuery, proposalInput, rejectProposalInput, saveDraftInput, sessionCursor,
  clearSessionInput, forkSessionInput, pinInput, type MessageList, type OpenSession, type SessionList,
} from "../../shared/session-api";
import { assembleContext } from "../services/sessionContext";
import { ContextTooLarge } from "../../shared/session-context";
import { liveEntries, type LedgerEntry } from "../../shared/session-ledger";
import { PIN_LIMITS, SessionError } from "../../shared/sessions";

const REFUSED = {
  archived: "This session is archived. Bring it back first.",
  conflict: "This changed in the meantime. Load it again.",
  full: "There is no room for this pin. Remove one, or pin something shorter.",
  busy: "Something is still running in this session. Try again when it is done.",
};
const sessions = new Hono<AppEnv>();
sessions.onError((e, c) => onError(!(e instanceof SessionError) ? e : e.problem === "not-found" ? notFound() : new ApiError(409, REFUSED[e.problem], { problem: e.problem }), c));
sessions.use("/api/sessions/*", async (c, next) => { await next(); c.header("Cache-Control", "private, no-store"); });
// The same limit as asking from the command rail.
sessions.use("/api/sessions/:id/ask", rateLimit("RL_GENERATION"));
const body = (c: { req: { json: () => Promise<unknown> } }) => c.req.json().catch(() => null);

sessions.get("/api/sessions", async (c) => {
  const { state, projectId, sceneId, q, chats, limit, cursor } = await parseBody(c.req.query(), listSessionsQuery);
  // One more than asked, to know whether another page follows.
  const { items: rows, counts } = await new WorkSessions(c.env).listed(c.get("userId"), projectId ?? null, state, { limit: limit + 1, after: cursor, sceneId, name: q, chats: !!chats });
  const items = rows.slice(0, limit);
  return c.json({ items, counts, next: rows.length > limit ? sessionCursor(items[limit - 1]) : null } satisfies SessionList);
});
sessions.post("/api/sessions", async (c) => {
  const { operationId, ...input } = await parseBody(await body(c), createSessionInput), userId = c.get("userId");
  const session = await new WorkSessions(c.env).create(userId, { ...input, id: await workSessionId(userId, operationId) });
  return c.json({ session }, 201);
});
sessions.get("/api/sessions/:id", async (c) => {
  const store = new WorkSessions(c.env), userId = c.get("userId"), id = c.req.param("id");
  const session = await store.get(userId, id);
  return c.json({ session, proposal: session.waiting ? await store.proposal(userId, id) : null } satisfies OpenSession);
});
sessions.patch("/api/sessions/:id", async (c) => {
  const change = await parseBody(await body(c), changeSessionInput);
  const store = new WorkSessions(c.env), userId = c.get("userId"), id = c.req.param("id");
  const session = "title" in change ? await store.rename(userId, id, change.title)
    : change.state === "archived" ? await store.archive(userId, id) : await store.reopen(userId, id);
  return c.json({ session });
});
sessions.delete("/api/sessions/:id", async (c) =>
  c.json({ deleted: await new WorkSessions(c.env).delete(c.get("userId"), c.req.param("id"), (files) => c.env.BUCKET.delete(files)) }));
sessions.post("/api/sessions/:id/clear", async (c) => {
  const { generation } = await parseBody(await body(c), clearSessionInput);
  return c.json({ session: await new WorkSessions(c.env).clear(c.get("userId"), c.req.param("id"), generation) });
});
sessions.post("/api/sessions/:id/fork", async (c) => {
  const { operationId, through } = await parseBody(await body(c), forkSessionInput), userId = c.get("userId");
  const session = await new WorkSessions(c.env).fork(userId, c.req.param("id"), { id: await workSessionId(userId, operationId), through });
  return c.json({ session }, 201);
});
/** Prices, approvals, locks and rights that still hold. Only the server adds to it. */
sessions.get("/api/sessions/:id/ledger", async (c) => {
  const entries = (await new WorkSessions(c.env).ledger(c.get("userId"), c.req.param("id"))).map((value) => JSON.parse(value) as LedgerEntry);
  return c.json({ live: liveEntries(entries, Date.now()) });
});
sessions.get("/api/sessions/:id/pins", async (c) => c.json({ pins: await new WorkSessions(c.env).pins(c.get("userId"), c.req.param("id")), limits: PIN_LIMITS }));
sessions.post("/api/sessions/:id/pins", async (c) => {
  const pin = await parseBody(await body(c), pinInput);
  return c.json({ pin: await new WorkSessions(c.env).pin(c.get("userId"), c.req.param("id"), pin) }, 201);
});
sessions.delete("/api/sessions/:id/pins/:pinId", async (c) => {
  await new WorkSessions(c.env).unpin(c.get("userId"), c.req.param("id"), c.req.param("pinId"));
  return c.body(null, 204);
});
/** A question that is still worked on, for another device or after a lost answer. */
sessions.get("/api/sessions/:id/turns/:operationId", async (c) => {
  const [turn] = await new WorkSessions(c.env).turns(c.get("userId"), c.req.param("id"), [c.req.param("operationId")]);
  if (!turn) throw notFound();
  return c.json({ turn });
});
/** What a model was given for it, by id, digest and size, without the text. Null when no model was asked, as for every question today. */
sessions.get("/api/sessions/:id/turns/:operationId/context", async (c) => {
  const store = new WorkSessions(c.env), about = [c.get("userId"), c.req.param("id")] as const, operationId = c.req.param("operationId");
  if (!(await store.turns(...about, [operationId])).length) throw notFound();
  return c.json({ manifest: await store.manifest(...about, operationId) });
});
/** What a model would be given now, in the same form. Nothing is sent. */
sessions.get("/api/sessions/:id/context", async (c) => {
  try {
    return c.json({ manifest: (await assembleContext(c.env, c.get("userId"), c.req.param("id"), null)).manifest });
  } catch (error) {
    if (error instanceof ContextTooLarge) throw new ApiError(422, "Your pins do not fit. Remove one.", { reason: "input_too_large", parts: error.parts });
    throw error;
  }
});
sessions.post("/api/sessions/:id/turns/:operationId/cancel", async (c) =>
  c.json({ turn: await new WorkSessions(c.env).cancel(c.get("userId"), c.req.param("id"), c.req.param("operationId")) }));
sessions.get("/api/sessions/:id/messages", async (c) => {
  const { limit, cursor } = await parseBody(c.req.query(), listMessagesQuery);
  const store = new WorkSessions(c.env), read = (page: { before?: number; limit: number }) => store.messages(c.get("userId"), c.req.param("id"), page);
  const [items, [newest]] = await Promise.all([read({ before: cursor, limit }), read({ limit: 1 })]);
  // Messages are numbered from 1 without gaps.
  const first = items.at(-1)?.seq ?? 1;
  const asked = [...new Set(items.reverse().flatMap((m) => m.operationId ?? []))];
  const turns = asked.length ? await store.turns(c.get("userId"), c.req.param("id"), asked) : [];
  return c.json({ items, turns, next: first > 1 ? String(first) : null, total: newest?.seq ?? 0 } satisfies MessageList);
});
sessions.get("/api/sessions/:id/draft", async (c) => c.json({ draft: await new WorkSessions(c.env).draft(c.get("userId"), c.req.param("id")) }));
sessions.put("/api/sessions/:id/draft", async (c) => {
  const draft = await parseBody(await body(c), saveDraftInput);
  return c.json({ draft: await new WorkSessions(c.env).saveDraft(c.get("userId"), c.req.param("id"), draft) });
});

sessions.post("/api/sessions/:id/ask", async (c) => {
  const input = await parseBody(await body(c), askInput);
  const answer = await askInSession(c.env, c.get("userId"), c.req.param("id"), input);
  return c.json(answer, answer.answer ? 200 : 202);
});
sessions.post("/api/sessions/:id/proposal/recheck", async (c) => {
  const { proposalId } = await parseBody(await body(c), proposalInput);
  return c.json(await recheckInSession(c.env, c.get("userId"), c.req.param("id"), proposalId));
});
sessions.post("/api/sessions/:id/proposal/apply", async (c) => {
  const { proposalId, revision } = await parseBody(await body(c), applyProposalInput);
  const result = await applyInSession(c.env, c.get("userId"), c.req.param("id"), proposalId, revision);
  return c.json(result, result.applied.replayed ? 200 : 201);
});
sessions.post("/api/sessions/:id/proposal/reject", async (c) => {
  const { proposalId, outcome } = await parseBody(await body(c), rejectProposalInput);
  return c.json({ session: await rejectInSession(c.env, c.get("userId"), c.req.param("id"), proposalId, outcome) });
});

export default sessions;
