/**
 * Private evidence of one project (#545, #546, #551). Every query names the
 * account and the project, so nothing here can answer from another one.
 *
 * What a person reads in a source is a statement with the brief's assertion
 * model (shared/brief-reference-evidence.ts): where it stands, what it is for
 * and whether somebody confirmed it. Its words are data, never instructions.
 */
import type { Env } from "../env";
import { referenceConflicts, type BriefReferenceAssertion } from "../../shared/brief-reference-evidence";
import {
  MAX_EVIDENCE_RESULTS, type CitedEvidence, type EvidenceApproval, type EvidenceCitation, type EvidenceConflict, type EvidenceItem, type EvidenceSearch,
  type EvidenceSource, type EvidenceSourceDetail, type EvidenceUse, type SourceState,
  type correctEvidence, type newApproval, type newEvidence, type newSource, type replaceSource, type resolveEvidence, type reviewEvidence,
} from "../../shared/project-evidence";
import type { z } from "zod";
import { ApiError, badRequest, notFound } from "../lib/errors";
import { id as newId, now } from "../lib/ids";
import { projectFileRevoked } from "./file-scan";
import { approvedFor, type MediaApproval, type MediaPurpose } from "./project-media-policy";
import { cleanFileName, projectFilePrefix, projectThumbnailKey, usableProjectFile } from "./projectFiles";

export const MAX_SOURCES = 200;
export const MAX_STATEMENTS = 1000;
/** Whose evidence, and of which project. The route has checked that this account owns it. */
export interface EvidenceScope { userId: string; projectId: string }

interface SourceRow { id: string; name: string; version: number; file_id: string; created_at: string; updated_at: string; needs_review: number }
interface ItemRow {
  id: string; source_id: string; version: number; body: string; decision: string; status: EvidenceItem["status"]; rationale: string | null;
  revision: number; corrects: string | null; corrected_by: string | null; operation_id: string; created_at: string; updated_at: string;
}
interface ApprovalRow {
  seq: number; source_id: string; version: number; purpose: string; audience: string; venue: string;
  outcome: EvidenceApproval["outcome"]; expires_at: number | null; note: string | null; created_at: string;
}

const conflict = (message: string, details?: unknown) => new ApiError(409, message, details);
const changed = (details?: unknown) => conflict("This changed since you opened it. Reload and try again.", details);
const toItem = (r: ItemRow): EvidenceItem => ({
  id: r.id, sourceId: r.source_id, version: r.version, text: r.body, decision: JSON.parse(r.decision), status: r.status,
  rationale: r.rationale, revision: r.revision, corrects: r.corrects, createdAt: r.created_at, updatedAt: r.updated_at,
});
const folded = (text: string) => text.normalize("NFKC").toLowerCase();
const searchText = (name: string, text: string, decision: EvidenceItem["decision"]) =>
  folded([name, text, "description" in decision.intent ? decision.intent.description : decision.intent.axis, ...decision.outputIds].join("\n"));

const SOURCE = `SELECT s.id, s.name, s.version, v.file_id, s.created_at, s.updated_at,
    (SELECT COUNT(*) FROM evidence_items i WHERE i.source_id = s.id AND i.status = 'needs-review') AS needs_review
  FROM evidence_sources s JOIN evidence_versions v ON v.source_id = s.id AND v.version = s.version
  WHERE s.project_id = ?1 AND s.user_id = ?2`;

async function stateOf(env: Env, scope: EvidenceScope, fileId: string): Promise<SourceState> {
  if (!(await env.BUCKET.head(projectFilePrefix(scope.userId, scope.projectId) + fileId))) return "missing";
  return (await projectFileRevoked(env, scope.userId, scope.projectId, fileId)) ? "withdrawn" : "ready";
}
async function toSource(env: Env, scope: EvidenceScope, r: SourceRow): Promise<EvidenceSource> {
  const state = await stateOf(env, scope, r.file_id), url = `/api/projects/${scope.projectId}/files/${r.file_id}`;
  const picture = state === "ready" && !!(await env.BUCKET.head(projectThumbnailKey(scope.userId, scope.projectId, r.file_id)));
  return {
    id: r.id, name: r.name, version: r.version, fileId: r.file_id, state, url: state === "ready" ? url : null,
    thumbnailUrl: picture ? `${url}?variant=thumb` : null, createdAt: r.created_at, updatedAt: r.updated_at, needsReview: r.needs_review,
  };
}
async function sourceRow(env: Env, scope: EvidenceScope, sourceId: string): Promise<SourceRow> {
  const row = await env.DB.prepare(`${SOURCE} AND s.id = ?3`).bind(scope.projectId, scope.userId, sourceId).first<SourceRow>();
  if (!row) throw notFound("Source not found");
  return row;
}
async function itemRow(env: Env, scope: EvidenceScope, itemId: string): Promise<ItemRow> {
  const row = await env.DB.prepare("SELECT * FROM evidence_items WHERE id = ? AND project_id = ? AND user_id = ?")
    .bind(itemId, scope.projectId, scope.userId).first<ItemRow>();
  if (!row) throw notFound("Statement not found");
  return row;
}

