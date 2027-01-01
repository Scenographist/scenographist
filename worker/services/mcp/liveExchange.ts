/**
 * Live link exchange (#1126).
 *
 * Out: the change feed is the scene's own log (scene_operations) after the
 * revision a link last read. Pushing tells the tool that changes are waiting;
 * the tool collects them with changes_since. Nothing here can reach into a tool.
 *
 * In: a tool returns changes as an external-return document about a published
 * take. It waits in live_link_inbox. The scene changes only when its owner
 * accepts values the comparison of #561 (shared/export/external-return.ts) calls
 * ready, at the revision they were compared with.
 */
import { ZodError } from "zod";
import type { Env } from "../../env";
import { liveScene } from "../../db/deleted";
import { ApiError, badRequest, notFound } from "../../lib/errors";
import { id as prefixedId, now } from "../../lib/ids";
import { compareExternalReturn, prepareExternalReturn, type ExternalReturnFinding } from "../../../shared/export/external-return";
import { paletteOf, type SceneLog } from "../../../shared/scene";
import { displayUnitsFor } from "../../../shared/units";
import { ownedScene, writeScene } from "../scene";
import { readScene } from "../takes";
import type { LiveClientKind } from "./linkState";

/** Returned changes that may wait per scene and tool. */
export const MAX_WAITING = 20;
/** How many are compared in one answer: each comparison replays the scene's rules. */
export const MAX_COMPARED = 10;
export const MAX_RETURN_BYTES = 512 * 1024;

/* --------------------------------------------------------------------- out */

export interface ChangeFeed {
  since: number;
  revision: number;
  /** Scene revisions the tool has not read. */
  pending: number;
  /** The log no longer reaches back to `since`: the tool must read the whole scene. */
  resync: boolean;
}
/** What has happened to a scene since a link last read it. */
export async function changeFeed(env: Env, sceneId: string, since: number, revision: number): Promise<ChangeFeed> {
  if (since >= revision) return { since, revision, pending: 0, resync: false };
  const log = await env.DB.prepare("SELECT COUNT(*) AS n, MIN(revision) AS first FROM scene_operations WHERE scene_id = ? AND revision > ? AND revision <= ?")
    .bind(sceneId, since, revision).first<{ n: number; first: number | null }>();
  const resync = log?.first !== since + 1;
  return { since, revision, pending: resync ? revision - since : log!.n, resync };
}

/** The newest link of a tool with this scene whose token still works. */
export async function liveLink(env: Env, userId: string, kind: string, sceneId: string | null, atIso: string) {
  return env.DB.prepare(
    `SELECT l.token_id, l.scene_id, l.last_seen_at, l.last_revision, l.conflicts, s.title, s.revision
       FROM scene_links l
       JOIN api_tokens t ON t.id = l.token_id
       JOIN scenes s ON s.id = l.scene_id AND s.user_id = l.user_id
      WHERE l.user_id = ? AND l.client_kind = ? AND t.user_id = l.user_id AND ${liveScene("s.id")}
        AND t.revoked_at IS NULL AND (t.expires_at IS NULL OR t.expires_at > ?)
        AND (t.scene_id IS NULL OR t.scene_id = l.scene_id)
        AND (t.project_id IS NULL OR t.project_id = s.project_id)
        ${sceneId ? "AND l.scene_id = ?" : ""}
      ORDER BY l.last_seen_at DESC LIMIT 1`,
  ).bind(userId, kind, atIso, ...(sceneId ? [sceneId] : [])).first<{
    token_id: string; scene_id: string; last_seen_at: string | null; last_revision: number; conflicts: string; title: string; revision: number;
  }>();
}

export async function offerChanges(env: Env, userId: string, kind: LiveClientKind, sceneId: string) {
  await ownedScene(env.DB, sceneId, userId);
  const at = now();
  const link = await liveLink(env, userId, kind, sceneId, at);
  if (!link) throw new ApiError(409, "No tool of this kind has read this scene yet. Connect it and let it read the scene first.", { reason: "not_linked" });
  const feed = await changeFeed(env, sceneId, link.last_revision, link.revision);
  if (!feed.pending) return { status: "up_to_date" as const, ...feed, objects: [] };
  await env.DB.prepare(
    `INSERT INTO live_link_receivers (token_id, scene_id, user_id, offered_revision, offered_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (token_id, scene_id) DO UPDATE SET offered_revision = excluded.offered_revision, offered_at = excluded.offered_at`,
  ).bind(link.token_id, sceneId, userId, feed.revision, at).run();
  return { status: "waiting" as const, ...feed, objects: feed.resync ? [] : await touched(env, userId, sceneId, feed) };
}

