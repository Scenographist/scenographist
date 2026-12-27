/**
 * The credit ledger (#1195, #1199, #1204). Amounts are synthetic; nothing here
 * suggests a price, an allowance or a lifetime.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { creditAccount, creditHistory, expireCredits, HISTORY_PAGE, openCaps, reconcileCredits, recordCredit, sweepCredits, type CreditEntry } from "../services/credit-ledger";
import { CREDIT_LOTS_LISTED, type CreditAccount, type CreditHistoryPage } from "../../shared/credit-account";
import { creditPolicy } from "../services/credit-policy";
import { reserveWorkspaceCredits, settleWorkspaceCredits } from "../services/workspace-credits";
import { fundWallet, json, makeSuperAdmin, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";

const NOW = Math.floor(Date.now() / 1000), DAY = 86_400;
let user: TestUser, n = 0;
const credit = (microcredits: number, extra: Partial<CreditEntry> = {}) =>
  recordCredit(env.DB, { userId: user.id, kind: "top_up", microcredits, sourceId: `event:${++n}`, ...extra });
const reserve = (jobId: string, capMicrocredits: number) => reserveWorkspaceCredits(env.DB, user.id, jobId, { id: "quote", version: "v1", capMicrocredits });
const settle = (jobId: string, amount: number) => settleWorkspaceCredits(env.DB, user.id, jobId, `${jobId}:end`, amount);
const account = async () => (await creditAccount(env.DB, user.id))!;
const left = async () => Object.fromEntries((await env.DB.prepare("SELECT id, remaining_microcredits AS n FROM credit_lots WHERE user_id = ? ORDER BY id").bind(user.id)
  .all<{ id: string; n: number }>()).results.map((lot) => [lot.id, lot.n]));
const kinds = async () => (await creditHistory(env.DB, user.id)).items.map((i) => [i.kind, i.microcredits]).reverse();
const differences = async () => (await reconcileCredits(env.DB)).differences;

beforeEach(async () => { await resetDatabase(); user = await registerUser("ledger@example.test"); });
afterEach(() => { creditPolicy.adjustmentLimitCredits = null; });

describe("lots", () => {
  it("records one event once, also when it arrives several times at once", async () => {
    const entry: CreditEntry = { userId: user.id, kind: "monthly_grant", microcredits: 50, sourceId: "invoice:in_1" };
    const written = await Promise.all([1, 2, 3].map(() => recordCredit(env.DB, entry)));
    expect(written.filter(Boolean)).toHaveLength(1);
    // The same event cannot pay another account either.
    const other = await registerUser("other-ledger@example.test");
    expect(await recordCredit(env.DB, { ...entry, userId: other.id })).toBe(false);
    expect(await creditAccount(env.DB, other.id)).toBeNull();
    expect(await account()).toMatchObject({ available: 50, debt: 0 });
    expect(await recordCredit(env.DB, { ...entry, userId: "nobody", sourceId: "invoice:in_2" })).toBe(false);
  });

  it("spends what expires first, then the oldest, and says what is left of each payment", async () => {
    await credit(10, { sourceId: "forever-old" });
    await credit(10, { sourceId: "later", expiresAt: NOW + 2 * DAY });
    await credit(10, { sourceId: "soon", expiresAt: NOW + DAY });
    expect(await reserve("job", 25)).toBe("reserved");
    expect(await settle("job", 24)).toBe("settled");
    expect(await left()).toEqual({ "forever-old": 6, later: 0, soon: 0 });
    expect(await account()).toMatchObject({ available: 6, reserved: 0, spent: 24, lots: [{ origin: "top_up", remaining: 6, expiresAt: null }] });
  });

  it("expires what is unused, once, with one row", async () => {
    await credit(10, { sourceId: "month", expiresAt: NOW - 1 });
    await credit(5, { sourceId: "kept" });
    await Promise.all([1, 2].map(() => expireCredits(env.DB, null).run()));
    expect(await left()).toEqual({ kept: 5, month: 0 });
    expect(await kinds()).toEqual([["top_up", 10], ["top_up", 5], ["expiry", -10]]);
    expect(await reserve("job", 6)).toBe("insufficient");
  });

  it("does not let new work use credits that expired before the sweep ran", async () => {
    await credit(10, { sourceId: "month", expiresAt: NOW - 1 });
    expect(await reserve("job", 1)).toBe("insufficient");
  });

  it("keeps a running job's credits over the end of the month, and expires the rest when it settles", async () => {
    await credit(10, { sourceId: "month", expiresAt: NOW - 60 });
    // Reserved before the month ended; the job is still running.
    await env.DB.prepare("INSERT INTO workspace_credit_reservations (user_id, job_id, quote_id, quote_version, cap_microcredits, created_at) VALUES (?, 'long', 'q', 'v', 7, ?)")
      .bind(user.id, NOW - 120).run();
    await credit(10, { sourceId: "next-month", expiresAt: NOW + 30 * DAY });
    // 3 unused ones expire; the job's 7 stay, and the new month is untouched.
    expect(await account()).toMatchObject({ available: 10, reserved: 7 });
    expect(await left()).toEqual({ month: 7, "next-month": 10 });
    await settle("long", 4);
    expect(await account()).toMatchObject({ available: 10, reserved: 0, spent: 4 });
    expect(await kinds()).toEqual([["top_up", 10], ["top_up", 10], ["expiry", -3], ["settlement", -4], ["expiry", -3]]);
    expect(await differences()).toEqual([]);
  });

  it("records spent credits that are taken back as debt, refuses new work, and lets new credits pay it", async () => {
    await credit(10, { sourceId: "paid" });
    await reserve("job", 8); await settle("job", 8);
    await credit(-10, { kind: "refund", lotId: "paid" });
    expect(await account()).toMatchObject({ available: 0, debt: 8, lots: [] });
    expect(await reserve("next", 1)).toBe("debt");
    await credit(5);
    expect(await account()).toMatchObject({ available: 0, debt: 3 });
    await credit(5);
    expect(await account()).toMatchObject({ available: 2, debt: 0 });
    expect(await reserve("next", 2)).toBe("reserved");
    expect(await differences()).toEqual([]);
  });

  it("takes a refund from its own payment first", async () => {
    await credit(10, { sourceId: "a", expiresAt: NOW + DAY }); await credit(10, { sourceId: "b" });
    await credit(-6, { kind: "refund", lotId: "b" });
    expect(await left()).toEqual({ a: 10, b: 4 });
  });

  it("stops new paid work while a payment is disputed", async () => {
    await credit(10);
    await env.DB.prepare("INSERT INTO credit_disputes (id, user_id, payment_ref, status, opened_at) VALUES ('dp_1', ?, 'pi_1', 'open', ?)").bind(user.id, NOW).run();
    expect(await reserve("job", 1)).toBe("frozen");
    expect(await account()).toMatchObject({ frozen: true, available: 10 });
    await env.DB.prepare("UPDATE credit_disputes SET status = 'won', closed_at = ? WHERE id = 'dp_1'").bind(NOW).run();
    expect(await reserve("job", 1)).toBe("reserved");
  });
});

describe("the record", () => {
  it("cannot be changed, replaced or deleted", async () => {
    await credit(10); await reserve("job", 5); await settle("job", 5);
    for (const sql of [
      "UPDATE credit_ledger SET microcredits = 99", "DELETE FROM credit_ledger",
      "INSERT OR REPLACE INTO credit_ledger (seq, user_id, kind, microcredits, source_id, created_at) SELECT seq, user_id, kind, 99, 'x', 1 FROM credit_ledger LIMIT 1",
      "UPDATE credit_postings SET microcredits = 1", "DELETE FROM credit_postings",
      "UPDATE workspace_credit_reservations SET settled_microcredits = 0", "DELETE FROM workspace_credit_reservations",
    ]) await expect(env.DB.prepare(sql).run(), sql).rejects.toThrow(/append-only|permanent|cannot change/);
    expect(await account()).toMatchObject({ available: 5, spent: 5 });
  });

  it("outlives the account, under its opaque id only", async () => {
    await credit(10); await reserve("job", 5); await settle("job", 5); await reserve("open", 2);
    await env.DB.prepare("DELETE FROM sessions").run();
    await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(user.id).run();
    for (const table of ["credit_ledger", "credit_lots", "credit_postings", "workspace_credit_reservations", "workspace_credit_wallets"])
      expect(await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`).bind(user.id).first("n"), table).toBeGreaterThan(0);
    const { results } = await env.DB.prepare("SELECT * FROM credit_ledger").all();
    expect(JSON.stringify(results)).not.toContain("example.test");
  });

  it("answers what the screens read: the shared types and the most amounts listed", async () => {
    for (let i = 0; i <= CREDIT_LOTS_LISTED; i++) await credit(1);
    const balance: CreditAccount = { status: "funded", unit: "microcredits", ...await account() };
    const history: CreditHistoryPage = await creditHistory(env.DB, user.id);
    expect(balance).toMatchObject({ available: CREDIT_LOTS_LISTED + 1, debt: 0, frozen: false });
    expect(balance.lots).toHaveLength(CREDIT_LOTS_LISTED);
    expect(history.nextBefore).toBe(history.items.at(-1)!.id);
  });

  it("pages through the history, newest first, for its owner only", async () => {
    for (let i = 0; i < HISTORY_PAGE + 3; i++) await credit(i + 1);
    const get = async (who: TestUser, query = "") => (await requestAs(who, `/api/billing/credits/history${query}`)).json() as Promise<{ items: { id: number; microcredits: number }[]; nextBefore: number | null }>;
    const first = await get(user);
    const rest = await get(user, `?before=${first.nextBefore}`);
    expect([...first.items, ...rest.items].map((i) => i.microcredits)).toEqual(Array.from({ length: HISTORY_PAGE + 3 }, (_, i) => HISTORY_PAGE + 3 - i));
    expect(rest.nextBefore).toBeNull();
    expect((await get(await registerUser("reader-ledger@example.test"))).items).toEqual([]);
    expect((await requestAs(user, "/api/billing/credits/history?before=x")).status).toBe(400);
  });
});

/** A repeatable random source: a failure prints its seed. */
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

