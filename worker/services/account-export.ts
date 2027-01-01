/**
 * Everything of one account to take away (#1118): its records as JSON in one ZIP,
 * and its files in as many ZIPs as they need.
 *
 * Each ZIP is made while it is downloaded, from what is stored at that moment.
 * No copy is kept, so nothing has to expire or be deleted.
 */
import type { Env } from "../env";
import { notFound } from "../lib/errors";
import { estimateRoot, userRoot } from "../lib/storage-keys";
import { zipStream, type UnmeasuredEntry, type ZipEntry } from "../lib/zip";
import { PROJECT_FILE_SOURCE } from "./file-scan";
import { projectFilePrefix } from "./projectFiles";
import { WorkSessions } from "./sessions";
import { accountFiles } from "./storage-limit";

interface Table {
  where?: string; omit?: string[]; page?: number;
  /** For a table without row ids: a text column that differs in every row of one account. */
  by?: string;
}
const OF_MY_SCENES = "scene_id IN (SELECT id FROM scenes WHERE user_id = ?1)";
const OF_MY_PACKAGES = "package_id IN (SELECT id FROM export_packages WHERE user_id = ?1)";
const OF_MY_PIECES = "piece_id IN (SELECT id FROM build_pieces WHERE user_id = ?1)";
const OF_MY_SOURCES = "source_id IN (SELECT id FROM evidence_sources WHERE user_id = ?1)";
/** Rows that hold a whole scene: few at a time. */
const LARGE = 10;

/** Tables in the archive. `omit` names secrets, what belongs to someone else, and what an operator typed. */
export const EXPORTED: Record<string, Table> = {
  users: { where: "id = ?1", omit: ["password_hash"] },
  projects: {}, project_files: {}, sound_stem_versions: {}, project_chats: {},
  evidence_sources: {}, evidence_versions: { where: OF_MY_SOURCES }, evidence_items: {}, evidence_approvals: {}, evidence_pins: { where: OF_MY_SOURCES },
  chat_messages: {}, project_versions: {}, tasks: {}, sprints: {},
  scenes: { page: LARGE }, takes: { page: LARGE }, scene_operations: { where: OF_MY_SCENES, page: LARGE }, scene_commands: {},
  breakdowns: { page: LARGE }, generation_jobs: { page: 50 },
  generation_plans: { page: LARGE }, generation_plan_steps: {},
  build_pieces: { page: 50 }, build_parts: { where: OF_MY_PIECES }, build_dimension_checks: { where: OF_MY_PIECES, omit: ["checked_by"] },
  export_packages: { omit: ["snapshot"], page: 50 }, take_publications: { page: 50 }, publication_acknowledgements: {},
  package_share_grants: { omit: ["token_hash", "password_hash"] }, package_downloads: { where: OF_MY_PACKAGES },
  package_receipts: { where: OF_MY_PACKAGES }, package_receipt_claims: { where: OF_MY_PACKAGES }, export_validations: { where: OF_MY_PACKAGES },
  review_links: { omit: ["token_hash", "password_hash"] }, review_comments: {}, review_decisions: {}, review_viewpoints: {}, review_take_comments: {}, notifications: {},
  api_tokens: { omit: ["token_hash"] }, mcp_proposals: { page: 50 }, scene_links: {}, oauth_audit: {},
  connector_connections: { omit: ["token_ciphertext"] }, connector_receipts: { page: 50 }, live_link_inbox: { page: LARGE }, live_link_receivers: {},
  sessions: { omit: ["id"] }, password_resets: { omit: ["id"] },
  workspace_credit_wallets: {}, workspace_credit_reservations: { by: "job_id" }, credit_ledger: { omit: ["actor_user_id", "reason"] }, credit_lots: {}, credit_disputes: { by: "id" },
  usage_events: { omit: ["reported_by"] }, usage_counters: {}, plan_overrides: { omit: ["granted_by", "reason"] }, account_deletions: {},
};

/** Tables that name an account and are left out, with the reason. */
export const NOT_EXPORTED: Record<string, string> = {
  admin_grants: "the operators' own record, with other people in it",
  connector_previews: "an import that was shown and not yet accepted",
  credit_postings: "how a ledger line was split over lots; the ledger and the lots are included",
  export_dispatches: "the state of a queue",
  oauth_codes: "one-time sign-in secrets",
  project_media_versions: "the state of upload safety checks; the files that passed are included",
  scene_creations: "guards against a repeated request; the scene is included",
  storage_holds: "lives as long as one upload",
};

/** Conversations are not in the database: each work session keeps its own (#1368). */
async function* conversations(env: Env, userId: string): AsyncGenerator<Uint8Array> {
  const text = new TextEncoder();
  let first = true;
  yield text.encode("[");
  for await (const { messages, ...kept } of new WorkSessions(env).everything(userId)) {
    yield text.encode(`${first ? "\n" : ",\n"}${JSON.stringify(kept).slice(0, -1)},"messages":[`);
    first = false;
    let separator = "";
    for await (const message of messages()) {
      yield text.encode(`${separator}\n${JSON.stringify(message)}`);
      separator = ",";
    }
    yield text.encode("]}");
  }
  yield text.encode("\n]\n");
}

