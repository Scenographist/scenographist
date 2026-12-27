/**
 * How much one account may store (#580).
 *
 * ACCOUNT_STORAGE_LIMIT_BYTES is a plain setting. Unset, there is no limit, as
 * before; the size is an owner decision. A value that is not a positive whole
 * number refuses every upload, so a typing mistake cannot remove the limit.
 *
 * It counts the account's files and saved estimates, but refuses only what a
 * person uploads: a generated file the account already paid for is still kept.
 * Uploads running at the same moment do not see each other, so an account can
 * go over by the files in flight.
 */
import type { Env } from "../env";
import { ApiError, serviceUnavailable } from "../lib/errors";
import { userRoot, estimateRoot } from "../lib/storage-keys";

const full = (limitBytes: number) =>
  new ApiError(413, "This file does not fit in your account's storage. Delete files you no longer need, then try again.", {
    reason: "storage_limit",
    limitBytes,
  });

export async function requireStorageRoom(
  env: Pick<Env, "BUCKET" | "ACCOUNT_STORAGE_LIMIT_BYTES">,
  userId: string,
  incoming: number,
): Promise<void> {
  const setting = env.ACCOUNT_STORAGE_LIMIT_BYTES;
  if (setting === undefined) return;
  const limit = /^\d+$/.test(setting) ? Number(setting) : 0;
  if (!Number.isSafeInteger(limit) || limit <= 0) throw serviceUnavailable("Uploads are not available right now. Nothing was stored.");
  let used = incoming;
  for (const prefix of [userRoot(userId), estimateRoot(userId)]) {
    let cursor: string | undefined;
    do {
      if (used > limit) throw full(limit);
      const page = await env.BUCKET.list({ prefix, cursor });
      for (const object of page.objects) used += object.size;
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
  if (used > limit) throw full(limit);
}