it.each([1, 2, 3, 4])("keeps every total true through a random sequence (seed %i)", async (seed) => {
  const next = random(seed), pick = (max: number) => 1 + Math.floor(next() * max);
  const open: { id: string; cap: number }[] = [], lots: { id: string; left: number }[] = [];
  let balance = 0, spent = 0, wallet = false;
  for (let step = 0; step < 60; step++) {
    const reserved = open.reduce((sum, job) => sum + job.cap, 0);
    switch (pick(6)) {
      case 1: case 2: {
        const amount = pick(40), id = `lot:${seed}:${step}`;
        expect(await credit(amount, { sourceId: id, expiresAt: next() < 0.4 ? NOW + pick(9) * DAY : null })).toBe(true);
        balance += amount; wallet = true; lots.push({ id, left: amount });
        break;
      }
      case 3: case 4: {
        const cap = pick(30), id = `job:${step}`;
        const expected = !wallet ? "unfunded" : balance < 0 ? "debt" : balance - reserved >= cap ? "reserved" : "insufficient";
        expect(await reserve(id, cap), `seed ${seed} step ${step}`).toBe(expected);
        if (expected === "reserved") open.push({ id, cap });
        break;
      }
      case 5: {
        const job = open.splice(Math.floor(next() * open.length), 1)[0];
        if (!job) break;
        const amount = Math.floor(next() * (job.cap + 1));
        const results = await Promise.all([settle(job.id, amount), settle(job.id, amount)]);
        expect(results.sort()).toEqual(["settled", "unchanged"]);
        balance -= amount; spent += amount;
        break;
      }
      default: {
        // Refund a payment nobody refunded yet, in full.
        const lot = lots.splice(Math.floor(next() * lots.length), 1)[0];
        if (!lot) break;
        const refund: CreditEntry = { userId: user.id, kind: "refund", microcredits: -lot.left, sourceId: `refund:${lot.id}`, lotId: lot.id };
        expect((await Promise.all([recordCredit(env.DB, refund), recordCredit(env.DB, refund)])).filter(Boolean)).toHaveLength(1);
        balance -= lot.left;
      }
    }
    const now = await creditAccount(env.DB, user.id);
    const holds = open.reduce((sum, job) => sum + job.cap, 0);
    if (now) expect(now, `seed ${seed} step ${step}`).toMatchObject({ available: Math.max(0, balance - holds), debt: Math.max(0, -balance), reserved: holds, spent });
    expect(await differences(), `seed ${seed} step ${step}`).toEqual([]);
  }
  const sum = await env.DB.prepare("SELECT SUM(microcredits) AS n FROM credit_ledger").first("n");
  const posted = await env.DB.prepare("SELECT SUM(microcredits) AS n FROM credit_postings").first("n");
  expect([sum, posted]).toEqual([balance, balance]);
}, 20_000);

