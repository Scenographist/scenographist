/**
 * What a list of migration files does to a database, worked out in memory.
 *
 * SQLite, not D1. applied.test.ts compares the result with local D1.
 */
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { MIGRATIONS_DIR } from "./history";

type Row = Record<string, any>;
// Node 22 has this module; the installed Node types do not describe it yet.
export interface Database {
  exec(sql: string): void;
  prepare(sql: string): { all(...values: unknown[]): Row[] };
  close(): void;
}
/** One row of sqlite_master. */
export interface SchemaRow { type: string; name: string; tbl_name: string; sql: string | null }
export interface Migration { name: string; sql: string }

/** This application's own objects: not SQLite's, not Cloudflare's, not Wrangler's list of migrations. */
export const SCHEMA_QUERY =
  "SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name <> 'd1_migrations' ORDER BY type, name";

export function databaseAfter(migrations: readonly Migration[]): Database {
  const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string) => Database };
  const db = new DatabaseSync(":memory:");
  for (const m of migrations) db.exec(m.sql);
  return db;
}
export const migrationsIn = (root: string): Migration[] => readdirSync(join(root, MIGRATIONS_DIR))
  .filter(f => f.endsWith(".sql")).sort()
  .map(name => ({ name, sql: readFileSync(join(root, MIGRATIONS_DIR, name), "utf8") }));

