/**
 * Restore drill for #131, local and disposable.
 *
 * 1. Seed environment A: a Worker on a fresh local state directory. One user,
 *    one project, one scene, and one uploaded asset set on a scene object;
 *    and (#473) a project upload, a frozen take, the take's engine export
 *    package and its publication.
 * 2. Export A's D1 database (`wrangler d1 export`). Write an R2 manifest of
 *    every key that D1 references (scene assets, generation outputs, export
 *    files, take publications and thumbnails) and of every project upload,
 *    with the size and SHA-256 of each object.
 * 3. Restore into environment B, a separate, empty state directory: import the
 *    D1 export, then copy each manifest object.
 * 4. Start B, sign in with the seeded synthetic credentials, reopen the scene
 *    and download its asset. The drill passes when the revision, title, object
 *    and asset bytes match.
 *
 * No remote resources are touched. Both state directories are created under
 * a temporary folder and deleted afterwards. The record printed (and written
 * with --record <file>) lists each command and its observed result, with ids
 * and keys replaced by hashes.
 *
 * Run: node --import tsx scripts/drills/restore-local.ts [--record file.json]
 * Negative control: add --skip-r2 to restore D1 only; the drill must then fail
 * on the asset check, which shows the check can fail. --lose <store> leaves one
 * object of export-files, archived-takes or project-uploads out of the restore;
 * the drill must then fail and name that store. --fail-migration applies a
 * migration that fails to an empty disposable target and to the restored one:
 * the target must be left unchanged, and the half-prepared empty target must be
 * refused by the restore preflight.
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { parse, stringify } from "smol-toml";
import { cubeGlb } from "../../tests/e2e/fixture-glb";
import { prepareLocal } from "../deployment/local";
import { startLocalWorker } from "./local-worker";
import { BACKUP_CONTRACT, JOURNAL_FILE, restorePreflight, type BackupManifest, type RestoreEndpoint, type RestoreJournal, type TargetState } from "./restore-preflight";

/** Where a restored object lives. Each store is inventoried, restored, verified and reported on its own. */
export const STORES = ["scene-assets", "generation-outputs", "export-files", "archived-takes", "project-uploads"] as const;
export type Store = (typeof STORES)[number];
/** The stores --lose can drop one object from (#473). */
export const LOSABLE_STORES = ["export-files", "archived-takes", "project-uploads"] as const;
export type LosableStore = (typeof LOSABLE_STORES)[number];

export function parseRestoreArgs(args: string[]) {
  let recordPath: string | null = null, skipR2 = false, help = false, withFaults = false, interruptAfterD1 = false, keepBackup: string | null = null, failMigration = false;
  let lose: LosableStore | null = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--record" && !recordPath && args[i + 1] && !args[i + 1].startsWith("--")) recordPath = args[++i];
    else if (args[i] === "--skip-r2" && !skipR2) skipR2 = true;
    else if (args[i] === "--with-faults" && !withFaults) withFaults = true;
    else if (args[i] === "--interrupt-after-d1" && !interruptAfterD1) interruptAfterD1 = true;
    else if (args[i] === "--keep-backup" && !keepBackup && args[i + 1] && !args[i + 1].startsWith("--")) keepBackup = args[++i];
    else if (args[i] === "--lose" && !lose && (LOSABLE_STORES as readonly string[]).includes(args[i + 1])) lose = args[++i] as LosableStore;
    else if (args[i] === "--fail-migration" && !failMigration) failMigration = true;
    else if (args[i] === "--help") help = true;
    else throw new Error("Unsupported or incomplete argument. This drill is local-only; remote/staging execution is not implemented.");
  }
  // `lose` and `failMigration` are present only when given, so callers that compare the whole result are unaffected.
  return { recordPath, skipR2, help, withFaults, interruptAfterD1, keepBackup, ...(lose ? { lose } : {}), ...(failMigration ? { failMigration } : {}) } as {
    recordPath: string | null; skipR2: boolean; help: boolean; withFaults: boolean; interruptAfterD1: boolean; keepBackup: string | null; lose?: LosableStore; failMigration?: true;
  };
}

interface Step {
  step: string;
  command: string;
  result: string;
  ok: boolean;
}

const root = resolve(import.meta.dirname, "../..");
const sha = (data: Uint8Array | string) => createHash("sha256").update(data).digest("hex");
const redact = (value: string) => `sha256:${sha(value).slice(0, 12)}`;

function wranglerNames() {
  const config = parse(readFileSync(join(root, "wrangler.toml"), "utf8")) as {
    d1_databases: { binding: string; database_name: string }[];
    r2_buckets: { binding: string; bucket_name: string }[];
  };
  return {
    database: config.d1_databases.find((d) => d.binding === "DB")!.database_name,
    bucket: config.r2_buckets.find((b) => b.binding === "BUCKET")!.bucket_name,
  };
}

/** The unit an object belongs to inside a store, and the scene revision that unit was written at. */
export interface StoreUnit {
  store: Store;
  /** Redacted scene, job, package, take or project. */
  unit: string;
  /** Null: the store carries no scene revision. */
  revision: number | null;
}
export interface ManifestEntry {
  key: string;
  /** What needs the object: "scene <hash> object <hash>", "job <hash>", "export <hash> file <hash>", "take <hash> publication", "take <hash> thumbnail" or "project <hash> upload". */
  owners: string[];
  /** Every store that needs the object; a key shared between stores is still one entry. */
  units: StoreUnit[];
  file: string | null;
  bytes: number | null;
  /** Null: the source no longer holds this object. */
  sha256: string | null;
}
export interface Affected {
  owner: string;
  /** Absent only for callers that classify entries without store units. */
  store?: Store;
  object: string;
  reason: "missing in source" | "not restored" | "bytes differ";
}

/**
 * Every R2 key D1 references, mapped to the redacted workload that needs it:
 * a scene object's asset, or a generation job's output.
 */
export function referencedKeys(
  scenes: { id: string; graph: string | null }[],
  jobs: { id: string; outputKeys: string | null }[],
): Map<string, string[]> {
  const refs = new Map<string, string[]>();
  const add = (key: string, owner: string) => refs.set(key, [...new Set([...(refs.get(key) ?? []), owner])]);
  const walk = (value: unknown, scene: string, objectId: string | null) => {
    if (typeof value === "string") {
      if (value.startsWith("users/")) add(value, objectId ? `scene ${redact(scene)} object ${redact(objectId)}` : `scene ${redact(scene)}`);
    } else if (Array.isArray(value)) for (const v of value) walk(v, scene, objectId);
    else if (value && typeof value === "object") {
      const id = (value as { id?: unknown }).id;
      for (const v of Object.values(value)) walk(v, scene, typeof id === "string" ? id : objectId);
    }
  };
  for (const s of scenes) {
    try { walk(JSON.parse(s.graph ?? "null"), s.id, null); } catch { /* an unreadable graph references nothing here */ }
  }
  for (const j of jobs) {
    let keys: unknown = [];
    try { keys = JSON.parse(j.outputKeys ?? "[]"); } catch { keys = []; }
    for (const k of Array.isArray(keys) ? keys : []) if (typeof k === "string" && k.startsWith("users/")) add(k, `job ${redact(j.id)}`);
  }
  return refs;
}

/** Each manifest object that did not come back byte-identical, with who needs it. */
export function classifyRestore(manifest: (Pick<ManifestEntry, "key" | "owners" | "sha256"> & { units?: StoreUnit[] })[], restored: Map<string, string | null>): Affected[] {
  const out: Affected[] = [];
  for (const m of manifest) {
    const got = restored.get(m.key) ?? null;
    const reason = m.sha256 === null ? "missing in source" : got === null ? "not restored" : got !== m.sha256 ? "bytes differ" : null;
    if (reason) for (const [i, owner] of m.owners.entries()) {
      const store = m.units?.[i]?.store;
      out.push({ owner, ...(store ? { store } : {}), object: redact(m.key), reason });
    }
  }
  return out;
}

const UPLOAD_KEY = /^users\/([^/]+)\/projects\/([^/]+)\/files\/([0-9a-f]{64})$/;
/** The SHA-256 a project upload's key promises (#152: the file id is the digest of its bytes), else null. */
export const uploadDigest = (key: string) => UPLOAD_KEY.exec(key)?.[3] ?? null;

