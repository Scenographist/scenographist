/**
 * Export dispatch, queue and storage recovery (#469, #470, #471).
 *
 * Every fault is injected into the local miniflare bindings; nothing leaves
 * the test runtime. Each case ends by proving exactly one package, the
 * expected set of file hashes and a single terminal outcome.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerUser, resetDatabase, requestAs, json, type TestUser } from "./helpers";
import { handleQueueBatch, MAX_START_ATTEMPTS, type QueueBody } from "../queue";
import { contributor, contributorsFor } from "../services/export/registry";
import { STORAGE_RETRY, type ExportMessage } from "../services/export/handler";
import { CLEANUP_BATCH } from "../services/export/cleanup";
import { MAX_ENQUEUE_ATTEMPTS } from "../durable/GenerationJob";
import {
  abandonExportPackage,
  EXPORT_RECOVERY,
  LOST_FILE,
  MAX_REPAIR_ATTEMPTS,
  recoverExportPackage,
  recoverExports,
} from "../services/export/dispatch";

type Delivered = Message<QueueBody> & { acked: boolean; retried: boolean };

let owner: TestUser, sceneId: string;
/** Every message the queue accepted, in order. */
let accepted: ExportMessage[];
/** 1-based sendBatch calls that fail, and how. */
let sendFaults: Map<number, "rejected" | "lost-ack">;
let sendCalls: number;
/** The synthetic writer's planned file count and its write calls per path. */
let planned: number;
let writes: Map<string, number>;

const path = (i: number) => `fixture/file-${String(i).padStart(3, "0")}.txt`;
const content = (p: string) => `synthetic export file ${p}\n`;
const hex = async (bytes: ArrayBuffer | Uint8Array) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
const expectedHashes = async (n: number, skip: string[] = []) => {
  const out: Record<string, string> = {};
  for (let i = 0; i < n; i++) if (!skip.includes(path(i))) out[path(i)] = await hex(new TextEncoder().encode(content(path(i))));
  return out;
};

beforeEach(async () => {
  await resetDatabase();
  STORAGE_RETRY.delayMs = 0;
  owner = await registerUser("export-recovery@example.test");
  const project = (await (await requestAs(owner, "/api/projects", json("POST", { title: "Recovery fixture", category: "stage-design", chatType: "concept" }))).json()) as { id: string };
  sceneId = ((await (await requestAs(owner, `/api/projects/${project.id}/scenes`, json("POST", { title: "Recovery fixture" }))).json()) as { id: string }).id;
  accepted = [];
  sendFaults = new Map();
  sendCalls = 0;
  planned = 0;
  writes = new Map();
  vi.spyOn(env.GENERATION_QUEUE as unknown as Queue<QueueBody>, "sendBatch").mockImplementation(async (messages) => {
    const fault = sendFaults.get(++sendCalls);
    if (fault === "rejected") throw new Error("synthetic queue outage");
    accepted.push(...[...messages].map((m) => m.body as ExportMessage));
    if (fault === "lost-ack") throw new Error("synthetic lost acknowledgement");
    return {} as QueueSendBatchResponse;
  });
  // The Stage pack plans exactly `planned` synthetic files, all from one writer.
  for (const c of contributorsFor("stage")) {
    if (c.load) vi.spyOn(c, "load").mockResolvedValue(undefined);
    if (c.id === "dxf-stage") {
      vi.spyOn(c, "plan").mockImplementation(() =>
        Array.from({ length: planned }, (_, i) => ({ path: path(i), writer: "dxf-stage", estimatedBytes: 1, fidelity: "exact" as const })),
      );
      vi.spyOn(c, "write").mockImplementation(async (p) => {
        writes.set(p, (writes.get(p) ?? 0) + 1);
        return content(p);
      });
    } else vi.spyOn(c, "plan").mockReturnValue([]);
  }
});
afterEach(() => {
  STORAGE_RETRY.delayMs = 250;
  vi.restoreAllMocks();
});

async function create(files: number, headers: Record<string, string> = {}) {
  planned = files;
  const init = json("POST", { kind: "stage" });
  const res = await requestAs(owner, `/api/scenes/${sceneId}/exports`, { ...init, headers: { ...(init.headers as Record<string, string>), ...headers } });
  return { res, body: (await res.json().catch(() => ({}))) as { id?: string; status?: string } };
}

function deliver(bodies: QueueBody[], attempts = 1) {
  const messages = bodies.map((body, i) => ({
    id: `m${i}`,
    timestamp: new Date(),
    body,
    attempts,
    acked: false,
    retried: false,
    ack() { this.acked = true; },
    retry() { this.retried = true; },
  })) as unknown as Delivered[];
  return { queue: "scenographist-generation", messages, ackAll() {}, retryAll() {} } as unknown as { messages: Delivered[] } & MessageBatch<QueueBody>;
}

/**
 * Deliver everything the queue accepted, redelivering retried messages with
 * the next attempt number, as the queue does up to max_retries. Returns the
 * messages left unacknowledged after the last allowed delivery (dead letters).
 */
async function drain(from = 0) {
  let round = accepted.slice(from).map((body) => ({ body, attempts: 1 }));
  const dead: ExportMessage[] = [];
  while (round.length) {
    const next: typeof round = [];
    for (const item of round) {
      const b = deliver([item.body], item.attempts);
      await handleQueueBatch(b, env);
      const m = b.messages[0];
      expect(m.acked !== m.retried).toBe(true);
      if (m.retried) {
        if (item.attempts > MAX_START_ATTEMPTS) dead.push(item.body);
        else next.push({ body: item.body, attempts: item.attempts + 1 });
      }
    }
    round = next;
  }
  return dead;
}

const alarm = (packageId: string) =>
  runDurableObjectAlarm(env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(`export:${packageId}`)));

