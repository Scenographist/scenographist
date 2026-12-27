/**
 * Reads the dead-letter queue (#1325). A message arrives there when even its
 * failure could not be written, usually because the database was down. It is
 * recorded by its ids and nothing else happens: the job's Durable Object sends
 * a queued job again by itself, and the hourly sweep repairs exports, so a job
 * whose message is here may still be going to run.
 */
import type { Env } from "../env";

/** Preflight refuses a dead-letter queue without this ending. */
export const isDeadLetterQueue = (name: string) => name.endsWith("-dlq");
/** The longest wait between tries. 100 tries (wrangler.toml) last almost three days. */
export const MAX_WAIT_SECONDS = 60 * 60;

const text = (value: unknown) => (typeof value === "string" && value.length > 0 && value.length <= 100 ? value : null);

function letter(body: unknown): { kind: "generation" | "export" | "unknown"; id: string | null } {
  const message = (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  const packageId = text(message.packageId), jobId = text(message.jobId);
  if (message.kind === "export" && packageId) return { kind: "export", id: packageId };
  return jobId ? { kind: "generation", id: jobId } : { kind: "unknown", id: null };
}

export async function handleDeadLetters(batch: MessageBatch<unknown>, env: Env): Promise<void> {
  for (const message of batch.messages) {
    try {
      const { kind, id } = letter(message.body);
      await env.DB.prepare(
        "INSERT INTO dead_letters (message_id, kind, target_id, recorded_at) VALUES (?, ?, ?, ?) ON CONFLICT (message_id) DO NOTHING",
      ).bind(message.id, kind, id, new Date().toISOString()).run();
      console.error(`Dead letter recorded: ${kind}`);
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