/** Which owned store an object key belongs to by its prefix, for objects no row or project claims. */
export function storeOfKey(key: string): Store | null {
  const parts = key.split("/");
  if (parts[0] !== "users" || parts.length < 4) return null;
  if (parts[2] === "exports") return "export-files";
  if (parts[2] === "publications") return "archived-takes";
  if (UPLOAD_KEY.test(key)) return "project-uploads";
  if (["models", "layouts"].includes(parts[2]) || (parts[2] === "worlds" && parts[3] !== "scans")) return "generation-outputs";
  return null;
}

export interface InventoryInput {
  scenes: { id: string; graph: string | null; revision?: number | null }[];
  jobs: { id: string; outputKeys: string | null }[];
  /** export_files joined to their package: only written files have an object. */
  exportFiles: { packageId: string; path: string; r2Key: string; status: string; revision: number | null }[];
  /** take_publications joined to their take. `manifest` is the stored JSON with its file list. */
  publications: { takeId: string; r2Prefix: string; manifest: string | null; revision: number | null }[];
  /** takes with a thumbnail key. */
  thumbnails: { takeId: string; key: string; revision: number | null }[];
  projects: { id: string; userId: string }[];
  /** Every object key the source bucket holds. Project uploads have no row: they are found here. */
  objectKeys: string[];
}

/**
 * The restore inventory: every R2 key the application needs, with each owner
 * and the store it belongs to. Scene assets and job outputs as before
 * (referencedKeys); plus (#473) written export files, take publications
 * (publication.json and each listed file) and take thumbnails, all from D1; and
 * project uploads, from the bucket listing, kept only when the project in the
 * key exists and belongs to the user in the key. A package's saved limitations
 * (#559) also come from the listing, kept when a written file of it has a row.
 *
 * A publication whose stored manifest cannot be read is an error, not an empty
 * file list: its files would otherwise drop out of the backup unnoticed.
 */
export function restoreInventory(input: InventoryInput): Map<string, { owners: string[]; units: StoreUnit[] }> {
  const out = new Map<string, { owners: string[]; units: StoreUnit[] }>();
  const add = (key: string, owner: string, unit: StoreUnit) => {
    const entry = out.get(key) ?? { owners: [], units: [] };
    if (!entry.owners.includes(owner)) {
      entry.owners.push(owner);
      entry.units.push(unit);
    }
    out.set(key, entry);
  };
  const sceneRevision = new Map(input.scenes.map((s) => [redact(s.id), s.revision ?? null]));
  for (const [key, owners] of referencedKeys(input.scenes, input.jobs)) {
    for (const owner of owners) {
      const [kind, unit] = owner.split(" ");
      add(key, owner, kind === "job" ? { store: "generation-outputs", unit, revision: null } : { store: "scene-assets", unit, revision: sceneRevision.get(unit) ?? null });
    }
  }
  const present = new Set(input.objectKeys);
  const owned = (key: unknown): key is string => typeof key === "string" && key.startsWith("users/");
  for (const f of input.exportFiles) {
    if (f.status !== "succeeded" || !owned(f.r2Key)) continue;
    const unit: StoreUnit = { store: "export-files", unit: redact(f.packageId), revision: f.revision };
    add(f.r2Key, `export ${redact(f.packageId)} file ${redact(f.path)}`, unit);
    // A package made from a take also keeps its limitations beside its files (#559). No row names that
    // object and older packages have none, so it is listed only when the bucket holds it.
    const limitations = f.r2Key.endsWith(`/${f.path}`) ? `${f.r2Key.slice(0, -f.path.length)}limitations.json` : null;
    if (limitations && present.has(limitations)) add(limitations, `export ${redact(f.packageId)} limitations`, unit);
  }
  for (const p of input.publications) {
    if (!owned(p.r2Prefix)) continue;
    const unit: StoreUnit = { store: "archived-takes", unit: redact(p.takeId), revision: p.revision };
    add(`${p.r2Prefix}publication.json`, `take ${redact(p.takeId)} publication`, unit);
    let files: unknown;
    try { files = (JSON.parse(p.manifest ?? "null") as { files?: unknown } | null)?.files; } catch { files = undefined; }
    const paths = Array.isArray(files) ? files.map((f) => (f as { path?: unknown } | null)?.path) : null;
    if (!paths || paths.some((path) => typeof path !== "string" || !path))
      throw new Error(`The stored publication manifest of take ${redact(p.takeId)} cannot be read, so its files cannot be inventoried.`);
    for (const path of paths as string[]) {
      add(`${p.r2Prefix}files/${path}`, `take ${redact(p.takeId)} publication file ${redact(path)}`, unit);
    }
  }
  for (const t of input.thumbnails)
    if (owned(t.key)) add(t.key, `take ${redact(t.takeId)} thumbnail`, { store: "archived-takes", unit: redact(t.takeId), revision: t.revision });
  const projects = new Set(input.projects.map((p) => `${p.userId}/${p.id}`));
  for (const key of input.objectKeys) {
    const match = UPLOAD_KEY.exec(key);
    if (match && projects.has(`${match[1]}/${match[2]}`))
      add(key, `project ${redact(match[2])} upload ${redact(match[3])}`, { store: "project-uploads", unit: redact(match[2]), revision: null });
  }
  return out;
}

export interface StoreReport {
  store: Store;
  /** Objects the inventory lists for this store. */
  objects: number;
  /** Of those, restored with the SHA-256 the manifest recorded. */
  restored: number;
  /** Owners in this store whose object is missing, not restored or different. */
  affected: number;
  /** The highest scene revision of a unit in this store whose every object came back identical. */
  lastConsistentRevision: number | null;
  revisionBasis: string;
  /** Seconds from the first write to the target until this store's last object was verified. */
  recoverySeconds: number | null;
}
const REVISION_BASIS: Record<Store, string> = {
  "scene-assets": "revision of a scene in the exported D1 whose referenced assets all came back",
  "generation-outputs": "none: a job's outputs carry no scene revision",
  "export-files": "scene revision frozen in the snapshot of a package whose files all came back",
  "archived-takes": "scene revision a take was frozen at, for a take whose stored objects all came back",
  "project-uploads": "none: uploads carry no scene revision; each key is the SHA-256 of its bytes",
};

/** One line per store: what was inventoried, what came back, and the last revision it is consistent at. */
export function storeReports(
  manifest: Pick<ManifestEntry, "key" | "sha256" | "units">[],
  restored: Map<string, string | null>,
  recoverySeconds: Partial<Record<Store, number>> = {},
): StoreReport[] {
  return STORES.map((store) => {
    const entries = manifest.filter((m) => m.units.some((u) => u.store === store));
    const good = (m: (typeof entries)[number]) => m.sha256 !== null && restored.get(m.key) === m.sha256;
    const units = new Map<string, { revision: number | null; ok: boolean }>();
    let affected = 0;
    for (const m of entries)
      for (const u of m.units.filter((x) => x.store === store)) {
        const seen = units.get(u.unit) ?? { revision: u.revision, ok: true };
        units.set(u.unit, { revision: seen.revision ?? u.revision, ok: seen.ok && good(m) });
        if (!good(m)) affected++;
      }
    const revisions = [...units.values()].filter((u) => u.ok && u.revision !== null).map((u) => u.revision!);
    return {
      store,
      objects: entries.length,
      restored: entries.filter(good).length,
      affected,
      lastConsistentRevision: revisions.length ? Math.max(...revisions) : null,
      revisionBasis: REVISION_BASIS[store],
      recoverySeconds: recoverySeconds[store] ?? null,
    };
  });
}

/**
 * The synthetic migration --fail-migration applies after the real ones (#473).
 * Its first statement is valid and its second cannot run, so a migration that
 * is not rolled back as a whole leaves `table` behind.
 */
export const FAILING_MIGRATION = {
  name: "9999_drill_failing_migration.sql",
  table: "drill_migration_partial",
  sql: "CREATE TABLE drill_migration_partial (id TEXT PRIMARY KEY);\nINSERT INTO drill_migration_no_such_table (id) VALUES ('synthetic');\n",
} as const;
export interface MigrationAttempt {
  /** Exit status of `wrangler d1 migrations apply`. */
  exitStatus: number | null;
  /** d1_migrations lists the failed migration as applied. */
  recorded: boolean;
  /** The failed migration's first statement survived. */
  partialTableLeft: boolean;
  /** Tables, applied migrations, scenes and their revisions are what they were before (restored target), or the real migrations alone (empty target). */
  stateAsExpected: boolean;
}
/** Why a failed migration was not handled safely; empty when it was. */
export function failedMigrationProblems(attempt: MigrationAttempt): string[] {
  const out: string[] = [];
  if (attempt.exitStatus === 0) out.push("the migration command reported success");
  if (attempt.recorded) out.push("the failed migration is recorded as applied");
  if (attempt.partialTableLeft) out.push("the failed migration's first statement was left behind");
  if (!attempt.stateAsExpected) out.push("the target is not in the state it had before the failed migration");
  return out;
}

