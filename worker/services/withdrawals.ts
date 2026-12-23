import type { Env } from "../env";
import { ApiError } from "../lib/errors";
import { COVERAGE_GAP_DAYS, COVERAGE_OBJECT } from "../durable/WithdrawalLog";
import type { WithdrawalTarget } from "../../shared/withdrawal-history";

/** The withdrawal record (#548). Nothing is recorded unless WITHDRAWAL_RECORD is "on". */
export type WithdrawalEnv = Pick<Env, "DB" | "WITHDRAWAL_LOG" | "WITHDRAWAL_RECORD">;
type LogEnv = Omit<WithdrawalEnv, "DB">;

const recording = (env: LogEnv) => env.WITHDRAWAL_RECORD === "on";
const log = (env: LogEnv, name: string) => env.WITHDRAWAL_LOG.get(env.WITHDRAWAL_LOG.idFromName(name));

/**
 * Delete something: note the request, delete, confirm. If the request cannot be
 * noted nothing is deleted. If deleting fails the entry stays unconfirmed, and
 * a retry picks it up. The caller has checked that the target is the user's.
 */
export async function withdraw<T>(env: LogEnv, userId: string, target: WithdrawalTarget, act: () => Promise<T>): Promise<T> {
  if (!recording(env)) return act();
  let sequence: number;
  try {
    sequence = await log(env, userId).ask(target);
  } catch (e) {
    console.error("Withdrawal record unavailable", e);
    throw new ApiError(503, "This could not be deleted right now. Nothing was changed; try again.");
  }
  const confirm = async () => {
    try {
      await log(env, userId).settle(sequence);
    } catch (e) {
      // The deletion happened. The entry stays unconfirmed for a person to read.
      console.error("Withdrawal not confirmed", e);
    }
  };
  let result: T;
  try {
    result = await act();
  } catch (e) {
    // Another request deleted it first.
    if (e instanceof ApiError && e.status === 404) await confirm();
    throw e;
  }
  if (!(result instanceof Response) || result.ok) await confirm();
  return result;
}

/** Access that has just been revoked. Never blocks the revocation: the hourly sweep records what this misses. */
export async function recordRevoked(env: LogEnv, userId: string, target: WithdrawalTarget): Promise<void> {
  if (!recording(env)) return;
  try {
    await log(env, userId).withdrawn([target]);
  } catch (e) {
    console.error("Revocation not recorded yet", e);
  }
}

/** Before storing a file: the same bytes may have been deleted from this project earlier. */
export async function recordFileReturning(env: LogEnv, userId: string, projectId: string, id: string): Promise<void> {
  if (!recording(env)) return;
  try {
    await log(env, userId).returned({ kind: "file", id, projectId });
  } catch (e) {
    console.error("Withdrawal record unavailable", e);
    throw new ApiError(503, "This file could not be saved right now. Try again.");
  }
}

const SWEEP_LIMIT = 1000;

/**
 * Hourly. D1 keeps revoked rows, so record any recent revocation the request
 * itself could not, then note that the record is complete up to now. If this
 * keeps failing, coverage restarts and older restore points are not trusted.
 */
export async function sweepRevocations(env: WithdrawalEnv, nowMs: number): Promise<void> {
  const at = new Date(nowMs).toISOString(), coverage = log(env, COVERAGE_OBJECT);
  if (!recording(env)) {
    await coverage.cover(false, at);
    return;
  }
  // An hour more than the gap coverage allows, so consecutive sweeps overlap.
  const from = new Date(nowMs - (COVERAGE_GAP_DAYS * 24 + 1) * 3_600_000).toISOString();
  const { results } = await env.DB.prepare(
    `SELECT 'api-token' AS kind, id, user_id FROM api_tokens WHERE revoked_at >= ?1
     UNION ALL SELECT 'review-link', id, user_id FROM review_links WHERE revoked_at >= ?1
     UNION ALL SELECT 'admin-grant', id, user_id FROM admin_grants WHERE revoked_at >= ?1
     LIMIT ?2`,
  ).bind(from, SWEEP_LIMIT + 1).all<{ kind: WithdrawalTarget["kind"]; id: string; user_id: string }>();
  if (results.length > SWEEP_LIMIT) throw new Error("Too many recent revocations for one sweep");
  const byUser = new Map<string, WithdrawalTarget[]>();
  for (const { kind, id, user_id } of results) byUser.set(user_id, [...(byUser.get(user_id) ?? []), { kind, id }]);
  for (const [userId, targets] of byUser) await log(env, userId).withdrawn(targets);
  await coverage.cover(true, at);
}
