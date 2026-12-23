/**
 * The project workload matrix (#577): small, typical and large synthetic
 * projects through normal, burst, backlog and interrupted export runs, against
 * the real Worker code in local emulation. Counts are asserted; durations are
 * reported only. scripts/capacity/collect.mjs writes the results to a file.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MAX_SCENE_BYTES, MAX_SCENE_OBJECTS, type SceneObjectInput } from "../../shared/scene";
import { projectWorkloadCost, type ProjectWorkload } from "../../shared/pricing/project-workload";
import { handleQueueBatch, MAX_START_ATTEMPTS, type QueueBody } from "../queue";
import { MAX_OPEN_EXPORTS_PER_PROJECT as CAP } from "../routes/exports";
import { recoverExportPackage } from "../services/export/dispatch";
import { PACK_KINDS, type PackKind } from "../services/export/registry";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { addUsage, noUsage, startMeter, type Usage } from "./workload-meter";

/** max_batch_size in wrangler.toml. */
const BATCH = 5;
/** What one invocation may use: a tenth of the 10,000 subrequests a paid Worker gets by default. */
const SUBREQUESTS_PER_INVOCATION = 1000;
const PROJECTS = [["small", 10], ["typical", 100], ["large", MAX_SCENE_OBJECTS]] as const;
const SIDE = 25; // objects per row

/** Set pieces on a grid; every tenth object is a lighting fixture. */
const object = (i: number): SceneObjectInput => {
  const light = i % 10 === 9, x = -10 + (i % SIDE) * 0.8, z = -8 + Math.floor(i / SIDE) * 0.8;
  return {
    id: `object-${i}`, parentId: null, name: `Synthetic object ${i}`, group: light ? "lights" : "set", role: light ? "fixture" : "scenery", kind: light ? "fixture" : "box",
    params: light ? { type: "profile", mode: "1ch", channel: i, universe: 1, address: i, colour: "#ffffff", purpose: "Front", positionId: null, offset: 0, focus: { x: 0, y: 0, z: 0 }, beamAngle: 26 } : {},
    position: { x, y: light ? 5 : 0.25, z }, size: { width: 0.5, height: 0.5, depth: 0.5 }, rotation: { x: 0, y: 0, z: 0 },
    status: "draft", asset: null, material: null, notes: null, visible: true, locked: false,
  } as SceneObjectInput;
};

/** Cloudflare list prices read 2026-12-22, each rounded up; see docs/workload-matrix.md. */
const TARIFF: ProjectWorkload["tariff"] = {
  version: "cloudflare-list-2026-12-22", datedOn: "2026-12-22", kind: "dated-tariff",
  rates: [
    { unit: "worker-cpu-ms", usdPerUnit: "0.00000002", source: "workers-pricing" },
    { unit: "worker-subrequest", usdPerUnit: "0", source: "workers-pricing" },
    { unit: "d1-row", usdPerUnit: "0.000001", source: "d1-pricing-rows-written" },
    { unit: "r2-byte-day", usdPerUnit: "0.000000000001", source: "r2-pricing-2027" },
    { unit: "r2-operation", usdPerUnit: "0.0000045", source: "r2-pricing-class-a" },
    { unit: "egress-byte", usdPerUnit: "0", source: "r2-pricing" },
    { unit: "refund-cent", usdPerUnit: "0.01", source: "unit-definition" },
  ],
};
const STORED_DAYS = 30;

type Attempt = ProjectWorkload["attempts"][number];
type Queued = { body: QueueBody; attempts: number };
let owner: TestUser, sceneId: string, meter: ReturnType<typeof startMeter>;
let queue: Queued[], queueDown: boolean, retries: number, peakQueue: number, peakSubrequests: number;

beforeEach(async () => {
  await resetDatabase();
  queue = []; queueDown = false; retries = 0; peakQueue = 0; peakSubrequests = 0;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(env.GENERATION_QUEUE as unknown as Queue<QueueBody>, "sendBatch").mockImplementation(async (messages) => {
    if (queueDown) throw new Error("synthetic queue outage");
    const bodies = [...messages].map((m) => m.body);
    expect(bodies.length).toBeLessThanOrEqual(100);
    meter.queued(bodies.length);
    queue.push(...bodies.map((body) => ({ body, attempts: 1 })));
    peakQueue = Math.max(peakQueue, queue.length);
    return {} as QueueSendBatchResponse;
  });
  owner = await registerUser("workload@example.test");
  meter = startMeter();
});
afterEach(() => { meter.stop(); vi.restoreAllMocks(); });