/** SQL without comments or layout, so that only its meaning is compared. Quoted text is kept as it is. */
export function plainSql(sql: string): string {
  const quoted = /'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]/;
  // Comments first, read together with quoted text: either can hold the other's marks.
  const bare = sql.replace(new RegExp(`${quoted.source}|--[^\\n]*|/\\*[\\s\\S]*?\\*/|\\s+`, "g"), part => /^['"`[]/.test(part) ? part : " ");
  return bare.split(new RegExp(`(${quoted.source})`)).map((part, i) =>
    i % 2 ? part : part.replace(/ +/g, " ").replace(/ ?([(),]) ?/g, "$1")).join("").trim();
}

/** Every object by "type name", with its plain SQL. */
export const schemaOf = (rows: readonly SchemaRow[]) =>
  new Map(rows.filter(r => r.sql !== null).map(r => [`${r.type} ${r.name}`, plainSql(r.sql!)]));

/** The bodies of the CHECK constraints in a table's SQL. */
function checks(sql: string): string[] {
  const plain = plainSql(sql), found: string[] = [];
  for (const { index } of plain.matchAll(/\bCHECK\(/gi)) {
    const start = index! + "CHECK(".length;
    let depth = 1, quoted = false, at = start;
    for (; at < plain.length && depth; at++) {
      if (plain[at] === "'") quoted = !quoted;
      else if (!quoted) depth += plain[at] === "(" ? 1 : plain[at] === ")" ? -1 : 0;
    }
    found.push(plain.slice(start, at - 1));
  }
  return found;
}

/**
 * How a migration breaks the Worker that ran before it, in plain words. Empty when it does not.
 *
 * That Worker still reads and writes everything it knew, and knows nothing new.
 * So nothing it uses may go or change, and nothing new may refuse its writes.
 * It cannot see a change of meaning, or data that the migration rewrites.
 */
export function breaksPrevious(before: Database, after: Database): string[] {
  const problems: string[] = [];
  const objects = (db: Database) => db.prepare(SCHEMA_QUERY).all() as SchemaRow[];
  const columns = (db: Database, table: string) => new Map(db.prepare(`PRAGMA table_xinfo("${table}")`).all().map(c => [c.name as string, c]));
  const links = (db: Database, table: string) => db.prepare(`PRAGMA foreign_key_list("${table}")`).all().map(k => ({ from: k.from as string, key: `${k.from}>${k.table}.${k.to}:${k.on_delete}` }));
  const uniques = (db: Database, table: string) => db.prepare(`PRAGMA index_list("${table}")`).all().filter(i => i.unique).map(i => {
    const parts = db.prepare(`PRAGMA index_xinfo("${i.name}")`).all().filter(c => c.key);
    const on = parts.map(c => c.name ?? "(expression)").join(", ");
    // A partial index refuses fewer rows, so its condition is part of what it is.
    const sql = plainSql(objects(db).find(o => o.name === i.name)?.sql ?? "");
    // An expression has no name to compare, so its text is; otherwise UNIQUE and CREATE UNIQUE INDEX are the same rule.
    const rule = parts.some(c => c.name === null) ? sql.slice(sql.indexOf("(")) : parts.map(c => `${c.name} ${c.coll}`).join();
    return { name: i.name as string, on, columns: parts.map(c => c.name as string | null), key: `${rule}|${/\bWHERE\b(.*)$/is.exec(sql)?.[1] ?? ""}` };
  });
  const old = objects(before), now = objects(after);
  for (const o of old)
    if ((o.type === "table" || o.type === "view") && !now.some(n => n.type === o.type && n.name === o.name)) problems.push(`${o.type} ${o.name} is gone`);
    else if (o.type === "view" && plainSql(now.find(n => n.type === "view" && n.name === o.name)!.sql!) !== plainSql(o.sql!)) problems.push(`view ${o.name} changes`);
  // Once such a row exists, the previous Worker can no longer delete the row it points to.
  const known = new Map(old.filter(o => o.type === "table").map(o => [o.name.toLowerCase(), o.name]));
  for (const { name: table } of now.filter(o => o.type === "table")) {
    const is = columns(after, table), was = known.has(table.toLowerCase()) ? columns(before, table) : new Map();
    for (const k of after.prepare(`PRAGMA foreign_key_list("${table}")`).all()) {
      const target = known.get(String(k.table).toLowerCase());
      // SET NULL on a column that must have a value refuses the delete as well.
      const refuses = /^(NO ACTION|RESTRICT|SET DEFAULT)$/i.test(k.on_delete) || (/^SET NULL$/i.test(k.on_delete) && is.get(k.from)?.notnull);
      if (target && refuses && !was.has(k.from)) problems.push(`${table}.${k.from} can stop the previous Worker deleting from ${target}`);
    }
  }
  for (const { name: table, sql } of old.filter(o => o.type === "table" && now.some(n => n.type === "table" && n.name === o.name))) {
    const was = columns(before, table), is = columns(after, table);
    for (const [name, c] of was) {
      const n = is.get(name);
      if (!n) { problems.push(`${table}.${name} is gone`); continue; }
      if (String(n.type).toUpperCase() !== String(c.type).toUpperCase()) problems.push(`${table}.${name} changes type from ${c.type || "none"} to ${n.type || "none"}`);
      if (n.notnull && !c.notnull) problems.push(`${table}.${name} no longer accepts an empty value`);
      if (c.dflt_value !== null && n.dflt_value === null) problems.push(`${table}.${name} loses its default`);
      if (n.hidden && !c.hidden) problems.push(`${table}.${name} becomes computed and refuses a written value`);
      if (!!n.pk !== !!c.pk) problems.push(`${table}.${name} joins or leaves the primary key`);
    }
    for (const [name, n] of is)
      if (!was.has(name) && n.notnull && n.dflt_value === null && !n.hidden) problems.push(`${table}.${name} is required, and the previous Worker does not fill it in`);
    const oldChecks = checks(sql!), newSql = now.find(n => n.type === "table" && n.name === table)!.sql!;
    for (const check of checks(newSql))
      if (!oldChecks.includes(check) && [...was.keys()].some(c => new RegExp(`\\b${c}\\b`, "i").test(check.replace(/'(?:[^']|'')*'/g, "")))) problems.push(`${table} checks more than before: ${check}`);
    const oldLinks = links(before, table), newLinks = links(after, table);
    for (const l of newLinks) if (was.has(l.from) && !oldLinks.some(o => o.key === l.key)) problems.push(`${table}.${l.from} has a new or changed reference`);
    // The previous Worker may count on a delete reaching these rows.
    for (const o of oldLinks) if (is.has(o.from) && !newLinks.some(l => l.from === o.from)) problems.push(`${table}.${o.from} loses its reference`);
    const hadUniques = uniques(before, table), hasUniques = uniques(after, table);
    // A new column stays empty in the previous Worker's rows, and empty values never repeat.
    const empty = (name: string | null) => { const c = name === null ? undefined : is.get(name); return !!c && !was.has(name!) && !c.notnull && c.dflt_value === null && !c.hidden; };
    for (const u of hasUniques) if (!hadUniques.some(h => h.key === u.key) && !u.columns.some(empty)) problems.push(`${table} refuses repeated values of ${u.on}`);
    // ON CONFLICT(columns) is an error without exactly this rule.
    for (const u of hadUniques) if (!hasUniques.some(h => h.key === u.key)) problems.push(`${table} no longer has its unique rule on ${u.on}`);
    const triggers = (rows: SchemaRow[]) => new Map(rows.filter(o => o.type === "trigger" && o.tbl_name === table).map(o => [o.name, plainSql(o.sql!)]));
    const oldTriggers = triggers(old), newTriggers = triggers(now);
    for (const name of oldTriggers.keys()) if (!newTriggers.has(name)) problems.push(`${table} loses its trigger ${name}`);
    for (const [name, body] of newTriggers) if (oldTriggers.get(name) !== body) problems.push(`${table} has a new or changed trigger, ${name}`);
  }
  return problems;
}
