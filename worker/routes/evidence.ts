/** Private evidence of one project (docs/project-evidence.md). Owner only; every answer is no-store. */
import { Hono, type Context } from "hono";
import type { AppEnv } from "../env";
import { correctEvidence, evidenceUse, newApproval, newEvidence, newSource, replaceSource, resolveEvidence, reviewEvidence, setPins } from "../../shared/project-evidence";
import { badRequest } from "../lib/errors";
import {
  addSource, addStatement, chatSources, citationOf, correctStatement, decideUse, findEvidence, listSources, removeSource, replaceVersion, resolveConflict,
  reviewStatement, setChatSources, sourceDetail, type EvidenceScope,
} from "../services/project-evidence";
import { ownedChat } from "./messages";
import { ownedProject, parseBody } from "./projects";
import type { z } from "zod";

const evidence = new Hono<AppEnv>();
const base = "/api/projects/:id/evidence";
const bodyOf = async <T extends z.ZodTypeAny>(c: Context<AppEnv>, schema: T) => parseBody(await c.req.json().catch(() => null), schema);
async function scopeOf(c: Context<AppEnv>): Promise<EvidenceScope> {
  c.header("Cache-Control", "private, no-store");
  const userId = c.get("userId"), project = await ownedProject(c.env.DB, c.req.param("id")!, userId);
  return { userId, projectId: project.id };
}
/** A conversation's project is the only one its sources can come from. */
async function chatScope(c: Context<AppEnv>): Promise<EvidenceScope> {
  c.header("Cache-Control", "private, no-store");
  const userId = c.get("userId"), { chat } = await ownedChat(c.env.DB, c.req.param("chatId")!, userId);
  return { userId, projectId: (await ownedProject(c.env.DB, chat.project_id, userId)).id };
}

evidence.get(`${base}/sources`, async (c) => c.json(await listSources(c.env, await scopeOf(c), { cursor: c.req.query("cursor"), limit: c.req.query("limit") })));
evidence.post(`${base}/sources`, async (c) => {
  const scope = await scopeOf(c), { source, added } = await addSource(c.env, scope, await bodyOf(c, newSource));
  return c.json(source, added ? 201 : 200);
});
evidence.get(`${base}/sources/:sourceId`, async (c) => c.json(await sourceDetail(c.env, await scopeOf(c), c.req.param("sourceId"))));
evidence.delete(`${base}/sources/:sourceId`, async (c) => {
  await removeSource(c.env, await scopeOf(c), c.req.param("sourceId"));
  return c.body(null, 204);
});
evidence.post(`${base}/sources/:sourceId/versions`, async (c) =>
  c.json(await replaceVersion(c.env, await scopeOf(c), c.req.param("sourceId"), await bodyOf(c, replaceSource))));
evidence.post(`${base}/sources/:sourceId/approvals`, async (c) =>
  c.json(await decideUse(c.env, await scopeOf(c), c.req.param("sourceId"), await bodyOf(c, newApproval)), 201));

evidence.get(base, async (c) => {
  const scope = await scopeOf(c), { q, chatId, purpose, audience, venue } = c.req.query();
  if (chatId !== undefined && (await ownedChat(c.env.DB, chatId, scope.userId)).chat.project_id !== scope.projectId) throw badRequest("This chat belongs to another project");
  let use;
  if (purpose !== undefined || audience !== undefined || venue !== undefined) {
    const parsed = evidenceUse.safeParse({ purpose, audience, venue });
    if (!parsed.success) throw badRequest("Name the purpose, the audience and the venue together");
    use = parsed.data;
  }
  return c.json(await findEvidence(c.env, scope, { text: q, chatId, use }));
});
evidence.post(base, async (c) => {
  const scope = await scopeOf(c), { item, added } = await addStatement(c.env, scope, await bodyOf(c, newEvidence));
  return c.json(item, added ? 201 : 200);
});
evidence.post(`${base}/resolve`, async (c) => c.json(await resolveConflict(c.env, await scopeOf(c), await bodyOf(c, resolveEvidence))));
evidence.post(`${base}/:evidenceId/review`, async (c) =>
  c.json(await reviewStatement(c.env, await scopeOf(c), c.req.param("evidenceId"), await bodyOf(c, reviewEvidence))));
evidence.post(`${base}/:evidenceId/correct`, async (c) => {
  const scope = await scopeOf(c), { item, added } = await correctStatement(c.env, scope, c.req.param("evidenceId"), await bodyOf(c, correctEvidence));
  return c.json(item, added ? 201 : 200);
});
evidence.get(`${base}/:evidenceId/citation`, async (c) => c.json(await citationOf(c.env, await scopeOf(c), c.req.param("evidenceId"))));

evidence.get("/api/chats/:chatId/evidence-sources", async (c) => c.json({ sources: await chatSources(c.env, await chatScope(c), c.req.param("chatId")) }));
evidence.put("/api/chats/:chatId/evidence-sources", async (c) => {
  const scope = await chatScope(c), { pins } = await bodyOf(c, setPins);
  return c.json({ sources: await setChatSources(c.env, scope, c.req.param("chatId"), pins) });
});
export default evidence;