/** One invocation, or several sequential ones: what it used, and the largest single one. */
async function measured<T>(run: () => Promise<T>): Promise<{ value: T; used: Usage }> {
  meter.take();
  const value = await run();
  const used = meter.take();
  peakSubrequests = Math.max(peakSubrequests, used.subrequests);
  return { value, used };
}
const get = async (path: string) => {
  const res = await requestAs(owner, path);
  return { status: res.status, bytes: (await res.arrayBuffer()).byteLength };
};
const post = async (path: string, body: unknown) => {
  const res = await requestAs(owner, path, json("POST", body));
  return { status: res.status, body: (await res.json()) as { id: string; status: string; revision: number } };
};
const status = async (id: string) => ((await (await requestAs(owner, `/api/exports/${id}`)).json()) as { status: string }).status;
const packageOf = (m: Queued) => (m.body as { packageId: string }).packageId;

/** Deliver up to `limit` batches; each batch holds consecutive messages of one package so its use can be attributed. */
async function deliver(use: Map<string, Usage>, limit = Infinity) {
  for (let n = 0; n < limit && queue.length; n++) {
    const id = packageOf(queue[0]);
    let size = 1;
    while (size < BATCH && queue[size] && packageOf(queue[size]) === id) size++;
    const batch = queue.splice(0, size);
    const { used } = await measured(() => handleQueueBatch({
      queue: "scenographist-generation",
      messages: batch.map((m, i) => ({
        id: `m${i}`, timestamp: new Date(), body: m.body, attempts: m.attempts, ack() {},
        retry() {
          retries++;
          expect(m.attempts).toBeLessThanOrEqual(MAX_START_ATTEMPTS);
          queue.push({ body: m.body, attempts: m.attempts + 1 });
        },
      })),
    } as unknown as MessageBatch<QueueBody>, env));
    use.set(id, addUsage(use.get(id) ?? noUsage(), used));
  }
}
const attempt = (id: string, scenario: Attempt["scenario"], outcome: Attempt["outcome"], use: Usage, egress = 0): Attempt => ({
  id, scenario, outcome,
  usage: [
    { unit: "worker-cpu-ms", quantity: null }, // not observable in local emulation
    { unit: "worker-subrequest", quantity: use.subrequests },
    { unit: "d1-row", quantity: use.d1RowsRead + use.d1RowsWritten },
    { unit: "r2-byte-day", quantity: use.r2BytesWritten * STORED_DAYS },
    { unit: "r2-operation", quantity: use.r2Reads + use.r2Writes },
    { unit: "egress-byte", quantity: egress },
    { unit: "repair-minute", quantity: null }, // people's time: nobody was timed
    { unit: "support-minute", quantity: null },
    { unit: "refund-cent", quantity: 0 }, // an export spends no credits, so there is nothing to refund
  ],
});

it("counts each binding call once", async () => {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS meter_probe (id INTEGER PRIMARY KEY)").run();
  meter.take();
  const inserted = await env.DB.batch([env.DB.prepare("INSERT INTO meter_probe VALUES (1)"), env.DB.prepare("INSERT INTO meter_probe VALUES (2)")]);
  expect(await env.DB.prepare("SELECT id FROM meter_probe WHERE id = ?").bind(2).first("id")).toBe(2);
  const listed = await env.DB.prepare("SELECT id FROM meter_probe").all();
  await env.BUCKET.put("meter-probe", "12345");
  await (await env.BUCKET.get("meter-probe"))!.text();
  const used = meter.take();
  await env.DB.prepare("DROP TABLE meter_probe").run();
  await env.BUCKET.delete("meter-probe");
  // D1's own figures, plus the one row that first() reads.
  const rowsRead = [...inserted, listed].reduce((n, r) => n + r.meta.rows_read, 1);
  expect({ ...used, d1Ms: 0 }).toEqual({ ...noUsage(), d1Statements: 4, d1RowsRead: rowsRead, d1RowsWritten: 2, r2Reads: 1, r2Writes: 1, r2BytesWritten: 5, subrequests: 5 });
});