it("never spends the same credits twice in a race of top-up, reserve, refund and expiry", async () => {
  await credit(10, { sourceId: "base" });
  await credit(5, { sourceId: "old", expiresAt: NOW - 1 });
  const results = await Promise.all([
    ...Array.from({ length: 6 }, (_, i) => reserve(`race-${i}`, 4)),
    credit(4, { sourceId: "topup" }), credit(4, { sourceId: "topup" }),
    credit(-10, { kind: "refund", lotId: "base", sourceId: "refund" }), expireCredits(env.DB, null).run().then(() => null),
  ]);
  const reserved = results.filter((r) => r === "reserved").length;
  const now = await account();
  expect(now.reserved).toBe(reserved * 4);
  expect(reserved).toBeLessThanOrEqual(3);
  expect(await env.DB.prepare("SELECT funded_microcredits - settled_microcredits AS n FROM workspace_credit_wallets").first("n")).toBe(4);
  expect(await differences()).toEqual([]);
});

describe("reconciliation", () => {
  it("says nothing about a clean account and names each seeded difference, without correcting it", async () => {
    await credit(100); await reserve("good", 10); await settle("good", 10);
    expect(await differences()).toEqual([]);
    const job = (id: string, status: string, finished = "2026-01-01T00:00:00.000Z") => env.DB.prepare(
      "INSERT INTO generation_jobs (id, user_id, kind, prompt, status, finished_at) VALUES (?, ?, 'object', 'Fixture', ?, ?)").bind(id, user.id, status, finished).run();
    await job("failed-but-charged", "failed"); await reserve("failed-but-charged", 1); await settle("failed-but-charged", 1);
    await job("never-settled", "succeeded"); await reserve("never-settled", 1);
    await env.DB.prepare("UPDATE workspace_credit_reservations SET created_at = 1 WHERE job_id = 'never-settled'").run();
    await env.DB.prepare("UPDATE workspace_credit_wallets SET funded_microcredits = funded_microcredits + 1").run();
    const found = await differences();
    expect(found).toEqual([
      { check: "wallet-differs-from-ledger", count: 1, sample: [user.id] },
      { check: "lots-differ-from-wallet", count: 1, sample: [user.id] },
      { check: "charged-job-did-not-succeed", count: 1, sample: [`${user.id} failed-but-charged`] },
      { check: "finished-job-not-settled", count: 1, sample: [`${user.id} never-settled`] },
      { check: "reserved-for-over-a-day", count: 1, sample: [`${user.id} never-settled`] },
    ]);
    expect(await differences()).toEqual(found);
  });

  it("runs once a day and logs names and counts, never an account", async () => {
    await credit(1);
    await env.DB.prepare("UPDATE workspace_credit_wallets SET funded_microcredits = 5").run();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await sweepCredits(env.DB, Date.parse("2026-12-26T04:00:00Z"))).toBeNull();
    expect(log).not.toHaveBeenCalled();
    await sweepCredits(env.DB, Date.parse("2026-12-26T03:00:00Z"));
    expect(log.mock.calls).toContainEqual(["Credit reconciliation: wallet-differs-from-ledger", { count: 1 }]);
    expect(JSON.stringify(log.mock.calls)).not.toContain(user.id);
    log.mockRestore();
  });
});

