import type { Env } from "../env";
import { ApiError } from "../lib/errors";
import { COVERAGE_GAP_DAYS, COVERAGE_OBJECT, witnessObject } from "../durable/WithdrawalLog";
import type { WithdrawalTarget } from "../../shared/withdrawal-history";

/** The withdrawal record (#548). Nothing is recorded unless WITHDRAWAL_RECORD is "on". */
export type WithdrawalEnv = Pick<Env, "DB" | "WITHDRAWAL_LOG" | "WITHDRAWAL_RECORD">;
type LogEnv = Omit<WithdrawalEnv, "DB">;

const recording = (env: LogEnv) => env.WITHDRAWAL_RECORD === "on";
const log = (env: LogEnv, name: string) => env.WITHDRAWAL_LOG.get(env.WITHDRAWAL_LOG.idFromName(name));

/** Best effort: a witness that is behind can only miss a rewind, never report a false one. */
async function witness(env: LogEnv, userId: string, sequence: number): Promise<void> {
  try {
    await log(env, witnessObject(userId)).witness(sequence);
  } catch (e) {
    console.error("Withdrawal not witnessed", e);
  }
}

/** The change happened. If this fails the entry stays unconfirmed for a person to read. */
async function confirm(env: LogEnv, userId: string, sequence: number): Promise<void> {
  try {
    await log(env, userId).settle(sequence);
  } catch (e) {
    console.error("Withdrawal not confirmed", e);
  }
  await witness(env, userId, sequence);
}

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
  let result: T;
  try {
    result = await act();
  } catch (e) {
    // Another request deleted it first.
    if (e instanceof ApiError && e.status === 404) await confirm(env, userId, sequence);
    throw e;
  }
  if (!(result instanceof Response) || result.ok) await confirm(env, userId, sequence);
  return result;
}

/** Access that has just been revoked. Never blocks the revocation: the hourly sweep records what this misses. */
export async function recordRevoked(env: LogEnv, userId: string, ...targets: WithdrawalTarget[]): Promise<void> {
  if (!recording(env) || !targets.length) return;
  try {
    await witness(env, userId, await log(env, userId).withdrawn(targets));
  } catch (e) {
    console.error("Revocation not recorded yet", e);
  }
}

/**
 * Store a file. The same bytes may have been deleted from this project earlier:
 * then note the return, store, confirm. If storing fails the entry stays
 * unconfirmed, because the file may still be gone.
 */
export async function storeFile<T>(env: LogEnv, userId: string, projectId: string, id: string, store: () => Promise<T>): Promise<T> {
  if (!recording(env)) return store();
  let sequence: number | null;
  try {
    sequence = await log(env, userId).returning({ kind: "file", id, projectId });
  } catch (e) {
    console.error("Withdrawal record unavailable", e);
    throw new ApiError(503, "This file could not be saved right now. Try again.");
  }
  const stored = await store();
  if (sequence !== null) await confirm(env, userId, sequence);
  return stored;
}

/**
 * Before a scene's first edit since recording began. False when recording is
 * off. If it cannot be noted the edit is refused: letting it through would make
 * a coordinator that later loses its data look like a scene nobody edited.
 */
export async function noteSceneEdited(env: LogEnv, userId: string, sceneId: string): Promise<boolean> {
  if (!recording(env)) return false;
  try {
    await log(env, userId).sceneEdited(sceneId);
    return true;
  } catch (e) {
    console.error("Withdrawal record unavailable", e);
    throw new ApiError(503, "This change could not be saved right now. Nothing was changed; try again.");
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
  type Revoked = { kind: WithdrawalTarget["kind"]; id: string; user_id: string; project_id: string | null };
  // D1 joins at most five selects in one statement, so this asks in two.
  const read = await env.DB.batch<Revoked>([env.DB.prepare(
    `SELECT 'api-token' AS kind, id, user_id, NULL AS project_id FROM api_tokens WHERE revoked_at >= ?1
     UNION ALL SELECT 'review-link', id, user_id, NULL FROM review_links WHERE revoked_at >= ?1
     UNION ALL SELECT 'admin-grant', id, user_id, NULL FROM admin_grants WHERE revoked_at >= ?1
     UNION ALL SELECT DISTINCT 'file-check', revision, tenant_id, project_id FROM project_media_versions WHERE state = 'revoked' AND updated_at >= ?3
     UNION ALL SELECT 'package-link', id, user_id, NULL FROM package_share_grants WHERE revoked_at >= ?1
     LIMIT ?2`,
  ).bind(from, SWEEP_LIMIT + 1, Date.parse(from)), env.DB.prepare(
    "SELECT 'estimate-link' AS kind, id, user_id, NULL AS project_id FROM estimate_share_grants WHERE revoked_at >= ?1 LIMIT ?2",
  ).bind(from, SWEEP_LIMIT + 1)]);
  const results = read.flatMap((part) => part.results);
  if (results.length > SWEEP_LIMIT) throw new Error("Too many recent revocations for one sweep");
  const byUser = new Map<string, WithdrawalTarget[]>();
  for (const { kind, id, user_id, project_id } of results)
    byUser.set(user_id, [...(byUser.get(user_id) ?? []), { kind, id, ...(project_id ? { projectId: project_id } : {}) }]);
  for (const [userId, targets] of byUser) await witness(env, userId, await log(env, userId).withdrawn(targets));
  await coverage.cover(true, at);
}
