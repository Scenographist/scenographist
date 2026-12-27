/** #1325: a message that failed every delivery is recorded, ends the job it left waiting, and runs nothing. */
import { env } from "cloudflare:test";
import { beforeEach, expect, it, vi } from "vitest";
import worker from "../index";
import type { Env } from "../env";
import { MAX_WAIT_SECONDS, deadLettersSince } from "../services/dead-letters";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";

let user: TestUser;
beforeEach(async () => { await resetDatabase(); user = await registerUser("dead-letters@example.com"); });

async function deliver(bodies: unknown[], on: Env = env as unknown as Env, attempts = 1, ids = bodies.map((_, i) => `m${i}`)) {
  const outcome: unknown[] = [];
  await worker.queue({ queue: "scenographist-production-generation-dlq", ackAll() {}, retryAll() {}, messages: bodies.map((body, i) => ({
    id: ids[i], timestamp: new Date(), body, attempts, ack: () => outcome.push("ack"), retry: (o: unknown) => outcome.push(o),
  })) } as never, on);
  return outcome;
}
const job = (id: string, status: string) => env.DB.prepare(
  "INSERT INTO generation_jobs (id, user_id, kind, status, prompt, created_at, updated_at) VALUES (?, ?, 'object', ?, 'a private prompt', ?, ?)",
).bind(id, user.id, status, "2026-01-01T00:00:00.000Z", "2026-01-01T00:00:00.000Z").run();
const rows = async () => (await env.DB.prepare("SELECT message_id, kind, target_id FROM dead_letters ORDER BY message_id").all()).results;
const statuses = async () => (await env.DB.prepare("SELECT id, status FROM generation_jobs ORDER BY id").all()).results;

it("ends a job that never started, leaves the others, and keeps no message text", async () => {
  await job("queued", "queued"); await job("running", "running"); await job("theirs", "queued");
  const send = vi.spyOn(env.GENERATION_QUEUE, "send"), log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(await deliver([
      { kind: "object", jobId: "queued", userId: user.id, prompt: "a private prompt" },
      { kind: "object", jobId: "running", userId: user.id },
      { kind: "object", jobId: "theirs", userId: "someone-else" },
      { odd: true }, null,
    ])).toEqual(Array(5).fill("ack"));
    expect(send).not.toHaveBeenCalled();
    expect(JSON.stringify([await rows(), log.mock.calls])).not.toMatch(/private|someone-else/);
  } finally { send.mockRestore(); log.mockRestore(); }
  expect(await statuses()).toEqual([{ id: "queued", status: "failed" }, { id: "running", status: "running" }, { id: "theirs", status: "queued" }]);
  expect(await rows()).toEqual([
    { message_id: "m0", kind: "generation", target_id: "queued" }, { message_id: "m1", kind: "generation", target_id: "running" },
    { message_id: "m2", kind: "generation", target_id: "theirs" }, { message_id: "m3", kind: "unknown", target_id: null }, { message_id: "m4", kind: "unknown", target_id: null },
  ]);
});

it("hands a lost export to its repair, once for a repeated message", async () => {
  const project = await (await requestAs(user, "/api/projects", json("POST", { title: "One", category: "stage-design", chatType: "concept" }))).json() as { id: string };
  const scene = await (await requestAs(user, `/api/projects/${project.id}/scenes`, json("POST", { title: "One" }))).json() as { id: string };
  await env.DB.prepare(
    "INSERT INTO export_packages (id, user_id, scene_id, kind, snapshot, status, r2_prefix, created_at, updated_at) VALUES ('pkg', ?1, ?2, 'stage', '{}', 'running', 'users/x/', ?3, ?3)",
  ).bind(user.id, scene.id, "2026-01-01T00:00:00.000Z").run();
  const final = { kind: "export", packageId: "pkg", userId: user.id, final: true };
  await deliver([final]); await deliver([final]);
  expect((await env.DB.prepare("SELECT package_id, target, reason FROM export_repairs").all()).results).toMatchObject([{ package_id: "pkg", reason: "lost_finaliser" }]);
  expect(await rows()).toEqual([{ message_id: "m0", kind: "export", target_id: "pkg" }]);
  expect(await deadLettersSince(env, "2026-01-01T00:00:00.000Z")).toBe(1);
  expect(await deadLettersSince(env, "2999-01-01T00:00:00.000Z")).toBe(0);
});

it("keeps the message, waiting longer each time, while the database is away", async () => {
  const away = { ...env, DB: { prepare() { throw new Error("D1 is away: a private prompt"); } } } as unknown as Env;
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const body = { kind: "object", jobId: "queued", userId: user.id };
    expect(await deliver([body], away, 1)).toEqual([{ delaySeconds: 60 }]);
    expect(await deliver([body], away, 99)).toEqual([{ delaySeconds: MAX_WAIT_SECONDS }]);
    expect(JSON.stringify(log.mock.calls)).not.toContain("private");
  } finally { log.mockRestore(); }
  expect(await rows()).toEqual([]);
});