/** Wrangler's answer for a key that does not exist (wrangler 4.x, local and remote). */
export const r2KeyAbsent = (output: string) => /The specified key does not exist/.test(output.replace(/\x1b\[[0-9;]*m/g, ""));

/** A local environment: its own config folder and its own state directory. */
function environment(base: string, name: string) {
  const folder = join(base, name);
  mkdirSync(folder, { recursive: true });
  const prepared = prepareLocal(root, folder);
  // Wrangler's default local state for a config in this folder. `d1 export`
  // takes no --persist-to, so every command uses the default location.
  const state = join(folder, ".wrangler", "state");
  const exec = (args: string[]) => {
    const persist = args[0] === "d1" && args[1] === "export" ? [] : ["--persist-to", state];
    return spawnSync(
      process.execPath,
      [prepared.wrangler, ...args, "--local", "--config", prepared.configPath, ...persist],
      { cwd: folder, env: prepared.env, encoding: "utf8" },
    );
  };
  const run = (args: string[]) => {
    const result = exec(args);
    if (result.status !== 0) throw new Error(`wrangler ${args[0]} ${args[1] ?? ""} failed: ${(result.stderr || result.stdout).slice(-400)}`);
    return result.stdout;
  };
  /**
   * Read one object. "absent" only when R2 says the key does not exist; any
   * other failure throws, so a broken read is never reported as data loss.
   */
  const get = (bucket: string, key: string, file: string): "ok" | "absent" => {
    const result = exec(["r2", "object", "get", `${bucket}/${key}`, "--file", file]);
    if (result.status === 0) return "ok";
    if (r2KeyAbsent(`${result.stderr}\n${result.stdout}`)) return "absent";
    throw new Error(`wrangler r2 object get failed: ${(result.stderr || result.stdout).slice(-400)}`);
  };
  /** `wrangler d1 migrations apply` with another migrations directory; never throws on a failed migration. */
  const migrate = (database: string, migrationsDir: string) => {
    const config = parse(readFileSync(prepared.configPath, "utf8")) as { d1_databases: { migrations_dir?: string }[] };
    for (const db of config.d1_databases) db.migrations_dir = migrationsDir;
    const configPath = join(folder, "wrangler.migration.toml");
    writeFileSync(configPath, stringify(config));
    return spawnSync(
      process.execPath,
      [prepared.wrangler, "d1", "migrations", "apply", database, "--local", "--config", configPath, "--persist-to", state],
      { cwd: folder, env: { ...prepared.env, CI: "1" }, encoding: "utf8" },
    ).status;
  };
  const serve = () => startLocalWorker({
    command: process.execPath,
    args: [prepared.wrangler, "dev", "--local", "--config", prepared.configPath, "--persist-to", state, "--port", "0", "--inspector-port", "0", "--ip", "127.0.0.1"],
    cwd: folder, env: prepared.env,
  });
  return { folder, state, run, get, serve, migrate };
}

/** A tiny cookie-carrying client for one origin. */
function client(origin: string) {
  let cookie = "";
  const call = async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (cookie) headers.set("Cookie", cookie);
    headers.set("Origin", origin);
    const res = await fetch(`${origin}${path}`, { ...init, headers });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    return res;
  };
  return Object.assign(call, { cookie: () => cookie });
}

/**
 * An upload cut off mid-stream over real HTTP: declare 1024 bytes, send 512,
 * then drop the connection. Resolves with what the client observed.
 */
function interruptedUpload(origin: string, cookie: string): Promise<string> {
  const url = new URL("/api/worlds/scans/upload?filename=drill-cut.splat", origin);
  return new Promise((done) => {
    const req = httpRequest(url, {
      method: "PUT",
      headers: { "Content-Length": "1024", "Content-Type": "application/octet-stream", Cookie: cookie, Origin: origin },
    });
    req.on("response", (res) => { res.resume(); done(`HTTP ${res.statusCode}`); });
    req.on("error", (error) => done(`connection closed (${(error as NodeJS.ErrnoException).code ?? "error"})`));
    req.write(Buffer.alloc(512, 7), () => setTimeout(() => req.destroy(), 200));
  });
}

// node:sqlite (Node 22.5+) has no types in the pinned @types/node; this is the part used here.
type SqliteDb = { prepare(sql: string): { get(): unknown; all(): unknown[] }; close(): void };
const { DatabaseSync } = createRequire(import.meta.url)("node:sqlite") as { DatabaseSync: new (path: string, options: { readOnly: boolean }) => SqliteDb };

/** Every R2 key in a local state directory (Miniflare's object index), read-only. */
function localR2Keys(state: string): string[] {
  const dir = join(state, "v3", "r2", "miniflare-R2BucketObject");
  if (!existsSync(dir)) return [];
  const keys: string[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".sqlite"))) {
    const db = new DatabaseSync(join(dir, file), { readOnly: true });
    try {
      if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = '_mf_objects'").get()) continue;
      for (const row of db.prepare("SELECT key FROM _mf_objects").all() as { key: string }[]) keys.push(row.key);
    }
    finally { db.close(); }
  }
  return keys;
}
const body = (value: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(value),
});

