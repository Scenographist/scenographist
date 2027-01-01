/**
 * Recovery measures for #131, read-only, for the operations overview (#128)
 * to display.
 *
 * - Retries: continuation jobs (retry_of) created in the last 24 hours, and
 *   jobs that failed in that window.
 * - Dead letters: messages recorded in the last 24 hours (#1325). One that could
 *   not be recorded yet is still in its queue and not in this number.
 * - D1 to R2: rows that name an object R2 no longer holds ("missing"), and
 *   objects under a job or package prefix whose row is gone ("orphaned").
 *
 * - Held credits: reservations nobody settled (#547). Only a count and an age.
 *
 * Every check is bounded (newest rows, listed objects), and the report says
 * when a bound cut it short. Samples are opaque row ids or job/package ids:
 * never a key, prompt, title or user id.
 */
import { ALL_USERS } from "../../lib/storage-keys";
import type { Env } from "../../env";
import { deadLettersSince } from "../dead-letters";
import { HELD, HELD_AFTER_SECONDS } from "../workspace-credits";

export interface ConsistencyOptions {
  /** Newest succeeded rows per source whose objects are checked. */
  rowLimit?: number;
  /** R2 objects listed under users/ when looking for orphans. */
  listLimit?: number;
  /** Sample ids returned per finding. */
  sampleLimit?: number;
  nowMs?: number;
}

export interface MissingSource {
  source: "generation_jobs" | "export_files";
  rowsChecked: number;
  rowsWithMissingObjects: number;
  sample: string[];
  truncated: boolean;
}

export interface RecoveryReport {
  generatedAt: string;
  retries: { continuationsLast24h: number; failedLast24h: number };
  deadLetters: { observable: true; last24h: number; reason: string };
  /** Reservations still unsettled after 15 minutes, across all accounts. */
  heldCredits: { count: number; oldestAt: string | null };
  missing: MissingSource[];
  orphans: { objectsListed: number; orphanedObjects: number; orphanedOwners: string[]; truncated: boolean };
}

export const DEFAULT_ROW_LIMIT = 200;
export const DEFAULT_LIST_LIMIT = 5000;
export const DEFAULT_SAMPLE_LIMIT = 10;

/**
 * Which row owns an object, from its key. Only prefixes that carry a job or
 * package id are checked; other user uploads (references, scans) are not
 * owned by a row and are never reported as orphans.
 */
export type OwnerTable = "generation_jobs" | "export_packages" | "projects";

export function ownerOfKey(key: string): { table: OwnerTable; id: string } | null {
  const parts = key.split("/");
  if (parts[0] !== "users" || parts.length < 4) return null;
  const [, userId, area] = parts;
  // Project files (#152): users/<uid>/projects/<pid>/files/<sha256>. The
  // project must exist and belong to the user in the key.
  if (area === "projects" && parts[4] === "files" && parts.length === 6) return { table: "projects", id: `${userId}/${parts[3]}` };
  if (area === "models") return { table: "generation_jobs", id: parts[3].replace(/\.[^.]*$/, "") };
  if (area === "layouts") return { table: "generation_jobs", id: parts[3] };
  if (area === "worlds" && parts.length >= 6 && parts[3] !== "scans") return { table: "generation_jobs", id: parts[4] };
  if (area === "exports") return { table: "export_packages", id: parts[3] };
  return null;
}

function keysOf(value: string | null): string[] {
  if (!value) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
}

async function missingFor(
  env: Env,
  source: MissingSource["source"],
  rows: { id: string; keys: string[] }[],
  rowLimit: number,
  sampleLimit: number,
): Promise<MissingSource> {
  const missing: string[] = [];
  for (const row of rows.slice(0, rowLimit)) {
    const heads = await Promise.all(row.keys.map((key) => env.BUCKET.head(key)));
    if (heads.some((head) => !head)) missing.push(row.id);
  }
  return {
    source,
    rowsChecked: Math.min(rows.length, rowLimit),
    rowsWithMissingObjects: missing.length,
    sample: missing.slice(0, sampleLimit),
    truncated: rows.length > rowLimit,
  };
}