it.for(PROJECTS)("%s project (%i objects): normal, burst, backlog and interrupted exports", { timeout: 60_000 }, async ([size, objects], { task }) => {
  const started = performance.now();
  const project = (await post("/api/projects", { title: "Workload", category: "stage-design", chatType: "concept" })).body.id;
  const scene = (await post(`/api/projects/${project}/scenes`, { title: "Workload" })).body as { id: string };
  sceneId = scene.id;
  const revision = async () => ((await (await requestAs(owner, `/api/scenes/${sceneId}`)).json()) as { revision: number }).revision;
  const drawn = await post(`/api/scenes/${sceneId}/ops`, { baseRevision: await revision(), ops: Array.from({ length: objects }, (_, i) => ({ type: "add", object: object(i) })) });
  expect(drawn.status).toBe(200);
  const sceneBytes = (await get(`/api/scenes/${sceneId}`)).bytes;
  expect(sceneBytes).toBeLessThan(MAX_SCENE_BYTES);
  meter.coordinatorPeak();

  const attempts: Attempt[] = [], scenarios: Record<string, unknown> = {};
  let total = noUsage(), totalEgress = 0;
  const create = (kind: PackKind) => measured(() => post(`/api/scenes/${sceneId}/exports`, { kind }));
  const record = (id: string, scenario: Attempt["scenario"], outcome: Attempt["outcome"], use: Usage, egress = 0) => {
    attempts.push(attempt(`${scenario}-${id}`, scenario, outcome, use, egress));
    total = addUsage(total, use); totalEgress += egress;
  };
  const download = async (id: string) => {
    const { value, used } = await measured(() => get(`/api/exports/${id}/archive`));
    expect(value.status).toBe(200);
    return { bytes: value.bytes, used };
  };
  /** End a scenario: its own time, retries and deepest queue. */
  let since = performance.now();
  const close = (scenario: string, extra: Record<string, unknown>) => {
    expect(queue).toEqual([]);
    scenarios[scenario] = { ...extra, retries, peakQueuedMessages: peakQueue, elapsedMs: Math.round(performance.now() - since) };
    retries = 0; peakQueue = 0; since = performance.now();
  };

  // Normal: one package of each kind, one after another.
  const archives: Record<string, number> = {};
  const saved: string[] = [];
  for (const kind of PACK_KINDS) {
    const made = await create(kind);
    expect(made.value.status).toBe(202);
    const id = made.value.body.id, use = new Map([[id, made.used]]);
    await deliver(use);
    expect(await status(id)).toBe("succeeded");
    const file = await download(id);
    archives[kind] = file.bytes;
    saved.push(id);
    record(kind, "normal", "accepted", addUsage(use.get(id)!, file.used), file.bytes);
  }
  expect(retries).toBe(0);
  close("normal", { requested: 4, accepted: 4, archiveBytes: archives });

  // Burst: two more requests than the bound, before anything is delivered.
  const use = new Map<string, Usage>(), open: string[] = [];
  for (let i = 0; i < CAP + 2; i++) {
    const made = await create(PACK_KINDS[i % PACK_KINDS.length]);
    expect(made.value.status).toBe(i < CAP ? 202 : 429);
    if (i < CAP) { open.push(made.value.body.id); use.set(made.value.body.id, made.used); }
    else {
      expect(made.used).toMatchObject({ r2Writes: 0, queueSends: 0, recoveryCalls: 0 }); // refused before any storage or queue use
      record(`refused-${i}`, "burst", "rejected", made.used);
    }
  }
  // Refused work must not cost the project its reads or its drafts.
  expect((await get(`/api/scenes/${sceneId}`)).status).toBe(200);
  expect((await get(`/api/exports/${saved[0]}/archive`)).bytes).toBe(archives.previs);
  await deliver(use);
  for (const id of open) { expect(await status(id)).toBe("succeeded"); record(String(open.indexOf(id)), "burst", "accepted", use.get(id)!); }
  close("burst", { requested: CAP + 2, accepted: CAP, refused: 2 });

  // Backlog: the queue refuses every send while exports and edits keep arriving.
  queueDown = true;
  use.clear(); open.length = 0;
  for (let i = 0; i < CAP; i++) { const made = await create(PACK_KINDS[i]); expect(made.value.status).toBe(202); open.push(made.value.body.id); use.set(made.value.body.id, made.used); }
  const refused = await create("stage");
  expect(refused.value.status).toBe(429);
  record("refused", "backlog", "rejected", refused.used);
  expect(queue).toEqual([]);
  meter.coordinatorPeak();
  const base = await revision();
  meter.take();
  const edits = await Promise.all(Array.from({ length: 10 }, (_, i) => post(`/api/scenes/${sceneId}/ops`, { baseRevision: base, ops: [{ type: "rename", id: "object-0", name: `Edit ${i}` }] })));
  const editUse = meter.take(), coordinatorBacklog = meter.coordinatorPeak();
  expect(edits.map((e) => e.status).sort()).toEqual([200, ...Array(9).fill(409)]);
  expect(coordinatorBacklog).toBe(10); // all ten wait on the one coordinator
  expect(await revision()).toBe(base + 1); // the one accepted draft edit is kept
  queueDown = false;
  for (const id of open) {
    const { value, used } = await measured(() => recoverExportPackage(env, id));
    expect(value).toBe("done");
    use.set(id, addUsage(use.get(id)!, used));
  }
  // Worst order: every final message arrives before its files.
  queue.sort((a, b) => Number("final" in b.body) - Number("final" in a.body));
  await deliver(use);
  for (const id of open) { expect(await status(id)).toBe("succeeded"); record(String(open.indexOf(id)), "backlog", "accepted", use.get(id)!); }
  const backlogRetries = retries;
  expect(backlogRetries).toBeGreaterThanOrEqual(CAP);
  expect(backlogRetries).toBeLessThanOrEqual(CAP * MAX_START_ATTEMPTS);
  close("backlog", { requested: CAP + 1, accepted: CAP, refused: 1, concurrentEdits: 10, editsAccepted: 1, coordinatorBacklog, editD1Rows: editUse.d1RowsRead + editUse.d1RowsWritten });

  // Interrupted: cancelled after the first batch, then exported again.
  use.clear();
  const cut = await create("stage");
  const cutId = cut.value.body.id;
  use.set(cutId, cut.used);
  const first = queue.splice(1); // one file message is delivered, the rest are still queued
  await deliver(use);
  queue.push(...first);
  expect((await post(`/api/exports/${cutId}/cancel`, {})).status).toBe(200);
  await deliver(use);
  expect(await status(cutId)).toBe("cancelled");
  const kept = (await env.DB.prepare("SELECT status, COUNT(*) AS n FROM export_files WHERE package_id = ? GROUP BY status").bind(cutId).all<{ status: string; n: number }>()).results;
  expect(kept.find((r) => r.status === "succeeded")?.n).toBe(1);
  expect((await get(`/api/exports/${cutId}/archive`)).status).toBe(409); // a partial package is never offered whole
  record("cancelled", "interrupted", "interrupted", use.get(cutId)!);
  const again = await create("stage");
  const againId = again.value.body.id;
  use.set(againId, again.used);
  await deliver(use);
  // A reader that stops part way, then a complete second read.
  const partial = await requestAs(owner, `/api/exports/${againId}/archive`);
  await partial.body!.cancel();
  meter.take();
  const whole = await download(againId);
  // The accepted edit changed the scene, so compare with a second full read.
  expect((await get(`/api/exports/${againId}/archive`)).bytes).toBe(whole.bytes);
  record("again", "interrupted", "accepted", addUsage(use.get(againId)!, whole.used), whole.bytes);
  close("interrupted", { requested: 2, accepted: 1, interrupted: 1, filesKeptAfterCancel: 1, filesPlanned: kept.reduce((n, r) => n + r.n, 0) });

  // Everything saved earlier is still readable, unchanged.
  for (const [i, kind] of PACK_KINDS.entries()) expect((await get(`/api/exports/${saved[i]}/archive`)).bytes).toBe(archives[kind]);
  expect(peakSubrequests).toBeLessThan(SUBREQUESTS_PER_INVOCATION);

  const workload: ProjectWorkload = {
    environment: "local", authority: "observed", fixture: `synthetic-${size}`, projectRevision: await revision(), objects, sampledOn: "2026-12-22", tariff: TARIFF, attempts,
    metrics: {
      elapsedMs: Math.round(performance.now() - started), subrequests: total.subrequests, d1Rows: total.d1RowsRead + total.d1RowsWritten, d1LatencyMs: total.d1Ms,
      r2Bytes: total.r2BytesWritten, r2Operations: total.r2Reads + total.r2Writes, retries: backlogRetries, coordinatorBacklog, egressBytes: totalEgress,
      workerCpuMs: null, queueAgeMs: null, browserFrameMs: null, browserPeakMemoryMiB: null,
    },
  };
  const cost = projectWorkloadCost(workload);
  expect(cost).toMatchObject({ requested: 17, started: 14, accepted: 13, cashImpactPerStartedUsd: null, cashImpactPerAcceptedUsd: null, knownRefundsUsd: "0" });
  expect(new Set(cost.unpriced.map((u) => u.unit))).toEqual(new Set(["worker-cpu-ms", "repair-minute", "support-minute"]));
  expect(Number(cost.knownUnsuccessfulUsd)).toBeGreaterThan(0);

  (task.meta as Record<string, unknown>).workload = { size, objects, sceneBytes, peakSubrequestsPerInvocation: peakSubrequests, usage: total, metrics: workload.metrics, scenarios, attempts, cost };
});
