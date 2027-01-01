/**
 * Watch on the hourly schedule (#1323). Each job of a run records when it last
 * worked. The schedule cannot report its own silence, so the lateness is
 * judged where something else asks: /api/ready and the operations overview.
 */
import type { Env } from "../env";

/** A job added here later needs a row in scheduled_runs from its own migration, or it is late until its first run. */
export const SCHEDULED_TASKS = ["sweepDeleted", "pruneTelemetry", "recoverExports", "sweepJobCredits", "sweepCredits", "sweepQuarantine", "sweepRevocations", "sendAlerts", "sweepAccountDeletions", "pruneSignInFailures"] as const;
export type ScheduledTask = (typeof SCHEDULED_TASKS)[number];
/** Two hourly runs missed, and some minutes for a slow one. */
export const SCHEDULE_LATE_MS = (2 * 60 + 10) * 60 * 1000;

/** Keeps the later time, so a slow run that ends after a newer one cannot move it back. */
async function record(env: Pick<Env, "DB">, task: ScheduledTask, column: "last_ok_at" | "last_failed_at", at: string) {
  await env.DB.prepare(
    `INSERT INTO scheduled_runs (task, watched_since, ${column}) VALUES (?1, ?2, ?2)
     ON CONFLICT (task) DO UPDATE SET ${column} = MAX(COALESCE(${column}, ''), excluded.${column})`,
  ).bind(task, at).run();
}

/**
 * Runs one job and records how it ended. The job's own error is passed on; a
 * record that cannot be written is logged and never fails or hides the job.
 */
export async function watched<T>(env: Pick<Env, "DB">, task: ScheduledTask, run: () => Promise<T>): Promise<T> {
  const note = (column: "last_ok_at" | "last_failed_at") =>
    record(env, task, column, new Date().toISOString()).catch(() => console.error(`Schedule record failed for ${task}`));
  let result: T;
  try {
    result = await run();
  } catch (error) {
    await note("last_failed_at");
    throw error;
  }
  await note("last_ok_at");
  return result;
}

export interface TaskReport {
  task: ScheduledTask;
  lastOkAt: string | null;
  lastFailedAt: string | null;
  late: boolean;
}

/** Every known job, including one that has never run. */
export async function scheduleReport(env: Pick<Env, "DB">, nowMs = Date.now()): Promise<TaskReport[]> {
  const { results } = await env.DB.prepare(
    "SELECT task, watched_since, last_ok_at, last_failed_at FROM scheduled_runs",
  ).all<{ task: string; watched_since: string; last_ok_at: string | null; last_failed_at: string | null }>();
  const rows = new Map(results.map((row) => [row.task, row]));
  const start = rows.get("*")?.watched_since;
  return SCHEDULED_TASKS.map((task) => {
    const row = rows.get(task);
    // Without a time to count from, nothing shows that the job ever ran.
    const since = Date.parse(row?.last_ok_at ?? row?.watched_since ?? start ?? "");
    return {
      task,
      lastOkAt: row?.last_ok_at ?? null,
      lastFailedAt: row?.last_failed_at ?? null,
      late: !(nowMs - since <= SCHEDULE_LATE_MS),
    };
  });
}