async function exists(env: Env, table: OwnerTable, ids: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  if (table === "projects") {
    // ids are "<userId>/<projectId>": a project counts only for its owner.
    for (const owned of ids) {
      const [userId, projectId] = owned.split("/");
      const row = await env.DB.prepare("SELECT 1 AS ok FROM projects WHERE id = ? AND user_id = ?").bind(projectId, userId).first();
      if (row) found.add(owned);
    }
    return found;
  }
  // D1 caps bound parameters per statement; 90 leaves room under the limit.
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const { results } = await env.DB.prepare(
      `SELECT id FROM ${table} WHERE id IN (${chunk.map(() => "?").join(",")})`,
    )
      .bind(...chunk)
      .all<{ id: string }>();
    for (const r of results) found.add(r.id);
  }
  return found;
}

export async function recoveryReport(env: Env, options: ConsistencyOptions = {}): Promise<RecoveryReport> {
  const rowLimit = options.rowLimit ?? DEFAULT_ROW_LIMIT;
  const listLimit = options.listLimit ?? DEFAULT_LIST_LIMIT;
  const sampleLimit = options.sampleLimit ?? DEFAULT_SAMPLE_LIMIT;
  const nowMs = options.nowMs ?? Date.now();
  const dayAgo = Math.floor(nowMs / 1000) - 86_400;

  const retries = await env.DB.prepare(
    `SELECT SUM(retry_of IS NOT NULL AND unixepoch(created_at) >= ?1) AS continuations,
            SUM(status = 'failed' AND unixepoch(COALESCE(finished_at, updated_at)) >= ?1) AS failed
       FROM generation_jobs`,
  )
    .bind(dayAgo)
    .first<{ continuations: number | null; failed: number | null }>();

  const held = await env.DB.prepare(
    `SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM workspace_credit_reservations
      WHERE ${HELD}`,
  )
    .bind(Math.floor(nowMs / 1000) - HELD_AFTER_SECONDS)
    .first<{ n: number; oldest: number | null }>();

  // One more row than the limit, so a cut-short check is reported.
  const jobs = await env.DB.prepare(
    `SELECT id, output_keys, r2_key FROM generation_jobs
      WHERE status = 'succeeded' ORDER BY COALESCE(finished_at, updated_at) DESC, id DESC LIMIT ?`,
  )
    .bind(rowLimit + 1)
    .all<{ id: string; output_keys: string | null; r2_key: string | null }>();
  const files = await env.DB.prepare(
    `SELECT f.id, f.r2_key FROM export_files f JOIN export_packages p ON p.id = f.package_id
      WHERE f.status = 'succeeded' AND p.expired_at IS NULL ORDER BY p.updated_at DESC, f.id DESC LIMIT ?`,
  )
    .bind(rowLimit + 1)
    .all<{ id: string; r2_key: string }>();

  const missing = [
    await missingFor(
      env,
      "generation_jobs",
      jobs.results.map((r) => {
        const keys = keysOf(r.output_keys);
        return { id: r.id, keys: keys.length ? keys : r.r2_key ? [r.r2_key] : [] };
      }),
      rowLimit,
      sampleLimit,
    ),
    await missingFor(env, "export_files", files.results.map((r) => ({ id: r.id, keys: [r.r2_key] })), rowLimit, sampleLimit),
  ];

  // Orphans: list users/ and keep objects a job or package should own.
  const owned = new Map<string, { table: OwnerTable; id: string }>();
  let listed = 0;
  let cursor: string | undefined;
  let truncated = false;
  do {
    const page = await env.BUCKET.list({ prefix: ALL_USERS, cursor, limit: Math.min(1000, listLimit - listed) });
    for (const object of page.objects) {
      const owner = ownerOfKey(object.key);
      if (owner) owned.set(object.key, owner);
    }
    listed += page.objects.length;
    cursor = page.truncated ? page.cursor : undefined;
    if (cursor && listed >= listLimit) {
      truncated = true;
      cursor = undefined;
    }
  } while (cursor);

  const byTable = { generation_jobs: new Set<string>(), export_packages: new Set<string>(), projects: new Set<string>() };
  for (const owner of owned.values()) byTable[owner.table].add(owner.id);
  const present = {
    generation_jobs: await exists(env, "generation_jobs", [...byTable.generation_jobs]),
    export_packages: await exists(env, "export_packages", [...byTable.export_packages]),
    projects: await exists(env, "projects", [...byTable.projects]),
  };
  const orphanOwners = new Set<string>();
  let orphanedObjects = 0;
  for (const owner of owned.values()) {
    if (present[owner.table].has(owner.id)) continue;
    orphanedObjects++;
    // A project owner id carries the user id; report only the project id.
    orphanOwners.add(owner.table === "projects" ? owner.id.split("/")[1] : owner.id);
  }

  const lost = await deadLettersSince(env, new Date(nowMs - 24 * 60 * 60 * 1000).toISOString());
  return {
    generatedAt: new Date(nowMs).toISOString(),
    retries: { continuationsLast24h: retries?.continuations ?? 0, failedLast24h: retries?.failed ?? 0 },
    deadLetters: {
      observable: true,
      last24h: lost,
      reason: `${lost} message(s) failed every delivery in the last 24 hours.`,
    },
    heldCredits: { count: held?.n ?? 0, oldestAt: held?.oldest ? new Date(held.oldest * 1000).toISOString() : null },
    missing,
    orphans: {
      objectsListed: listed,
      orphanedObjects,
      orphanedOwners: [...orphanOwners].slice(0, sampleLimit),
      truncated,
    },
  };
}

