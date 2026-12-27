/**
 * How much one account may store (#580, #1273).
 *
 * Two limits, and the lower one applies: the plan's `storage.bytes`, and
 * ACCOUNT_STORAGE_LIMIT_BYTES, a plain setting for every account. With neither
 * there is no limit, as before; both sizes are owner decisions. A setting that
 * is not a positive whole number refuses every upload, so a typing mistake
 * cannot remove the limit.
 *
 * Files are always counted in storage itself, by one function, for the figure in
 * Settings and for the limit. There is no stored total that could be wrong.
 *
 * Only what a person uploads is refused: a generated file the account already
 * paid for is still kept, and counts. Uploads at the same moment see each other
 * through `storage_holds`. Private copies of uploads that wait for a safety check, or
 * were refused by one, take room too (#363).
 */
import type { PlanRefusal } from "../../shared/plans";
import type { Env } from "../env";
import { ApiError, serviceUnavailable } from "../lib/errors";
import { userRoot, estimateRoot } from "../lib/storage-keys";
import { quarantinePrefix } from "./project-quarantine";
import { accountPlan, limitOf, limitRefusal } from "./entitlements";

/** What a file is, by its folder. `images` holds both uploaded and generated chat images. */
export type StorageCategory = "uploads" | "images" | "generated" | "exports" | "estimates" | "other";
function categoryOf(path: string): StorageCategory {
  if (/^projects\/[^/]+\/files\/|^worlds\/scans\//.test(path)) return "uploads";
  if (/^\d{4}-\d\d-\d\d\//.test(path)) return "images";
  if (/^(exports|publications)\//.test(path)) return "exports";
  if (/^(models|layouts|worlds)\/|^projects\/[^/]+\/cad\//.test(path)) return "generated";
  return "other";
}

async function* filesUnder(env: Pick<Env, "BUCKET">, prefixes: string[]): AsyncGenerator<R2Object> {
  for (const prefix of prefixes) {
    let cursor: string | undefined;
    do {
      const page = await env.BUCKET.list({ prefix, cursor });
      yield* page.objects;
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
  }
}

/** Every file of an account that its owner can use, a page at a time. Private copies of uploads are not among them. */
export const accountFiles = (env: Pick<Env, "BUCKET">, userId: string) => filesUnder(env, [userRoot(userId), estimateRoot(userId)]);

/** `replaces` is the key of an earlier private copy of the same upload, which is not counted twice. */
export async function measureStorage(env: Pick<Env, "BUCKET">, userId: string, replaces?: string) {
  const byCategory: Record<StorageCategory, number> = { uploads: 0, images: 0, generated: 0, exports: 0, estimates: 0, other: 0 };
  let usedBytes = 0;
  const root = userRoot(userId);
  for await (const { key, size } of accountFiles(env, userId)) {
    usedBytes += size;
    byCategory[key.startsWith(root) ? categoryOf(key.slice(root.length)) : "estimates"] += size;
  }
  for await (const { key, size } of filesUnder(env, [await quarantinePrefix(userId)])) {
    if (key === replaces) continue;
    usedBytes += size;
    byCategory.uploads += size;
  }
  return { usedBytes, byCategory };
}

function settingLimit(setting: string | undefined): number | null {
  if (setting === undefined) return null;
  const limit = /^\d+$/.test(setting) ? Number(setting) : 0;
  if (!Number.isSafeInteger(limit) || limit <= 0) throw serviceUnavailable("Uploads are not available right now. Nothing was stored.");
  return limit;
}

/** The limit for everyone, as a figure. A setting that cannot be used refuses every upload. */
export function everyonesLimit(env: Pick<Env, "ACCOUNT_STORAGE_LIMIT_BYTES">): number | null {
  try { return settingLimit(env.ACCOUNT_STORAGE_LIMIT_BYTES); } catch { return 0; }
}

async function limits(env: Pick<Env, "DB" | "ACCOUNT_STORAGE_LIMIT_BYTES">, userId: string) {
  const everyone = settingLimit(env.ACCOUNT_STORAGE_LIMIT_BYTES);
  const account = await accountPlan(env.DB, userId);
  const plan = limitOf(account.values, "storage.bytes");
  return { everyone, account, limit: everyone === null && plan === null ? null : Math.min(everyone ?? Infinity, plan ?? Infinity) };
}

/** What Settings shows: the same count and the same limit that decide an upload. */
export async function storageStatus(env: Pick<Env, "BUCKET" | "DB" | "ACCOUNT_STORAGE_LIMIT_BYTES">, userId: string) {
  const asOf = new Date().toISOString();
  const [{ limit }, measured, uploading] = await Promise.all([
    limits(env, userId), measureStorage(env, userId),
    env.DB.prepare("SELECT SUM(bytes) AS n FROM storage_holds WHERE user_id = ? AND expires_at > ?").bind(userId, Math.floor(Date.now() / 1000)).first<number>("n"),
  ]);
  /** `uploadingBytes`: room taken by uploads that are not done, or were cut off less than an hour ago. */
  return { ...measured, uploadingBytes: uploading ?? 0, limitBytes: limit, asOf };
}

/** An upload that takes longer than this no longer counts as being written. */
const HOLD_SECONDS = 60 * 60;

/** How long to wait for another upload that may be refused, and how often. */
const WAIT_MS = 400, TRIES = 3;

/**
 * Write a file of `incoming` bytes, or refuse it when it does not fit.
 *
 * The room is held before the files are counted, and each upload counts itself
 * and the ones before it. A hold is given back only after its file is stored, so
 * whoever counts next sees the hold or the file. It may see both for a moment and
 * refuse a file that would just have fitted; it never lets one through too many.
 *
 * When only another upload is in the way, that one may be about to be refused
 * itself, so it is looked at again.
 */
export async function withStorageRoom<T>(
  env: Pick<Env, "BUCKET" | "DB" | "ACCOUNT_STORAGE_LIMIT_BYTES">,
  userId: string,
  incoming: number,
  write: () => Promise<T>,
  replaces?: string,
): Promise<T> {
  const { everyone, account, limit } = await limits(env, userId);
  if (limit === null) return write();
  const refused = (used: number, uploading: boolean) => {
    const refusal = limitRefusal(account, "storage.bytes", used, incoming)?.details as PlanRefusal | undefined;
    return new ApiError(413, uploading
      ? "Another upload to your account is still running, and this file does not fit next to it. Try again when it is done. An upload that was cut off takes up its room for an hour."
      : "This file does not fit in your account's storage. Delete files you no longer need, then try again.", {
      ...(refusal ?? { reason: "plan_limit", entitlement: "storage.bytes", plan: account.plan, upgradeTo: null, resetsAt: null }),
      // A larger plan does not help against the limit for everyone.
      ...(everyone !== null && used + incoming > everyone ? { upgradeTo: null } : {}),
      limit, used,
    } satisfies PlanRefusal);
  };
  const now = Math.floor(Date.now() / 1000);
  const [, held] = await env.DB.batch<{ id: number }>([
    env.DB.prepare("DELETE FROM storage_holds WHERE user_id = ? AND expires_at <= ?").bind(userId, now),
    env.DB.prepare("INSERT INTO storage_holds (user_id, bytes, expires_at) VALUES (?, ?, ?) RETURNING id").bind(userId, incoming, now + HOLD_SECONDS),
  ]);
  const { id } = held.results[0];
  try {
    for (let attempt = 1; ; attempt += 1) {
      const writing = (await env.DB.prepare("SELECT SUM(bytes) AS n FROM storage_holds WHERE user_id = ? AND id < ?").bind(userId, id).first<number>("n")) ?? 0;
      const used = (await measureStorage(env, userId, replaces)).usedBytes;
      if (used + writing + incoming <= limit) break;
      const uploading = used + incoming <= limit;
      if (!uploading || attempt === TRIES) throw refused(used + writing, uploading);
      await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
    }
    return await write();
  } finally {
    await env.DB.prepare("DELETE FROM storage_holds WHERE id = ? AND user_id = ?").bind(id, userId).run()
      .catch(() => console.error("Room held for an upload is given back later"));
  }
}
