/**
 * Notices for the owner of a scene (#1093): one stored row per event, so a
 * person who was away finds it when they come back. Only the account named in
 * `userId` ever reads it, and nothing is sent outside the app.
 */
import type { Env } from "../env";
import type { Notice, NoticeKind, NoticeList, Waiting } from "../../shared/schema";
import { liveScene } from "../db/deleted";
import { id as newId, now } from "../lib/ids";
import { clip, reviewHref, toIso } from "../lib/dashboard-text";
import { LISTED } from "./mcp/proposals";

export interface NoticeInput {
  userId: string;
  kind: NoticeKind;
  /** When given, the notice is written only if this scene belongs to `userId`. */
  sceneId?: string | null;
  takeId?: string | null;
  /** The comment, decision, job or invoice it is about. */
  subjectId?: string | null;
  /** The same for every repeat of one event: a second call writes nothing. */
  eventKey: string;
}

/**
 * Record a notice. Safe to repeat, and never throws: the review, job or payment
 * it is about has already happened and must not fail because of it. False when
 * nothing new was written.
 */
export async function notify(env: Env, notice: NoticeInput): Promise<boolean> {
  try {
    const { meta } = await env.DB.prepare(
      `INSERT INTO notifications (id, user_id, kind, scene_id, take_id, subject_id, event_key, created_at)
       SELECT ?1, u.id, ?3, ?4, (SELECT t.id FROM takes t WHERE t.id = ?5 AND t.user_id = u.id), ?6, ?7, ?8 FROM users u
       WHERE u.id = ?2 AND (?4 IS NULL OR EXISTS (SELECT 1 FROM scenes s WHERE s.id = ?4 AND s.user_id = u.id))
       ON CONFLICT (user_id, event_key) DO NOTHING`,
    )
      .bind(newId("ntc"), notice.userId, notice.kind, notice.sceneId ?? null, notice.takeId ?? null, notice.subjectId ?? null, notice.eventKey, now())
      .run();
    return meta.changes > 0;
  } catch {
    console.error(`Notice not stored: ${notice.kind}`);
    return false;
  }
}

/**
 * The notice that a plan's payment failed, for the billing webhook to store in
 * the same transaction as the failure itself: both or neither. `since` is when
 * the payment first failed, so later tries of the same payment add nothing.
 * Ends inside its WHERE clause, like the webhook's other statements.
 */
export const paymentFailedNotice = (userId: string, since: number | null) => ({
  sql: `INSERT OR IGNORE INTO notifications (id, user_id, kind, event_key, created_at)
        SELECT ?, id, ?, ?, ? FROM users WHERE id = ?`,
  args: [newId("ntc"), "invoice.payment_failed" satisfies NoticeKind, `payment_failed:${since ?? "undated"}`, now(), userId],
});

/** The notice for a job that has just ended. The job's own row says whose it is and how it ended. */
export async function notifyJob(env: Env, jobId: string) {
  try {
    const job = await env.DB.prepare(
      `SELECT user_id, scene_id, status FROM generation_jobs
       WHERE id = ? AND status IN ('succeeded','failed') AND COALESCE(error,'') <> 'Cancelled'`,
    )
      .bind(jobId)
      .first<{ user_id: string; scene_id: string | null; status: "succeeded" | "failed" }>();
    if (job)
      await notify(env, { userId: job.user_id, kind: `job_${job.status}`, sceneId: job.scene_id, subjectId: jobId, eventKey: `job:${jobId}:${job.status}` });
  } catch {
    console.error("Notice not stored: job");
  }
}

interface NoticeRow {
  seq: number;
  id: string;
  kind: NoticeKind;
  scene_id: string | null;
  title: string | null;
  created_at: string;
  read_at: string | null;
  who: string | null;
  words: string | null;
  decision: string | null;
  take_name: string | null;
  reason: string | null;
}
function describe(row: NoticeRow): Pick<Notice, "text" | "href"> {
  const review = row.scene_id ? reviewHref(row.scene_id) : "/dashboard";
  const on = row.take_name ? ` ${row.take_name}` : "";
  switch (row.kind) {
    case "review_comment":
      return { text: row.who ? clip(`${row.who} commented${on && ` on${on}`}: ${row.words}`) : "New review comment", href: review };
    case "review_decision":
      return { text: row.who ? clip(row.decision === "approved" ? `${row.who} approved${on}` : `${row.who} asked for changes${on && ` to${on}`}`) : "New review decision", href: review };
    case "job_succeeded":
      return { text: "Job finished", href: row.scene_id ? `/studio/${row.scene_id}` : "/queue" };
    case "job_failed":
      return { text: clip(`Job failed${row.reason ? ` · ${row.reason}` : ""}`), href: "/queue?status=failed" };
    case "invoice.payment_failed":
      return { text: "A payment did not go through", href: "/settings" };
    default:
      return { text: "New notice", href: "/dashboard" };
  }
}

