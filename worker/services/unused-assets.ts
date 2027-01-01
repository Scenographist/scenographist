/**
 * Reference images nobody uses any more (#1103).
 *
 * POST /api/assets stores an image before anything refers to it, so a removed
 * or abandoned one stays and counts towards the account's storage. The owner
 * can delete one that nothing uses. The hourly sweep does the same for old
 * ones, only when ASSET_RETENTION_DAYS is set: how long to wait is an owner
 * decision, and unset or mistyped means never.
 */
import type { Env } from "../env";
import type { FileReference } from "../../shared/files";
import { userRoot } from "../lib/storage-keys";
import { findFileReferences } from "./file-references";

const DAY = 86_400_000;
/** Only what POST /api/assets and image generation write: users/{uid}/{date}/asset-{id}.{ext}. */
const ASSET = /^users\/([^/]+)\/\d{4}-\d{2}-\d{2}\/asset-[A-Za-z0-9-]+\.[a-z0-9]{2,4}$/;
export const isUploadedAsset = (userId: string, key: string) => ASSET.exec(key)?.[1] === userId;

/** Delete the image unless something uses it; then say what does. */
export async function deleteUnusedAsset(env: Pick<Env, "DB" | "BUCKET">, userId: string, key: string): Promise<FileReference[]> {
  const uses = await findFileReferences(env, userId, key);
  if (!uses.length) await env.BUCKET.delete(key);
  return uses;
}

const USERS_PER_RUN = 50;

/** Each hour takes the next group of accounts, so a large installation is covered in turn. */
export async function sweepUnusedAssets(
  env: Pick<Env, "DB" | "BUCKET" | "ASSET_RETENTION_DAYS">, nowMs: number, perUser = 200,
): Promise<{ removed: number; kept: number } | null> {
  if (!/^[1-9]\d{0,3}$/.test(env.ASSET_RETENTION_DAYS ?? "")) return null;
  const before = nowMs - Number(env.ASSET_RETENTION_DAYS) * DAY;
  const total = (await env.DB.prepare("SELECT count(*) AS n FROM users").first<{ n: number }>())?.n ?? 0;
  const groups = Math.max(1, Math.ceil(total / USERS_PER_RUN)), hour = Math.floor(nowMs / 3_600_000);
  const { results: users } = await env.DB.prepare("SELECT id FROM users ORDER BY id LIMIT ? OFFSET ?")
    .bind(USERS_PER_RUN, (hour % groups) * USERS_PER_RUN).all<{ id: string }>();
  let removed = 0, kept = 0;
  for (const { id } of users) {
    // Dated folders only: they start with the year.
    const prefix = userRoot(id) + "2";
    const old: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await env.BUCKET.list({ prefix, cursor });
      for (const object of page.objects) if (object.uploaded.getTime() <= before && isUploadedAsset(id, object.key)) old.push(object.key);
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor);
    // A long list takes several turns, so images still in use never hide the ones after them.
    const turns = Math.max(1, Math.ceil(old.length / perUser)), start = (Math.floor(hour / groups) % turns) * perUser;
    for (const key of old.slice(start, start + perUser)) {
      if ((await deleteUnusedAsset(env, id, key)).length) kept++; else removed++;
    }
  }
  return { removed, kept };
}
