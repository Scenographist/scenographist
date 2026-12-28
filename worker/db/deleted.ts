/**
 * Recently deleted (migration 0041): a deleted project or scene keeps its rows
 * for 30 days and nothing outside services/deletions.ts may read them. Every
 * query that lists or loads one adds one of these conditions.
 */

/**
 * True while the row `ref` names is not deleted, and when there is no such row.
 * `ref` is a qualified column ("s.id"). Before migration 0041 the inner
 * `deleted_at` is not a column of the table, so SQLite takes the outer NULL
 * and every row is live: one text works on both schemas.
 */
const live = (table: "projects" | "scenes", ref: string) =>
  `(SELECT (SELECT deleted_at FROM ${table} live_row WHERE live_row.id = ${ref}) FROM (SELECT NULL AS deleted_at)) IS NULL`;
export const liveScene = (ref: string) => live("scenes", ref);
export const liveProject = (ref: string) => live("projects", ref);
/** A job is hidden with its scene and with its project. `alias` names generation_jobs. */
export const liveJob = (alias: string) => `${liveScene(`${alias}.scene_id`)} AND ${liveProject(`${alias}.project_id`)}`;

const finalHandles = new WeakSet<D1Database>();
/** A handle for the final deletion alone: ownedProject and ownedScene still find a deleted row through it. */
export function includingDeleted(db: D1Database): D1Database {
  const handle = {
    prepare: (query: string) => db.prepare(query),
    batch: (statements: D1PreparedStatement[]) => db.batch(statements),
  } as D1Database;
  finalHandles.add(handle);
  return handle;
}
export const seesDeleted = (db: D1Database) => finalHandles.has(db);

/** A work session, by the name of its table or alias, that is not being deleted and whose project is still there. */
export const liveSession = (row: string) => `${row}.origin <> 'chat' AND ${row}.state <> 'deleting' AND ${liveProject(`${row}.project_id`)}`;
