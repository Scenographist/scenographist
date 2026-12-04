// Feature detection for tables and columns that other roadmap issues add
// (#9 generation_jobs columns, #10 takes, #19 review links, #20 exports).
// Routes read them when present and report "not available" otherwise.
export async function tableColumns(db: D1Database, table: string) {
  const { results } = await db
    .prepare(`SELECT name FROM pragma_table_info(?)`)
    .bind(table)
    .all<{ name: string }>();
  return new Set(results.map((r) => r.name));
}
export async function hasColumns(db: D1Database, table: string, ...columns: string[]) {
  const found = await tableColumns(db, table);
  return columns.every((c) => found.has(c));
}