// ---- Sources -----------------------------------------------------------------

/** Newest first, a page at a time. */
export async function listSources(env: Env, scope: EvidenceScope, query: { cursor?: string; limit?: string }) {
  const limit = query.limit === undefined ? 50 : Number(query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw badRequest("A page holds 1 to 50 sources");
  const after = query.cursor === undefined ? null : /^(\d{4}-[0-9T:.Z-]{5,30})~([\w-]{1,100})$/.exec(query.cursor);
  if (query.cursor !== undefined && !after) throw badRequest("This page link is not valid. Reload the list.");
  const { results } = await env.DB.prepare(`${SOURCE} AND (?3 IS NULL OR s.created_at < ?3 OR (s.created_at = ?3 AND s.id > ?4)) ORDER BY s.created_at DESC, s.id LIMIT ?5`)
    .bind(scope.projectId, scope.userId, after?.[1] ?? null, after?.[2] ?? null, limit + 1).all<SourceRow>();
  const rows = results.slice(0, limit), last = rows.at(-1);
  return {
    sources: await Promise.all(rows.map((r) => toSource(env, scope, r))),
    next: results.length > limit && last ? `${last.created_at}~${last.id}` : null,
  };
}

export async function addSource(env: Env, scope: EvidenceScope, input: z.infer<typeof newSource>) {
  const file = await usableProjectFile(env, scope.userId, scope.projectId, input.fileId);
  if (!file) throw notFound("File not found");
  const existing = await env.DB.prepare(`${SOURCE} AND v.file_id = ?3 ORDER BY s.created_at LIMIT 1`).bind(scope.projectId, scope.userId, input.fileId).first<SourceRow>();
  if (existing) return { source: await toSource(env, scope, existing), added: false };
  const sourceId = newId("src"), at = now(), name = cleanFileName(input.name ?? decodeName(file));
  const [inserted] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO evidence_sources (id, user_id, project_id, name, version, created_at, updated_at)
      SELECT ?1, ?2, ?3, ?4, 1, ?5, ?5 WHERE (SELECT COUNT(*) FROM evidence_sources WHERE project_id = ?3) < ${MAX_SOURCES}
        AND NOT EXISTS (SELECT 1 FROM evidence_sources s JOIN evidence_versions v ON v.source_id = s.id AND v.version = s.version WHERE s.project_id = ?3 AND v.file_id = ?6)`)
      .bind(sourceId, scope.userId, scope.projectId, name, at, input.fileId),
    env.DB.prepare("INSERT INTO evidence_versions (source_id, version, file_id, created_at) SELECT id, 1, ?, ? FROM evidence_sources WHERE id = ?")
      .bind(input.fileId, at, sourceId),
  ]);
  if (!inserted.meta.changes) {
    const winner = await env.DB.prepare(`${SOURCE} AND v.file_id = ?3 LIMIT 1`).bind(scope.projectId, scope.userId, input.fileId).first<SourceRow>();
    if (winner) return { source: await toSource(env, scope, winner), added: false };
    throw conflict(`A project keeps up to ${MAX_SOURCES} sources. Remove one first.`);
  }
  return { source: await toSource(env, scope, await sourceRow(env, scope, sourceId)), added: true };
}
function decodeName(file: R2Object): string {
  const name = file.customMetadata?.filename ?? "Untitled";
  try { return decodeURIComponent(name); } catch { return name; }
}

/**
 * Put a newer file in a source's place. Only what was read in this source is
 * opened for review again; other sources, saved takes and decisions stay.
 */
export async function replaceVersion(env: Env, scope: EvidenceScope, sourceId: string, input: z.infer<typeof replaceSource>): Promise<EvidenceSourceDetail> {
  const source = await sourceRow(env, scope, sourceId);
  // The answer to an earlier try was lost.
  if (source.version === input.baseVersion + 1 && source.file_id === input.fileId) return sourceDetail(env, scope, sourceId);
  if (source.version !== input.baseVersion) throw changed({ version: source.version });
  if (source.file_id === input.fileId) throw badRequest("This is the same file");
  if (!(await usableProjectFile(env, scope.userId, scope.projectId, input.fileId))) throw notFound("File not found");
  const next = input.baseVersion + 1, at = now();
  const [moved] = await env.DB.batch([
    env.DB.prepare("UPDATE evidence_sources SET version = ?, updated_at = ? WHERE id = ? AND user_id = ? AND project_id = ? AND version = ?")
      .bind(next, at, sourceId, scope.userId, scope.projectId, input.baseVersion),
    env.DB.prepare(`INSERT INTO evidence_versions (source_id, version, file_id, created_at) SELECT id, ?2, ?3, ?4 FROM evidence_sources WHERE id = ?1 AND version = ?2
      ON CONFLICT (source_id, version) DO NOTHING`).bind(sourceId, next, input.fileId, at),
    env.DB.prepare(`UPDATE evidence_items SET status = 'needs-review', revision = revision + 1, updated_at = ?3
      WHERE source_id = ?1 AND user_id = ?4 AND version < ?2 AND status IN ('suggested','confirmed')`).bind(sourceId, next, at, scope.userId),
  ]);
  if (!moved.meta.changes) throw changed();
  return sourceDetail(env, scope, sourceId);
}

export async function removeSource(env: Env, scope: EvidenceScope, sourceId: string) {
  const { meta } = await env.DB.prepare("DELETE FROM evidence_sources WHERE id = ? AND user_id = ? AND project_id = ?").bind(sourceId, scope.userId, scope.projectId).run();
  if (!meta.changes) throw notFound("Source not found");
}

export async function sourceDetail(env: Env, scope: EvidenceScope, sourceId: string): Promise<EvidenceSourceDetail> {
  const row = await sourceRow(env, scope, sourceId);
  const [versions, approvals, items] = await env.DB.batch([
    env.DB.prepare("SELECT version, file_id, created_at FROM evidence_versions WHERE source_id = ? ORDER BY version DESC").bind(sourceId),
    env.DB.prepare("SELECT * FROM evidence_approvals WHERE source_id = ? AND user_id = ? ORDER BY seq DESC LIMIT 200").bind(sourceId, scope.userId),
    env.DB.prepare("SELECT * FROM evidence_items WHERE source_id = ? AND user_id = ? AND project_id = ? ORDER BY updated_at DESC, id LIMIT 200").bind(sourceId, scope.userId, scope.projectId),
  ]);
  const seen = new Set<string>(), at = Date.now();
  return {
    ...(await toSource(env, scope, row)),
    versions: (versions.results as { version: number; file_id: string; created_at: string }[]).map((v) => ({ version: v.version, fileId: v.file_id, createdAt: v.created_at })),
    approvals: (approvals.results as unknown as ApprovalRow[]).map((a) => {
      const use = JSON.stringify([a.version, a.purpose, a.audience, a.venue]), newest = !seen.has(use);
      seen.add(use);
      return {
        version: a.version, purpose: a.purpose as EvidenceUse["purpose"], audience: a.audience, venue: a.venue, outcome: a.outcome,
        expiresAt: a.expires_at === null ? null : new Date(a.expires_at).toISOString(), note: a.note, createdAt: a.created_at,
        current: newest && a.version === row.version && (a.expires_at === null || at < a.expires_at),
      };
    }),
    items: (items.results as unknown as ItemRow[]).map(toItem),
  };
}

// ---- Who may use a source ----------------------------------------------------

/** Keeps every decision. It covers this version and this use only. */
export async function decideUse(env: Env, scope: EvidenceScope, sourceId: string, input: z.infer<typeof newApproval>) {
  const source = await sourceRow(env, scope, sourceId);
  if (source.version !== input.version) throw changed({ version: source.version });
  const expiresAt = input.expiresAt === null ? null : Date.parse(input.expiresAt);
  if (expiresAt !== null && expiresAt <= Date.now()) throw badRequest("Choose an end date in the future");
  const { meta } = await env.DB.prepare(`INSERT INTO evidence_approvals (user_id, source_id, version, purpose, audience, venue, outcome, expires_at, note, created_at)
    SELECT user_id, id, version, ?, ?, ?, ?, ?, ?, ? FROM evidence_sources WHERE id = ? AND user_id = ? AND version = ?`)
    .bind(input.purpose, input.audience, input.venue, input.outcome, expiresAt, input.note ?? null, now(), sourceId, scope.userId, input.version).run();
  if (!meta.changes) throw changed();
  return sourceDetail(env, scope, sourceId);
}

/** What the owner allows now for each of these files, by their newest decision for each use. */
export async function approvedUses(env: Pick<Env, "DB">, scope: EvidenceScope, fileIds: string[]): Promise<Map<string, EvidenceUse[]>> {
  const allowed = new Map<string, EvidenceUse[]>();
  if (!fileIds.length) return allowed;
  const { results } = await env.DB.prepare(`SELECT file_id, purpose, audience, venue FROM (
      SELECT v.file_id, a.*, ROW_NUMBER() OVER (PARTITION BY v.file_id, a.purpose, a.audience, a.venue ORDER BY a.seq DESC) AS place
      FROM evidence_sources s JOIN evidence_versions v ON v.source_id = s.id AND v.version = s.version JOIN evidence_approvals a ON a.source_id = s.id AND a.version = s.version
      WHERE s.project_id = ? AND s.user_id = ? AND v.file_id IN (SELECT value FROM json_each(?)))
    WHERE place = 1 AND outcome = 'approved' AND (expires_at IS NULL OR expires_at > ?) ORDER BY purpose, audience, venue`)
    .bind(scope.projectId, scope.userId, JSON.stringify(fileIds), Date.now()).all<{ file_id: string } & EvidenceUse>();
  for (const { file_id, purpose, audience, venue } of results) allowed.set(file_id, [...(allowed.get(file_id) ?? []), { purpose, audience, venue }]);
  return allowed;
}

// ---- Statements --------------------------------------------------------------

/** A statement about a file names a place in that file, in the version it was read in. */
function requirePlace(decision: EvidenceItem["decision"], fileId: string) {
  if (!("fileId" in decision.locator) || decision.locator.fileId !== fileId) throw badRequest("Mark the place in this version of the file");
}
const requireScale = (decision: EvidenceItem["decision"]) => {
  if (decision.intent.role !== "dimension") return;
  if (decision.locator.kind === "image") throw conflict("A photo has no scale, so its measurement stays a suggestion.");
  if (decision.intent.metresPerUnit === null) throw conflict("Set the drawing's scale before you confirm this measurement.");
};
/** Two confirmed sizes for one output cannot both be right. The brief has the same rule. */
async function requireNoConflict(env: Env, scope: EvidenceScope, itemId: string, decision: EvidenceItem["decision"], dropped = itemId) {
  if (decision.intent.role !== "dimension") return;
  const { results } = await env.DB.prepare(`SELECT * FROM evidence_items WHERE project_id = ? AND user_id = ? AND id <> ? AND id <> ? AND status = 'confirmed'
    AND json_extract(decision, '$.intent.role') = 'dimension' ORDER BY id`).bind(scope.projectId, scope.userId, itemId, dropped).all<ItemRow>();
  const found = conflictsIn([...results.map(toItem), { id: itemId, version: 1, status: "confirmed", decision }]).filter((c) => c.evidence.includes(itemId));
  if (found.length) throw conflict("This conflicts with a confirmed size. Dismiss or correct that one first.", found);
}
/**
 * The same rule inside the write, for a size confirmed by another request after the check above. The names are SQL
 * parameters: the decision to confirm, the project, the account, and the statements that do not count.
 */
const noOtherSize = (decision: string, project: string, user: string, except: string) => `NOT EXISTS (SELECT 1 FROM evidence_items o, json_each(o.decision, '$.outputIds') name
    WHERE o.project_id = ${project} AND o.user_id = ${user} AND o.id NOT IN (${except}) AND o.status = 'confirmed' AND json_extract(o.decision, '$.intent.role') = 'dimension'
      AND json_extract(o.decision, '$.intent.axis') = json_extract(${decision}, '$.intent.axis') AND abs(json_extract(o.decision, '$.intent.metres') - json_extract(${decision}, '$.intent.metres')) > 0.0005
      AND name.value IN (SELECT value FROM json_each(${decision}, '$.outputIds')))`;
const byOperation = (env: Env, scope: EvidenceScope, operationId: string) =>
  env.DB.prepare("SELECT * FROM evidence_items WHERE project_id = ? AND user_id = ? AND operation_id = ?").bind(scope.projectId, scope.userId, operationId).first<ItemRow>();
type Statement = Pick<z.infer<typeof newEvidence>, "version" | "text" | "decision">;
/** The same submission again gives the first answer; another one under its id is refused. */
function replay(row: ItemRow, input: Statement, corrects: string | null, sourceId: string): EvidenceItem {
  if (row.body !== input.text || row.source_id !== sourceId || row.corrects !== corrects || JSON.stringify(input.decision) !== row.decision)
    throw conflict("This retry does not match what it repeats. Save it as a new statement.");
  return toItem(row);
}
const INSERT = `INSERT INTO evidence_items (id, user_id, project_id, source_id, version, body, decision, status, rationale, revision, corrects, search, operation_id, created_at, updated_at)`;

/** Always a suggestion first, whoever or whatever read it. */
export async function addStatement(env: Env, scope: EvidenceScope, input: z.infer<typeof newEvidence>) {
  const before = await byOperation(env, scope, input.operationId);
  if (before) return { item: replay(before, input, null, input.sourceId), added: false };
  const source = await sourceRow(env, scope, input.sourceId);
  if (source.version !== input.version) throw changed({ version: source.version });
  requirePlace(input.decision, source.file_id);
  const itemId = newId("evd");
  const { meta } = await env.DB.prepare(`${INSERT}
    SELECT ?1, ?2, ?3, s.id, s.version, ?4, ?5, 'suggested', NULL, 1, NULL, ?6, ?7, ?8, ?8 FROM evidence_sources s
    WHERE s.id = ?9 AND s.version = ?10 AND (SELECT COUNT(*) FROM evidence_items WHERE project_id = ?3) < ${MAX_STATEMENTS}
    ON CONFLICT (project_id, operation_id) DO NOTHING`)
    .bind(itemId, scope.userId, scope.projectId, input.text, JSON.stringify(input.decision), searchText(source.name, input.text, input.decision), input.operationId, now(), input.sourceId, input.version).run();
  if (meta.changes) return { item: toItem(await itemRow(env, scope, itemId)), added: true };
  const winner = await byOperation(env, scope, input.operationId);
  if (winner) return { item: replay(winner, input, null, input.sourceId), added: false };
  if ((await sourceRow(env, scope, input.sourceId)).version !== input.version) throw changed();
  throw conflict(`A project keeps up to ${MAX_STATEMENTS} statements. Remove a source first.`);
}

export async function reviewStatement(env: Env, scope: EvidenceScope, itemId: string, input: z.infer<typeof reviewEvidence>): Promise<EvidenceItem> {
  const row = await itemRow(env, scope, itemId), source = await sourceRow(env, scope, row.source_id);
  if (row.revision !== input.baseRevision || source.version !== input.version) throw changed({ revision: row.revision, version: source.version });
  if (row.corrected_by) throw conflict("This statement was corrected. Review the correction instead.");
  const decision = toItem(row).decision;
  if (input.decision === "confirm") {
    if (row.version !== source.version) {
      // A new drawing can move or rescale anything, so an old measurement is not carried over.
      if (decision.intent.role === "dimension") throw conflict("The file was replaced. Check this measurement in the new one and save a correction.");
      if ("fileId" in decision.locator) decision.locator.fileId = source.file_id;
    }
    requireScale(decision);
    await requireNoConflict(env, scope, itemId, decision);
  }
  const { meta } = await env.DB.prepare(`UPDATE evidence_items SET status = ?1, rationale = ?2, decision = ?3, version = CASE WHEN ?1 = 'confirmed' THEN ?4 ELSE version END, revision = revision + 1, updated_at = ?5
    WHERE id = ?6 AND user_id = ?7 AND revision = ?8 AND corrected_by IS NULL AND EXISTS (SELECT 1 FROM evidence_sources s WHERE s.id = source_id AND s.version = ?4)
      AND (?1 <> 'confirmed' OR ${noOtherSize("?3", "?9", "?7", "?6")})`)
    .bind(input.decision === "confirm" ? "confirmed" : "dismissed", input.rationale, JSON.stringify(decision), input.version, now(), itemId, scope.userId, input.baseRevision, scope.projectId).run();
  if (!meta.changes) {
    if (input.decision === "confirm") await requireNoConflict(env, scope, itemId, decision);
    throw changed();
  }
  return toItem(await itemRow(env, scope, itemId));
}

/**
 * Settle two sizes that disagree in one write: `keep` is confirmed and `drop` dismissed, or neither changes. A size that
 * was confirmed already stays as it is, with its own reason; the reason of this decision is then on the dismissed one.
 */
export async function resolveConflict(env: Env, scope: EvidenceScope, input: z.infer<typeof resolveEvidence>): Promise<{ keep: EvidenceItem; drop: EvidenceItem }> {
  const { baseRevisions: base, rationale } = input;
  const read = async () => ({ keep: await itemRow(env, scope, input.keep), drop: await itemRow(env, scope, input.drop) });
  const settled = ({ keep, drop }: { keep: ItemRow; drop: ItemRow }) => keep.status === "confirmed" && drop.status === "dismissed"
    && drop.corrected_by === null && drop.revision === base.drop + 1 && drop.rationale === rationale
    && (keep.revision === base.keep || (keep.revision === base.keep + 1 && keep.rationale === rationale));
  const answer = ({ keep, drop }: { keep: ItemRow; drop: ItemRow }) => ({ keep: toItem(keep), drop: toItem(drop) });
  const stale = ({ keep, drop }: { keep: ItemRow; drop: ItemRow }) => changed({ keep: keep.revision, drop: drop.revision });

  const rows = await read();
  // The answer to an earlier try was lost.
  if (settled(rows)) return answer(rows);
  if (rows.keep.revision !== base.keep || rows.drop.revision !== base.drop) throw stale(rows);
  const keep = toItem(rows.keep), drop = toItem(rows.drop);
  if (!conflictsIn([keep, drop]).length) throw conflict("These two statements do not disagree any more. Look at them again.");
  // As in a search: a file that is gone supports nothing, so there is nothing to choose between.
  for (const item of [keep, drop])
    if (await stateOf(env, scope, (await sourceRow(env, scope, item.sourceId)).file_id) !== "ready")
      throw conflict("The file of one of these statements was deleted or withdrawn, so they are not compared any more.");
  requireScale(keep.decision);
  await requireNoConflict(env, scope, keep.id, keep.decision, drop.id);
  await env.DB.prepare(`UPDATE evidence_items SET status = CASE id WHEN ?1 THEN 'confirmed' ELSE 'dismissed' END, rationale = ?3, revision = revision + 1, updated_at = ?4
    WHERE id IN (?1, ?2) AND project_id = ?5 AND user_id = ?6 AND NOT (id = ?1 AND status = 'confirmed')
      AND 2 = (SELECT COUNT(*) FROM evidence_items i JOIN evidence_sources s ON s.id = i.source_id AND s.version = i.version
        WHERE (i.id = ?1 AND i.revision = ?7) OR (i.id = ?2 AND i.revision = ?8))
      AND ${noOtherSize("?9", "?5", "?6", "?1, ?2")}`)
    .bind(keep.id, drop.id, rationale, now(), scope.projectId, scope.userId, base.keep, base.drop, JSON.stringify(keep.decision)).run();
  const after = await read();
  if (!settled(after)) {
    await requireNoConflict(env, scope, keep.id, keep.decision, drop.id);
    throw stale(after);
  }
  return answer(after);
}

/** The corrected statement replaces the old one, which stays readable with a pointer to it. */
export async function correctStatement(env: Env, scope: EvidenceScope, itemId: string, input: z.infer<typeof correctEvidence>) {
  const row = await itemRow(env, scope, itemId);
  const before = await byOperation(env, scope, input.operationId);
  if (before) return { item: replay(before, input, itemId, row.source_id), added: false };
  const source = await sourceRow(env, scope, row.source_id);
  if (row.revision !== input.baseRevision || source.version !== input.version) throw changed({ revision: row.revision, version: source.version });
  if (row.corrected_by) throw conflict("This statement was already corrected.");
  requirePlace(input.decision, source.file_id);
  requireScale(input.decision);
  await requireNoConflict(env, scope, itemId, input.decision);
  const nextId = newId("evd"), at = now();
  await env.DB.batch([
    env.DB.prepare(`UPDATE evidence_items SET status = 'dismissed', corrected_by = ?1, revision = revision + 1, updated_at = ?2
      WHERE id = ?3 AND user_id = ?4 AND revision = ?5 AND corrected_by IS NULL AND EXISTS (SELECT 1 FROM evidence_sources s WHERE s.id = source_id AND s.version = ?6)
        AND NOT EXISTS (SELECT 1 FROM evidence_items o WHERE o.project_id = ?7 AND o.operation_id = ?8)
        AND ${noOtherSize("?9", "?7", "?4", "?3")}`)
      .bind(nextId, at, itemId, scope.userId, input.baseRevision, input.version, scope.projectId, input.operationId, JSON.stringify(input.decision)),
    env.DB.prepare(`${INSERT}
      SELECT ?1, user_id, project_id, source_id, ?2, ?3, ?4, 'confirmed', ?5, 1, id, ?6, ?7, ?8, ?8 FROM evidence_items WHERE id = ?9 AND corrected_by = ?1`)
      .bind(nextId, input.version, input.text, JSON.stringify(input.decision), input.rationale, searchText(source.name, input.text, input.decision), input.operationId, at, itemId),
  ]);
  const saved = await byOperation(env, scope, input.operationId);
  if (!saved) {
    await requireNoConflict(env, scope, itemId, input.decision);
    throw changed();
  }
  return { item: replay(saved, input, itemId, row.source_id), added: saved.id === nextId };
}

/** Where a statement comes from and whether it may still be relied on. */
export async function citationOf(env: Env, scope: EvidenceScope, itemId: string): Promise<CitedEvidence> {
  const row = await itemRow(env, scope, itemId);
  return { ...await cite(env, scope, row, await sourceRow(env, scope, row.source_id)), item: toItem(row) };
}
async function cite(env: Env, scope: EvidenceScope, row: ItemRow, source: SourceRow): Promise<EvidenceCitation> {
  const digest = row.version === source.version ? source.file_id
    : (await env.DB.prepare("SELECT file_id FROM evidence_versions WHERE source_id = ? AND version = ?").bind(source.id, row.version).first<string>("file_id"))!;
  const file = await stateOf(env, scope, digest);
  const state = file !== "ready" ? file : row.corrected_by ? "corrected" : row.version !== source.version || row.status === "needs-review" ? "superseded" : row.status === "confirmed" ? "current" : "not-confirmed";
  return {
    evidenceId: row.id, sourceId: source.id, sourceName: source.name, version: row.version, digest, locator: toItem(row).decision.locator, state,
    replacedBy: row.corrected_by, url: file === "ready" ? `/api/projects/${scope.projectId}/files/${digest}` : null,
  };
}

// ---- What one conversation may use -------------------------------------------

/** The chat's own project, or not found. The chat belongs to this account. */
export async function setChatSources(env: Env, scope: EvidenceScope, chatId: string, pins: { sourceId: string; version: number }[]) {
  for (const pin of pins) {
    const source = await sourceRow(env, scope, pin.sourceId);
    if (source.version !== pin.version) throw changed({ sourceId: pin.sourceId, version: source.version });
  }
  await env.DB.batch([
    env.DB.prepare("DELETE FROM evidence_pins WHERE chat_id = ?").bind(chatId),
    ...pins.map((pin) => env.DB.prepare(`INSERT INTO evidence_pins (chat_id, source_id, version)
      SELECT c.id, s.id, s.version FROM project_chats c JOIN evidence_sources s ON s.project_id = c.project_id AND s.user_id = c.user_id
      WHERE c.id = ? AND c.user_id = ? AND s.id = ? AND s.version = ?`).bind(chatId, scope.userId, pin.sourceId, pin.version)),
  ]);
  return chatSources(env, scope, chatId);
}
export async function chatSources(env: Env, scope: EvidenceScope, chatId: string) {
  const { results } = await env.DB.prepare(`SELECT s.id, s.name, p.version AS pinned, s.version AS current FROM evidence_pins p JOIN evidence_sources s ON s.id = p.source_id
    JOIN project_chats c ON c.id = p.chat_id AND c.project_id = s.project_id WHERE p.chat_id = ? AND s.project_id = ? AND s.user_id = ? ORDER BY s.name, s.id`)
    .bind(chatId, scope.projectId, scope.userId).all<{ id: string; name: string; pinned: number; current: number }>();
  return results.map((r) => ({ sourceId: r.id, name: r.name, pinned: r.pinned, current: r.current }));
}

// ---- Finding evidence --------------------------------------------------------

export interface EvidenceQuery {
  text?: string;
  /** Leaves nothing out, and puts the statements first that have most of these words. For a question, which has words that no statement has. */
  near?: readonly string[];
  /** Only what this conversation chose, at the version it chose. */
  chatId?: string;
  /**
   * Who will see the answer and why. Without it the result is for the signed-in
   * owner's own eyes. With it, only confirmed statements of sources approved for
   * exactly this use come back. Pass it whenever the words leave the owner's screen,
   * a model included.
   */
  use?: EvidenceUse;
}

export async function findEvidence(env: Env, scope: EvidenceScope, query: EvidenceQuery): Promise<EvidenceSearch> {
  const terms = [...new Set(folded(query.text ?? "").split(/\s+/).filter(Boolean))];
  if (terms.length > 8 || (query.text ?? "").length > 200) throw badRequest("Search for up to 8 words");
  const near = [...new Set((query.near ?? []).map(folded))].slice(0, 8);
  const matching = near.length ? `${near.map((_, n) => `(instr(i.search, ?${terms.length + n + 4}) > 0)`).join(" + ")} DESC, ` : "";
  const { results: sources } = await env.DB.prepare(`${SOURCE} ORDER BY s.id LIMIT ${MAX_SOURCES}`).bind(scope.projectId, scope.userId).all<SourceRow>();
  const pins = query.chatId === undefined ? null : await chatSources(env, scope, query.chatId);
  let usable = pins ? sources.filter((s) => pins.some((p) => p.sourceId === s.id && p.pinned === s.version)) : sources;
  if (query.use) {
    const use = query.use, at = Date.now();
    // The newest decision for a use replaces earlier ones; the shared rule then judges it.
    const { results } = await env.DB.prepare(`SELECT * FROM (SELECT a.*, ROW_NUMBER() OVER (PARTITION BY a.source_id, a.version ORDER BY a.seq DESC) AS place
        FROM evidence_approvals a JOIN evidence_sources s ON s.id = a.source_id AND s.version = a.version
        WHERE s.project_id = ? AND s.user_id = ? AND a.purpose = ? AND a.audience = ? AND a.venue = ?) WHERE place = 1`)
      .bind(scope.projectId, scope.userId, use.purpose, use.audience, use.venue).all<ApprovalRow>();
    usable = usable.filter((s) => {
      const media = { tenantId: scope.userId, projectId: scope.projectId, sourceId: s.id, revision: String(s.version), digest: s.file_id };
      const decisions: MediaApproval[] = results.filter((a) => a.source_id === s.id)
        .map((a) => ({ ...media, purpose: a.purpose as MediaPurpose, audience: a.audience, venue: a.venue, outcome: a.outcome, expiresAt: a.expires_at }));
      return approvedFor(decisions, media, use, at);
    });
  }
  // The file itself decides last: a deleted or withdrawn one supports nothing, whatever the tables say.
  const states = await Promise.all(usable.map((s) => stateOf(env, scope, s.file_id)));
  usable = usable.filter((_, i) => states[i] === "ready");
  const byId = new Map(usable.map((s) => [s.id, s]));
  const statuses = query.use ? "'confirmed'" : "'confirmed','suggested'";
  const from = `FROM evidence_items i JOIN evidence_sources s ON s.id = i.source_id AND s.version = i.version
    WHERE i.project_id = ?1 AND i.user_id = ?2 AND i.status IN (${statuses}) AND i.source_id IN (SELECT value FROM json_each(?3))`;
  const ids = JSON.stringify(usable.map((s) => s.id));
  const [found, measured] = await env.DB.batch<ItemRow>([
    env.DB.prepare(`SELECT i.* ${from} ${terms.map((_, n) => `AND instr(i.search, ?${n + 4}) > 0`).join(" ")}
      ORDER BY i.status = 'confirmed' DESC, ${matching}i.updated_at DESC, i.id LIMIT ${MAX_EVIDENCE_RESULTS + 1}`)
      .bind(scope.projectId, scope.userId, ids, ...terms, ...near),
    env.DB.prepare(`SELECT i.* ${from} AND json_extract(i.decision, '$.intent.role') = 'dimension' ORDER BY i.id`).bind(scope.projectId, scope.userId, ids),
  ]);
  const rows = found.results.slice(0, MAX_EVIDENCE_RESULTS);
  return {
    results: rows.map((r) => {
      const source = byId.get(r.source_id)!;
      return {
        item: toItem(r),
        citation: {
          evidenceId: r.id, sourceId: source.id, sourceName: source.name, version: r.version, digest: source.file_id, locator: toItem(r).decision.locator,
          state: r.status === "confirmed" ? "current" as const : "not-confirmed" as const, replacedBy: null, url: `/api/projects/${scope.projectId}/files/${source.file_id}`,
        },
      };
    }),
    more: found.results.length > MAX_EVIDENCE_RESULTS,
    conflicts: conflictsIn(measured.results.map(toItem)),
    outdatedPins: (pins ?? []).filter((p) => p.pinned !== p.current),
  };
}
/** Two sources that give one output different sizes. The brief's own rule decides. */
function conflictsIn(items: Pick<EvidenceItem, "id" | "version" | "status" | "decision">[]): EvidenceConflict[] {
  const assertions: BriefReferenceAssertion[] = items.map((i) => ({ ...i.decision, id: i.id, digest: "", draftRevision: i.version, status: i.status }));
  return referenceConflicts(assertions).map((c) => ({ evidence: c.assertions as [string, string], axis: c.axis, valuesMetres: c.valuesMetres, outputs: c.outputs }));
}
