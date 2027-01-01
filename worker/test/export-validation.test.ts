// Results of separate checks (#1099). The checker here is synthetic: no tool runs in this file.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import app from "../index";
import { TEST_ORIGIN, json, requestAs } from "./helpers";
import { packageFixture, type PackageFixture } from "./package-fixture";
import type { RunnerManifest } from "../../shared/export/package-validation";
import type { packageValidation } from "../services/export/validation";

const SECRET = "synthetic-checker-secret-0123456789";
let f: PackageFixture;
beforeEach(async () => { f = await packageFixture(); env.EXPORT_VALIDATION_SECRET = SECRET; });
afterEach(() => { vi.restoreAllMocks(); delete env.EXPORT_VALIDATION_SECRET; });

const runner = (path: string, init: RequestInit = {}, secret = SECRET) => app.fetch(new Request(`${TEST_ORIGIN}/api/validation-runner/exports/${path}`, {
  ...init, headers: { ...(init.headers as Record<string, string>), Authorization: `Bearer ${secret}` },
}), env);
const ask = (id: string, as = f.user) => requestAs(as, `/api/exports/${id}/validation`, { method: "POST" });
const manifest = async (id: string) => (await (await runner(id)).json()) as RunnerManifest;
const report = (m: RunnerManifest, path: string, observed = 0, over: object = {}) => ({
  path, sha256: m.files.find((x) => x.path === path)!.sha256, packageSha256: m.packageSha256, tool: "Synthetic checker", toolVersion: "1.2.3",
  ranAt: "2026-01-02T03:04:05.000Z", checks: [{ name: "Errors", expected: 0, observed }], ...over,
});
const send = (id: string, body: object, secret?: string) => runner(`${id}/results`, json("POST", body), secret);
type Read = { available: boolean; request: object | null } & Awaited<ReturnType<typeof packageValidation>>;
const read = (id: string) => f.get<Read>(`/api/exports/${id}/validation`);
async function asked() {
  const id = await f.pack();
  expect((await ask(id)).status).toBe(202);
  return { id, m: await manifest(id) };
}

it("only a registered runner can send a result, and only for a package its owner asked about", async () => {
  const id = await f.pack(), secretless = async () => [(await ask(id)).status, (await runner(id)).status, (await send(id, {})).status];
  // Not asked yet: the right secret still reads nothing.
  expect([(await runner(id)).status, (await send(id, {})).status]).toEqual([404, 400]);
  expect((await ask(id, f.other)).status).toBe(404);
  expect((await ask(id)).status).toBe(202);
  const m = await manifest(id), good = report(m, m.files[0].path);
  expect(Object.keys(m).sort()).toEqual(["files", "packageId", "packageSha256"]);
  expect((await runner(id, {}, "wrong")).status).toBe(401);
  expect((await send(id, good, "wrong")).status).toBe(401);
  expect((await requestAs(f.user, `/api/validation-runner/exports/${id}/results`, json("POST", good))).status).toBe(401);
  for (const secret of [undefined, "", "short"]) {
    env.EXPORT_VALIDATION_SECRET = secret;
    expect(await secretless()).toEqual([503, 503, 503]);
  }
  env.EXPORT_VALIDATION_SECRET = SECRET;
  expect((await read(id)).results).toEqual([]);
  // The request ends by itself, and with the scene.
  await env.DB.prepare("UPDATE export_validation_requests SET expires_at = '2026-01-01T00:00:00.000Z'").run();
  expect((await send(id, good)).status).toBe(404);
  await ask(id);
  await requestAs(f.user, `/api/scenes/${f.scene.id}`, { method: "DELETE" });
  expect([(await runner(id)).status, (await send(id, good)).status]).toEqual([404, 404]);
  // An account on its way out gives nothing away, also with the request still open.
  await requestAs(f.user, `/api/deleted/scenes/${f.scene.id}/restore`, json("POST", {}));
  const other = await f.pack();
  expect((await ask(other)).status).toBe(202);
  expect((await runner(other)).status).toBe(200);
  await env.DB.prepare("INSERT INTO account_deletions (user_id, requested_at, delete_after) VALUES (?, '2026-01-01', '2999-01-01')").bind(f.user.id).run();
  expect((await runner(other)).status).toBe(404);
});

