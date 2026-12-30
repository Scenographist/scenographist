/** A long history read in pages, newest first (#1387): the messages of a chat, the commands of a scene. */
import { z } from "zod";
import { ApiError } from "../lib/errors";

export const HISTORY_PAGE_LIMIT = 100;
export const historyQuery = z.object({
  /** Without it, a route answers as it did before paging. */
  limit: z.coerce.number().int().min(1).max(HISTORY_PAGE_LIMIT).optional(),
  /** `next` of the page before. */
  cursor: z.string().min(1).max(200).optional(),
});

const PARENT = { chat_messages: "chat_id", scene_commands: "scene_id" } as const;

export interface HistoryPage<Row> {
  /** Newest first. */
  rows: Row[];
  /** Pass as `cursor` for the older ones; null when there are none. */
  next: string | null;
  total: number;
}

/**
 * The caller has checked that the user owns the parent. The cursor is the id
 * of the oldest row already read, so rows added meanwhile neither shift nor
 * repeat a page. Rows written at the same time keep the order they came in.
 */
export async function historyPage<Row extends { id: string }>(
  db: D1Database,
  table: keyof typeof PARENT,
  parentId: string,
  userId: string,
  { limit, cursor }: { limit: number; cursor?: string },
): Promise<HistoryPage<Row>> {
  const own = `${PARENT[table]} = ? AND user_id = ?`;
  const after = cursor
    ? await db.prepare(`SELECT created_at, rowid AS n FROM ${table} WHERE id = ? AND ${own}`).bind(cursor, parentId, userId).first<{ created_at: string; n: number }>()
    : null;
  if (cursor && !after) throw new ApiError(400, "This page is no longer available. Start again from the newest");
  const [page, count] = await db.batch([
    db.prepare(
      `SELECT * FROM ${table} WHERE ${own}${after ? " AND (created_at, rowid) < (?, ?)" : ""} ORDER BY created_at DESC, rowid DESC LIMIT ?`,
    ).bind(parentId, userId, ...(after ? [after.created_at, after.n] : []), limit + 1),
    db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${own}`).bind(parentId, userId),
  ]);
  const found = page.results as Row[], rows = found.slice(0, limit);
  return { rows, next: found.length > limit ? rows[rows.length - 1].id : null, total: (count.results[0] as { n: number }).n };
}