/** One table as a JSON list, read a page at a time. */
async function* rows(db: D1Database, name: string, userId: string): AsyncGenerator<Uint8Array> {
  const { where = "user_id = ?1", omit = [], page = 200, by = "rowid" } = EXPORTED[name];
  const text = new TextEncoder();
  let after: unknown = by === "rowid" ? -1 : "", first = true;
  yield text.encode("[");
  for (;;) {
    const { results } = await db.prepare(`SELECT ${by} AS _row, * FROM ${name} WHERE ${where} AND ${by} > ?2 ORDER BY ${by} LIMIT ?3`)
      .bind(userId, after, page).all<Record<string, unknown>>();
    for (const { _row, ...row } of results) {
      after = _row;
      for (const column of omit) delete row[column];
      yield text.encode(`${first ? "\n" : ",\n"}${JSON.stringify(row)}`);
      first = false;
    }
    if (results.length < page) break;
  }
  yield text.encode("\n]\n");
}

function stream(source: AsyncGenerator<Uint8Array>): ReadableStream<Uint8Array> {
  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await source.next();
      if (done) controller.close(); else controller.enqueue(value);
    },
    async cancel() { await source.return(undefined); },
  });
}

const README = (at: string) => `Your Scenographist account, ${at}

data/     One JSON list for each kind of record. Text columns that hold JSON are kept as they are stored.
work_sessions.json holds your work sessions with every message in them.
files-*.zip, downloaded next to this one, hold your files:
  files/      uploads, images, models, worlds, layouts and packages
  estimates/  saved estimates

r2_key, output_keys and similar columns name a file: users/<your id>/a/b is files/a/b in those archives.
Passwords, tokens and session ids are left out. A project in Recently deleted is included, with its deleted_at.
`;

/** The records of an account. */
export function exportRecords(env: Env, userId: string, at = new Date()): ReadableStream<Uint8Array> {
  const entries: UnmeasuredEntry[] = [
    { name: "README.txt", open: async () => new TextEncoder().encode(README(at.toISOString())) },
    ...Object.keys(EXPORTED).map((name) => ({ name: `data/${name}.json`, open: async () => stream(rows(env.DB, name, userId)) })),
    { name: "data/work_sessions.json", open: async () => stream(conversations(env, userId)) },
  ];
  return zipStream(entries, at);
}

/** A ZIP holds at most this much, so that one download can finish in one request. */
export const PART = { files: 400, bytes: 1024 ** 3 };

interface Part { first: string; last: string; files: number; bytes: number }

/** How the files are divided. A part is named by its first and last file, so a new file does not move the others. */
export async function exportParts(env: Env, userId: string, limit = PART): Promise<Part[]> {
  const parts: Part[] = [];
  for await (const { key, size } of accountFiles(env, userId)) {
    const part = parts.at(-1);
    if (part && part.files < limit.files && part.bytes + size <= limit.bytes)
      Object.assign(part, { last: key, files: part.files + 1, bytes: part.bytes + size });
    else parts.push({ first: key, last: key, files: 1, bytes: size });
  }
  return parts;
}

/** One part. It is found again among the account's own files, so a key of someone else's finds nothing. */
export async function exportFiles(env: Env, userId: string, first: string, last: string, limit = PART) {
  const entries: ZipEntry[] = [];
  let bytes = 0, inside = false, ended = false;
  // A file whose safety check was withdrawn is not handed out here either (#363).
  const { results } = await env.DB.prepare("SELECT project_id, revision FROM project_media_versions WHERE tenant_id = ? AND state = 'revoked' AND substr(source_id, 1, ?) = ?")
    .bind(userId, PROJECT_FILE_SOURCE.length, PROJECT_FILE_SOURCE).all<{ project_id: string; revision: string }>();
  const withdrawn = new Set(results.map((r) => projectFilePrefix(userId, r.project_id) + r.revision));
  for await (const { key, size } of accountFiles(env, userId)) {
    inside ||= key === first;
    if (!inside) continue;
    if (!withdrawn.has(key)) entries.push({
      name: key.startsWith(userRoot(userId)) ? `files/${key.slice(userRoot(userId).length)}` : `estimates/${key.slice(estimateRoot(userId).length)}`,
      size,
      open: async () => {
        const object = await env.BUCKET.get(key);
        if (!object) throw new Error("A file was deleted during the download");
        return object.body;
      },
    });
    bytes += size;
    if ((ended = key === last)) break;
    if (entries.length > limit.files * 2 || bytes > limit.bytes * 2) break;
  }
  if (!ended) throw notFound("Your files changed. Open the export again for new links.");
  return entries;
}