/**
 * GET /api/admin/recovery (#131): the report in the admin section envelope.
 * Run on demand, not with the overview's 60 s refresh, because it heads and
 * lists R2 objects. degraded: a row's object is missing or an object has no
 * row. A bound that cut a check short is said in the reason, never as zero.
 * unavailable: the check itself failed; no partial figures are returned.
 */
export interface RecoverySection {
  status: "ok" | "degraded" | "unavailable";
  asOf: string;
  /** Query time: the D1 and R2 reads are live. */
  sourceAsOf: string | null;
  reason: string | null;
  data?: RecoveryReport;
}

export async function recoverySection(env: Env, options: ConsistencyOptions = {}): Promise<RecoverySection> {
  const nowMs = options.nowMs ?? Date.now();
  const asOf = new Date(nowMs).toISOString();
  let report: RecoveryReport;
  try {
    report = await recoveryReport(env, { ...options, nowMs });
  } catch (err) {
    // Detail to the log only, as the overview's sections do.
    console.error("Recovery report failed:", (err as Error)?.message ?? "unknown");
    return { status: "unavailable", asOf, sourceAsOf: null, reason: "source query failed" };
  }
  const missingRows = report.missing.reduce((n, m) => n + m.rowsWithMissingObjects, 0);
  const cut = [...report.missing.filter((m) => m.truncated).map((m) => m.source), ...(report.orphans.truncated ? ["R2 listing"] : [])];
  const findings = [
    missingRows ? `${missingRows} row(s) name an object R2 no longer holds` : null,
    report.orphans.orphanedObjects ? `${report.orphans.orphanedObjects} object(s) have no owning row` : null,
    report.heldCredits.count ? `${report.heldCredits.count} credit reservation(s) were never settled` : null,
  ].filter((r): r is string => r !== null);
  const notes = [...findings, cut.length ? `partial check: bound reached for ${cut.join(", ")}` : null].filter(
    (r): r is string => r !== null,
  );
  return {
    status: findings.length ? "degraded" : "ok",
    asOf,
    sourceAsOf: report.generatedAt,
    reason: notes.length ? notes.join("; ") : null,
    data: report,
  };
}
