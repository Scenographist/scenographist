/**
 * Reads the dead-letter queue (#1325). A message arrives there when even its
 * failure could not be written, usually because the database was down. Nothing
 * is run again: the work it left waiting is ended or handed to the export
 * repair, and the message is recorded by its ids.
 */
import type { Env } from "../env";
import { recordExportRepair } from "./export/dispatch";

/** How wrangler.toml names the dead-letter queue of every environment. */
export const isDeadLetterQueue = (name: string) => name.endsWith("-dlq");
/** The longest wait between tries. With 100 tries (wrangler.toml) a message outlasts four days. */
export const MAX_WAIT_SECONDS = 60 * 60;

type Letter = { kind: "generation" | "export" | "unknown"; id: string | null };

const text = (value: unknown) => (typeof value === "string" && value.length > 0 && value.length <= 100 ? value : null);

async function settle(env: Env, body: unknown): Promise<Letter> {
  const message = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const packageId = text(message.packageId), jobId = text(message.jobId), userId = text(message.userId);
  if (message.kind === "export" && packageId) {
    const fileId = text(message.fileId);
    if ("final" in message || fileId)
      await recordExportRepair(env, message as never, "final" in message ? "lost_finaliser" : "lost_file");
    return { kind: "export", id: packageId };
  }
  if (jobId && userId) {
    const at = new Date().toISOString();
    // Only a job that never started: a running or finished one has its own record.
    await env.DB.prepare(
      "UPDATE generation_jobs SET status = 'failed', error = ?1, finished_at = ?2, updated_at = ?2 WHERE id = ?3 AND user_id = ?4 AND status = 'queued'",
    ).bind("Could not start generation", at, jobId, userId).run();
    return { kind: "generation", id: jobId };
  }
  return { kind: "unknown", id: null };
}

export async function handleDeadLetters(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  for (const message of batch.messages) {
    try {
      const letter = await settle(env, message.body);
      await env.DB.prepare(
        "INSERT INTO dead_letters (message_id, kind, target_id, recorded_at) VALUES (?, ?, ?, ?) ON CONFLICT (message_id) DO NOTHING",
      ).bind(message.id, letter.kind, letter.id, new Date().toISOString()).run();
      console.error(`Dead letter recorded: ${letter.kind}`);
      message.ack();
    } catch {
      console.error("Dead letter could not be recorded; it stays in its queue");
      message.retry({ delaySeconds: Math.min(MAX_WAIT_SECONDS, 60 * message.attempts) });
    }
  }
}

export async function deadLettersSince(env: Pick<Env, "DB">, since: string): Promise<number> {
  const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM dead_letters WHERE recorded_at >= ?").bind(since).first<{ n: number }>();
  return row?.n ?? 0;
}