/** Names of what changed, for the person; the tool reads the operations themselves. */
async function touched(env: Env, userId: string, sceneId: string, feed: ChangeFeed) {
  const { results } = await env.DB.prepare("SELECT entry FROM scene_operations WHERE scene_id = ? AND revision > ? AND revision <= ? ORDER BY revision")
    .bind(sceneId, feed.since, feed.revision).all<{ entry: string }>();
  const names = new Map((await readScene(env, userId, sceneId)).objects.map((o) => [o.id, o.name]));
  const out = new Map<string, string>();
  for (const { entry } of results)
    for (const op of (JSON.parse(entry) as SceneLog).ops) {
      const id = op.type === "add" ? op.object.id : "id" in op ? op.id : null;
      if (id) out.set(id, names.get(id) ?? (op.type === "add" ? op.object.name : out.get(id) ?? id));
    }
  return Array.from(out, ([objectId, objectName]) => ({ objectId, objectName, inScene: names.has(objectId) }));
}

/** What a receiving tool says it did with a revision it has read. */
export async function recordReport(
  env: Env,
  link: { userId: string; tokenId: string; sceneId: string },
  report: { revision: number; application: string; version: string; result: "applied" | "partly" | "failed" },
) {
  const read = await env.DB.prepare("SELECT last_revision FROM scene_links WHERE token_id = ? AND scene_id = ? AND user_id = ?")
    .bind(link.tokenId, link.sceneId, link.userId).first<{ last_revision: number }>();
  if (!read || report.revision > read.last_revision)
    throw new ApiError(409, `This connection has read the scene up to revision ${read?.last_revision ?? 0}. Read revision ${report.revision} before reporting on it.`);
  await env.DB.prepare(
    `INSERT INTO live_link_receivers (token_id, scene_id, user_id, application, application_version, reported_revision, reported_result, reported_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (token_id, scene_id) DO UPDATE SET application = excluded.application, application_version = excluded.application_version,
       reported_revision = excluded.reported_revision, reported_result = excluded.reported_result, reported_at = excluded.reported_at`,
  ).bind(link.tokenId, link.sceneId, link.userId, report.application, report.version, report.revision, report.result, now()).run();
}

/* ---------------------------------------------------------------------- in */

interface InboxRow {
  id: string;
  scene_id: string;
  client_kind: string;
  take_id: string;
  return_digest: string;
  document: string;
  status: "waiting" | "accepted" | "rejected";
  created_at: string;
  applied_revision: number | null;
}

