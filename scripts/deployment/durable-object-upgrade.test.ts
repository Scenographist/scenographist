import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parse, stringify } from "smol-toml";
import { unstable_dev, type Unstable_DevWorker } from "wrangler";
import { compareDurableObjects, durableObjectHistory } from "./history";

// Based on the A1 disposable state witness. This fixture uses the shipped
// v1/v2 SQLite operations and a test-only append, with no application bindings.
const fixture = `
class Stored {
  constructor(ctx) { this.sql = ctx.storage.sql; }
  async fetch(request) {
    this.sql.exec("CREATE TABLE IF NOT EXISTS witness(id TEXT PRIMARY KEY, revision INTEGER NOT NULL)");
    if (request.method === "POST") {
      const { id, revision } = await request.json();
      this.sql.exec("INSERT INTO witness VALUES (?, ?)", id, revision);
    }
    return Response.json(this.sql.exec("SELECT * FROM witness ORDER BY id").toArray());
  }
}
export class GenerationJob extends Stored {}
export class SceneGraph extends Stored {}
export class DeploymentUpgradeProbe extends Stored {}
export default {
  fetch(request, env) {
    const binding = env[new URL(request.url).pathname.slice(1)];
    if (!binding) return new Response(null, { status: 404 });
    return binding.get(binding.idFromName("upgrade-witness")).fetch(request);
  }
};
`;

test("an appended SQLite Durable Object migration preserves both existing namespace witnesses", { timeout: 30_000 }, async () => {
  const config = parse(await readFile(new URL("../../wrangler.toml", import.meta.url), "utf8"));
  const migrations = durableObjectHistory(config, "local").slice(0, 2);
  assert.deepEqual(compareDurableObjects([
    { tag: "v1", new_sqlite_classes: ["GenerationJob"] },
    { tag: "v2", new_sqlite_classes: ["SceneGraph"] },
  ], migrations), []);
  const candidate = [...migrations, { tag: "v3-upgrade-witness", new_sqlite_classes: ["DeploymentUpgradeProbe"] }];
  assert.deepEqual(compareDurableObjects(migrations, candidate), []);

  const directory = await mkdtemp(join(tmpdir(), "scenographist-do-upgrade-"));
  const configFile = join(directory, "wrangler.toml");
  const entry = join(directory, "fixture.mjs");
  const persistTo = join(directory, "state");
  const existing = [
    { name: "JOB", class_name: "GenerationJob" },
    { name: "SCENE", class_name: "SceneGraph" },
  ];
  let worker: Unstable_DevWorker | undefined;

  async function start(upgrade: boolean) {
    await writeFile(configFile, stringify({
      name: "scenographist-do-upgrade-fixture",
      main: "fixture.mjs",
      compatibility_date: "2024-12-01",
      send_metrics: false,
      durable_objects: {
        bindings: upgrade ? [...existing, { name: "PROBE", class_name: "DeploymentUpgradeProbe" }] : existing,
      },
      migrations: upgrade ? candidate : migrations,
    }));
    return unstable_dev(entry, {
      config: configFile,
      ip: "127.0.0.1",
      port: 0,
      inspectorPort: 0,
      local: true,
      persistTo,
      logLevel: "error",
      experimental: { forceLocal: true, disableDevRegistry: true, disableExperimentalWarning: true },
    });
  }

  async function rows(runtime: Unstable_DevWorker, binding: string, row?: { id: string; revision: number }) {
    const response = await runtime.fetch("/" + binding, {
      method: row ? "POST" : "GET",
      body: row ? JSON.stringify(row) : undefined,
      signal: AbortSignal.timeout(5_000),
    });
    assert.equal(response.status, 200);
    return response.json();
  }

  const job = { id: "job", revision: 2 };
  const scene = { id: "scene", revision: 7 };
  const probe = { id: "probe", revision: 1 };
  try {
    await writeFile(entry, fixture);
    worker = await start(false);
    const unavailable = await worker.fetch("/PROBE", { signal: AbortSignal.timeout(5_000) });
    assert.equal(unavailable.status, 404);
    assert.deepEqual(await rows(worker, "JOB", job), [job]);
    assert.deepEqual(await rows(worker, "SCENE", scene), [scene]);
    await worker.stop();
    worker = undefined;

    worker = await start(true);
    assert.deepEqual(await rows(worker, "JOB"), [job]);
    assert.deepEqual(await rows(worker, "SCENE"), [scene]);
    assert.deepEqual(await rows(worker, "PROBE"), []);
    assert.deepEqual(await rows(worker, "PROBE", probe), [probe]);
    assert.deepEqual(await rows(worker, "JOB"), [job]);
    assert.deepEqual(await rows(worker, "SCENE"), [scene]);
  } finally {
    try {
      await worker?.stop();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }
});