async function stored(packageId: string) {
  const out: Record<string, string> = {};
  const prefix = `users/${owner.id}/exports/${packageId}/`;
  let cursor: string | undefined;
  do {
    const page = await env.BUCKET.list({ prefix, cursor });
    for (const o of page.objects) out[o.key.slice(prefix.length)] = await hex(await (await env.BUCKET.get(o.key))!.arrayBuffer());
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return out;
}

/** One package, the expected file hashes, one terminal outcome. */
async function expectOutcome(packageId: string, files: number, status: "succeeded" | "failed", missing: string[] = []) {
  const packages = (await env.DB.prepare("SELECT id, status FROM export_packages").all<{ id: string; status: string }>()).results;
  expect(packages).toEqual([{ id: packageId, status }]);
  const rows = (await env.DB.prepare("SELECT path, status FROM export_files WHERE package_id = ? ORDER BY path").bind(packageId).all<{ path: string; status: string }>()).results;
  expect(rows).toHaveLength(files);
  expect(rows.filter((r) => r.status !== "succeeded").map((r) => r.path)).toEqual(missing);
  expect(rows.every((r) => r.status === "succeeded" || r.status === "failed")).toBe(true);
  expect(await stored(packageId)).toEqual(await expectedHashes(files, missing));
  const api = (await (await requestAs(owner, `/api/exports/${packageId}`)).json()) as { status: string };
  expect(api.status).toBe(status);
}

const dispatchRow = (packageId: string) =>
  env.DB.prepare("SELECT state, total, sent FROM export_dispatches WHERE package_id = ?").bind(packageId).first<{ state: string; total: number; sent: number }>();
const repairs = (packageId: string) =>
  env.DB.prepare("SELECT target, reason, attempts, resolved_at FROM export_repairs WHERE package_id = ? ORDER BY target").bind(packageId).all<{ target: string; reason: string; attempts: number; resolved_at: string | null }>().then((r) => r.results);

/** Make the package's waiting repair records look older than the stall budget. */
const stall = (packageId: string) =>
  env.DB.prepare("UPDATE export_repairs SET waiting_since = ? WHERE package_id = ? AND resolved_at IS NULL AND waiting_since IS NOT NULL")
    .bind(new Date(Date.now() - EXPORT_RECOVERY.stallMs - 1000).toISOString(), packageId)
    .run();
const target = (m: ExportMessage) => ("final" in m ? "final" : m.fileId);

/** Fail matching D1 statements while `failing()` is true. */
function faultDatabase(matches: (sql: string) => boolean, failing: () => boolean) {
  const prepare = env.DB.prepare.bind(env.DB);
  return vi.spyOn(env.DB, "prepare").mockImplementation((sql: string) => {
    if (matches(sql) && failing()) throw new Error("D1_ERROR: synthetic database outage");
    return prepare(sql);
  });
}

const SIZES = [0, 1, 99, 100, 101];

// These write packages of about 100 files (1.5 s alone); a loaded CI runner has taken over the 5 s default.
describe("dispatch (#469)", { timeout: 20_000 }, () => {
  it.each(SIZES)("a %i-file package with no fault: dispatch intent is stored with the rows and completed", async (n) => {
    const { res, body } = await create(n);
    expect(res.status).toBe(202);
    expect(body.status).toBe(n ? "queued" : "succeeded");
    expect(await dispatchRow(body.id!)).toEqual({ state: "dispatched", total: n + 1, sent: n + 1 });
    expect(accepted).toHaveLength(n + 1);
    expect(accepted.at(-1)).toEqual({ kind: "export", packageId: body.id, final: true });
    expect(await drain()).toEqual([]);
    await expectOutcome(body.id!, n, "succeeded");
    expect([...writes.values()].every((count) => count === 1)).toBe(true);
    // The alarm finds nothing left to do and sends nothing more.
    await alarm(body.id!);
    expect(accepted).toHaveLength(n + 1);
  });

  // Every batch of every size: 0, 1 and 99 files fit one batch; 100 and 101 need two.
  const cases = SIZES.flatMap((n) => Array.from({ length: Math.ceil((n + 1) / 100) }, (_, i) => [n, i + 1] as const));
  it.each(cases)("a %i-file package recovers a rejected send %i without the caller retrying", async (n, failing) => {
    sendFaults.set(failing, "rejected");
    const { res, body } = await create(n);
    // The caller still receives the package id.
    expect(res.status).toBe(202);
    expect(body.id).toMatch(/^exp-/);
    const before = (failing - 1) * 100;
    expect(accepted).toHaveLength(before);
    expect(await dispatchRow(body.id!)).toEqual({ state: "pending", total: n + 1, sent: before });
    // What was accepted is delivered; the package cannot settle on its own.
    await drain();
    // After a restart only the alarm knows about the package.
    await alarm(body.id!);
    expect(await dispatchRow(body.id!)).toEqual({ state: "dispatched", total: n + 1, sent: n + 1 });
    // Exactly the unsent messages were sent: no file twice, one final message.
    expect(accepted).toHaveLength(n + 1);
    expect(accepted.filter((m) => "final" in m)).toHaveLength(1);
    expect(new Set(accepted.map((m) => ("final" in m ? "final" : m.fileId))).size).toBe(n + 1);
    expect(await drain(before)).toEqual([]);
    await expectOutcome(body.id!, n, "succeeded");
    expect([...writes.values()].every((count) => count === 1)).toBe(true);
  });

  it("regression: 101 files with a fault on send two ends in one succeeded package with all 101 files", async () => {
    sendFaults.set(2, "rejected");
    const { res, body } = await create(101);
    expect(res.status).toBe(202);
    expect(body).toEqual({ id: expect.stringMatching(/^exp-/), status: "queued" });
    expect(accepted).toHaveLength(100);
    expect(accepted.some((m) => "final" in m)).toBe(false);
    await drain();
    expect(((await (await requestAs(owner, `/api/exports/${body.id}`)).json()) as { status: string }).status).toBe("running");
    await alarm(body.id!);
    expect(await drain(100)).toEqual([]);
    await expectOutcome(body.id!, 101, "succeeded");
  });

  it.each([1, 2])("a lost acknowledgement on send %i of 101 files resends the batch and still writes each file once", async (failing) => {
    sendFaults.set(failing, "lost-ack");
    const { res, body } = await create(101);
    expect(res.status).toBe(202);
    expect(body.id).toMatch(/^exp-/);
    // The queue has the batch, but the producer could not know.
    expect((await dispatchRow(body.id!))!.state).toBe("pending");
    await alarm(body.id!);
    expect((await dispatchRow(body.id!))).toEqual({ state: "dispatched", total: 102, sent: 102 });
    // The ambiguous batch was sent twice.
    expect(accepted).toHaveLength(failing === 1 ? 202 : 104);
    expect(await drain()).toEqual([]);
    await expectOutcome(body.id!, 101, "succeeded");
    expect(writes.size).toBe(101);
    expect([...writes.values()].every((count) => count === 1)).toBe(true);
  });

  // The fixture's other sizes (one batch each below 100; two at 100).
  const lostAck = [0, 1, 99, 100].flatMap((n) => Array.from({ length: Math.ceil((n + 1) / 100) }, (_, i) => [n, i + 1] as const));
  it.each(lostAck)("a %i-file package with a lost acknowledgement on send %i ends in one package with each file written once", async (n, failing) => {
    sendFaults.set(failing, "lost-ack");
    const { res, body } = await create(n);
    expect(res.status).toBe(202);
    expect((await dispatchRow(body.id!))!.state).toBe("pending");
    await alarm(body.id!);
    expect(await dispatchRow(body.id!)).toEqual({ state: "dispatched", total: n + 1, sent: n + 1 });
    // The ambiguous batch is in the queue twice.
    const batch = failing === 1 ? Math.min(n + 1, 100) : n + 1 - 100;
    expect(accepted).toHaveLength(n + 1 + batch);
    expect(await drain()).toEqual([]);
    await expectOutcome(body.id!, n, "succeeded");
    expect(writes.size).toBe(n);
    expect([...writes.values()].every((count) => count === 1)).toBe(true);
  });

  it("a failed cursor update after an accepted send is resumed like a lost acknowledgement", async () => {
    let failing = true;
    faultDatabase((sql) => sql.startsWith("UPDATE export_dispatches SET sent"), () => failing);
    const { res, body } = await create(1);
    expect(res.status).toBe(202);
    expect(await dispatchRow(body.id!)).toEqual({ state: "pending", total: 2, sent: 0 });
    failing = false;
    await alarm(body.id!);
    expect(accepted).toHaveLength(4);
    expect(await drain()).toEqual([]);
    await expectOutcome(body.id!, 1, "succeeded");
    expect(writes.get(path(0))).toBe(1);
  });

  it("keeps trying across alarms while the queue stays down, then finishes", async () => {
    for (let call = 1; call <= 4; call++) sendFaults.set(call, "rejected");
    const { body } = await create(1);
    await alarm(body.id!);
    await alarm(body.id!);
    await alarm(body.id!);
    expect(accepted).toHaveLength(0);
    expect((await dispatchRow(body.id!))!.state).toBe("pending");
    await alarm(body.id!);
    expect(await drain()).toEqual([]);
    await expectOutcome(body.id!, 1, "succeeded");
  });

  it("the cron sweep resumes a pending dispatch when the alarm never ran", async () => {
    sendFaults.set(1, "rejected");
    const { body } = await create(1);
    expect(await recoverExports(env)).toBe(1);
    expect(await drain()).toEqual([]);
    await expectOutcome(body.id!, 1, "succeeded");
    // Negative control: nothing is pending now, so the sweep finds no package.
    expect(await recoverExports(env)).toBe(0);
    expect(accepted).toHaveLength(2);
  });

  it("refuses the request and writes nothing when recovery cannot be registered", async () => {
    vi.spyOn(env.GENERATION_JOB, "get").mockReturnValue({ fetch: async () => new Response("no", { status: 500 }) } as unknown as DurableObjectStub);
    const { res } = await create(1);
    expect(res.status).toBe(503);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM export_packages").first<{ n: number }>())!.n).toBe(0);
    expect(accepted).toHaveLength(0);
  });

  it("a repeated request with the same Idempotency-Key answers with the first package", async () => {
    sendFaults.set(1, "rejected");
    const first = await create(1, { "Idempotency-Key": "synthetic-request-1" });
    const again = await create(1, { "Idempotency-Key": "synthetic-request-1" });
    expect(again.res.status).toBe(202);
    expect(again.body.id).toBe(first.body.id);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM export_packages").first<{ n: number }>())!.n).toBe(1);
    expect(await env.DB.prepare("SELECT request_id FROM export_dispatches WHERE package_id = ?").bind(first.body.id).first("request_id")).toBe("synthetic-request-1");
    await alarm(first.body.id!);
    expect(await drain()).toEqual([]);
    await expectOutcome(first.body.id!, 1, "succeeded");
    expect((await create(1, { "Idempotency-Key": "synthetic-request-1" })).body).toEqual({ id: first.body.id, status: "succeeded" });
  });

  it("an Idempotency-Key used again for another scene or other options is refused, not answered with the first package", async () => {
    const first = await create(1, { "Idempotency-Key": "synthetic-request-1" });
    expect(first.res.status).toBe(202);
    const project = (await (await requestAs(owner, "/api/projects", json("POST", { title: "Second fixture", category: "stage-design", chatType: "concept" }))).json()) as { id: string };
    const other = ((await (await requestAs(owner, `/api/projects/${project.id}/scenes`, json("POST", { title: "Second fixture" }))).json()) as { id: string }).id;
    const send = (scene: string, body: unknown) => {
      const init = json("POST", body);
      return requestAs(owner, `/api/scenes/${scene}/exports`, { ...init, headers: { ...(init.headers as Record<string, string>), "Idempotency-Key": "synthetic-request-1" } });
    };
    const elsewhere = await send(other, { kind: "stage" });
    expect(elsewhere.status).toBe(409);
    expect(((await elsewhere.json()) as { id?: string }).id).toBeUndefined();
    expect((await send(sceneId, { kind: "stage", options: { blockout: "omit" } })).status).toBe(409);
    expect((await send(sceneId, { kind: "previs" })).status).toBe(409);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM export_packages").first<{ n: number }>())!.n).toBe(1);
    expect(await env.DB.prepare("SELECT scene_id FROM export_packages WHERE id = ?").bind(first.body.id).first("scene_id")).toBe(sceneId);
    // Negative control: the identical request is still a replay.
    const replay = await send(sceneId, { kind: "stage" });
    expect(replay.status).toBe(202);
    expect(((await replay.json()) as { id: string }).id).toBe(first.body.id);
  });

  it("negative control: a different key, or no key, creates a separate package", async () => {
    const a = await create(1, { "Idempotency-Key": "synthetic-request-a" });
    const b = await create(1, { "Idempotency-Key": "synthetic-request-b" });
    const c = await create(1);
    const d = await create(1);
    expect(new Set([a.body.id, b.body.id, c.body.id, d.body.id]).size).toBe(4);
    expect((await create(1, { "Idempotency-Key": "x".repeat(201) })).res.status).toBe(400);
    // Another account's identical key is a different request.
    const other = await registerUser("export-recovery-other@example.test");
    const project = (await (await requestAs(other, "/api/projects", json("POST", { title: "Other fixture", category: "stage-design", chatType: "concept" }))).json()) as { id: string };
    const scene = (await (await requestAs(other, `/api/projects/${project.id}/scenes`, json("POST", { title: "Other fixture" }))).json()) as { id: string };
    const init = json("POST", { kind: "stage" });
    const res = await requestAs(other, `/api/scenes/${scene.id}/exports`, { ...init, headers: { ...(init.headers as Record<string, string>), "Idempotency-Key": "synthetic-request-a" } });
    expect(((await res.json()) as { id: string }).id).not.toBe(a.body.id);
  });

  it.each(SIZES)("duplicate finalisation of a %i-file package leaves one terminal outcome", async (n) => {
    const { body } = await create(n);
    const final = accepted.at(-1)!;
    expect(await drain()).toEqual([]);
    const settled = await env.DB.prepare("SELECT status, error, updated_at FROM export_packages WHERE id = ?").bind(body.id).first();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const b = deliver([final, final, final]);
    await handleQueueBatch(b, env);
    expect(b.messages.every((m) => m.acked && !m.retried)).toBe(true);
    expect(await env.DB.prepare("SELECT status, error, updated_at FROM export_packages WHERE id = ?").bind(body.id).first()).toEqual(settled);
    expect(await repairs(body.id!)).toEqual([]);
    await expectOutcome(body.id!, n, "succeeded");
    expect([...writes.values()].every((count) => count === 1)).toBe(true);
  });

  it("duplicate finalisation leaves one terminal outcome", async () => {
    const { body } = await create(2);
    const final = accepted.at(-1)!;
    expect(await drain()).toEqual([]);
    const settled = await env.DB.prepare("SELECT status, error, updated_at FROM export_packages WHERE id = ?").bind(body.id).first();
    await new Promise((resolve) => setTimeout(resolve, 5));
    for (const attempts of [1, 2, MAX_START_ATTEMPTS]) {
      const b = deliver([final, final], attempts);
      await handleQueueBatch(b, env);
      expect(b.messages.every((m) => m.acked && !m.retried)).toBe(true);
    }
    expect(await env.DB.prepare("SELECT status, error, updated_at FROM export_packages WHERE id = ?").bind(body.id).first()).toEqual(settled);
    expect(await repairs(body.id!)).toEqual([]);
    await expectOutcome(body.id!, 2, "succeeded");
    expect(await env.DB.prepare("SELECT stage FROM scenes WHERE id = ?").bind(sceneId).first("stage")).toBe("handed_off");
  });

  it("duplicate finalisation of a failed package does not rewrite its error", async () => {
    const { body } = await create(2);
    vi.mocked(contributor("dxf-stage")!.write).mockImplementation(async (p) => {
      if (p === path(1)) throw new Error("synthetic permanent writer error");
      return content(p);
    });
    expect(await drain()).toEqual([]);
    const settled = await env.DB.prepare("SELECT status, error, updated_at FROM export_packages WHERE id = ?").bind(body.id).first<{ status: string; error: string }>();
    expect(settled!.status).toBe("failed");
    await new Promise((resolve) => setTimeout(resolve, 5));
    await handleQueueBatch(deliver([accepted.at(-1)!, accepted.at(-1)!]), env);
    expect(await env.DB.prepare("SELECT status, error, updated_at FROM export_packages WHERE id = ?").bind(body.id).first()).toEqual(settled);
    await expectOutcome(body.id!, 2, "failed", [path(1)]);
  });

  it("a cancelled package with an unfinished dispatch sends nothing more (#160)", async () => {
    sendFaults.set(1, "rejected");
    const { body } = await create(3);
    expect((await requestAs(owner, `/api/exports/${body.id}/cancel`, json("POST", {}))).status).toBe(200);
    await alarm(body.id!);
    expect(accepted).toHaveLength(0);
    expect((await dispatchRow(body.id!))!.state).toBe("abandoned");
    const api = (await (await requestAs(owner, `/api/exports/${body.id}`)).json()) as { status: string; files: { status: string }[] };
    expect(api.status).toBe("cancelled");
    expect(api.files.map((f) => f.status)).toEqual(["cancelled", "cancelled", "cancelled"]);
    expect(await stored(body.id!)).toEqual({});
  });
});

describe("queue consumer (#470)", () => {
  const reads = (sql: string) => sql.startsWith("SELECT * FROM export_packages WHERE id");

  it("a database read that recovers on the second attempt is processed exactly once (fault before the file is started)", async () => {
    const { body } = await create(1);
    let failures = 1;
    faultDatabase(reads, () => failures-- > 0);
    const first = deliver([accepted[0]], 1);
    await handleQueueBatch(first, env);
    expect(first.messages[0]).toMatchObject({ acked: false, retried: true });
    expect(writes.size).toBe(0);
    const second = deliver([accepted[0]], 2);
    await handleQueueBatch(second, env);
    expect(second.messages[0]).toMatchObject({ acked: true, retried: false });
    expect(writes.get(path(0))).toBe(1);
    expect(await repairs(body.id!)).toEqual([]);
    expect(await drain(1)).toEqual([]);
    await expectOutcome(body.id!, 1, "succeeded");
    expect(writes.get(path(0))).toBe(1);
  });

  // Once a file has been started, a redelivery cannot tell how far the first
  // attempt got, so the deterministic writer runs again; the conditional put
  // keeps the first object, so the outcome is still recorded once.
  it.each([
    ["the cancellation check before storing", (sql: string) => sql.startsWith("SELECT cancelled_at FROM export_packages")],
    ["recording the stored file", (sql: string) => sql.startsWith("UPDATE export_files SET status = 'succeeded'")],
  ])("a fault after the file is started (%s) recovers on redelivery with one stored object and one outcome", async (_name, matches) => {
    const { body } = await create(1);
    let failures = 1;
    faultDatabase(matches, () => failures-- > 0);
    const first = deliver([accepted[0]], 1);
    await handleQueueBatch(first, env);
    expect(first.messages[0]).toMatchObject({ acked: false, retried: true });
    const second = deliver([accepted[0]], 2);
    await handleQueueBatch(second, env);
    expect(second.messages[0]).toMatchObject({ acked: true, retried: false });
    // Not exactly once for the writer: it ran on both deliveries.
    expect(writes.get(path(0))).toBe(2);
    expect(await repairs(body.id!)).toEqual([]);
    expect(await drain(1)).toEqual([]);
    await expectOutcome(body.id!, 1, "succeeded");
    expect(writes.get(path(0))).toBe(2);
  });

  it("a read that fails on every attempt is recorded for repair, never silently acknowledged", async () => {
    const { body } = await create(1);
    let failing = true;
    faultDatabase(reads, () => failing);
    for (const attempts of [1, 2]) {
      const b = deliver([accepted[0]], attempts);
      await handleQueueBatch(b, env);
      expect(b.messages[0]).toMatchObject({ acked: false, retried: true });
      expect(await repairs(body.id!)).toEqual([]);
    }
    const last = deliver([accepted[0]], MAX_START_ATTEMPTS);
    await handleQueueBatch(last, env);
    // Acknowledged only because the durable record now exists.
    expect(last.messages[0]).toMatchObject({ acked: true, retried: false });
    const fileId = (accepted[0] as { fileId: string }).fileId;
    expect(await repairs(body.id!)).toEqual([{ target: fileId, reason: "lost_file", attempts: 0, resolved_at: null }]);
    expect(await env.DB.prepare("SELECT detail FROM export_repairs WHERE package_id = ?").bind(body.id).first("detail")).toMatch(/synthetic database outage/);
    // The database comes back: the repair alarm sends the file again.
    failing = false;
    const before = accepted.length;
    await alarm(body.id!);
    expect(accepted.slice(before)).toEqual([
      { kind: "export", packageId: body.id, fileId },
      { kind: "export", packageId: body.id, final: true },
    ]);
    expect(await drain(1)).toEqual([]);
    await alarm(body.id!);
    expect((await repairs(body.id!)).map((r) => [r.reason, r.attempts, r.resolved_at !== null])).toEqual([["lost_file", 1, true]]);
    await expectOutcome(body.id!, 1, "succeeded");
    expect(writes.get(path(0))).toBe(1);
  });

  it("with no repair record possible, the last attempt is left unacknowledged for the dead-letter queue", async () => {
    const { body } = await create(1);
    // The whole database is down: neither the read nor the repair record works.
    faultDatabase(() => true, () => true);
    const dead = await drain();
    vi.mocked(env.DB.prepare).mockRestore();
    expect(dead).toEqual(accepted);
    expect(await repairs(body.id!)).toEqual([]);
    expect(writes.size).toBe(0);
    expect(await env.DB.prepare("SELECT status FROM export_packages WHERE id = ?").bind(body.id).first("status")).toBe("queued");
  });

  it("a file whose repairs run out is marked lost and the package fails once", async () => {
    const { body } = await create(2);
    const lost = (accepted[1] as { fileId: string }).fileId;
    // Only the second file's row can never be read.
    const bind = (sql: string) => sql.startsWith("SELECT * FROM export_files WHERE id");
    const prepare = env.DB.prepare.bind(env.DB);
    vi.spyOn(env.DB, "prepare").mockImplementation((sql: string) => {
      const statement = prepare(sql);
      if (!bind(sql)) return statement;
      return { bind: (...values: unknown[]) => {
        if (values[0] === lost) throw new Error("D1_ERROR: synthetic row read failure");
        return statement.bind(...values);
      } } as unknown as D1PreparedStatement;
    });
    let from = 0;
    for (let round = 0; round <= MAX_REPAIR_ATTEMPTS; round++) {
      expect(await drain(from)).toEqual([]);
      from = accepted.length;
      expect((await repairs(body.id!)).find((r) => r.target === lost)).toMatchObject({ reason: "lost_file", attempts: round, resolved_at: null });
      expect(await env.DB.prepare("SELECT status FROM export_packages WHERE id = ?").bind(body.id).first("status")).toBe("running");
      await alarm(body.id!);
    }
    // The budget is spent: nothing more is sent and the outcome is terminal.
    expect(accepted).toHaveLength(from);
    const row = await env.DB.prepare("SELECT status, error FROM export_files WHERE id = ?").bind(lost).first<{ status: string; error: string }>();
    expect(row).toEqual({ status: "failed", error: LOST_FILE });
    await expectOutcome(body.id!, 2, "failed", [path(1)]);
    expect((await repairs(body.id!)).every((r) => r.resolved_at !== null)).toBe(true);
    const pkg = await env.DB.prepare("SELECT error FROM export_packages WHERE id = ?").bind(body.id).first<{ error: string }>();
    expect(pkg!.error).toMatch(/1 of 2 files could not be written/);
    expect(pkg!.error).toContain("Lost before it was written");
    expect(await recoverExportPackage(env, body.id!)).toBe("done");
  });

  it("distinguishes a waiting finaliser from a lost file", async () => {
    const { body } = await create(2);
    const final = accepted.at(-1)!;
    // Waiting: the files are still queued, the finaliser itself did not fail.
    for (const attempts of [1, 2]) {
      const b = deliver([final], attempts);
      await handleQueueBatch(b, env);
      expect(b.messages[0]).toMatchObject({ acked: false, retried: true });
    }
    expect(await repairs(body.id!)).toEqual([]);
    const last = deliver([final], MAX_START_ATTEMPTS);
    await handleQueueBatch(last, env);
    expect(last.messages[0]).toMatchObject({ acked: true, retried: false });
    expect(await repairs(body.id!)).toEqual([{ target: "final", reason: "waiting_finaliser", attempts: 0, resolved_at: null }]);
    // Lost: the finaliser failed on a database error on its last attempt.
    faultDatabase(reads, () => true);
    const failed = deliver([final], MAX_START_ATTEMPTS);
    await handleQueueBatch(failed, env);
    vi.mocked(env.DB.prepare).mockRestore();
    expect(failed.messages[0]).toMatchObject({ acked: true, retried: false });
    expect((await repairs(body.id!)).map((r) => [r.target, r.reason])).toEqual([["final", "lost_finaliser"]]);
    // The file messages may still be queued: the repair waits for them.
    const before = accepted.length;
    await alarm(body.id!);
    expect(accepted).toHaveLength(before);
    // No file has changed state for the stall budget: now they are sent again.
    await stall(body.id!);
    await alarm(body.id!);
    expect(accepted.slice(before).map((m) => ("final" in m ? "final" : m.fileId))).toEqual([
      (accepted[0] as { fileId: string }).fileId,
      (accepted[1] as { fileId: string }).fileId,
      "final",
    ]);
    expect(await drain(before)).toEqual([]);
    await alarm(body.id!);
    expect((await repairs(body.id!)).every((r) => r.resolved_at !== null)).toBe(true);
    await expectOutcome(body.id!, 2, "succeeded");
  });

  it("a waiting finaliser never fails a package whose files are only slow", async () => {
    const { body } = await create(3);
    const final = accepted.at(-1)!;
    // Only the final message is delivered; the three file messages stay queued.
    for (let attempts = 1; attempts <= MAX_START_ATTEMPTS; attempts++) await handleQueueBatch(deliver([final], attempts), env);
    expect((await repairs(body.id!)).map((r) => [r.target, r.reason])).toEqual([["final", "waiting_finaliser"]]);
    // Far more alarms and sweeps than the old budget: nothing is sent again,
    // nothing is counted and nothing is given up.
    for (let pass = 0; pass < 2 * MAX_REPAIR_ATTEMPTS + 2; pass++) {
      await alarm(body.id!);
      expect(await recoverExports(env)).toBe(1);
    }
    expect(accepted).toHaveLength(4);
    expect(await repairs(body.id!)).toEqual([{ target: "final", reason: "waiting_finaliser", attempts: 0, resolved_at: null }]);
    expect((await env.DB.prepare("SELECT status FROM export_files WHERE package_id = ?").bind(body.id).all<{ status: string }>()).results.map((f) => f.status)).toEqual(["queued", "queued", "queued"]);
    expect(await env.DB.prepare("SELECT status FROM export_packages WHERE id = ?").bind(body.id).first("status")).toBe("queued");
    // The alarm is still armed for the late files.
    expect(await alarm(body.id!)).toBe(true);
    // The original, never-lost file messages arrive late and finish the package.
    await handleQueueBatch(deliver(accepted.slice(0, 3)), env);
    await expectOutcome(body.id!, 3, "succeeded");
    expect([...writes.values()]).toEqual([1, 1, 1]);
    await alarm(body.id!);
    expect((await repairs(body.id!)).every((r) => r.resolved_at !== null)).toBe(true);
    expect(accepted).toHaveLength(4);
  });

  it("a stall is counted only while no file changes state, and a spent stall budget ends the package once", async () => {
    const { body } = await create(3);
    const final = accepted.at(-1)!;
    const files = accepted.slice(0, 3);
    for (let attempts = 1; attempts <= MAX_START_ATTEMPTS; attempts++) await handleQueueBatch(deliver([final], attempts), env);
    const finalRepair = async () => (await repairs(body.id!)).find((r) => r.target === "final")!;
    await alarm(body.id!);
    // First stall: every unfinished file and a final message are sent again.
    await stall(body.id!);
    await alarm(body.id!);
    expect(accepted.slice(4).map(target)).toEqual([...files.map(target), "final"]);
    expect((await finalRepair()).attempts).toBe(1);
    // Negative control: inside the budget the next alarm sends and counts nothing.
    await alarm(body.id!);
    expect(accepted).toHaveLength(8);
    expect((await finalRepair()).attempts).toBe(1);
    // One file finishes: that is progress, so the count starts again.
    await handleQueueBatch(deliver([files[0]]), env);
    await stall(body.id!);
    await alarm(body.id!);
    expect(accepted).toHaveLength(8);
    expect((await finalRepair()).attempts).toBe(0);
    // No further progress: only the two unfinished files are sent again, then lost.
    for (let round = 1; round <= MAX_REPAIR_ATTEMPTS; round++) {
      const before = accepted.length;
      await stall(body.id!);
      await alarm(body.id!);
      expect(accepted.slice(before).map(target)).toEqual([target(files[1]), target(files[2]), "final"]);
      expect((await finalRepair()).attempts).toBe(round);
      expect(await env.DB.prepare("SELECT status FROM export_packages WHERE id = ?").bind(body.id).first("status")).toBe("running");
    }
    const sent = accepted.length;
    await stall(body.id!);
    await alarm(body.id!);
    expect(accepted).toHaveLength(sent);
    await expectOutcome(body.id!, 3, "failed", [path(1), path(2)]);
    const lost = (await env.DB.prepare("SELECT error FROM export_files WHERE package_id = ? AND status = 'failed'").bind(body.id).all<{ error: string }>()).results;
    expect(lost.map((f) => f.error)).toEqual([LOST_FILE, LOST_FILE]);
    expect((await repairs(body.id!)).every((r) => r.resolved_at !== null)).toBe(true);
    // A message that turns up after all writes nothing and changes nothing.
    await handleQueueBatch(deliver(accepted), env);
    await expectOutcome(body.id!, 3, "failed", [path(1), path(2)]);
    expect(writes.get(path(1))).toBeUndefined();
  });

  it("a file message sent again is waited for, not counted, while it may still be queued", async () => {
    const { body } = await create(1);
    let failing = true;
    faultDatabase(reads, () => failing);
    for (let attempts = 1; attempts <= MAX_START_ATTEMPTS; attempts++) await handleQueueBatch(deliver([accepted[0]], attempts), env);
    failing = false;
    const fileId = (accepted[0] as { fileId: string }).fileId;
    // The consumer gave the message up, so it is sent again at once.
    await alarm(body.id!);
    expect(accepted.slice(2).map(target)).toEqual([fileId, "final"]);
    // The resent message is slow: more alarms than the budget change nothing.
    for (let pass = 0; pass < MAX_REPAIR_ATTEMPTS + 2; pass++) {
      await alarm(body.id!);
      await recoverExports(env);
    }
    expect(accepted).toHaveLength(4);
    expect(await repairs(body.id!)).toEqual([{ target: fileId, reason: "lost_file", attempts: 1, resolved_at: null }]);
    expect(await env.DB.prepare("SELECT status FROM export_files WHERE id = ?").bind(fileId).first("status")).toBe("queued");
    // It arrives late and is written.
    await handleQueueBatch(deliver([accepted[2]]), env);
    await expectOutcome(body.id!, 1, "succeeded");
    expect(writes.get(path(0))).toBe(1);
    // Negative control: one that never arrives is sent again after the stall budget.
    const second = await create(1);
    const lost = accepted.at(-2)!;
    failing = true;
    for (let attempts = 1; attempts <= MAX_START_ATTEMPTS; attempts++) await handleQueueBatch(deliver([lost], attempts), env);
    failing = false;
    await alarm(second.body.id!);
    const before = accepted.length;
    await stall(second.body.id!);
    await alarm(second.body.id!);
    expect(accepted.slice(before).map(target)).toEqual([target(lost), "final"]);
    expect((await repairs(second.body.id!))[0]).toMatchObject({ attempts: 2, resolved_at: null });
  });

  it("a file given up while a late delivery is writing it keeps no object", async () => {
    const { body } = await create(1);
    const fileId = (accepted[0] as { fileId: string }).fileId;
    const put = env.BUCKET.put.bind(env.BUCKET);
    vi.spyOn(env.BUCKET, "put").mockImplementation((async (...args: Parameters<R2Bucket["put"]>) => {
      const stored = await put(...args);
      // Recovery gives the file up between the write and its record.
      await env.DB.batch([
        env.DB.prepare("UPDATE export_files SET status = 'failed', error = ? WHERE id = ?").bind(LOST_FILE, fileId),
        env.DB.prepare("UPDATE export_packages SET status = 'failed', error = 'synthetic' WHERE id = ?").bind(body.id),
      ]);
      return stored;
    }) as R2Bucket["put"]);
    const b = deliver([accepted[0]]);
    await handleQueueBatch(b, env);
    expect(b.messages[0]).toMatchObject({ acked: true, retried: false });
    await expectOutcome(body.id!, 1, "failed", [path(0)]);
  });

  it("the sweep opens a record for a package whose messages all went to the dead-letter queue, and recovers it", async () => {
    const { body } = await create(2);
    faultDatabase(() => true, () => true);
    expect(await drain()).toEqual(accepted);
    vi.mocked(env.DB.prepare).mockRestore();
    expect(await repairs(body.id!)).toEqual([]);
    // Negative control: a package newer than the stall budget is left alone.
    expect(await recoverExports(env)).toBe(0);
    expect(await repairs(body.id!)).toEqual([]);
    await env.DB.prepare("UPDATE export_packages SET updated_at = ? WHERE id = ?")
      .bind(new Date(Date.now() - EXPORT_RECOVERY.stallMs - 1000).toISOString(), body.id).run();
    expect(await recoverExports(env)).toBe(1);
    expect(await repairs(body.id!)).toEqual([{ target: "final", reason: "stalled", attempts: 0, resolved_at: null }]);
    // The record follows the stall budget: watch, then send the files again.
    await alarm(body.id!);
    expect(accepted).toHaveLength(3);
    await stall(body.id!);
    await alarm(body.id!);
    expect(accepted.slice(3).map(target)).toEqual([target(accepted[0]), target(accepted[1]), "final"]);
    expect(await drain(3)).toEqual([]);
    await expectOutcome(body.id!, 2, "succeeded");
    expect([...writes.values()]).toEqual([1, 1]);
    // Negative control: a finished package is never picked up as stalled.
    await env.DB.prepare("UPDATE export_packages SET updated_at = ? WHERE id = ?").bind("2000-01-01T00:00:00.000Z", body.id).run();
    await alarm(body.id!);
    expect(await recoverExports(env)).toBe(0);
  });

  it("the sweep rotates through more packages than its limit", async () => {
    for (let call = 1; call <= 20; call++) sendFaults.set(call, "rejected");
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push((await create(1)).body.id!);
    const swept = async () =>
      (await env.DB.prepare("SELECT package_id, attempts FROM export_dispatches").all<{ package_id: string; attempts: number }>()).results
        .filter((r) => r.attempts > 1).map((r) => r.package_id);
    // Each create already failed once (attempts 1).
    expect(await swept()).toEqual([]);
    expect(await recoverExports(env, 2)).toBe(2);
    const first = await swept();
    expect(first).toHaveLength(2);
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(await recoverExports(env, 2)).toBe(2);
    // The package the first sweep did not reach is reached by the second.
    const left = ids.filter((p) => !first.includes(p));
    expect(left).toHaveLength(1);
    expect(await swept()).toContain(left[0]);
  });

  it("negative control: a finaliser that finds every file finished writes no repair record", async () => {
    const { body } = await create(2);
    await handleQueueBatch(deliver(accepted.slice(0, 2)), env);
    // The last file message already settled the package; the finaliser is late.
    const last = deliver([accepted.at(-1)!], MAX_START_ATTEMPTS);
    await handleQueueBatch(last, env);
    expect(last.messages[0]).toMatchObject({ acked: true, retried: false });
    expect(await repairs(body.id!)).toEqual([]);
    await expectOutcome(body.id!, 2, "succeeded");
  });

  it("a lost finaliser is settled by the repair once every file has finished", async () => {
    const { body } = await create(1);
    // The file is written, but settling fails every time it is tried.
    let failing = true;
    faultDatabase((sql) => sql.startsWith("SELECT path, status, error FROM export_files"), () => failing);
    expect(await drain()).toEqual([]);
    // The file message's redelivery found its file stored and was acknowledged.
    expect((await repairs(body.id!)).map((r) => r.reason)).toEqual(["lost_finaliser"]);
    expect(await env.DB.prepare("SELECT status FROM export_packages WHERE id = ?").bind(body.id).first("status")).toBe("running");
    failing = false;
    const before = accepted.length;
    await alarm(body.id!);
    // Nothing needed sending: the file was already stored.
    expect(accepted).toHaveLength(before);
    await expectOutcome(body.id!, 1, "succeeded");
    expect(writes.get(path(0))).toBe(1);
    expect((await repairs(body.id!)).every((r) => r.resolved_at !== null)).toBe(true);
  });
});

describe("storage faults (#471)", () => {
  const fileRow = (packageId: string) =>
    env.DB.prepare("SELECT status, error, size_bytes FROM export_files WHERE package_id = ?").bind(packageId).first<{ status: string; error: string | null; size_bytes: number }>();

  it("a storage write that fails once does not fail the file or the package", async () => {
    const { body } = await create(1);
    const put = env.BUCKET.put.bind(env.BUCKET);
    let calls = 0;
    vi.spyOn(env.BUCKET, "put").mockImplementation((async (...args: Parameters<R2Bucket["put"]>) => {
      if (++calls === 1) throw new Error("synthetic storage outage");
      return put(...args);
    }) as R2Bucket["put"]);
    expect(await drain()).toEqual([]);
    expect(calls).toBe(2);
    expect(writes.get(path(0))).toBe(1);
    expect(await fileRow(body.id!)).toEqual({ status: "succeeded", error: null, size_bytes: content(path(0)).length });
    await expectOutcome(body.id!, 1, "succeeded");
  });

  it("a storage write that always fails ends after the bound with a cause naming storage", async () => {
    const { body } = await create(1);
    const put = vi.spyOn(env.BUCKET, "put").mockRejectedValue(new Error("synthetic storage outage"));
    expect(await drain()).toEqual([]);
    expect(put).toHaveBeenCalledTimes(STORAGE_RETRY.attempts);
    const row = await fileRow(body.id!);
    expect(row!.status).toBe("failed");
    expect(row!.error).toBe(`Could not store ${path(0)}: storage was unavailable after 3 attempts (synthetic storage outage)`);
    put.mockRestore();
    await expectOutcome(body.id!, 1, "failed", [path(0)]);
    expect(await env.DB.prepare("SELECT error FROM export_packages WHERE id = ?").bind(body.id).first("error")).toMatch(/storage was unavailable/);
  });

  it("a permanent writer error fails at once, without touching storage", async () => {
    const { body } = await create(1);
    const write = vi.mocked(contributor("dxf-stage")!.write).mockRejectedValue(new Error("synthetic permanent writer error"));
    const put = vi.spyOn(env.BUCKET, "put");
    expect(await drain()).toEqual([]);
    expect(write).toHaveBeenCalledTimes(1);
    expect(put).not.toHaveBeenCalled();
    expect(await fileRow(body.id!)).toMatchObject({ status: "failed", error: `Could not write ${path(0)}: synthetic permanent writer error` });
    await expectOutcome(body.id!, 1, "failed", [path(0)]);
  });

  it("reconciles an existing object after every bounded PUT acknowledgement is lost", async () => {
    const { body } = await create(1);
    const put = env.BUCKET.put.bind(env.BUCKET);
    const writesWithLostReply = vi.spyOn(env.BUCKET, "put").mockImplementation((async (...args: Parameters<R2Bucket["put"]>) => {
      await put(...args);
      throw new Error("synthetic lost storage response");
    }) as R2Bucket["put"]);
    expect(await drain()).toEqual([]);
    expect(writesWithLostReply).toHaveBeenCalledTimes(STORAGE_RETRY.attempts);
    expect(await fileRow(body.id!)).toMatchObject({ status: "succeeded", size_bytes: content(path(0)).length });
    await expectOutcome(body.id!, 1, "succeeded");
  });

  it("keeps the first successful object when the answer to a write is lost", async () => {
    const { body } = await create(1);
    const put = env.BUCKET.put.bind(env.BUCKET);
    let calls = 0;
    vi.spyOn(env.BUCKET, "put").mockImplementation((async (...args: Parameters<R2Bucket["put"]>) => {
      if (++calls === 1) {
        // The object is stored, then the response is lost.
        await put(...args);
        throw new Error("synthetic lost storage response");
      }
      // A later attempt offering other bytes must not replace the first object.
      return put(args[0], "synthetic replacement that must not be stored", args[2]);
    }) as R2Bucket["put"]);
    expect(await drain()).toEqual([]);
    expect(calls).toBe(2);
    expect(await fileRow(body.id!)).toEqual({ status: "succeeded", error: null, size_bytes: content(path(0)).length });
    await expectOutcome(body.id!, 1, "succeeded");
  });
});

describe("cleanup of a cancelled upload (#489)", () => {
  const CLEANUP = "cleanup";
  const fileRows = (packageId: string) =>
    env.DB.prepare("SELECT id, path, r2_key, status, error FROM export_files WHERE package_id = ? ORDER BY path").bind(packageId)
      .all<{ id: string; path: string; r2_key: string; status: string; error: string | null }>().then((r) => r.results);
  const cleanups = async (packageId: string) => (await repairs(packageId)).filter((r) => r.reason === CLEANUP);
  const messageFor = (fileId: string) => accepted.find((m) => "fileId" in m && m.fileId === fileId)!;

  /**
   * The owner cancels while the object of `path` is being stored, and the
   * first `failures` deletes of any object fail. Returns the delete spy.
   */
  function cancelDuringWrite(packageId: string, cancelPath: string, failures: number) {
    const put = env.BUCKET.put.bind(env.BUCKET);
    vi.spyOn(env.BUCKET, "put").mockImplementation((async (...args: Parameters<R2Bucket["put"]>) => {
      const object = await put(...args);
      if (String(args[0]).endsWith(cancelPath))
        expect((await requestAs(owner, `/api/exports/${packageId}/cancel`, json("POST", {}))).status).toBe(200);
      return object;
    }) as R2Bucket["put"]);
    const remove = env.BUCKET.delete.bind(env.BUCKET);
    let left = failures;
    return vi.spyOn(env.BUCKET, "delete").mockImplementation((async (...args: Parameters<R2Bucket["delete"]>) => {
      if (left-- > 0) throw new Error("synthetic storage outage on delete");
      return remove(...args);
    }) as R2Bucket["delete"]);
  }
  const apiStatus = async (packageId: string) =>
    ((await (await requestAs(owner, `/api/exports/${packageId}`)).json()) as { status: string }).status;

  it("keeps a durable cleanup when cancellation and an unconfirmed PUT overlap", async () => {
    const { body } = await create(1);
    const [file] = await fileRows(body.id!);
    const put = env.BUCKET.put.bind(env.BUCKET);
    let storedOnce = false;
    const writesWithLostReply = vi.spyOn(env.BUCKET, "put").mockImplementation((async (...args: Parameters<R2Bucket["put"]>) => {
      if (!storedOnce) {
        await put(...args);
        storedOnce = true;
        expect((await requestAs(owner, `/api/exports/${body.id}/cancel`, json("POST", {}))).status).toBe(200);
      }
      throw new Error("synthetic lost storage response");
    }) as R2Bucket["put"]);
    const head = vi.spyOn(env.BUCKET, "head").mockRejectedValue(new Error("synthetic unavailable metadata"));
    const remove = vi.spyOn(env.BUCKET, "delete").mockRejectedValue(new Error("synthetic unavailable delete"));
    await handleQueueBatch(deliver([messageFor(file.id)]), env);
    expect(writesWithLostReply).toHaveBeenCalledTimes(1);
    expect(await cleanups(body.id!)).toMatchObject([{ target: `cleanup:${file.id}`, resolved_at: null }]);
    head.mockRestore();
    remove.mockRestore();
    expect(await env.BUCKET.head(file.r2_key)).not.toBeNull();
    await alarm(body.id!); // No redelivery, only the durable repair record.
    expect(await env.BUCKET.head(file.r2_key)).toBeNull();
    expect(await apiStatus(body.id!)).toBe("cancelled");
  });

  it("a failed delete is recorded, and the redelivery leaves no object for the cancelled file", async () => {
    const { body } = await create(1);
    const [file] = await fileRows(body.id!);
    const deletes = cancelDuringWrite(body.id!, path(0), 1);
    const first = deliver([messageFor(file.id)]);
    await handleQueueBatch(first, env);
    // The object is still stored, so the message is not acknowledged as finished work.
    expect(first.messages[0]).toMatchObject({ acked: false, retried: true });
    expect(await env.BUCKET.head(file.r2_key)).not.toBeNull();
    expect(await cleanups(body.id!)).toMatchObject([{ target: `cleanup:${file.id}`, resolved_at: null }]);

    const second = deliver([messageFor(file.id)], 2);
    await handleQueueBatch(second, env);
    expect(second.messages[0]).toMatchObject({ acked: true, retried: false });
    expect(await env.BUCKET.head(file.r2_key)).toBeNull();
    expect(await stored(body.id!)).toEqual({});
    expect((await cleanups(body.id!)).every((r) => r.resolved_at !== null)).toBe(true);
    expect(await apiStatus(body.id!)).toBe("cancelled");

    // Repeat delivery after the cleanup finished: nothing is left, nothing is written, no error.
    const third = deliver([messageFor(file.id)], 3);
    await handleQueueBatch(third, env);
    expect(third.messages[0]).toMatchObject({ acked: true, retried: false });
    expect(deletes.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(await stored(body.id!)).toEqual({});
    expect(writes.get(path(0))).toBe(1);
  });

  it("a consumer that stops between the write and its cleanup record leaves no object after redelivery", async () => {
    const { body } = await create(1);
    const [file] = await fileRows(body.id!);
    cancelDuringWrite(body.id!, path(0), 0);
    // The delivery dies right after the object is stored: nothing is recorded.
    let down = true;
    const fault = faultDatabase((sql) => sql.startsWith("UPDATE export_files SET status = 'succeeded'"), () => down);
    const first = deliver([messageFor(file.id)]);
    await handleQueueBatch(first, env);
    down = false;
    fault.mockRestore();
    expect(first.messages[0]).toMatchObject({ acked: false, retried: true });
    expect(await env.BUCKET.head(file.r2_key)).not.toBeNull();
    expect(await repairs(body.id!)).toEqual([]);
    const second = deliver([messageFor(file.id)], 2);
    await handleQueueBatch(second, env);
    expect(second.messages[0]).toMatchObject({ acked: true, retried: false });
    expect(await stored(body.id!)).toEqual({});
  });

  it("after a restart with no redelivery, the recovery alarm finishes the cleanup", async () => {
    const { body } = await create(1);
    const [file] = await fileRows(body.id!);
    cancelDuringWrite(body.id!, path(0), 1);
    await handleQueueBatch(deliver([messageFor(file.id)]), env);
    expect(await env.BUCKET.head(file.r2_key)).not.toBeNull();
    // The consumer is gone and the message is never delivered again.
    await alarm(body.id!);
    expect(await stored(body.id!)).toEqual({});
    expect((await cleanups(body.id!)).every((r) => r.resolved_at !== null)).toBe(true);
    expect((await fileRows(body.id!))[0]).toMatchObject({ status: "failed" });
    expect(await apiStatus(body.id!)).toBe("cancelled");
  });

  it("a delete that keeps failing stays recorded through every delivery, and the sweep finishes it later", async () => {
    const { body } = await create(1);
    const [file] = await fileRows(body.id!);
    // The first delivery and both redeliveries each fail their delete.
    cancelDuringWrite(body.id!, path(0), MAX_START_ATTEMPTS);
    for (let attempt = 1; attempt <= MAX_START_ATTEMPTS; attempt++) {
      const b = deliver([messageFor(file.id)], attempt);
      await handleQueueBatch(b, env);
      // Retried while the object is stored; the last delivery is acknowledged
      // only with a durable record (#470), and the cleanup record stays open.
      expect(b.messages[0]).toMatchObject({ acked: attempt === MAX_START_ATTEMPTS, retried: attempt < MAX_START_ATTEMPTS });
      expect(await env.BUCKET.head(file.r2_key)).not.toBeNull();
    }
    expect((await cleanups(body.id!))[0]).toMatchObject({ target: `cleanup:${file.id}`, resolved_at: null });
    // Storage is back: the hourly sweep picks the open record up.
    await recoverExports(env);
    expect(await stored(body.id!)).toEqual({});
    expect((await repairs(body.id!)).every((r) => r.resolved_at !== null)).toBe(true);
    expect(await apiStatus(body.id!)).toBe("cancelled");
  });

  it("an object that is already missing during cleanup is not an error", async () => {
    const { body } = await create(1);
    const [file] = await fileRows(body.id!);
    const remove = env.BUCKET.delete.bind(env.BUCKET);
    cancelDuringWrite(body.id!, path(0), 1);
    await handleQueueBatch(deliver([messageFor(file.id)]), env);
    expect(await cleanups(body.id!)).toMatchObject([{ resolved_at: null }]);
    // Something else removed the object, and the store answers a delete of it with an error.
    await remove(file.r2_key);
    vi.mocked(env.BUCKET.delete).mockRejectedValue(new Error("synthetic: no such object"));
    const again = deliver([messageFor(file.id)], 2);
    await handleQueueBatch(again, env);
    expect(again.messages[0]).toMatchObject({ acked: true, retried: false });
    expect((await cleanups(body.id!)).every((r) => r.resolved_at !== null)).toBe(true);
    expect(await recoverExportPackage(env, body.id!)).toBe("done");
  });

  it("a file completed before the cancel is kept, with its bytes, while the cancelled file's object is removed", async () => {
    const { body } = await create(2);
    const [done, late] = await fileRows(body.id!);
    await handleQueueBatch(deliver([messageFor(done.id)]), env);
    const kept = await hex(await (await env.BUCKET.get(done.r2_key))!.arrayBuffer());
    cancelDuringWrite(body.id!, path(1), 1);
    await handleQueueBatch(deliver([messageFor(late.id)]), env);
    expect(Object.keys(await stored(body.id!)).sort()).toEqual([path(0), path(1)]);
    // Redelivery of both messages, then recovery: only the cancelled file's object goes.
    await handleQueueBatch(deliver([messageFor(done.id), messageFor(late.id)], 2), env);
    await alarm(body.id!);
    await recoverExports(env);
    expect(await stored(body.id!)).toEqual({ [path(0)]: kept });
    expect(kept).toBe((await expectedHashes(1))[path(0)]);
    expect((await fileRows(body.id!)).map((f) => f.status)).toEqual(["succeeded", "failed"]);
    const download = await requestAs(owner, `/api/exports/${body.id}/files/${path(0)}`);
    expect(download.status).toBe(200);
    expect(await download.text()).toBe(content(path(0)));
  });

  it("a cleanup record never removes the object of a file a writer finished", async () => {
    const { body } = await create(2);
    const [done, late] = await fileRows(body.id!);
    await handleQueueBatch(deliver([messageFor(done.id)]), env);
    cancelDuringWrite(body.id!, path(1), 1);
    await handleQueueBatch(deliver([messageFor(late.id)]), env);
    // A record that names the finished file (a stale or mistaken one) must be refused.
    await env.DB.prepare("INSERT INTO export_repairs (id, package_id, target, reason) VALUES ('exprep-stray', ?, ?, 'cleanup')")
      .bind(body.id, `cleanup:${done.id}`).run();
    await recoverExports(env);
    expect(Object.keys(await stored(body.id!))).toEqual([path(0)]);
    expect((await repairs(body.id!)).every((r) => r.resolved_at !== null)).toBe(true);
  });

  it("a late object for a file a duplicate delivery failed for another reason is recorded and removed", async () => {
    const { body } = await create(1);
    const [file] = await fileRows(body.id!);
    const remove = env.BUCKET.delete.bind(env.BUCKET);
    let failing = true;
    vi.spyOn(env.BUCKET, "delete").mockImplementation((async (...args: Parameters<R2Bucket["delete"]>) => {
      if (failing) throw new Error("synthetic storage outage on delete");
      return remove(...args);
    }) as R2Bucket["delete"]);
    const put = env.BUCKET.put.bind(env.BUCKET);
    vi.spyOn(env.BUCKET, "put").mockImplementation((async (...args: Parameters<R2Bucket["put"]>) => {
      const object = await put(...args);
      // A duplicate delivery failed the file while this one was storing it.
      await env.DB.prepare("UPDATE export_files SET status = 'failed', error = ? WHERE id = ?")
        .bind(`Could not store ${path(0)}: synthetic duplicate failure`, file.id).run();
      return object;
    }) as R2Bucket["put"]);
    const b = deliver([messageFor(file.id)]);
    await handleQueueBatch(b, env);
    vi.mocked(env.BUCKET.put).mockRestore();
    expect(b.messages[0]).toMatchObject({ acked: false, retried: true });
    expect(await cleanups(body.id!)).toMatchObject([{ target: `cleanup:${file.id}`, resolved_at: null }]);
    expect(await env.BUCKET.head(file.r2_key)).not.toBeNull();
    // No redelivery: the sweep finishes the record once storage is back.
    failing = false;
    await recoverExports(env);
    expect(await stored(body.id!)).toEqual({});
    expect((await cleanups(body.id!)).every((r) => r.resolved_at !== null)).toBe(true);
  });

  /**
   * A live package (not cancelled) whose file 0 recovery gave up while a late
   * delivery stored it, with the delete failing for as long as `failing()`.
   * File 1 is still queued. The recovery alarm armed at creation has run.
   */
  async function liveCleanup(failing: () => boolean) {
    const { body } = await create(2);
    expect(await alarm(body.id!)).toBe(true);
    const [lost, queued] = await fileRows(body.id!);
    const remove = env.BUCKET.delete.bind(env.BUCKET);
    vi.spyOn(env.BUCKET, "delete").mockImplementation((async (...args: Parameters<R2Bucket["delete"]>) => {
      if (failing()) throw new Error("synthetic storage outage on delete");
      return remove(...args);
    }) as R2Bucket["delete"]);
    const put = env.BUCKET.put.bind(env.BUCKET);
    vi.spyOn(env.BUCKET, "put").mockImplementation((async (...args: Parameters<R2Bucket["put"]>) => {
      const object = await put(...args);
      await env.DB.prepare("UPDATE export_files SET status = 'failed', error = ? WHERE id = ?").bind(LOST_FILE, lost.id).run();
      return object;
    }) as R2Bucket["put"]);
    const b = deliver([messageFor(lost.id)]);
    await handleQueueBatch(b, env);
    vi.mocked(env.BUCKET.put).mockRestore();
    expect(b.messages[0]).toMatchObject({ acked: false, retried: true });
    expect(await env.BUCKET.head(lost.r2_key)).not.toBeNull();
    expect(await cleanups(body.id!)).toMatchObject([{ resolved_at: null }]);
    return { packageId: body.id!, lost, queued };
  }

  it("recording a cleanup arms the recovery alarm, which finishes it without a redelivery", async () => {
    let failing = true;
    const { packageId, lost } = await liveCleanup(() => failing);
    failing = false;
    // The alarm from package creation already ran; only the cleanup record re-armed it.
    expect(await alarm(packageId)).toBe(true);
    expect(await env.BUCKET.head(lost.r2_key)).toBeNull();
    expect(await cleanups(packageId)).toMatchObject([{ resolved_at: expect.any(String) }]);
  });

  it("an unfinished cleanup is not counted against the recovery budget and never ends the package's live files", async () => {
    const { packageId, queued } = await liveCleanup(() => true);
    expect(await recoverExportPackage(env, packageId)).toBe("waiting");
    // The alarm is on its last counted attempt; only the delete is outstanding.
    const stub = env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(`export:${packageId}`));
    await runInDurableObject(stub, async (_instance, state) => {
      await state.storage.put("export", { packageId, attempts: MAX_ENQUEUE_ATTEMPTS, missing: 0 });
      if ((await state.storage.getAlarm()) === null) await state.storage.setAlarm(Date.now() + 60_000);
    });
    expect(await alarm(packageId)).toBe(true);
    expect((await fileRows(packageId)).find((f) => f.id === queued.id)).toMatchObject({ status: "queued", error: null });
    expect(await env.DB.prepare("SELECT status FROM export_packages WHERE id = ?").bind(packageId).first()).toMatchObject({ status: "running" });
    expect(await cleanups(packageId)).toMatchObject([{ resolved_at: null }]);
  });

  it("an open cleanup record does not hide a stalled package from the sweep", async () => {
    const { packageId } = await liveCleanup(() => true);
    await env.DB.prepare("UPDATE export_packages SET updated_at = ? WHERE id = ?")
      .bind(new Date(Date.now() - EXPORT_RECOVERY.stallMs - 1000).toISOString(), packageId).run();
    await recoverExports(env);
    expect((await repairs(packageId)).filter((r) => r.reason !== CLEANUP)).toEqual([
      { target: "final", reason: "stalled", attempts: 0, resolved_at: null },
    ]);
  });

  it("one recovery pass works through a bounded number of cleanup records and leaves the rest for the next", async () => {
    const files = CLEANUP_BATCH + 5;
    const { body } = await create(files);
    const rows = await fileRows(body.id!);
    expect((await requestAs(owner, `/api/exports/${body.id}/cancel`, json("POST", {}))).status).toBe(200);
    for (const f of rows) {
      await env.BUCKET.put(f.r2_key, "synthetic leftover");
      await env.DB.prepare("INSERT INTO export_repairs (id, package_id, target, reason) VALUES (?, ?, ?, 'cleanup')")
        .bind(`exprep-${f.id}`, body.id, `cleanup:${f.id}`).run();
    }
    const deletes = vi.spyOn(env.BUCKET, "delete");
    expect(await recoverExportPackage(env, body.id!)).toBe("waiting");
    expect(deletes).toHaveBeenCalledTimes(CLEANUP_BATCH);
    expect((await cleanups(body.id!)).filter((r) => r.resolved_at === null)).toHaveLength(files - CLEANUP_BATCH);
    expect(Object.keys(await stored(body.id!))).toHaveLength(files - CLEANUP_BATCH);
    expect(await recoverExportPackage(env, body.id!)).toBe("done");
    expect(await stored(body.id!)).toEqual({});
    expect((await cleanups(body.id!)).every((r) => r.resolved_at !== null)).toBe(true);
  });

  it("a spent recovery budget does not drop an unfinished cleanup", async () => {
    const { body } = await create(1);
    const [file] = await fileRows(body.id!);
    cancelDuringWrite(body.id!, path(0), 1);
    await handleQueueBatch(deliver([messageFor(file.id)]), env);
    await abandonExportPackage(env, body.id!);
    expect(await cleanups(body.id!)).toMatchObject([{ resolved_at: null }]);
    await recoverExports(env);
    expect(await stored(body.id!)).toEqual({});
  });
});