async function main(args: string[]) {
  let options: ReturnType<typeof parseRestoreArgs>;
  try { options = parseRestoreArgs(args); }
  catch (error) {
    console.error((error as Error).message);
    process.exitCode = 2;
    return;
  }
  const { recordPath, skipR2, help, withFaults, interruptAfterD1, keepBackup, lose, failMigration } = options;
  if (help) {
    console.log("Local-only disposable restore drill. Usage: node --import tsx scripts/drills/restore-local.ts [--record file.json] [--skip-r2]\nNo --remote, --env or existing state is accepted. --skip-r2 must fail the asset check. --lose <export-files|archived-takes|project-uploads> leaves one object of that store out of the restore and must fail naming it. --fail-migration applies a migration that fails to an empty disposable target and to the restored target; both must be left as they were, and the half-prepared empty target must be refused by the preflight. --with-faults damages the source first. --interrupt-after-d1 stops after the D1 import, shows the rerun refused, then resumes into a new empty target. --keep-backup <dir> keeps the disposable export, manifest, endpoint intents, target states and journal for a dry run of docs/staging-restore-handoff.md (synthetic data; never commit it).");
    return;
  }
  const names = wranglerNames();
  // The Worker serves the client build from here; the drill needs only the API.
  if (!existsSync(join(root, "dist/public"))) mkdirSync(join(root, "dist/public"), { recursive: true });

  const base = mkdtempSync(join(tmpdir(), "scenographist-restore-drill-"));
  const steps: Step[] = [];
  const record = (step: string, command: string, result: string, ok = true) => {
    steps.push({ step, command, result, ok });
    console.log(`${ok ? "ok" : "FAIL"}  ${step}: ${result}`);
  };
  const started = new Date().toISOString();
  let passed = false, reopened = false, refused = false, reopenedStores = false;
  let affected: Affected[] = [];
  let unreferencedReport: { source: number; restored: number; byStore: Partial<Record<Store | "other", number>> } = { source: 0, restored: 0, byStore: {} };
  let stores: (StoreReport | { store: "d1"; lastConsistentRevision: number | null; revisionBasis: string; recoverySeconds: number | null })[] = [];
  let recoverySeconds: number | null = null;
  let oldPackageUnchanged: boolean | null = null;
  let failedMigration: { emptyTarget: MigrationAttempt & { preflightRefused: boolean }; restoredTarget: MigrationAttempt } | null = null;
  /** Files for --keep-backup, written before the temporary state is removed. */
  const kept: Record<string, string> = {};
  const intentFor = (e: RestoreEndpoint) => JSON.stringify({
    target: "preview", accountId: "local", workerName: e.workerName, databaseId: e.databaseId, bucketName: e.bucketName,
    queueName: e.queueName, deadLetterQueue: e.deadLetterQueue, publicOrigin: "http://127.0.0.1", newWorker: false,
  }, null, 2);
  const faults: { lostKey?: string; orphanKey?: string; userId?: string; interrupted?: string; sharedKey?: string; sharedSha?: string; storeOrphans?: string[]; lostStoreKeys?: string[]; corruptUpload?: string } = {};
  try {
    const a = environment(base, "source");
    const b = environment(base, "restored");
    // Disposable local ids, one per binding, derived from each state directory.
    // A staging operator supplies these from the owner-approved resource map.
    const endpoint = (env: string, state: string): RestoreEndpoint => {
      const id = (binding: string) => `local-${env}-${binding}-${sha(state).slice(0, 8)}`;
      return { environment: `local-${env}`, workerName: id("worker"), databaseId: id("d1"), bucketName: id("r2"), queueName: id("queue"), deadLetterQueue: id("dlq") };
    };
    const source = endpoint("source", a.state), target = endpoint("restored", b.state);
    const targetState = (env: typeof b): TargetState => {
      const tables = JSON.parse(env.run(["d1", "execute", names.database, "--json", "--command",
        "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'"])) as { results: { n: number }[] }[];
      const journalPath = join(env.folder, JOURNAL_FILE);
      return {
        d1Tables: tables[0].results[0].n,
        r2Objects: localR2Keys(env.state).length,
        journal: existsSync(journalPath) ? (JSON.parse(readFileSync(journalPath, "utf8")) as RestoreJournal) : null,
      };
    };

    a.run(["d1", "migrations", "apply", names.database]);
    record("Prepare source", `wrangler d1 migrations apply ${names.database} --local --persist-to <source>`, "migrations applied");

    // Seed with synthetic data only.
    const email = `drill-${randomBytes(4).toString("hex")}@example.test`;
    const password = randomBytes(12).toString("hex");
    const serverA = await a.serve();
    let expected: { sceneId: string; revision: number; title: string; objectId: string; asset: string; assetSha: string };
    /** #473: what the source served for each store, by R2 key, read over HTTP before the export. */
    let seeded: { userId: string; projectId: string; takeId: string; packageId: string; publicationDigest: string; items: { store: LosableStore; key: string; url: string; sha256: string }[] };
    try {
      const api = client(serverA.origin);
      const reg = await api("/api/auth/register", body({ email, password }));
      if (reg.status !== 201) throw new Error(`register ${reg.status}`);
      const project = (await (await api("/api/projects", body({ title: "Restore drill", category: "stage-design", chatType: "concept" }))).json()) as { id: string };
      const sceneRes = await api(`/api/projects/${project.id}/scenes`, body({ title: "Restore drill scene", discipline: "stage" }));
      if (sceneRes.status !== 201) throw new Error(`scene ${sceneRes.status}`);
      const scene = (await sceneRes.json()) as { id: string; revision: number; objects: { id: string }[] };
      // One synthetic 1x1 PNG, for the project upload and the thumbnail.
      const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
      // The object's mesh. An export refuses a file that is not a readable GLB (#560).
      const mesh = Uint8Array.from(cubeGlb());
      const upload = await api("/api/assets", { method: "POST", headers: { "Content-Type": "model/gltf-binary" }, body: mesh });
      if (upload.status !== 201) throw new Error(`upload ${upload.status}`);
      const { key } = (await upload.json()) as { key: string };
      let objectId = scene.objects[0]?.id;
      let revision = scene.revision;
      if (!objectId) {
        objectId = "drill-object";
        const add = await api(`/api/scenes/${scene.id}/ops`, body({
          baseRevision: revision,
          ops: [{ type: "add", object: { id: objectId, parentId: null, name: "Drill object", group: "set", role: "", kind: "box", params: {}, position: { x: 0, y: 0.5, z: 0 }, size: { width: 1, depth: 1, height: 1 }, rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false } }],
        }));
        if (add.status !== 200) throw new Error(`add object ${add.status}: ${(await add.text()).slice(0, 200)}`);
        revision = ((await add.json()) as { revision: number }).revision;
      }
      const set = await api(`/api/scenes/${scene.id}/ops`, body({ baseRevision: revision, ops: [{ type: "set asset", id: objectId, asset: key }] }));
      if (set.status !== 200) throw new Error(`set asset ${set.status}: ${(await set.text()).slice(0, 200)}`);
      // #473: a project upload, a frozen take, the take's engine package and its publication.
      const userId = ((await (await api("/api/auth/user")).json()) as { id: string }).id;
      const served = async (url: string) => {
        const res = await api(url);
        if (res.status !== 200) throw new Error(`seeded ${url.split("/").slice(0, 3).join("/")} read ${res.status}`);
        return sha(new Uint8Array(await res.arrayBuffer()));
      };
      const items: typeof seeded.items = [];
      const uploadBytes = Buffer.concat([Buffer.from(png), Buffer.from("drill-upload")]);
      const uploaded = await api(`/api/projects/${project.id}/files`, { method: "POST", headers: { "Content-Type": "image/png", "X-Filename": "drill-upload.png" }, body: uploadBytes });
      if (uploaded.status !== 201) throw new Error(`project upload ${uploaded.status}`);
      const uploadId = ((await uploaded.json()) as { id: string }).id;
      if (uploadId !== sha(uploadBytes)) throw new Error("project upload id is not the SHA-256 of its bytes");
      items.push({ store: "project-uploads", key: `users/${userId}/projects/${project.id}/files/${uploadId}`, url: `/api/projects/${project.id}/files/${uploadId}`, sha256: await served(`/api/projects/${project.id}/files/${uploadId}`) });
      const frozen = await api(`/api/scenes/${scene.id}/takes`, body({ name: "Restore drill take" }));
      if (frozen.status !== 201) throw new Error(`take ${frozen.status}: ${(await frozen.text()).slice(0, 200)}`);
      const takeId = ((await frozen.json()) as { id: string }).id;
      const exported = await api(`/api/scenes/${scene.id}/exports`, body({ kind: "engine", options: { takeId } }));
      if (exported.status !== 202) throw new Error(`export ${exported.status}: ${(await exported.text()).slice(0, 200)}`);
      const packageId = ((await exported.json()) as { id: string }).id;
      let pkg: { status: string; files: { path: string; status: string }[] } = { status: "queued", files: [] };
      for (const until = Date.now() + 90_000; Date.now() < until; ) {
        pkg = (await (await api(`/api/exports/${packageId}`)).json()) as typeof pkg;
        if (pkg.status !== "queued" && pkg.status !== "running") break;
        await new Promise((done) => setTimeout(done, 500));
      }
      if (pkg.status !== "succeeded" || !pkg.files.length || pkg.files.some((f) => f.status !== "succeeded"))
        throw new Error(`export package ended ${pkg.status} with ${pkg.files.filter((f) => f.status === "succeeded").length} of ${pkg.files.length} file(s) written`);
      for (const f of pkg.files)
        items.push({ store: "export-files", key: `users/${userId}/exports/${packageId}/${f.path}`, url: `/api/exports/${packageId}/files/${f.path}`, sha256: await served(`/api/exports/${packageId}/files/${f.path}`) });
      const published = await api(`/api/takes/${takeId}/publication`, body({}));
      if (published.status !== 201) throw new Error(`publish take ${published.status}: ${(await published.text()).slice(0, 200)}`);
      const publication = (await published.json()) as { publicationId: string; digest: string; manifest: { files: { path: string; sha256: string }[] } };
      for (const f of publication.manifest.files) {
        const url = `/api/takes/${takeId}/publication/files/${f.path}`;
        const got = await served(url);
        if (got !== f.sha256) throw new Error("a published file does not match the publication manifest in the source");
        items.push({ store: "archived-takes", key: `users/${userId}/publications/${publication.publicationId}/files/${f.path}`, url, sha256: got });
      }
      // The take's thumbnail: one of the user's assets, named by takes.thumbnail_r2_key.
      const thumbBytes = Buffer.concat([Buffer.from(png), Buffer.from("drill-thumbnail")]);
      const thumbUpload = await api("/api/assets", { method: "POST", headers: { "Content-Type": "image/png" }, body: thumbBytes });
      if (thumbUpload.status !== 201) throw new Error(`thumbnail upload ${thumbUpload.status}`);
      const thumbKey = ((await thumbUpload.json()) as { key: string }).key;
      const thumbSet = await api(`/api/takes/${takeId}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ thumbnailKey: thumbKey }) });
      if (thumbSet.status !== 200) throw new Error(`take thumbnail ${thumbSet.status}: ${(await thumbSet.text()).slice(0, 200)}`);
      items.push({ store: "archived-takes", key: thumbKey, url: `/api/assets/${thumbKey}`, sha256: await served(`/api/assets/${thumbKey}`) });
      seeded = { userId, projectId: project.id, takeId, packageId, publicationDigest: publication.digest, items };
      const count = (store: LosableStore) => items.filter((x) => x.store === store).length;
      record("Seed stores", "POST /api/projects/:id/files, /api/scenes/:id/takes, /api/scenes/:id/exports (engine, takeId), /api/takes/:id/publication; POST /api/assets and PATCH /api/takes/:id (thumbnail)",
        `project ${redact(project.id)}: ${count("project-uploads")} upload; take ${redact(takeId)} with a thumbnail; package ${redact(packageId)} with ${count("export-files")} file(s); publication with ${count("archived-takes") - 1} file(s)`,
        count("project-uploads") === 1 && count("export-files") > 0 && count("archived-takes") > 1);
      const reopened = (await (await api(`/api/scenes/${scene.id}`)).json()) as { revision: number; title: string };
      expected = { sceneId: scene.id, revision: reopened.revision, title: reopened.title, objectId, asset: key, assetSha: sha(mesh) };
      record("Seed source", "POST /api/auth/register, /api/projects, /api/projects/:id/scenes, /api/assets, /api/scenes/:id/ops", `scene ${redact(scene.id)} at revision ${reopened.revision}; asset ${redact(key)} (${mesh.length} bytes)`);

      if (withFaults) {
        // A second object whose asset blob will be lost from the source.
        const second = await api("/api/assets", { method: "POST", headers: { "Content-Type": "image/png" }, body: Buffer.concat([Buffer.from(png), Buffer.from("drill-lost")]) });
        if (second.status !== 201) throw new Error(`second upload ${second.status}`);
        const lostKey = ((await second.json()) as { key: string }).key;
        const addB = await api(`/api/scenes/${scene.id}/ops`, body({
          baseRevision: reopened.revision,
          ops: [
            { type: "add", object: { id: "drill-object-lost", parentId: null, name: "Drill object (lost asset)", group: "set", role: "", kind: "box", params: {}, position: { x: 2, y: 0.5, z: 0 }, size: { width: 1, depth: 1, height: 1 }, rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false } },
            { type: "set asset", id: "drill-object-lost", asset: lostKey },
          ],
        }));
        if (addB.status !== 200) throw new Error(`add lost object ${addB.status}: ${(await addB.text()).slice(0, 200)}`);
        // One healthy asset shared by two scene objects.
        const sharedBytes = Buffer.concat([Buffer.from(png), Buffer.from("drill-shared")]);
        const third = await api("/api/assets", { method: "POST", headers: { "Content-Type": "image/png" }, body: sharedBytes });
        if (third.status !== 201) throw new Error(`shared upload ${third.status}`);
        const sharedKey = ((await third.json()) as { key: string }).key;
        const box = (id: string, x: number) => ({ type: "add", object: { id, parentId: null, name: `Drill ${id}`, group: "set", role: "", kind: "box", params: {}, position: { x, y: 0.5, z: 2 }, size: { width: 1, depth: 1, height: 1 }, rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false } });
        const addShared = await api(`/api/scenes/${scene.id}/ops`, body({
          baseRevision: ((await addB.json()) as { revision: number }).revision,
          ops: [box("drill-shared-1", 0), box("drill-shared-2", 2), { type: "set asset", id: "drill-shared-1", asset: sharedKey }, { type: "set asset", id: "drill-shared-2", asset: sharedKey }],
        }));
        if (addShared.status !== 200) throw new Error(`add shared objects ${addShared.status}: ${(await addShared.text()).slice(0, 200)}`);
        expected.revision = ((await addShared.json()) as { revision: number }).revision;
        faults.sharedKey = sharedKey;
        faults.sharedSha = sha(sharedBytes);
        faults.lostKey = lostKey;
        faults.userId = ((await (await api("/api/auth/user")).json()) as { id: string }).id;
        faults.interrupted = await interruptedUpload(serverA.origin, api.cookie());
      }
    } finally {
      await serverA.stop();
    }

    if (withFaults) {
      a.run(["r2", "object", "delete", `${names.bucket}/${faults.lostKey}`]);
      const orphanFile = join(base, "orphan.glb");
      writeFileSync(orphanFile, "synthetic orphan, no owning job row");
      faults.orphanKey = `users/${faults.userId}/models/job-drill-orphan.glb`;
      a.run(["r2", "object", "put", `${names.bucket}/${faults.orphanKey}`, "--file", orphanFile]);
      // #473: in each of the three stores, one object nothing owns, and one owned object damaged.
      faults.storeOrphans = [
        `users/${faults.userId}/exports/exp-drill-orphan/scene.glb`,
        `users/${faults.userId}/publications/pub-drill-orphan/files/scene.glb`,
        `users/${faults.userId}/projects/proj-drill-orphan/files/${sha(readFileSync(orphanFile))}`,
      ];
      for (const key of faults.storeOrphans) a.run(["r2", "object", "put", `${names.bucket}/${key}`, "--file", orphanFile]);
      // An export file and a published file are deleted (D1 still names them). An
      // upload has no row, so its loss cannot be seen in the source: instead its
      // bytes are replaced, which its content-addressed key exposes.
      faults.lostStoreKeys = (["export-files", "archived-takes"] as const).map((store) => seeded.items.find((x) => x.store === store)!.key);
      for (const key of faults.lostStoreKeys) a.run(["r2", "object", "delete", `${names.bucket}/${key}`]);
      faults.corruptUpload = seeded.items.find((x) => x.store === "project-uploads")!.key;
      a.run(["r2", "object", "put", `${names.bucket}/${faults.corruptUpload}`, "--file", orphanFile]);
      record("Seed store faults", "wrangler r2 object put <orphan> in exports/, publications/ and projects/<unknown>/files/; r2 object delete <one export file>, <one published file>; r2 object put <other bytes> over one upload",
        `3 orphans; export file ${redact(faults.lostStoreKeys[0])} and published file ${redact(faults.lostStoreKeys[1])} deleted; upload ${redact(faults.corruptUpload)} overwritten`);
      const scans = localR2Keys(a.state).filter((k) => k.includes("/worlds/scans/"));
      record("Seed faults", "wrangler r2 object delete <lost asset>; wrangler r2 object put <orphan under models/>; PUT /api/worlds/scans/upload (1024 declared, 512 sent, dropped)",
        `object ${redact("drill-object-lost")} references a deleted blob ${redact(faults.lostKey!)}; orphan ${redact(faults.orphanKey)} has no row; interrupted upload: ${faults.interrupted}, ${scans.length} scan object(s) stored`, scans.length === 0);
    }

    // Scratch files live in their own folders, apart from the environment folders.
    const backupDir = join(base, "backup"), verifyDir = join(base, "verify");
    mkdirSync(backupDir, { recursive: true });
    mkdirSync(verifyDir, { recursive: true });
    const dump = join(base, "d1-export.sql");
    a.run(["d1", "export", names.database, "--output", dump]);
    record("Export D1", `wrangler d1 export ${names.database} --local --output d1-export.sql (source config folder)`, `${readFileSync(dump).length} bytes`);

    // The R2 manifest: every key D1 references (scene graphs, job outputs,
    // export files, take publications and thumbnails) plus every project upload
    // in the bucket, with which owner needs it and in which store. A key the
    // source no longer holds is recorded as missing instead of aborting the drill.
    const rows = (sql: string) => (JSON.parse(a.run(["d1", "execute", names.database, "--json", "--command", sql])) as { results: Record<string, string | number | null>[] }[])[0].results;
    const text = (v: string | number | null) => (v === null ? null : String(v));
    const revisionOf = (v: string | number | null) => (v === null || !Number.isInteger(Number(v)) ? null : Number(v));
    const sourceKeys = localR2Keys(a.state).filter((k) => k.startsWith("users/"));
    const refs = restoreInventory({
      scenes: rows("SELECT id, graph, revision FROM scenes").map((r) => ({ id: text(r.id)!, graph: text(r.graph), revision: revisionOf(r.revision) })),
      jobs: rows("SELECT id, output_keys FROM generation_jobs").map((r) => ({ id: text(r.id)!, outputKeys: text(r.output_keys) })),
      exportFiles: rows("SELECT f.package_id, f.path, f.r2_key, f.status, json_extract(p.snapshot, '$.revision') AS revision FROM export_files f JOIN export_packages p ON p.id = f.package_id")
        .map((r) => ({ packageId: text(r.package_id)!, path: text(r.path)!, r2Key: text(r.r2_key)!, status: text(r.status)!, revision: revisionOf(r.revision) })),
      publications: rows("SELECT p.take_id, p.r2_prefix, p.manifest, t.scene_revision FROM take_publications p JOIN takes t ON t.id = p.take_id")
        .map((r) => ({ takeId: text(r.take_id)!, r2Prefix: text(r.r2_prefix)!, manifest: text(r.manifest), revision: revisionOf(r.scene_revision) })),
      thumbnails: rows("SELECT id, thumbnail_r2_key, scene_revision FROM takes WHERE thumbnail_r2_key IS NOT NULL")
        .map((r) => ({ takeId: text(r.id)!, key: text(r.thumbnail_r2_key)!, revision: revisionOf(r.scene_revision) })),
      projects: rows("SELECT id, user_id FROM projects").map((r) => ({ id: text(r.id)!, userId: text(r.user_id)! })),
      objectKeys: sourceKeys,
    });
    const manifest: ManifestEntry[] = [];
    for (const [key, { owners, units }] of refs) {
      const file = join(backupDir, `object-${manifest.length}`);
      if (a.get(names.bucket, key, file) === "ok") {
        const data = readFileSync(file);
        // An upload's key is the SHA-256 of its bytes: that digest is what must come back.
        manifest.push({ key, owners, units, file, bytes: data.length, sha256: uploadDigest(key) ?? sha(data) });
      } else manifest.push({ key, owners, units, file: null, bytes: null, sha256: null });
    }
    const missingInSource = manifest.filter((m) => m.sha256 === null).length;
    const unreferenced = sourceKeys.filter((k) => !refs.has(k));
    const unreferencedByStore: Partial<Record<Store | "other", number>> = {};
    for (const k of unreferenced) unreferencedByStore[storeOfKey(k) ?? "other"] = (unreferencedByStore[storeOfKey(k) ?? "other"] ?? 0) + 1;
    const inStore = (store: Store) => manifest.filter((m) => m.units.some((u) => u.store === store));
    const inventoried = seeded!.items.every((x) => refs.get(x.key)?.units.some((u) => u.store === x.store));
    record("Inventory stores", "restoreInventory(D1 rows, source bucket listing)",
      STORES.map((store) => `${store} ${inStore(store).length}`).join(", ") + `; every seeded upload, export file and published file is listed: ${inventoried ? "yes" : "no"}`, inventoried);
    if (!inventoried) throw new Error("The restore inventory does not list every seeded object of the three stores.");
    // The backup manifest names its source and the export it was taken with,
    // and is marked complete only once every object has been read.
    const exportSha256 = sha(readFileSync(dump));
    const backup: BackupManifest = {
      contract: BACKUP_CONTRACT,
      source: { environment: source.environment, databaseId: source.databaseId, bucketName: source.bucketName },
      exportSha256,
      createdAt: new Date().toISOString(),
      complete: true,
      objectCount: manifest.length,
      objects: manifest.map(({ key, bytes, sha256 }) => ({ key, bytes, sha256 })),
    };
    writeFileSync(join(base, "r2-manifest.json"), JSON.stringify(backup, null, 2));
    if (withFaults) {
      const shared = manifest.find((m) => m.key === faults.sharedKey);
      // As before for the scene's own assets; the three stores of #473 add their own entries.
      const sceneAssets = inStore("scene-assets");
      const identity = sceneAssets.length === 3 && new Set(manifest.map((m) => m.key)).size === manifest.length && shared?.owners.length === 2 && shared.sha256 === faults.sharedSha
        && backup.objectCount === manifest.length && backup.source.databaseId === source.databaseId;
      record("Manifest identity", "backup manifest: source, export, one entry per key with every owner",
        `${sceneAssets.length} scene asset key(s) for 4 referencing objects, ${manifest.length} key(s) in all; shared asset ${redact(faults.sharedKey!)} listed once with ${shared?.owners.length ?? 0} owners; source ${redact(backup.source.databaseId)}, export ${backup.exportSha256.slice(0, 12)}`, identity);
      if (!identity) throw new Error("Backup manifest identity did not match the seeded references.");
      const orphansOut = faults.storeOrphans!.every((k) => !refs.has(k) && unreferenced.includes(k)) && !refs.has(faults.orphanKey!);
      record("Orphans by store", "objects under exports/, publications/ and projects/<unknown>/files/ that no row or project owns",
        `unreferenced: ${Object.entries(unreferencedByStore).map(([k, n]) => `${k} ${n}`).join(", ")}; none of the 4 seeded orphans is in the manifest: ${orphansOut ? "yes" : "no"}`, orphansOut);
      if (!orphansOut) throw new Error("A seeded orphan was inventoried as owned.");
    }
    record("Write R2 manifest", `wrangler d1 execute ${names.database} --json (referenced keys); wrangler r2 object get ${names.bucket}/<key> --local --persist-to <source>`,
      `${manifest.length} referenced object(s), ${missingInSource} missing in source; ${unreferenced.length} unreferenced object(s) not in the manifest`, missingInSource === 0);

    // Nothing is written to the target until the preflight passes.
    const preflightFor = (endpointT: RestoreEndpoint) => (state: TargetState) =>
      restorePreflight({ source, target: endpointT, manifest: backup, exportSha256: sha(readFileSync(dump)), targetState: state });
    let t = b;
    let preflight = preflightFor(target);
    const first = preflight(targetState(b));
    let keptTarget = target;
    Object.assign(kept, {
      "d1.sql": readFileSync(dump, "utf8"),
      "manifest.json": JSON.stringify(backup, null, 2),
      "source-intent.json": intentFor(source),
      "target-state.before.json": JSON.stringify({ d1Tables: targetState(b).d1Tables, r2Objects: targetState(b).r2Objects }),
    });
    record("Preflight", "restorePreflight(source, target, backup manifest, export, target state)",
      first.findings.length ? first.findings.map((f) => `${f.level} ${f.code}`).join("; ") : "distinct environments and bindings, manifest matches source and export, complete, target empty", first.ok);
    if (!first.ok) { refused = true; throw new Error(`Restore refused by preflight: ${first.findings.filter((f) => f.level === "error").map((f) => f.message).join(" ")}`); }
    let journal: RestoreJournal = { runId: redact(started + exportSha256), phase: "started", startedAt: new Date().toISOString(), exportSha256 };
    writeFileSync(join(b.folder, JOURNAL_FILE), JSON.stringify(journal));
    if (interruptAfterD1) record("Journal", `${JOURNAL_FILE} in the target`, `run ${journal.runId} started`);

    // Recovery time is measured from the first write to a target, interruption included.
    const restoreStarted = Date.now();
    const elapsed = () => Math.round((Date.now() - restoreStarted) / 100) / 10;
    b.run(["d1", "execute", names.database, "--file", dump, "--yes"]);
    if (interruptAfterD1) {
      // Simulate the operator's session ending here: the journal says started.
      // The journal has no per-step state, so the record names the last step that was acknowledged.
      record("Interrupted", "session ended before the R2 copy", `last acknowledged step: Restore D1; journal run ${journal.runId} still started; R2 copy not begun`);
      const again = preflight(targetState(b));
      const rerunRefused = !again.ok && again.findings.some((f) => f.code === "interrupted_run");
      record("Rerun after interruption", "restorePreflight on the same target", again.findings.filter((f) => f.level === "error").map((f) => f.code).join(", "), rerunRefused);
      if (!rerunRefused) throw new Error("The rerun into the interrupted target was not refused.");
      // Resume as the refusal says: a new, empty target. The abandoned one is left for the owner to discard.
      t = environment(base, "resumed");
      const resumedTarget = endpoint("resumed", t.state);
      preflight = preflightFor(resumedTarget);
      keptTarget = resumedTarget;
      const resumed = preflight(targetState(t));
      record("Resume into a new target", "restorePreflight(source, new empty target, same backup)",
        resumed.findings.length ? resumed.findings.map((f) => `${f.level} ${f.code}`).join("; ") : "passes", resumed.ok);
      if (!resumed.ok) { refused = true; throw new Error("The new target was refused by preflight."); }
      journal = { runId: redact(`${started}${exportSha256}resume`), phase: "started", startedAt: new Date().toISOString(), exportSha256 };
      writeFileSync(join(t.folder, JOURNAL_FILE), JSON.stringify(journal));
      t.run(["d1", "execute", names.database, "--file", dump, "--yes"]);
    }
    const d1Seconds = elapsed();
    record("Restore D1", `wrangler d1 execute ${names.database} --local --persist-to <restored> --file d1-export.sql`, "imported into an empty state directory");
    // --lose: one object of the named store is left out, as a copy that dropped it would.
    // A published file is preferred over publication.json so the reopen check sees it too.
    const lost = lose ? (inStore(lose).find((m) => m.file && m.key.includes("/files/")) ?? inStore(lose).find((m) => m.file)) : undefined;
    if (lose && !lost) throw new Error(`--lose ${lose}: the manifest holds no object of that store.`);
    // Copy and verify store by store (an entry shared between stores goes with its
    // first), so each store has its own recovery time. Every manifest object is
    // verified in the restored state, not only the known asset.
    let copied = 0;
    const restored = new Map<string, string | null>();
    const storeSeconds: Partial<Record<Store, number>> = {};
    const position = new Map(manifest.map((m, i) => [m.key, i]));
    for (const store of STORES) {
      const own = manifest.filter((m) => m.units[0].store === store);
      for (const item of skipR2 ? [] : own) {
        if (!item.file || item === lost) continue;
        t.run(["r2", "object", "put", `${names.bucket}/${item.key}`, "--file", item.file]);
        copied++;
      }
      for (const item of own) {
        const file = join(verifyDir, `object-${position.get(item.key)}`);
        restored.set(item.key, t.get(names.bucket, item.key, file) === "ok" ? sha(readFileSync(file)) : null);
      }
      if (own.length) storeSeconds[store] = elapsed();
    }
    record("Restore R2", `wrangler r2 object put ${names.bucket}/<key> --local --persist-to <restored> (per manifest entry, store by store)`,
      skipR2 ? "skipped (negative control)" : `${copied} object(s) copied${lost ? `; one ${lose} object ${redact(lost.key)} left out (negative control)` : ""}`);
    affected = classifyRestore(manifest, restored);
    const restoredKeys = new Set(localR2Keys(t.state));
    unreferencedReport = { source: unreferenced.length, restored: unreferenced.filter((k) => restoredKeys.has(k)).length, byStore: unreferencedByStore };
    stores = [
      { store: "d1", lastConsistentRevision: null, revisionBasis: "revision of the known scene in the restored database, set once it reopens", recoverySeconds: d1Seconds },
      ...storeReports(manifest, restored, storeSeconds),
    ];
    for (const report of stores)
      if (report.store !== "d1") record(`Store ${report.store}`, "manifest entries of this store, restored and read back",
        `${report.restored} of ${report.objects} object(s) restored with matching SHA-256; last consistent revision ${report.lastConsistentRevision ?? "none"}; verified ${report.recoverySeconds ?? "-"} s after the first write`,
        report.affected === 0);
    if (withFaults) {
      // Exactly the damage that was seeded, each in its own store, and nothing else.
      const want = new Map<string, string>([
        [`scene-assets ${redact(faults.lostKey!)}`, "missing in source"],
        [`export-files ${redact(faults.lostStoreKeys![0])}`, "missing in source"],
        [`archived-takes ${redact(faults.lostStoreKeys![1])}`, "missing in source"],
        [`project-uploads ${redact(faults.corruptUpload!)}`, "bytes differ"],
      ]);
      const got = new Map(affected.map((x) => [`${x.store} ${x.object}`, x.reason as string]));
      const exact = got.size === want.size && [...want].every(([k, reason]) => got.get(k) === reason);
      record("Fault classification", "affected owners against the seeded damage",
        `${[...got].map(([k, reason]) => `${k.split(" ")[0]} ${reason}`).sort().join("; ")}; exactly the 4 seeded faults: ${exact ? "yes" : "no"}`, exact);
      if (!exact) throw new Error("The affected owners are not exactly the seeded damage.");
    }
    if (lost) {
      const named = affected.length > 0 && affected.every((x) => x.store === lose && x.object === redact(lost.key) && x.reason === "not restored");
      record("Lost object named", `affected owners after leaving one ${lose} object out`, `${affected.length} affected, all in ${lose} as not restored: ${named ? "yes" : "no"}`, named);
      if (!named) throw new Error(`The object left out of ${lose} was not the only one reported.`);
    }
    record("Verify restored objects", `wrangler r2 object get ${names.bucket}/<key> --local --persist-to <restored> (every manifest entry)`,
      affected.length
        ? affected.map((x) => `${x.owner} ${x.reason}`).join("; ")
        : `all ${manifest.length} referenced object(s) restored with matching SHA-256; ${unreferencedReport.restored} of ${unreferencedReport.source} unreferenced object(s) restored`,
      affected.length === 0);

    if (failMigration) {
      // #473: a migration that fails, on two disposable targets. The real
      // migrations plus one synthetic migration whose second statement cannot run.
      const migrationsDir = join(base, "migrations-failing");
      cpSync(join(root, "migrations"), migrationsDir, { recursive: true });
      writeFileSync(join(migrationsDir, FAILING_MIGRATION.name), FAILING_MIGRATION.sql);
      const real = readdirSync(join(root, "migrations")).filter((f) => f.endsWith(".sql")).length;
      const one = (env: typeof t, sql: string) =>
        (JSON.parse(env.run(["d1", "execute", names.database, "--json", "--command", sql])) as { results: Record<string, number>[] }[])[0].results[0];
      const state = (env: typeof t) => one(env,
        "SELECT (SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%') AS tables, (SELECT COUNT(*) FROM d1_migrations) AS migrations, (SELECT COUNT(*) FROM scenes) AS scenes, (SELECT COALESCE(SUM(revision), 0) FROM scenes) AS revisions");
      const after = (env: typeof t, exitStatus: number | null, stateAsExpected: boolean): MigrationAttempt => ({
        exitStatus,
        recorded: one(env, `SELECT COUNT(*) AS n FROM d1_migrations WHERE name = '${FAILING_MIGRATION.name}'`).n > 0,
        partialTableLeft: one(env, `SELECT COUNT(*) AS n FROM sqlite_master WHERE name = '${FAILING_MIGRATION.table}'`).n > 0,
        stateAsExpected,
      });
      const say = (a: MigrationAttempt) => `wrangler exit ${a.exitStatus}; recorded as applied: ${a.recorded ? "yes" : "no"}; first statement left behind: ${a.partialTableLeft ? "yes" : "no"}`;
      const command = `wrangler d1 migrations apply ${names.database} --local (real migrations plus ${FAILING_MIGRATION.name})`;

      // 1. An empty target being prepared: the real migrations apply, the last one fails.
      // What is left is not an empty target, so the restore preflight must refuse it.
      const m = environment(base, "migration-target");
      const mStatus = m.migrate(names.database, migrationsDir);
      const mState = state(m);
      const empty = after(m, mStatus, mState.migrations === real && mState.scenes === 0);
      const mPreflight = preflightFor(endpoint("migration-target", m.state))(targetState(m));
      const preflightRefused = !mPreflight.ok && mPreflight.findings.some((f) => f.code === "target_not_empty");
      const emptyProblems = [...failedMigrationProblems(empty), ...(preflightRefused ? [] : ["the restore preflight accepted the half-prepared target"])];
      record("Failed migration on an empty target", `${command}; restorePreflight on that target`,
        `${say(empty)}; ${mState.migrations} of ${real} real migration(s) applied; preflight: ${mPreflight.findings.filter((f) => f.level === "error").map((f) => f.code).join(", ") || "passes"}${emptyProblems.length ? `; ${emptyProblems.join("; ")}` : ""}`,
        emptyProblems.length === 0);

      // 2. The restored target: the failed migration must change nothing. The
      // reopen checks below then run against this same target.
      const before = state(t);
      const tStatus = t.migrate(names.database, migrationsDir);
      const now = state(t);
      const restoredAttempt = after(t, tStatus, JSON.stringify(now) === JSON.stringify(before) && before.scenes > 0);
      const restoredProblems = failedMigrationProblems(restoredAttempt);
      record("Failed migration on the restored target", command,
        `${say(restoredAttempt)}; tables ${before.tables} -> ${now.tables}, applied migrations ${before.migrations} -> ${now.migrations}, scenes ${before.scenes} -> ${now.scenes}, revision sum ${before.revisions} -> ${now.revisions}${restoredProblems.length ? `; ${restoredProblems.join("; ")}` : ""}`,
        restoredProblems.length === 0);
      failedMigration = { emptyTarget: { ...empty, preflightRefused }, restoredTarget: restoredAttempt };
    }

    const serverB = await t.serve();
    try {
      const api = client(serverB.origin);
      const login = await api("/api/auth/login", body({ email, password }));
      if (login.status !== 200) throw new Error(`login on restored ${login.status}`);
      const scene = (await (await api(`/api/scenes/${expected.sceneId}`)).json()) as {
        revision: number; title: string; objects: { id: string; asset: string | null }[];
      };
      const object = scene.objects.find((o) => o.id === expected.objectId);
      const asset = await api(`/api/assets/${expected.asset}`);
      const bytes = new Uint8Array(await asset.arrayBuffer());
      const checks: Record<string, boolean> = {
        revision: scene.revision === expected.revision,
        title: scene.title === expected.title,
        object: object?.asset === expected.asset,
        asset: asset.status === 200 && sha(bytes) === expected.assetSha,
      };
      if (withFaults) {
        const sharedObjects = scene.objects.filter((o) => o.asset === faults.sharedKey).length;
        const shared = await api(`/api/assets/${faults.sharedKey}`);
        Object.assign(checks, { shared: sharedObjects === 2 && shared.status === 200 && sha(new Uint8Array(await shared.arrayBuffer())) === faults.sharedSha });
      }
      reopened = Object.values(checks).every(Boolean);
      if (checks.revision) stores[0].lastConsistentRevision = scene.revision;
      recoverySeconds = elapsed();
      // #473: every seeded upload, export file and published file is read over
      // HTTP. Each must come back with the bytes the source served, unless the
      // verification above already named it as affected: then it must not.
      const damaged = new Set(affected.map((x) => x.object));
      const servedSha = async (url: string) => {
        const res = await api(url);
        return res.status === 200 ? sha(new Uint8Array(await res.arrayBuffer())) : null;
      };
      const agree = async (store: LosableStore) => {
        let same = 0, lostHere = 0, wrong = 0;
        for (const item of seeded.items.filter((x) => x.store === store)) {
          const ok = (await servedSha(item.url)) === item.sha256;
          if (ok && !damaged.has(redact(item.key))) same++;
          else if (!ok && damaged.has(redact(item.key))) lostHere++;
          else wrong++;
        }
        return { same, lostHere, wrong };
      };
      const before = { uploads: await agree("project-uploads"), exports: await agree("export-files"), takes: await agree("archived-takes") };
      const publication = await api(`/api/takes/${seeded.takeId}/publication`);
      const digestSame = publication.status === 200 && ((await publication.json()) as { digest: string }).digest === seeded.publicationDigest;
      const storesOk = digestSame && Object.values(before).every((x) => x.wrong === 0);
      record("Reopen stores in restored environment", "GET /api/projects/:id/files/:id; GET /api/exports/:id/files/<path>; GET /api/takes/:id/publication and its files",
        `uploads ${before.uploads.same} match, ${before.uploads.lostHere} affected; export files ${before.exports.same} match, ${before.exports.lostHere} affected; published files ${before.takes.same} match, ${before.takes.lostHere} affected; publication digest ${digestSame ? "matches" : "differs"}; unexpected: ${Object.values(before).reduce((n, x) => n + x.wrong, 0)}`, storesOk);
      // An old package reopened after a scene edit: the scene moves on, the package's files do not.
      const edit = await api(`/api/scenes/${expected.sceneId}/ops`, body({
        baseRevision: scene.revision,
        ops: [{ type: "add", object: { id: "drill-after-restore", parentId: null, name: "Added after restore", group: "set", role: "", kind: "box", params: {}, position: { x: 4, y: 0.5, z: 4 }, size: { width: 1, depth: 1, height: 1 }, rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false } }],
      }));
      const edited = edit.status === 200 ? ((await edit.json()) as { revision: number }).revision : null;
      const afterEdit = { exports: await agree("export-files"), takes: await agree("archived-takes") };
      oldPackageUnchanged = edited !== null && edited > scene.revision
        && afterEdit.exports.wrong === 0 && afterEdit.takes.wrong === 0
        && afterEdit.exports.same === before.exports.same && afterEdit.takes.same === before.takes.same;
      record("Old package after a scene edit", "POST /api/scenes/:id/ops (add an object); GET /api/exports/:id/files/<path> and the published files again",
        `scene revision ${scene.revision} -> ${edited ?? `HTTP ${edit.status}`}; ${afterEdit.exports.same} export file(s) and ${afterEdit.takes.same} published file(s) still have the SHA-256 the source served`, oldPackageUnchanged);
      reopenedStores = storesOk && oldPackageUnchanged;
      record("Reopen in restored environment", "POST /api/auth/login; GET /api/scenes/:id; GET /api/assets/<key>",
        `scene ${redact(expected.sceneId)}: revision ${checks.revision ? "matches" : "differs"}, title ${checks.title ? "matches" : "differs"}, object asset ${checks.object ? "matches" : "differs"}, asset bytes ${checks.asset ? "match" : "differ"} (HTTP ${asset.status})${"shared" in checks ? `, shared asset on both objects ${checks.shared ? "matches" : "differs"}` : ""}`, reopened);
    } finally {
      await serverB.stop();
    }
    writeFileSync(join(t.folder, JOURNAL_FILE), JSON.stringify({ ...journal, phase: "finished", finishedAt: new Date().toISOString() }));
    // The same command again must not restore over this target.
    const repeat = preflight(targetState(t));
    const after = targetState(t);
    Object.assign(kept, {
      "target-intent.json": intentFor(keptTarget),
      "target-state.after.json": JSON.stringify({ d1Tables: after.d1Tables, r2Objects: after.r2Objects }),
      "restore-journal.json": JSON.stringify(after.journal),
      "labels.json": JSON.stringify({ source: source.environment, target: keptTarget.environment }),
    });
    const repeatRefused = !repeat.ok && repeat.findings.some((f) => f.code === "repeated_run") && repeat.findings.some((f) => f.code === "target_not_empty");
    record("Repeat refused", "restorePreflight on the same, now restored target", repeat.findings.filter((f) => f.level === "error").map((f) => f.code).join(", "), repeatRefused);
    const migrationOk = !failMigration || (!!failedMigration && failedMigration.emptyTarget.preflightRefused
      && failedMigrationProblems(failedMigration.emptyTarget).length === 0 && failedMigrationProblems(failedMigration.restoredTarget).length === 0);
    passed = reopened && reopenedStores && affected.length === 0 && repeatRefused && migrationOk;
  } catch (error) {
    record("Drill aborted", "-", error instanceof Error ? error.message : String(error), false);
  } finally {
    if (keepBackup) {
      mkdirSync(resolve(keepBackup), { recursive: true });
      for (const [name, text] of Object.entries(kept)) writeFileSync(join(resolve(keepBackup), name), text);
    }
    rmSync(base, { recursive: true, force: true });
  }

  const commit = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim();
  const output = {
    drill: "restore from D1 export plus R2 manifest into a separate environment",
    environment: "local wrangler dev (disposable state directories), synthetic data",
    commit,
    started,
    finished: new Date().toISOString(),
    // complete: the known scene reopened and every referenced object came back
    // byte-identical. incomplete: the restore ran, but something is named in
    // `affected`. failed: the drill could not finish (see the last step).
    status: passed ? "complete" : refused ? "refused" : steps.some((x) => x.step === "Drill aborted") ? "failed" : "incomplete",
    // The process exit status for this status (see docs/recovery-drills.md).
    exit: passed ? 0 : refused ? 3 : 1,
    passed,
    knownSceneReopened: reopened,
    // #473. Seconds on this machine's local emulation, not a recovery-time objective.
    recoverySeconds,
    stores,
    storesReopened: reopenedStores,
    oldPackageUnchangedAfterEdit: oldPackageUnchanged,
    lostStore: lose ?? null,
    // Null unless --fail-migration was given.
    failedMigration,
    affected,
    unreferencedObjects: unreferencedReport,
    steps,
  };
  if (recordPath) {
    mkdirSync(dirname(resolve(recordPath)), { recursive: true });
    writeFileSync(recordPath, `${JSON.stringify(output, null, 2)}\n`);
  }
  console.log(passed ? "RESTORE DRILL PASSED: complete" : `RESTORE DRILL FAILED: ${output.status}${affected.length ? ` (${affected.length} affected: ${affected.map((x) => x.owner).join(", ")})` : ""}`);
  // 3: refused before restoring (or a rerun refused after an interruption): nothing more was written.
  process.exitCode = passed ? 0 : refused ? 3 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) void main(process.argv.slice(2));
