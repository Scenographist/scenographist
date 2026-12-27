/** docs/contracts/account.md: the fields the interface reads. Adding one is fine; removing or renaming one fails here. */
import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import contract from "../../docs/contracts/account.md?raw";
import { planRules } from "../../shared/plans";
import { fundWallet, json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene } from "./scene-fixtures";

let user: TestUser;
beforeEach(async () => { await resetDatabase(); user = await registerUser("contract@example.test"); });
const read = async (path: string) => { const res = await requestAs(user, path); expect([path, res.status]).toEqual([path, 200]); return (await res.json()) as any; };

const ANSWERS: Record<string, string[]> = {
  "/api/account/entitlements": ["plan", "name", "source", "until", "period", "entitlements"],
  "/api/billing/status": ["tier", "status", "pendingCheckout"],
  "/api/billing/credits": ["status", "unit", "available", "reserved", "spent"],
  "/api/billing/credits/history": ["unit", "items", "nextBefore"],
  "/api/billing/credits/statement?month=2026-01": ["month", "ended", "unit", "opening", "closing", "movements", "work"],
  "/api/billing/credits/top-ups": ["offered", "reason", "packs", "expiresAfterDays"],
  "/api/pricing": ["fixed", "metered"],
  "/api/capabilities": ["capabilities"],
  "/api/account/storage": ["usedBytes", "uploadingBytes", "limitBytes", "byCategory", "asOf"],
  "/api/account/export": ["asOf", "records", "files"],
  "/api/account/deletion": ["available", "reason", "graceDays", "confirmWith", "unusedCredits", "pending"],
};

it.each(Object.entries(ANSWERS))("%s has its fields, and is in the guide", async (path, fields) => {
  const answer = await read(path);
  for (const field of fields) expect([field, field in answer]).toEqual([field, true]);
  expect(contract).toContain(path.split("?")[0]);
});

it("says unknown and undecided as null, never as zero", async () => {
  expect(await read("/api/billing/credits")).toEqual({ status: "unfunded", unit: "microcredits", available: null, reserved: null, spent: null });
  expect(await read("/api/account/storage")).toMatchObject({ usedBytes: 0, limitBytes: null });
  expect(await read("/api/account/deletion")).toMatchObject({ available: false, reason: "not_configured", graceDays: null, pending: null });
  expect(await read("/api/billing/credits/top-ups")).toMatchObject({ offered: false, reason: "price_missing", packs: [] });
  const { entitlements } = await read("/api/account/entitlements");
  expect(entitlements.length).toBeGreaterThan(10);
  for (const e of entitlements) {
    for (const field of ["key", "label", "state", "limit", "used", "resetsAt", "text"]) expect(e).toHaveProperty(field);
    if (e.state === "undecided") expect([e.key, e.limit, e.text]).toEqual([e.key, null, null]);
  }
});

it("lists what a funded account holds, its history, its tokens and the charge of a job", async () => {
  await fundWallet(user.id, 5_000_000);
  expect(await read("/api/billing/credits")).toMatchObject({ status: "funded", available: 5_000_000, reserved: 0, spent: 0, held: { count: 0, items: [] } });
  const { items } = await read("/api/billing/credits/history");
  expect(Object.keys(items[0]).sort()).toEqual(["at", "expiresAt", "id", "jobId", "kind", "microcredits"]);
  expect((await requestAs(user, "/api/tokens", json("POST", { label: "x", clientKind: "other", allowSpending: true, spendLimitDay: 5 }))).status).toBe(201);
  expect(await read("/api/tokens")).toMatchObject([{ allowSpending: true, spendLimitTotal: null, spendLimitDay: 5, spentByToken: 0 }]);
  const { id: sceneId, projectId } = await createScene(user), at = new Date().toISOString();
  await env.DB.prepare("INSERT INTO generation_jobs (id, user_id, project_id, scene_id, status, prompt, created_at) VALUES ('j1', ?, ?, ?, 'failed', 'x', ?)").bind(user.id, projectId, sceneId, at).run();
  const charge = { state: "none", credits: null, reason: null };
  expect(await read("/api/generate/jobs/j1/detail")).toMatchObject({ charge });
  expect((await read("/api/jobs/tree")).scenes[0].jobs).toMatchObject([{ id: "j1", charge }]);
  await env.BUCKET.put(`users/${user.id}/models/a.glb`, "abc");
  expect(await read("/api/account/export")).toMatchObject({ records: { url: expect.stringMatching(/^\/api\//) }, files: [{ url: expect.stringMatching(/^\/api\//), files: 1, bytes: 3 }] });
});

it("names a failed payment, and a renewal that did not come back after a deletion was cancelled", async () => {
  const at = Math.floor(Date.now() / 1000);
  planRules.graceDays = 3;
  try {
    await env.DB.prepare("UPDATE users SET subscription_status = 'past_due', past_due_since = ?, past_due_tier = 'studio' WHERE id = ?").bind(at, user.id).run();
    expect(await read("/api/account/entitlements")).toMatchObject({ plan: "studio", source: "grace", until: new Date((at + 3 * 86_400) * 1000).toISOString() });
  } finally { planRules.graceDays = null; }
  await env.DB.prepare("INSERT INTO account_deletions (user_id, requested_at, delete_after, stopped_subscriptions) VALUES (?, ?, '9999-01-01', '{\"ids\":[\"sub_1\"],\"done\":true}')").bind(user.id, new Date().toISOString()).run();
  const res = await requestAs(user, "/api/account/deletion/cancel", json("POST", {}));
  expect([res.status, await res.json()]).toEqual([200, { subscription: "ends" }]);
});
