/**
 * What a target database has really applied, compared with this checkout (#1320).
 *
 * D1 keeps the name of each migration it applied, not its bytes. So the names are
 * compared with the recorded history, and the schema itself with what those files
 * produce. Only two SELECTs on the schema are run; no table of people's data is read.
 */
import { sha256, type HistoryFinding } from "./history";
import { databaseAfter, schemaOf, SCHEMA_QUERY, type Migration, type SchemaRow } from "./schema";
import type { Wrangler } from "./wrangler";

export interface AppliedState {
  /** Names in the order they were applied. Null when the database has no list of migrations. */
  names: string[] | null;
  schema: SchemaRow[];
}
export interface AppliedReport {
  findings: HistoryFinding[];
  applied: number;
  pending: string[];
  /** Digest of the target's schema, for the record. */
  schemaSha256: string;
}

const LISTED = "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'd1_migrations'";
const NAMES = "SELECT name FROM d1_migrations ORDER BY id";

/** `where` names the database: config, environment and --remote or --local. */
export async function readApplied(wrangler: Wrangler, where: string[]): Promise<AppliedState> {
  const rows = async (sql: string): Promise<any[]> => {
    const { code, stdout } = await wrangler(["d1", "execute", "DB", ...where, "--json", "--command", sql]);
    const result = code === 0 ? JSON.parse(stdout)?.[0]?.results : null;
    if (!Array.isArray(result)) throw new Error("The database could not be read.");
    return result;
  };
  const schema = await rows(SCHEMA_QUERY);
  const listed = (await rows(LISTED))[0]?.n === 1;
  return { schema, names: listed ? (await rows(NAMES)).map(r => String(r.name)) : null };
}

const some = (names: string[]) => names.length > 5 ? `${names.slice(0, 5).join(", ")} and ${names.length - 5} more` : names.join(", ");

export function compareApplied(files: readonly Migration[], state: AppliedState): AppliedReport {
  const findings: HistoryFinding[] = [];
  const add = (code: string, message: string) => findings.push({ code, field: "d1_migrations", message });
  const names = state.names ?? [], known = files.map(f => f.name), applied = new Set(names);
  const actual = schemaOf(state.schema);
  const pending = known.filter(n => !applied.has(n));
  const unknown = names.filter(n => !known.includes(n));
  const last = Math.max(-1, ...names.map(n => known.indexOf(n)));
  const skipped = known.slice(0, last + 1).filter(n => !applied.has(n));
  if (state.names === null && actual.size)
    add("APPLIED_UNLISTED", "The database has tables but no list of applied migrations. Find out how it was made before migrating it.");
  if (applied.size !== names.length) add("APPLIED_TWICE", "The database lists a migration more than once.");
  // Names come from the target's own table, so only safe ones are printed.
  if (unknown.length) add("APPLIED_UNKNOWN", `The database has ${unknown.length} migration(s) this checkout does not: ${some(unknown.map(n => /^[\w.-]{1,120}$/.test(n) ? n : "(unprintable name)"))}. Use the checkout that made them.`);
  if (skipped.length) add("APPLIED_ORDER", `The database has a later migration but not ${some(skipped)}. Wrangler would now apply it out of order.`);
  // With the names wrong, the schema has nothing to be compared with.
  if (!findings.length) {
    const db = databaseAfter(files.filter(f => applied.has(f.name)));
    const expected = schemaOf(db.prepare(SCHEMA_QUERY).all() as SchemaRow[]);
    db.close();
    const wrong = [...new Set([...expected.keys(), ...actual.keys()])].filter(k => expected.get(k) !== actual.get(k)).sort();
    if (wrong.length) add("APPLIED_SCHEMA", `The database's schema is not what its applied migrations produce. Different, missing or extra: ${some(wrong.map(k => /^[\w ]{1,120}$/.test(k) ? k : "(unprintable name)"))}.`);
  }
  return {
    findings, applied: names.length, pending,
    schemaSha256: sha256(JSON.stringify([...actual].sort(([a], [b]) => a < b ? -1 : 1))),
  };
}
