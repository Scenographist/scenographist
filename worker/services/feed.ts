import type { Env } from "../env";
import type { FeedChange } from "../../shared/live-feed";

/** Longest that saving a state waits for the live channel. */
const WAIT_MS = 2000;

/**
 * Tell the account's open pages what changed (#1144). Call it after the state
 * is saved. It never fails the work: pages also check now and then themselves.
 */
export async function publishChange(env: Env, userId: string, change: FeedChange): Promise<void> {
  if (!env.USER_FEED) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const sent = env.USER_FEED.get(env.USER_FEED.idFromName(userId)).publish(change);
    await Promise.race([sent, new Promise((_, no) => { timer = setTimeout(() => no(new Error("timeout")), WAIT_MS); })]);
  } catch {
    console.error(`Live update for ${change.topic} ${change.id} not delivered`);
  } finally {
    clearTimeout(timer);
  }
}

/** The state a job has now, for a caller that does not know which of several writers won. */
export async function publishJob(env: Env, userId: string, jobId: string): Promise<void> {
  if (!env.USER_FEED) return;
  const row = await env.DB.prepare("SELECT status, progress, scene_id FROM generation_jobs WHERE id = ? AND user_id = ?")
    .bind(jobId, userId).first<{ status: string; progress: number | null; scene_id: string | null }>().catch(() => null);
  if (row) await publishChange(env, userId, { topic: "job", id: jobId, status: row.status, progress: row.progress ?? 0, sceneId: row.scene_id });
}

/** The same for an export package, whose cancelled state is a time beside a failed status. */
export async function publishExport(env: Env, packageId: string): Promise<void> {
  if (!env.USER_FEED) return;
  const row = await env.DB.prepare("SELECT user_id, scene_id, status, cancelled_at FROM export_packages WHERE id = ?")
    .bind(packageId).first<{ user_id: string; scene_id: string | null; status: string; cancelled_at: string | null }>().catch(() => null);
  if (row) await publishChange(env, row.user_id, { topic: "export", id: packageId, status: row.cancelled_at ? "cancelled" : row.status, sceneId: row.scene_id });
}