describe("an admin's adjustment", () => {
  const adjust = (admin: TestUser, body: object) => requestAs(admin, "/api/admin/credits/adjust", json("POST", { userId: user.id, credits: 5, operationId: "adjust-operation-0001", reason: "Goodwill for an outage", ...body }));

  it("is refused while no limit is approved", async () => {
    const admin = await makeSuperAdmin(await registerUser("credit-admin@example.test"), "108500000000000000049");
    expect((await adjust(admin, {})).status).toBe(503);
    expect(await creditAccount(env.DB, user.id)).toBeNull();
  });

  it("happens once, is audited, stays within the limit and the unused credits, and never helps its maker", async () => {
    creditPolicy.adjustmentLimitCredits = 10;
    const admin = await makeSuperAdmin(await registerUser("credit-admin@example.test"), "108500000000000000049");
    const both = await Promise.all([adjust(admin, {}), adjust(admin, {})]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect((await Promise.all(both.map((r) => r.json() as Promise<{ adjusted: { repeated: boolean } }>))).map((b) => b.adjusted.repeated).sort()).toEqual([false, true]);
    expect((await account()).available).toBe(5_000_000);
    const refuse = async (body: object, status: number) => expect((await adjust(admin, { operationId: `adjust-${crypto.randomUUID()}`, ...body })).status, JSON.stringify(body)).toBe(status);
    await refuse({ credits: 11 }, 409);
    await refuse({ credits: -6 }, 409);
    await refuse({ credits: 0 }, 400);
    await refuse({ credits: 0.5 }, 400);
    await refuse({ userId: admin.id }, 409);
    await refuse({ userId: "nobody" }, 404);
    await refuse({ reason: "" }, 400);
    await refuse({ operationId: "adjust-operation-0001", credits: 4 }, 409);
    await reserve("holding", 3_000_000);
    await refuse({ credits: -3 }, 409);
    await refuse({ credits: -2 }, 200);
    expect(await account()).toMatchObject({ available: 0, reserved: 3_000_000 });
    const audit = await env.DB.prepare("SELECT outcome, COUNT(*) AS n FROM admin_audit WHERE action = 'admin.adjust-credits' GROUP BY outcome ORDER BY outcome").all();
    expect(audit.results).toEqual([{ outcome: "refused", n: 5 }, { outcome: "success", n: 2 }]);
    expect(await (await requestAs(admin, "/api/admin/credits/reconciliation")).json()).toMatchObject({ differences: [] });
  });
});

it("does not read the settled history to make a reservation", async () => {
  await fundWallet(user.id, 1000);
  const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN SELECT ${openCaps("?")}`).bind(user.id).all<{ detail: string }>();
  expect(plan.results.map((r) => r.detail).join()).toContain("idx_workspace_credit_reservations_account_open");
});
