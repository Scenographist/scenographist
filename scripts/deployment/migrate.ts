/**
 * Applies the pending migrations to a remote database, after making it possible
 * to go back (#1320). In order, and stopping at the first thing that fails:
 *
 *  1. export the database to a private folder outside the repository;
 *  2. restore that export locally and apply the pending migrations to the copy;
 *  3. take a Time Travel bookmark and write it down beside the export;
 *  4. check that nobody migrated the database meanwhile;
 *  5. apply, then read the database again.
 */
import { createHash } from "node:crypto";
import { cpSync, createReadStream, existsSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync, chmodSync } from "node:fs";
import { join, relative, isAbsolute, sep } from "node:path";
import { stringify } from "smol-toml";
import { compareApplied, readApplied } from "./applied";
import { MIGRATIONS_DIR } from "./history";
import { localEnvironment } from "./local";
import { migrationsIn } from "./schema";
import { wranglerIn, type Wrangler } from "./wrangler";

export const MIGRATE_MESSAGES = {
  BACKUP_DIR: "Pass --backup-dir with an existing folder outside the repository that only you can open (mode 700). The export holds private data.",
  APPLIED_READ: "The database could not be read. Nothing was changed.",
  APPLIED_HISTORY: "The database's applied migrations do not fit this checkout. Nothing was changed.",
  BACKUP_EXPORT: "The export failed or is empty. Nothing was changed.",
  DRY_RUN: "The pending migrations failed on a restored copy, or did not give the expected schema. Nothing was changed.",
  BOOKMARK: "No fresh Time Travel bookmark could be taken. Nothing was changed.",
  APPLIED_MOVED: "The database changed its applied migrations while this ran. Nothing was changed by this run.",
  MIGRATE_APPLY: "Applying failed. Files before the failing one may be applied; running the command again continues with the first missing one.",
  MIGRATE_RESULT: "Wrangler reported success, but the database could not be shown to have the expected migrations and schema. Do not deploy.",
} as const;
export class MigrateError extends Error {
  /** `kept`: private files this run leaves behind, which the operator needs to go back or must delete. */
  constructor(readonly code: keyof typeof MIGRATE_MESSAGES, readonly kept: readonly string[] = []) {
    super(MIGRATE_MESSAGES[code] + (kept.length ? ` Private files kept: ${kept.join(", ")}` : "")); this.name = "MigrateError"; }
}

/** The folder's real path, or a refusal. */
export function backupFolder(root: string, dir: string | undefined): string {
  try {
    if (!dir || !isAbsolute(dir)) throw new Error();
    const real = realpathSync(dir), stat = statSync(real), inside = relative(realpathSync(root), real);
    if (!stat.isDirectory() || inside === "" || !(inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside))) throw new Error();
    if (process.platform !== "win32" && stat.mode & 0o077) throw new Error();
    return real;
  } catch { throw new MigrateError("BACKUP_DIR"); }
}

