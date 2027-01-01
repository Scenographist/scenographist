/**
 * Deep readiness check (PRD8). /api/health only says the Worker answers; this
 * asks each thing a request depends on and reports them one by one, so a
 * failed database is told apart from a failed queue.
 *
 * The checks read only: two fixed queries, one storage listing of at most one
 * object, and a look at the queue binding (nothing is ever sent). `schedule`
 * fails when an hourly job has not worked for over two hours. Each has a time
 * limit. The answer holds a state and a duration per dependency and
 * nothing else: no error text, no names, no keys.
 */
import type { Env } from "../env";
import { scheduleReport } from "./schedule";

/** The header an operator's probe sends the shared secret in. */
export const READINESS_HEADER = "X-Readiness-Secret";
/** A shorter secret is treated as not set, so a weak one cannot open the endpoint. */
export const READINESS_SECRET_MIN_LENGTH = 32;
/** Longest one dependency may take before it counts as failed. */
export const READINESS_TIMEOUT_MS = 2000;

export type DependencyName = "database" | "storage" | "queue" | "schedule";
export interface DependencyReport {
  status: "ok" | "failed";
  durationMs: number;
}
export interface ReadinessReport {
  status: "ok" | "failed";
  checks: Record<DependencyName, DependencyReport>;
}

/** The configured secret, or null when the endpoint is closed. */
export function readinessSecret(env: Pick<Env, "READINESS_SECRET">): string | null {
  const secret = env.READINESS_SECRET;
  return typeof secret === "string" && secret.length >= READINESS_SECRET_MIN_LENGTH ? secret : null;
}

/**
 * Compares the sent value with the secret without an early exit. Both are
 * hashed first, so the comparison always runs over 32 bytes and its timing
 * says nothing about the secret's length or how much of a guess matched.
 */
export async function secretMatches(sent: string | undefined, secret: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(sent ?? "")),
    crypto.subtle.digest("SHA-256", encoder.encode(secret)),
  ]);
  const left = new Uint8Array(a);
  const right = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left[i] ^ right[i];
  return diff === 0 && sent !== undefined;
}

async function timed(check: () => Promise<boolean>, timeoutMs: number): Promise<DependencyReport> {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let ok = false;
  try {
    ok = await Promise.race([
      // A check that throws at once must not escape the race.
      Promise.resolve().then(check),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs);
      }),
    ]);
  } catch {
    // The reason stays out of the answer and the log: it may name a resource.
    ok = false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  return { status: ok ? "ok" : "failed", durationMs: Math.max(0, Date.now() - started) };
}

/** Runs the checks side by side; one failing never hides another. */
export async function checkReadiness(
  env: Pick<Env, "DB" | "BUCKET" | "GENERATION_QUEUE">,
  timeoutMs: number = READINESS_TIMEOUT_MS,
): Promise<ReadinessReport> {
  const [database, storage, queue, schedule] = await Promise.all([
    timed(async () => {
      const row = await env.DB.prepare("SELECT 1 AS ok").first<{ ok: number }>();
      return row?.ok === 1;
    }, timeoutMs),
    timed(async () => {
      const listing = await env.BUCKET.list({ limit: 1 });
      return Array.isArray(listing?.objects);
    }, timeoutMs),
    // Presence only: sending a message would start real work.
    timed(async () => typeof env.GENERATION_QUEUE?.send === "function", timeoutMs),
    // Not the operator alerts: their destination can be down while the app is well.
    timed(async () => (await scheduleReport(env)).every((task) => !task.late || task.task === "sendAlerts"), timeoutMs),
  ]);
  const checks = { database, storage, queue, schedule };
  const ok = Object.values(checks).every((check) => check.status === "ok");
  return { status: ok ? "ok" : "failed", checks };
}
