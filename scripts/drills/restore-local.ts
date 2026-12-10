/**
 * Restore drill for #131, local and disposable.
 *
 * 1. Seed environment A: a Worker on a fresh local state directory. One user,
 *    one project, one scene, and one uploaded asset set on a scene object.
 * 2. Export A's D1 database (`wrangler d1 export`). Write an R2 manifest of
 *    every key that D1 references, with the size and SHA-256 of each object.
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
 * on the asset check, which shows the check can fail.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { parse } from "smol-toml";
import { prepareLocal } from "../deployment/local";
import { startLocalWorker } from "./local-worker";
import { BACKUP_CONTRACT, JOURNAL_FILE, restorePreflight, type BackupManifest, type RestoreEndpoint, type RestoreJournal, type TargetState } from "./restore-preflight";

export function parseRestoreArgs(args: string[]) {
  let recordPath: string | null = null, skipR2 = false, help = false, withFaults = false, interruptAfterD1 = false, keepBackup: string | null = null;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--record" && !recordPath && args[i + 1] && !args[i + 1].startsWith("--")) recordPath = args[++i];
    else if (args[i] === "--skip-r2" && !skipR2) skipR2 = true;
    else if (args[i] === "--with-faults" && !withFaults) withFaults = true;
    else if (args[i] === "--interrupt-after-d1" && !interruptAfterD1) interruptAfterD1 = true;
    else if (args[i] === "--keep-backup" && !keepBackup && args[i + 1] && !args[i + 1].startsWith("--")) keepBackup = args[++i];
    else if (args[i] === "--help") help = true;
    else throw new Error("Unsupported or incomplete argument. This drill is local-only; remote/staging execution is not implemented.");
  }
  return { recordPath, skipR2, help, withFaults, interruptAfterD1, keepBackup };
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

export interface ManifestEntry {
  key: string;
  /** What needs the object: "scene <hash> object <hash>" or "job <hash>". */
  owners: string[];
  file: string | null;
  bytes: number | null;
  /** Null: the source no longer holds this object. */
  sha256: string | null;
}
export interface Affected {
  owner: string;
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
export function classifyRestore(manifest: Pick<ManifestEntry, "key" | "owners" | "sha256">[], restored: Map<string, string | null>): Affected[] {
  const out: Affected[] = [];
  for (const m of manifest) {
    const got = restored.get(m.key) ?? null;
    const reason = m.sha256 === null ? "missing in source" : got === null ? "not restored" : got !== m.sha256 ? "bytes differ" : null;
    if (reason) for (const owner of m.owners) out.push({ owner, object: redact(m.key), reason });
  }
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
  const serve = () => startLocalWorker({
    command: process.execPath,
    args: [prepared.wrangler, "dev", "--local", "--config", prepared.configPath, "--persist-to", state, "--port", "0", "--inspector-port", "0", "--ip", "127.0.0.1"],
    cwd: folder, env: prepared.env,
  });
  return { folder, state, run, get, serve };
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
  const { recordPath, skipR2, help, withFaults, interruptAfterD1, keepBackup } = options;
  if (help) {
    console.log("Local-only disposable restore drill. Usage: node --import tsx scripts/drills/restore-local.ts [--record file.json] [--skip-r2]\nNo --remote, --env or existing state is accepted. --skip-r2 must fail the asset check. --with-faults damages the source first. --interrupt-after-d1 stops after the D1 import, shows the rerun refused, then resumes into a new empty target. --keep-backup <dir> keeps the disposable export, manifest, endpoint intents, target states and journal for a dry run of docs/staging-restore-handoff.md (synthetic data; never commit it).");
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
  let passed = false, reopened = false, refused = false;
  let affected: Affected[] = [];
  let unreferencedReport = { source: 0, restored: 0 };
  /** Files for --keep-backup, written before the temporary state is removed. */
  const kept: Record<string, string> = {};
  const intentFor = (e: RestoreEndpoint) => JSON.stringify({
    target: "preview", accountId: "local", workerName: e.workerName, databaseId: e.databaseId, bucketName: e.bucketName,
    queueName: e.queueName, deadLetterQueue: e.deadLetterQueue, publicOrigin: "http://127.0.0.1", newWorker: false,
  }, null, 2);
  const faults: { lostKey?: string; orphanKey?: string; userId?: string; interrupted?: string; sharedKey?: string; sharedSha?: string } = {};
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
    try {
      const api = client(serverA.origin);
      const reg = await api("/api/auth/register", body({ email, password }));
      if (reg.status !== 201) throw new Error(`register ${reg.status}`);
      const project = (await (await api("/api/projects", body({ title: "Restore drill", category: "stage-design", chatType: "concept" }))).json()) as { id: string };
      const sceneRes = await api(`/api/projects/${project.id}/scenes`, body({ title: "Restore drill scene", discipline: "stage" }));
      if (sceneRes.status !== 201) throw new Error(`scene ${sceneRes.status}`);
      const scene = (await sceneRes.json()) as { id: string; revision: number; objects: { id: string }[] };
      // One synthetic 1x1 PNG.
      const png = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
      const upload = await api("/api/assets", { method: "POST", headers: { "Content-Type": "image/png" }, body: png });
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
      const reopened = (await (await api(`/api/scenes/${scene.id}`)).json()) as { revision: number; title: string };
      expected = { sceneId: scene.id, revision: reopened.revision, title: reopened.title, objectId, asset: key, assetSha: sha(png) };
      record("Seed source", "POST /api/auth/register, /api/projects, /api/projects/:id/scenes, /api/assets, /api/scenes/:id/ops", `scene ${redact(scene.id)} at revision ${reopened.revision}; asset ${redact(key)} (${png.length} bytes)`);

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

    // The R2 manifest: every key D1 references, from scene graphs and job
    // outputs, with which scene object or job needs it. A key the source no
    // longer holds is recorded as missing instead of aborting the drill.
    const rows = (sql: string) => (JSON.parse(a.run(["d1", "execute", names.database, "--json", "--command", sql])) as { results: Record<string, string | null>[] }[])[0].results;
    const refs = referencedKeys(
      rows("SELECT id, graph FROM scenes").map((r) => ({ id: r.id!, graph: r.graph })),
      rows("SELECT id, output_keys FROM generation_jobs").map((r) => ({ id: r.id!, outputKeys: r.output_keys })),
    );
    const manifest: ManifestEntry[] = [];
    for (const [key, owners] of refs) {
      const file = join(backupDir, `object-${manifest.length}`);
      if (a.get(names.bucket, key, file) === "ok") {
        const data = readFileSync(file);
        manifest.push({ key, owners, file, bytes: data.length, sha256: sha(data) });
      } else manifest.push({ key, owners, file: null, bytes: null, sha256: null });
    }
    const missingInSource = manifest.filter((m) => m.sha256 === null).length;
    const sourceKeys = localR2Keys(a.state).filter((k) => k.startsWith("users/"));
    const unreferenced = sourceKeys.filter((k) => !refs.has(k));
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
      const identity = manifest.length === 3 && new Set(manifest.map((m) => m.key)).size === 3 && shared?.owners.length === 2 && shared.sha256 === faults.sharedSha
        && backup.objectCount === 3 && backup.source.databaseId === source.databaseId;
      record("Manifest identity", "backup manifest: source, export, one entry per key with every owner",
        `${manifest.length} key(s) for 4 referencing objects; shared asset ${redact(faults.sharedKey!)} listed once with ${shared?.owners.length ?? 0} owners; source ${redact(backup.source.databaseId)}, export ${backup.exportSha256.slice(0, 12)}`, identity);
      if (!identity) throw new Error("Backup manifest identity did not match the seeded references.");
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
    record("Restore D1", `wrangler d1 execute ${names.database} --local --persist-to <restored> --file d1-export.sql`, "imported into an empty state directory");
    let copied = 0;
    for (const item of skipR2 ? [] : manifest) {
      if (!item.file) continue;
      t.run(["r2", "object", "put", `${names.bucket}/${item.key}`, "--file", item.file]);
      copied++;
    }
    record("Restore R2", `wrangler r2 object put ${names.bucket}/<key> --local --persist-to <restored> (per manifest entry)`, skipR2 ? "skipped (negative control)" : `${copied} object(s) copied`);

    // Verify every manifest object in the restored state, not only the known asset.
    const restored = new Map<string, string | null>();
    for (const [i, item] of manifest.entries()) {
      const file = join(verifyDir, `object-${i}`);
      restored.set(item.key, t.get(names.bucket, item.key, file) === "ok" ? sha(readFileSync(file)) : null);
    }
    affected = classifyRestore(manifest, restored);
    const restoredKeys = new Set(localR2Keys(t.state));
    unreferencedReport = { source: unreferenced.length, restored: unreferenced.filter((k) => restoredKeys.has(k)).length };
    record("Verify restored objects", `wrangler r2 object get ${names.bucket}/<key> --local --persist-to <restored> (every manifest entry)`,
      affected.length
        ? affected.map((x) => `${x.owner} ${x.reason}`).join("; ")
        : `all ${manifest.length} referenced object(s) restored with matching SHA-256; ${unreferencedReport.restored} of ${unreferencedReport.source} unreferenced object(s) restored`,
      affected.length === 0);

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
    passed = reopened && affected.length === 0 && repeatRefused;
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