const BOOKMARK = /^[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{8}-[0-9a-f]{32}$/;
const digestOf = (file: string) => new Promise<string>((done, fail) => {
  const hash = createHash("sha256");
  createReadStream(file).on("data", part => hash.update(part)).on("error", fail).on("end", () => done(hash.digest("hex")));
});

/** Restores the export into a local database and applies this checkout's migrations to it. */
async function dryRun(root: string, folder: string, exported: string): Promise<boolean> {
  // Inside the private folder: the copy holds the same data as the export.
  const copy = mkdtempSync(join(folder, "dry-run-"));
  try {
    writeFileSync(join(copy, "wrangler.toml"), stringify({
      name: "migration-dry-run", compatibility_date: "2024-12-01",
      d1_databases: [{ binding: "DB", database_name: "migration-dry-run", database_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", migrations_dir: MIGRATIONS_DIR }],
    }));
    cpSync(join(root, MIGRATIONS_DIR), join(copy, MIGRATIONS_DIR), { recursive: true });
    const wrangler = wranglerIn(root, copy, { ...localEnvironment(process.env), CI: "1", WRANGLER_LOG_PATH: join(copy, "logs") });
    const where = ["--local", "--config", join(copy, "wrangler.toml")];
    if ((await wrangler(["d1", "execute", "DB", ...where, "--yes", "--file", exported])).code) return false;
    if ((await wrangler(["d1", "migrations", "apply", "DB", ...where])).code) return false;
    const after = compareApplied(migrationsIn(root), await readApplied(wrangler, where));
    if (after.findings.length || after.pending.length) return false;
    const broken = await wrangler(["d1", "execute", "DB", ...where, "--json", "--command", "PRAGMA foreign_key_check"]);
    return broken.code === 0 && JSON.parse(broken.stdout)[0].results.length === 0;
  } catch { return false; } finally { rmSync(copy, { recursive: true, force: true }); }
}

export interface MigrateOptions {
  root: string;
  target: string;
  databaseId: string;
  backupDir: string | undefined;
  /** Config, environment and --remote, as every command to this database takes them. */
  where: string[];
  wrangler: Wrangler;
  now?: () => Date;
}
/** The names it applied and the record it wrote, or null when nothing was pending. */
export async function migrate({ root, target, databaseId, backupDir, where, wrangler, now = () => new Date() }: MigrateOptions) {
  const folder = backupFolder(root, backupDir), files = migrationsIn(root);
  const read = async (kept: string[] = []) => {
    try { return compareApplied(files, await readApplied(wrangler, where)); } catch { throw new MigrateError("APPLIED_READ", kept); }
  };
  const before = await read();
  if (before.findings.length) throw new MigrateError("APPLIED_HISTORY");
  if (!before.pending.length) return null;

  const base = join(folder, `${target}-${now().toISOString().replace(/[:.]/g, "-")}`), exported = `${base}.sql`;
  let exportSha256: string;
  try {
    // Made first, so that the data is never in a file others can open.
    writeFileSync(exported, "", { mode: 0o600, flag: "wx" });
    if ((await wrangler(["d1", "export", "DB", ...where, "--skip-confirmation", "--output", exported])).code || !statSync(exported).size) throw new Error();
    chmodSync(exported, 0o600);
    exportSha256 = await digestOf(exported);
  } catch { throw new MigrateError("BACKUP_EXPORT", existsSync(exported) ? [exported] : []); }

  if (!await dryRun(root, folder, exported)) throw new MigrateError("DRY_RUN", [exported]);

  // Last before applying, so that going back to it loses as little as possible.
  const record = `${base}.json`;
  let bookmark: string;
  try {
    const { code, stdout } = await wrangler(["d1", "time-travel", "info", "DB", ...where.filter(a => a !== "--remote"), "--json"]);
    bookmark = JSON.parse(stdout).bookmark;
    if (code || !BOOKMARK.test(bookmark)) throw new Error();
    writeFileSync(record, `${JSON.stringify({
      target, databaseId, bookmark, takenAt: now().toISOString(), export: exported, exportSha256,
      applied: before.applied, schemaSha256: before.schemaSha256, pending: before.pending,
    }, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  } catch { throw new MigrateError("BOOKMARK", [exported]); }

  const kept = [exported, record];
  const again = await read(kept);
  if (again.findings.length || again.applied !== before.applied || again.schemaSha256 !== before.schemaSha256 || again.pending.join() !== before.pending.join()) throw new MigrateError("APPLIED_MOVED", kept);
  if ((await wrangler(["d1", "migrations", "apply", "DB", ...where])).code) throw new MigrateError("MIGRATE_APPLY", kept);
  // Not "nothing was changed", which is what a failed read says before applying.
  const after = await read().catch(() => { throw new MigrateError("MIGRATE_RESULT", kept); });
  if (after.findings.length || after.pending.length) throw new MigrateError("MIGRATE_RESULT", kept);
  return { applied: before.pending, bookmark, record };
}