it("works out passed or failed itself, and keeps what was expected and seen", async () => {
  const { id, m } = await asked(), [first, second] = m.files.map((x) => x.path);
  expect((await send(id, { ...report(m, first), result: "passed" })).status).toBe(400);
  expect((await send(id, { ...report(m, first), checks: [] })).status).toBe(400);
  expect(await (await send(id, report(m, first))).json()).toMatchObject({ result: "passed" });
  expect((await read(id)).summary).toEqual({ state: "partial", required: m.files.length, passed: 1, tools: ["Synthetic checker 1.2.3"] });
  const bad = await send(id, report(m, second, 3)), made = (await bad.json()) as { id: string; result: string };
  expect([bad.status, made.result]).toEqual([201, "failed"]);
  const now = await read(id);
  expect(now.summary.state).toBe("failed");
  expect(now.results.find((r) => r.path === second)).toMatchObject({
    source: "tool", tool: "Synthetic checker", toolVersion: "1.2.3", result: "failed", ranAt: "2026-01-02T03:04:05.000Z", checks: [{ name: "Errors", expected: 0, observed: 3 }],
  });
  expect(await f.get(`/api/exports/${id}/validation/${made.id}`)).toMatchObject({ path: second, sha256: m.files[1].sha256 });
  // The same run sent again is one result; the same run with another answer is refused.
  expect((await send(id, report(m, second, 3))).status).toBe(201);
  expect((await send(id, report(m, second, 0))).status).toBe(409);
  expect((await read(id)).results).toHaveLength(2);
  // A later run replaces the earlier one of the same tool.
  expect((await send(id, report(m, second, 0, { ranAt: "2026-01-03T00:00:00.000Z" }))).status).toBe(201);
  expect((await read(id)).results.find((r) => r.path === second)!.result).toBe("passed");
  expect((await read(id)).summary.state).toBe("partial");
});

it("is validated only once every required file passed, in status and readiness too", async () => {
  const { id, m } = await asked(), needed = m.files.slice(0, 2).map((x) => x.path);
  await f.receipt(id, { requires: needed });
  await send(id, report(m, needed[0]));
  expect((await read(id)).summary).toMatchObject({ state: "partial", required: 2, passed: 1 });
  await send(id, report(m, needed[1]));
  const summary = { state: "validated", required: 2, passed: 2, tools: ["Synthetic checker 1.2.3"] };
  expect(await f.get(`/api/exports/${id}`)).toMatchObject({ validation: summary });
  expect(await f.get(`/api/exports/${id}/readiness`)).toMatchObject({ validation: summary });
  // Without the receipt, every file has to pass.
  await f.post(`/api/exports/${id}/receipts/1/revoke`, { reason: "Changed" });
  expect((await read(id)).summary).toMatchObject({ state: "partial", required: m.files.length });
});

it("does not show a result about bytes that were replaced", async () => {
  const { id, m } = await asked(), path = m.files[0].path, key = `${f.prefix(id)}${path}`;
  const other = "0".repeat(64);
  expect((await send(id, report(m, path, 0, { sha256: other }))).status).toBe(409);
  expect((await send(id, report(m, path, 0, { packageSha256: other }))).status).toBe(409);
  for (const x of m.files) await send(id, report(m, x.path));
  expect((await read(id)).summary.state).toBe("validated");
  // Same length, so only the digest can tell.
  const bytes = new Uint8Array(await (await env.BUCKET.get(key))!.arrayBuffer());
  bytes[bytes.length - 1] ^= 1;
  await env.BUCKET.put(key, bytes);
  expect(await read(id)).toMatchObject({ summary: { state: "not-yet", passed: 0, tools: [] }, results: [], lapsed: m.files.length });
  expect(await f.get(`/api/exports/${id}`)).toMatchObject({ validation: { state: "not-yet" } });
  expect((await send(id, report(m, path))).status).toBe(409);
});

describe("beside what a person typed", () => {
  it("an owner's claim says owner and never validates a package", async () => {
    const { id, m } = await asked();
    await f.receipt(id);
    const claim = { aspect: "geometry", files: m.files.map((x) => x.path), receiver: { application: "Synthetic viewer", version: "1", environment: "test" }, test: "Opened", result: "passed", observedLoss: "None", evidence: "software", reviewer: "Reviewer" };
    expect((await f.post(`/api/exports/${id}/receipts/1/claims`, { ...claim, source: "tool" })).status).toBe(400);
    expect((await f.post(`/api/exports/${id}/receipts/1/claims`, claim)).status).toBe(201);
    expect((await f.get<{ claims: object[] }>(`/api/exports/${id}/receipts/1`)).claims).toMatchObject([{ source: "owner" }]);
    expect(await read(id)).toMatchObject({ summary: { state: "not-yet" }, results: [] });
  });
});

it("reads an unchanged file's digest from the database", async () => {
  const id = await f.pack();
  await f.receipt(id);
  const get = vi.spyOn(env.BUCKET, "get");
  expect(await f.get(`/api/exports/${id}/receipts/1`)).toMatchObject({ state: "current" });
  expect(get.mock.calls.map(([key]) => key as string).filter((k) => !k.includes("/receipts/"))).toEqual([]);
});
