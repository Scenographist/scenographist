/**
 * How much one account may store (#580, #1273).
 *
 * Two limits, and the lower one applies: the plan's `storage.bytes`, and
 * ACCOUNT_STORAGE_LIMIT_BYTES, a plain setting for every account. With neither
 * there is no limit, as before; both sizes are owner decisions. A setting that
 * is not a positive whole number refuses every upload, so a typing mistake
 * cannot remove the limit.
 *
 * It counts the account's files and saved estimates, but refuses only what a
 * person uploads: a generated file the account already paid for is still kept.
 * Uploads running at the same moment do not see each other, so an account can
 * go over by the files in flight.
 */
import type { PlanRefusal } from "../../shared/plans";
import type { Env } from "../env";
import { ApiError, serviceUnavailable } from "../lib/errors";
import { userRoot, estimateRoot } from "../lib/storage-keys";
import { accountPlan, limitOf, limitRefusal } from "./entitlements";

/** Bytes stored for an account. Stops counting once past `enough`. */
export async function storedBytes(env: Pick<Env, "BUCKET">, userId: string, enough = Infinity): Promise<number> {
  let used = 0;
  for (const prefix of [userRoot(userId), estimateRoot(userId)]) {
    let cursor: string | undefined;
    do {
      const page = await env.BUCKET.list({ prefix, cursor });
      for (const object of page.objects) used += object.size;
      if (used > enough) return used;
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
  return used;
}

function settingLimit(setting: string | undefined): number | null {
  if (setting === undefined) return null;
  const limit = /^\d+$/.test(setting) ? Number(setting) : 0;
  if (!Number.isSafeInteger(limit) || limit <= 0) throw serviceUnavailable("Uploads are not available right now. Nothing was stored.");
  return limit;
}

export async function requireStorageRoom(
  env: Pick<Env, "BUCKET" | "DB" | "ACCOUNT_STORAGE_LIMIT_BYTES">,
  userId: string,
  incoming: number,
): Promise<void> {
  const everyone = settingLimit(env.ACCOUNT_STORAGE_LIMIT_BYTES);
  const account = await accountPlan(env.DB, userId);
  const plan = limitOf(account.values, "storage.bytes");
  if (everyone === null && plan === null) return;
  const limit = Math.min(everyone ?? Infinity, plan ?? Infinity);
  const used = await storedBytes(env, userId, limit - incoming);
  if (used + incoming <= limit) return;
  const refusal = limitRefusal(account, "storage.bytes", used, incoming)?.details as PlanRefusal | undefined;
  throw new ApiError(413, "This file does not fit in your account's storage. Delete files you no longer need, then try again.", {
    ...(refusal ?? { reason: "plan_limit", entitlement: "storage.bytes", plan: account.plan, upgradeTo: null, resetsAt: null }),
    // A larger plan does not help against the limit for everyone.
    ...(everyone !== null && used + incoming > everyone ? { upgradeTo: null } : {}),
    limit, used,
  } satisfies PlanRefusal);
}
