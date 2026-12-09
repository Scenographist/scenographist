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
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createHash, randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { parse } from "smol-toml";
import { prepareLocal } from "../deployment/local";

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

/** A local environment: its own config folder and its own state directory. */
function environment(base: string, name: string) {
  const folder = join(base, name);
  mkdirSync(folder, { recursive: true });
  const prepared = prepareLocal(root, folder);
  // Wrangler's default local state for a config in this folder. `d1 export`
  // takes no --persist-to, so every command uses the default location.
  const state = join(folder, ".wrangler", "state");
  const run = (args: string[]) => {
    const persist = args[0] === "d1" && args[1] === "export" ? [] : ["--persist-to", state];
    const result = spawnSync(
      process.execPath,
      [prepared.wrangler, ...args, "--local", "--config", prepared.configPath, ...persist],
      { cwd: folder, env: prepared.env, encoding: "utf8" },
    );
    if (result.status !== 0) throw new Error(`wrangler ${args[0]} ${args[1] ?? ""} failed: ${(result.stderr || result.stdout).slice(-400)}`);
    return result.stdout;
  };
  const serve = async (port: number) => {
    const child = spawn(
      process.execPath,
      [prepared.wrangler, "dev", "--local", "--config", prepared.configPath, "--persist-to", state, "--port", String(port), "--ip", "127.0.0.1"],
      { cwd: folder, env: prepared.env, stdio: "ignore" },
    );
    const origin = `http://127.0.0.1:${port}`;
    for (let i = 0; i < 120; i++) {
      try {
        const res = await fetch(`${origin}/api/auth/user`);
        if (res.status) break;
      } catch {
        /* not up yet */
      }
      await new Promise((r) => setTimeout(r, 500));
      if (i === 119) throw new Error(`${name} did not start`);
    }
    return { origin, stop: () => child.kill("SIGTERM"), exited: new Promise((r) => child.once("exit", r)) };
  };
  return { folder, state, run, serve };
}

/** A tiny cookie-carrying client for one origin. */
function client(origin: string) {
  let cookie = "";
  return async (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    if (cookie) headers.set("Cookie", cookie);
    headers.set("Origin", origin);
    const res = await fetch(`${origin}${path}`, { ...init, headers });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    return res;
  };
}
const body = (value: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(value),
});

async function main() {
  const recordAt = process.argv.indexOf("--record");
  const recordPath = recordAt > 0 ? process.argv[recordAt + 1] : null;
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
  let passed = false;
  try {
    const a = environment(base, "source");
    const b = environment(base, "restored");

    a.run(["d1", "migrations", "apply", names.database]);
    record("Prepare source", `wrangler d1 migrations apply ${names.database} --local --persist-to <source>`, "migrations applied");

    // Seed with synthetic data only.
    const email = `drill-${randomBytes(4).toString("hex")}@example.test`;
    const password = randomBytes(12).toString("hex");
    const serverA = await a.serve(8791);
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
    } finally {
      serverA.stop();
      await serverA.exited;
    }

    const dump = join(base, "d1-export.sql");
    a.run(["d1", "export", names.database, "--output", dump]);
    record("Export D1", `wrangler d1 export ${names.database} --local --output d1-export.sql (source config folder)`, `${readFileSync(dump).length} bytes`);

    // The R2 manifest: every key D1 references, from scene graphs and job outputs.
    const query = JSON.parse(a.run(["d1", "execute", names.database, "--json", "--command",
      "SELECT graph AS v FROM scenes UNION ALL SELECT output_keys AS v FROM generation_jobs"])) as { results: { v: string }[] }[];
    const keys = new Set<string>();
    for (const row of query[0].results) {
      const text = row.v ?? "";
      for (const match of text.matchAll(/"(users\/[^"]+)"/g)) keys.add(match[1]);
    }
    const manifest: { key: string; bytes: number; sha256: string }[] = [];
    for (const key of keys) {
      const file = join(base, `object-${manifest.length}`);
      a.run(["r2", "object", "get", `${names.bucket}/${key}`, "--file", file]);
      const data = readFileSync(file);
      manifest.push({ key, bytes: data.length, sha256: sha(data) });
    }
    writeFileSync(join(base, "r2-manifest.json"), JSON.stringify(manifest, null, 2));
    record("Write R2 manifest", `wrangler d1 execute ${names.database} --json (referenced keys); wrangler r2 object get ${names.bucket}/<key> --local --persist-to <source>`, `${manifest.length} object(s)`);

    b.run(["d1", "execute", names.database, "--file", dump, "--yes"]);
    record("Restore D1", `wrangler d1 execute ${names.database} --local --persist-to <restored> --file d1-export.sql`, "imported into an empty state directory");
    const skipR2 = process.argv.includes("--skip-r2");
    for (const [i, item] of skipR2 ? [] : manifest.entries()) {
      b.run(["r2", "object", "put", `${names.bucket}/${item.key}`, "--file", join(base, `object-${i}`)]);
    }
    record("Restore R2", `wrangler r2 object put ${names.bucket}/<key> --local --persist-to <restored> (per manifest entry)`, skipR2 ? "skipped (negative control)" : `${manifest.length} object(s) copied`);

    const serverB = await b.serve(8792);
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
      const checks = {
        revision: scene.revision === expected.revision,
        title: scene.title === expected.title,
        object: object?.asset === expected.asset,
        asset: asset.status === 200 && sha(bytes) === expected.assetSha,
      };
      passed = Object.values(checks).every(Boolean);
      record("Reopen in restored environment", "POST /api/auth/login; GET /api/scenes/:id; GET /api/assets/<key>",
        `revision ${checks.revision ? "matches" : "differs"}, title ${checks.title ? "matches" : "differs"}, object asset ${checks.object ? "matches" : "differs"}, asset bytes ${checks.asset ? "match" : "differ"} (HTTP ${asset.status})`, passed);
    } finally {
      serverB.stop();
      await serverB.exited;
    }
  } catch (error) {
    record("Drill aborted", "-", error instanceof Error ? error.message : String(error), false);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }

  const commit = spawnSync("git", ["rev-parse", "--short", "HEAD"], { cwd: root, encoding: "utf8" }).stdout.trim();
  const output = {
    drill: "restore from D1 export plus R2 manifest into a separate environment",
    environment: "local wrangler dev (disposable state directories), synthetic data",
    commit,
    started,
    finished: new Date().toISOString(),
    passed,
    steps,
  };
  if (recordPath) writeFileSync(recordPath, `${JSON.stringify(output, null, 2)}\n`);
  console.log(passed ? "RESTORE DRILL PASSED" : "RESTORE DRILL FAILED");
  process.exitCode = passed ? 0 : 1;
}

void main();
