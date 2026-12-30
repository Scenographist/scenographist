/**
 * Deep readiness (PRD8): GET /api/ready. Closed until a secret is set, refuses
 * a wrong secret, and reports the database, storage and queue one by one.
 */
import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import app from "../index";
import type { Env } from "../env";
import { flushTelemetry } from "../middleware/telemetry";
import {
  READINESS_HEADER,
  READINESS_SECRET_MIN_LENGTH,
  checkReadiness,
  secretMatches,
} from "../services/readiness";
import { TEST_ORIGIN, resetDatabase } from "./helpers";

const SECRET = "test-readiness-secret-0123456789abcdef";
const PRIVATE = "PRIVATE-DETAIL-7f3a";

async function ready(overrides: Partial<Env> = {}, headers: Record<string, string> = {}) {
  const res = await app.fetch(
    new Request(`${TEST_ORIGIN}/api/ready`, {
      headers: { "cf-connecting-ip": `203.0.113.9-${crypto.randomUUID()}`, ...headers },
    }),
    { ...env, ...overrides } as Env,
  );
  await flushTelemetry();
  return res;
}
const withSecret = (overrides: Partial<Env> = {}, sent = SECRET) =>
  ready({ READINESS_SECRET: SECRET, ...overrides }, { [READINESS_HEADER]: sent });

/** Stand-ins for a dependency that is down. Each fails with text that must never be shown. */
const brokenDb = { prepare: () => { throw new Error(PRIVATE); } } as unknown as D1Database;
const brokenBucket = { list: async () => { throw new Error(PRIVATE); } } as unknown as R2Bucket;

type Body = {
  status: string;
  environment: string;
  timestamp: string;
  checks: Record<string, { status: string; durationMs: number }>;
};

beforeEach(resetDatabase);

describe("who may ask", () => {
  it("does not exist until a secret is set, whatever the caller sends", async () => {
    for (const res of [await ready(), await ready({}, { [READINESS_HEADER]: SECRET })]) {
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ error: "Not found" });
    }
  });

  it("stays closed when the secret is empty or too short to be safe", async () => {
    const short = "s".repeat(READINESS_SECRET_MIN_LENGTH - 1);
    expect((await ready({ READINESS_SECRET: "" }, { [READINESS_HEADER]: "" })).status).toBe(404);
    expect((await ready({ READINESS_SECRET: short }, { [READINESS_HEADER]: short })).status).toBe(404);
  });

  it("refuses a missing, wrong, shorter or longer secret and reports nothing", async () => {
    const attempts = [undefined, "", "wrong", SECRET.slice(0, -1), `${SECRET}x`, SECRET.toUpperCase()];
    for (const sent of attempts) {
      const res = await ready({ READINESS_SECRET: SECRET }, sent === undefined ? {} : { [READINESS_HEADER]: sent });
      expect(res.status, String(sent)).toBe(401);
      const text = await res.text();
      expect(text).not.toContain("checks");
      expect(text).not.toContain(SECRET);
    }
  });

  it("does not take a session or the secret in the query in place of the header", async () => {
    const res = await app.fetch(
      new Request(`${TEST_ORIGIN}/api/ready?secret=${SECRET}`, { headers: { Cookie: `session=${SECRET}` } }),
      { ...env, READINESS_SECRET: SECRET } as Env,
    );
    await flushTelemetry();
    expect(res.status).toBe(401);
  });

  it("leaves the liveness check open, and adds nothing to it", async () => {
    const res = await app.fetch(new Request(`${TEST_ORIGIN}/api/health`), { ...env, READINESS_SECRET: SECRET } as Env);
    await flushTelemetry();
    expect(res.status).toBe(200);
    expect(Object.keys((await res.json()) as object).sort()).toEqual(["environment", "schema", "status", "timestamp"]);
  });
});

