import history from "../../deployment/migration-history.json";

/**
 * Whether the database has every migration this Worker was built with.
 * - behind: at least one is missing, so some requests will fail
 * - current: all are there; a database that also has newer ones counts as current,
 *   as it does after going back to an earlier Worker
 * - unknown: the database did not answer
 */
export type SchemaState = "current" | "behind" | "unknown";

export async function schemaState(db: D1Database, expected: readonly string[] = history.d1.map(m => m.name)): Promise<SchemaState> {
  try {
    const { results } = await db.prepare("SELECT name FROM d1_migrations").all<{ name: string }>();
    const applied = new Set(results.map(r => r.name));
    return expected.every(name => applied.has(name)) ? "current" : "behind";
  } catch {
    return "unknown";
  }
}