export const NOTICE_PAGE = 50;
/** A notice about a deleted scene is hidden with it. */
const visible = `(n.scene_id IS NULL OR ${liveScene("n.scene_id")})`;
export async function unreadNotices(env: Env, userId: string) {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM notifications n WHERE n.user_id = ? AND n.read_at IS NULL AND ${visible}`)
    .bind(userId)
    .first<{ n: number }>();
  return row?.n ?? 0;
}
/**
 * Both counts for the account answer that every page reads anyway, so a page
 * asks for a list only when it has something in it. Null when they cannot be
 * read: signing in must not depend on them.
 */
export async function waiting(env: Env, userId: string): Promise<Waiting | null> {
  try {
    const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM mcp_proposals WHERE ${LISTED}`).bind(userId).first<{ n: number }>();
    return { notices: await unreadNotices(env, userId), proposals: row?.n ?? 0 };
  } catch {
    console.error("Waiting counts not read");
    return null;
  }
}
/** The newest page, newest first; or, after `since`, the next page, oldest first, so none is missed. */
export async function listNotices(env: Env, userId: string, since: number | null): Promise<NoticeList> {
  const { results } = await env.DB.prepare(
    `SELECT n.seq, n.id, n.kind, n.scene_id, s.title, n.created_at, n.read_at,
            COALESCE(c.author_name, d.reviewer_name) AS who, substr(c.body, 1, 140) AS words, d.decision,
            COALESCE(t.name, l.take_name) AS take_name, substr(COALESCE(j.error, j.status_reason), 1, 140) AS reason
     FROM notifications n
     LEFT JOIN scenes s ON s.id = n.scene_id AND s.user_id = n.user_id
     LEFT JOIN takes t ON t.id = n.take_id AND t.user_id = n.user_id
     LEFT JOIN review_comments c ON n.kind = 'review_comment' AND c.id = n.subject_id AND c.user_id = n.user_id
     LEFT JOIN review_decisions d ON n.kind = 'review_decision' AND d.id = n.subject_id AND d.user_id = n.user_id
     LEFT JOIN review_links l ON l.id = COALESCE(c.link_id, d.link_id)
     LEFT JOIN generation_jobs j ON n.kind = 'job_failed' AND j.id = n.subject_id AND j.user_id = n.user_id
     WHERE n.user_id = ? AND n.seq > ? AND ${visible} ORDER BY n.seq ${since === null ? "DESC" : "ASC"} LIMIT ${NOTICE_PAGE}`,
  )
    .bind(userId, since ?? 0)
    .all<NoticeRow>();
  const notifications: Notice[] = results.map((row) => ({
    id: row.id, seq: row.seq, kind: row.kind, ...describe(row), sceneId: row.scene_id, sceneTitle: row.title, at: toIso(row.created_at), read: !!row.read_at,
  }));
  return {
    notifications,
    unread: await unreadNotices(env, userId),
    /** Pass as `since` to read what comes next. */
    cursor: Math.max(since ?? 0, ...results.map((row) => row.seq)),
  };
}
export async function markNoticeRead(env: Env, userId: string, id: string) {
  const { meta } = await env.DB.prepare(`UPDATE notifications AS n SET read_at = COALESCE(read_at, ?) WHERE n.id = ? AND n.user_id = ? AND ${visible}`).bind(now(), id, userId).run();
  return meta.changes > 0;
}
/** Up to the newest one the person was shown, so a notice that has just arrived stays unread. */
export async function markNoticesRead(env: Env, userId: string, through: number) {
  await env.DB.prepare(`UPDATE notifications AS n SET read_at = ? WHERE n.user_id = ? AND n.seq <= ? AND n.read_at IS NULL AND ${visible}`).bind(now(), userId, through).run();
}