describe("what it reports", () => {
  it("answers 200 with each dependency ok and a duration", async () => {
    const res = await withSecret();
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = (await res.json()) as Body;
    expect(body.status).toBe("ok");
    expect(body.environment).toBe(env.ENVIRONMENT);
    expect(Number.isNaN(Date.parse(body.timestamp))).toBe(false);
    expect(Object.keys(body.checks).sort()).toEqual(["database", "queue", "schedule", "storage"]);
    for (const check of Object.values(body.checks)) {
      expect(Object.keys(check).sort()).toEqual(["durationMs", "status"]);
      expect(check.status).toBe("ok");
      expect(check.durationMs).toBeGreaterThanOrEqual(0);
    }
  });

  it("answers 503 for a failed database and still reports storage and the queue as ok", async () => {
    const res = await withSecret({ DB: brokenDb });
    expect(res.status).toBe(503);
    const body = (await res.json()) as Body;
    expect(body.status).toBe("failed");
    expect(body.checks.database.status).toBe("failed");
    expect(body.checks.storage.status).toBe("ok");
    expect(body.checks.queue.status).toBe("ok");
  });

  it("answers 503 for failed storage alone", async () => {
    const res = await withSecret({ BUCKET: brokenBucket });
    expect(res.status).toBe(503);
    const body = (await res.json()) as Body;
    expect(body.checks).toMatchObject({
      database: { status: "ok" },
      storage: { status: "failed" },
      queue: { status: "ok" },
    });
  });

  it("answers 503 for a missing queue alone, apart from a failed database", async () => {
    const res = await withSecret({ GENERATION_QUEUE: undefined });
    expect(res.status).toBe(503);
    const body = (await res.json()) as Body;
    expect(body.checks).toMatchObject({
      database: { status: "ok" },
      storage: { status: "ok" },
      queue: { status: "failed" },
    });
  });

  it("shows no secret, error text or setting name, in success or failure", async () => {
    for (const res of [await withSecret(), await withSecret({ DB: brokenDb, BUCKET: brokenBucket })]) {
      const text = await res.text();
      for (const hidden of [SECRET, PRIVATE, env.SESSION_SECRET, "READINESS_SECRET", "SESSION_SECRET"])
        expect(text).not.toContain(hidden);
      expect([...res.headers.values()].join("\n")).not.toContain(SECRET);
    }
  });
});

describe("what it leaves behind", () => {
  const count = async (table: string) =>
    (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())?.n;

  it("keeps the probe's own answers out of request telemetry, like the liveness check", async () => {
    expect((await withSecret()).status).toBe(200);
    // Storage is down but the database works, so anything recorded would show here.
    for (let i = 0; i < 3; i++) expect((await withSecret({ BUCKET: brokenBucket })).status).toBe(503);
    expect((await withSecret({}, "wrong")).status).toBe(401);
    expect(await count("request_rollups")).toBe(0);
    expect(await count("request_errors")).toBe(0);

    // An ordinary request is still recorded, so the check above is not vacuous.
    await app.fetch(new Request(`${TEST_ORIGIN}/api/no-such-route`), env as unknown as Env);
    await flushTelemetry();
    expect(await count("request_rollups")).toBe(1);
  });
});

describe("the checks themselves", () => {
  it("never send to the queue and read storage with a limit of one", async () => {
    let sent = 0;
    const limits: unknown[] = [];
    const queue = { send: async () => { sent++; }, sendBatch: async () => { sent++; } } as unknown as Env["GENERATION_QUEUE"];
    const bucket = {
      list: async (options: R2ListOptions) => { limits.push(options.limit); return { objects: [] }; },
    } as unknown as R2Bucket;
    const report = await checkReadiness({ DB: env.DB, BUCKET: bucket, GENERATION_QUEUE: queue });
    expect(report.status).toBe("ok");
    expect(sent).toBe(0);
    expect(limits).toEqual([1]);
  });

  it("give up on a dependency that does not answer in time, without holding up the others", async () => {
    const hung = { list: () => new Promise(() => {}) } as unknown as R2Bucket;
    const report = await checkReadiness({ DB: env.DB, BUCKET: hung, GENERATION_QUEUE: env.GENERATION_QUEUE }, 30);
    expect(report.status).toBe("failed");
    expect(report.checks.storage.status).toBe("failed");
    expect(report.checks.storage.durationMs).toBeLessThan(1000);
    expect(report.checks.database.status).toBe("ok");
    expect(report.checks.queue.status).toBe("ok");
  });

  it("compare the secret exactly, whatever its length", async () => {
    expect(await secretMatches(SECRET, SECRET)).toBe(true);
    for (const sent of [undefined, "", SECRET.slice(1), `${SECRET} `, "x".repeat(SECRET.length)])
      expect(await secretMatches(sent, SECRET), String(sent)).toBe(false);
  });
});
