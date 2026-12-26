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

const USERS_PER_RUN = 50, OBJECTS_PER_USER = 200;

/** Each hour takes the next group of accounts, so a large installation is covered in turn. */
export async function sweepUnusedAssets(
  env: Pick<Env, "DB" | "BUCKET" | "ASSET_RETENTION_DAYS">, nowMs: number,
): Promise<{ removed: number; kept: number } | null> {
  if (!/^[1-9]\d{0,3}$/.test(env.ASSET_RETENTION_DAYS ?? "")) return null;
  const before = nowMs - Number(env.ASSET_RETENTION_DAYS) * DAY;
  const total = (await env.DB.prepare("SELECT count(*) AS n FROM users").first<{ n: number }>())?.n ?? 0;
  const groups = Math.max(1, Math.ceil(total / USERS_PER_RUN));
  const { results: users } = await env.DB.prepare("SELECT id FROM users ORDER BY id LIMIT ? OFFSET ?")
    .bind(USERS_PER_RUN, (Math.floor(nowMs / 3_600_000) % groups) * USERS_PER_RUN).all<{ id: string }>();
  let removed = 0, kept = 0;
  for (const { id } of users) {
    // Dated folders only: "users/<id>/2".
    let looked = 0, cursor: string | undefined;
    do {
      const page = await env.BUCKET.list({ prefix: `${userRoot(id)}2`, cursor });
      for (const object of page.objects) {
        if (looked >= OBJECTS_PER_USER) break;
        if (object.uploaded.getTime() > before || !isUploadedAsset(id, object.key)) continue;
        looked++;
        if ((await deleteUnusedAsset(env, id, object.key)).length) kept++; else removed++;
      }
      cursor = page.truncated && looked < OBJECTS_PER_USER ? page.cursor : undefined;
    } while (cursor);
  }
  return { removed, kept };
}