/** Keep a tool's returned changes for the owner. Changes nothing in the scene. */
export async function receiveReturn(
  env: Env,
  from: { userId: string; tokenId: string; clientKind: string; sceneId: string },
  document: unknown,
): Promise<{ id: string; status: InboxRow["status"]; repeated: boolean }> {
  const text = JSON.stringify(document) ?? "";
  if (new TextEncoder().encode(text).length > MAX_RETURN_BYTES) throw new ApiError(413, `Returned changes can be at most ${MAX_RETURN_BYTES / 1024} KB`);
  const digest = (document as { sentDigest?: unknown } | null)?.sentDigest;
  const sent = typeof digest === "string" ? await env.DB.prepare("SELECT take_id, digest, manifest FROM take_publications WHERE user_id = ? AND scene_id = ? AND digest = ?")
    .bind(from.userId, from.sceneId, digest).first<{ take_id: string; digest: string; manifest: string }>() : null;
  if (!sent) throw notFound("No published take of this scene has that sentDigest");
  const scene = await readScene(env, from.userId, from.sceneId);
  let returnDigest: string;
  try {
    ({ returnDigest } = await compareExternalReturn(JSON.parse(sent.manifest), sent.digest, scene, document));
  } catch (e) {
    if (e instanceof ZodError) throw badRequest("Not a scenographist.external-return/1 document", e.issues.slice(0, 10));
    throw badRequest(e instanceof Error ? e.message : "These changes could not be compared");
  }
  const id = prefixedId("inbound") + crypto.randomUUID().slice(8);
  const added = await env.DB.prepare(
    `INSERT INTO live_link_inbox (id, user_id, scene_id, token_id, client_kind, take_id, return_digest, document, created_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
      WHERE (SELECT COUNT(*) FROM live_link_inbox WHERE user_id = ?2 AND scene_id = ?3 AND client_kind = ?5 AND status = 'waiting') < ?10
     ON CONFLICT (user_id, scene_id, client_kind, return_digest) DO NOTHING`,
  ).bind(id, from.userId, from.sceneId, from.tokenId, from.clientKind, sent.take_id, returnDigest, text, now(), MAX_WAITING).run();
  if (added.meta.changes) return { id, status: "waiting", repeated: false };
  const known = await env.DB.prepare("SELECT id, status FROM live_link_inbox WHERE user_id = ? AND scene_id = ? AND client_kind = ? AND return_digest = ?")
    .bind(from.userId, from.sceneId, from.clientKind, returnDigest).first<{ id: string; status: InboxRow["status"] }>();
  if (known) return { ...known, repeated: true };
  throw new ApiError(409, `${MAX_WAITING} returned changes are already waiting for this scene. Its owner has to answer them first.`);
}

/** How many returned changes wait, whether or not the tool's token still works. */
export async function waitingCount(env: Env, userId: string, kind: string, sceneId: string | null): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT COUNT(*) AS n FROM live_link_inbox i WHERE i.user_id = ? AND i.client_kind = ? AND i.status = 'waiting'
       AND ${liveScene("i.scene_id")} ${sceneId ? "AND i.scene_id = ?" : ""}`,
  ).bind(userId, kind, ...(sceneId ? [sceneId] : [])).first<{ n: number }>();
  return row?.n ?? 0;
}

async function sentFor(env: Env, userId: string, takeId: string) {
  const row = await env.DB.prepare(
    "SELECT p.digest, p.manifest, t.name FROM take_publications p JOIN takes t ON t.id = p.take_id WHERE p.take_id = ? AND p.user_id = ?",
  ).bind(takeId, userId).first<{ digest: string; manifest: string; name: string }>();
  if (!row) throw new ApiError(409, "The published take these changes are about is no longer stored, so they cannot be compared.");
  return { digest: row.digest, manifest: JSON.parse(row.manifest) as { objects: { id: string; name: string }[]; materials?: { id: string; name: string }[] }, takeName: row.name };
}

export interface InboundChange {
  id: string;
  receivedAt: string;
  takeName: string | null;
  returnDigest: string;
  findings: (ExternalReturnFinding & { objectName: string | null; ready: boolean })[];
  /** Why it could not be compared; it can only be rejected. */
  problem: string | null;
}
/** The oldest waiting changes of one tool, compared with the scene as it is now. Writes nothing. */
export async function listInbound(env: Env, userId: string, kind: LiveClientKind, sceneId: string) {
  await ownedScene(env.DB, sceneId, userId);
  const scene = await readScene(env, userId, sceneId);
  const { results } = await env.DB.prepare(
    "SELECT * FROM live_link_inbox WHERE user_id = ? AND scene_id = ? AND client_kind = ? AND status = 'waiting' ORDER BY created_at, rowid LIMIT ?",
  ).bind(userId, sceneId, kind, MAX_COMPARED).all<InboxRow>();
  const names = new Map(scene.objects.map((o) => [o.id, o.name]));
  const changes: InboundChange[] = [];
  const materials = new Map<string, string>();
  for (const row of results) {
    const base = { id: row.id, receivedAt: row.created_at, returnDigest: row.return_digest };
    try {
      const sent = await sentFor(env, userId, row.take_id);
      const view = await compareExternalReturn(sent.manifest, sent.digest, scene, JSON.parse(row.document));
      for (const m of sent.manifest.materials ?? []) materials.set(m.id, m.name);
      const before = new Map(sent.manifest.objects.map((o) => [o.id, o.name]));
      changes.push({
        ...base, takeName: sent.takeName, problem: null,
        findings: view.findings.map((f) => ({
          ...f, ready: f.state === "ready",
          objectName: f.occurrenceId === null ? null : names.get(f.occurrenceId) ?? before.get(f.occurrenceId) ?? null,
        })),
      });
    } catch (e) {
      changes.push({ ...base, takeName: null, findings: [], problem: e instanceof Error ? e.message : "These changes could not be compared." });
    }
  }
  for (const m of paletteOf(scene)?.materials ?? []) materials.set(m.id, m.name);
  return {
    sceneId, revision: scene.revision, units: displayUnitsFor(scene), materials: Object.fromEntries(materials), waiting: await waitingCount(env, userId, kind, sceneId), changes,
  };
}

async function ownedInbound(env: Env, userId: string, id: string): Promise<InboxRow> {
  const row = await env.DB.prepare(`SELECT * FROM live_link_inbox WHERE id = ? AND user_id = ? AND ${liveScene("live_link_inbox.scene_id")}`)
    .bind(id, userId).first<InboxRow>();
  if (!row) throw notFound("Returned change not found");
  return row;
}

/**
 * Write the values the owner accepted, as one edit. The scene's log keeps the
 * returned change's id with the edit, so an answer that was lost is
 * recognised and never applied twice.
 */
export async function acceptInbound(
  env: Env,
  userId: string,
  id: string,
  approval: { revision: number; returnDigest: string; changes: { id: string; field: string }[] },
) {
  const row = await ownedInbound(env, userId, id);
  if (row.status === "accepted") return { status: "accepted" as const, revision: row.applied_revision!, repeated: true };
  if (row.status === "rejected") throw new ApiError(409, "This change was already rejected. Nothing was applied.");
  const settle = async (revision: number, repeated: boolean) => {
    await env.DB.prepare("UPDATE live_link_inbox SET status = 'accepted', decided_at = ?, applied_revision = ? WHERE id = ? AND user_id = ?")
      .bind(now(), revision, id, userId).run();
    return { status: "accepted" as const, revision, repeated };
  };
  const alreadyWritten = async () => (await env.DB.prepare("SELECT revision FROM scene_operations WHERE scene_id = ? AND json_extract(entry, '$.commandId') = ?")
    .bind(row.scene_id, id).first<{ revision: number }>())?.revision;
  const written = await alreadyWritten();
  if (written) return settle(written, true);

  const scene = await readScene(env, userId, row.scene_id);
  const stale = (revision: number) => new ApiError(409, "The scene has changed since you compared. Compare again before accepting.", { currentRevision: revision });
  if (approval.revision !== scene.revision) throw stale(scene.revision);
  const sent = await sentFor(env, userId, row.take_id);
  let batch: Awaited<ReturnType<typeof prepareExternalReturn>>;
  try {
    batch = await prepareExternalReturn(sent.manifest, sent.digest, scene, JSON.parse(row.document), approval);
  } catch (e) {
    throw new ApiError(422, e instanceof Error && !(e instanceof ZodError) ? e.message : "These changes cannot be accepted together.");
  }
  const response = await writeScene(env, userId, row.scene_id, { baseRevision: batch.baseRevision, ops: batch.ops }, "live-link", "drawn", id);
  const body = (await response.json()) as { revision?: number; error?: string; details?: { revision?: number } };
  if (response.ok) return settle(body.revision!, false);
  if (response.status === 409) {
    const other = await alreadyWritten();
    if (other) return settle(other, true);
    throw stale(body.details?.revision ?? scene.revision + 1);
  }
  throw new ApiError(response.status as 422, body.error ?? "These changes could not be saved.", body.details);
}

/** Keep the scene as it is. */
export async function rejectInbound(env: Env, userId: string, id: string) {
  const row = await ownedInbound(env, userId, id);
  const done = await env.DB.prepare("UPDATE live_link_inbox SET status = 'rejected', decided_at = ? WHERE id = ? AND user_id = ? AND status = 'waiting'")
    .bind(now(), id, userId).run();
  if (!done.meta.changes && row.status === "accepted") throw new ApiError(409, "This change was already accepted.");
  return { status: "rejected" as const };
}
