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
import { adjustCredits } from "../services/admin/credits";
import { adminActor, ageReservations, fundWallet, googleSessionFor, json, makeSuperAdmin, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";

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

  it("keeps a job's credits when others expired before it was reserved", async () => {
    await credit(10, { sourceId: "january", expiresAt: NOW - 300 });
    await credit(5, { sourceId: "february", expiresAt: NOW - 60 });
    // Reserved between the two dates, so only February's can pay for it.
    await env.DB.prepare("INSERT INTO workspace_credit_reservations (user_id, job_id, quote_id, quote_version, cap_microcredits, created_at) VALUES (?, 'between', 'q', 'v', 5, ?)")
      .bind(user.id, NOW - 120).run();
    expect(await account()).toMatchObject({ available: 0, reserved: 5 });
    expect(await left()).toEqual({ january: 0, february: 5 });
    expect(await settle("between", 5)).toBe("settled");
    expect(await account()).toMatchObject({ available: 0, debt: 0, spent: 5 });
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

  it("refuses a replacement under any of its names, and keeps a settled reservation settled", async () => {
    await credit(10); await reserve("free", 5); await settle("free", 0); await reserve("open", 5);
    const release = `job:${user.id}:free`;
    const before = await env.DB.batch(["credit_ledger", "credit_postings", "workspace_credit_reservations", "workspace_credit_wallets"].map((t) => env.DB.prepare(`SELECT * FROM ${t}`)));
    const RESERVATION = "workspace_credit_reservations (user_id, job_id, quote_id, quote_version, cap_microcredits, settlement_event_id, settled_microcredits)";
    for (const [sql, ...args] of [
      ["INSERT OR REPLACE INTO credit_ledger (user_id, kind, microcredits, source_id, job_id, created_at) VALUES (?, 'settlement', -5, ?, 'free', 1)", user.id, release],
      ["INSERT OR REPLACE INTO credit_postings (id, ledger_seq, user_id, microcredits) SELECT id, ledger_seq, user_id, 1 FROM credit_postings LIMIT 1"],
      // Settles a new or an open reservation under an event that another one has.
      [`INSERT OR REPLACE INTO ${RESERVATION} VALUES (?, 'new', 'q', 'v', 5, 'free:end', 5)`, user.id],
      ["UPDATE OR REPLACE workspace_credit_reservations SET settlement_event_id = 'free:end', settled_microcredits = 5 WHERE job_id = 'open'"],
      ["UPDATE OR REPLACE workspace_credit_reservations SET job_id = 'free' WHERE job_id = 'open'"],
      ["UPDATE workspace_credit_reservations SET created_at = 1 WHERE job_id = 'open'"],
      ["INSERT OR REPLACE INTO workspace_credit_reservations (rowid, user_id, job_id, quote_id, quote_version, cap_microcredits) VALUES (1, ?, 'other', 'q', 'v', 5)", user.id],
      ["INSERT OR REPLACE INTO credit_disputes (rowid, id, user_id, payment_ref, status, opened_at) VALUES (1, 'dp', ?, 'p', 'open', 1)", user.id],
      ["UPDATE workspace_credit_reservations SET cap_microcredits = 1 WHERE job_id = 'open'"],
    ] as [string, ...string[]][]) await expect(env.DB.prepare(sql).bind(...args).run(), sql).rejects.toThrow(/append-only|cannot|no column named rowid/);
    // A repeat of a reservation is not an error; it changes nothing.
    await env.DB.prepare(`INSERT OR REPLACE INTO ${RESERVATION} VALUES (?, 'free', 'q', 'v', 5, NULL, NULL)`).bind(user.id).run();
    const after = await env.DB.batch(["credit_ledger", "credit_postings", "workspace_credit_reservations", "workspace_credit_wallets"].map((t) => env.DB.prepare(`SELECT * FROM ${t}`)));
    expect(after.map((r) => r.results)).toEqual(before.map((r) => r.results));
    expect(await reserve("free", 5)).toBe("finalized");
  });

  it("lets a dispute be decided once, and changes nothing else about it", async () => {
    await credit(10);
    const open = "INSERT INTO credit_disputes (id, user_id, payment_ref, status, opened_at) VALUES ('dp_1', ?, 'pi_1', 'open', 1)";
    await env.DB.prepare(open).bind(user.id).run();
    const refused = async (sql: string) => expect(env.DB.prepare(sql).run(), sql).rejects.toThrow(/dispute/);
    await refused("DELETE FROM credit_disputes");
    await refused("UPDATE credit_disputes SET user_id = 'someone-else'");
    await refused("UPDATE credit_disputes SET user_id = 'someone-else', status = 'won', closed_at = 2");
    await refused("INSERT OR REPLACE INTO credit_disputes SELECT id, user_id, payment_ref, 'won', opened_at, 2 FROM credit_disputes");
    expect(await reserve("job", 1)).toBe("frozen");
    await env.DB.prepare("UPDATE credit_disputes SET status = 'lost', closed_at = 2").run();
    await refused("UPDATE credit_disputes SET status = 'won'");
    await refused("UPDATE credit_disputes SET status = 'open', closed_at = NULL");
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

/**
 * Expiry dates pass while jobs are open. The expected lots come from a plain
 * model: lot by lot, keep what the jobs made before that lot expired still need.
 */
it.each([1, 2, 3, 4, 5, 6])("never expires what an open job was promised, and expires the rest (seed %i)", async (seed) => {
  const next = random(1000 + seed), pick = (max: number) => 1 + Math.floor(next() * max);
  let now = NOW;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now * 1000);
  try {
    const lots: { id: string; left: number; expires: number; made: number }[] = [];
    const open: { id: string; cap: number; at: number }[] = [];
    let held = 0;
    const order = () => lots.sort((a, b) => a.expires - b.expires || a.made - b.made || (a.id < b.id ? -1 : 1));
    const expire = () => {
      let kept = 0;
      for (const lot of order()) {
        if (lot.expires > now) break;
        const promised = open.filter((job) => job.at <= lot.expires).reduce((sum, job) => sum + job.cap, 0);
        lot.left = Math.min(lot.left, promised - kept);
        kept += lot.left;
      }
      held += kept > 0 ? 1 : 0;
    };
    for (let step = 0; step < 70; step++) {
      now += pick(20);
      const at = `seed ${seed} step ${step}`;
      switch (pick(5)) {
        case 1: case 2: {
          const amount = pick(20), id = `lot:${String(step).padStart(3, "0")}`, expires = now + pick(150);
          await env.DB.prepare(`INSERT INTO credit_ledger (user_id, kind, microcredits, source_id, expires_at, created_at) VALUES (?, 'monthly_grant', ?, ?, ?, ?)`)
            .bind(user.id, amount, id, expires, now).run();
          lots.push({ id, left: amount, expires, made: now });
          break;
        }
        case 3: case 4: {
          const cap = pick(12), id = `job:${step}`;
          expire();
          const free = lots.reduce((sum, lot) => sum + lot.left, 0) - open.reduce((sum, job) => sum + job.cap, 0);
          expect(await reserve(id, cap), at).toBe(!lots.length ? "unfunded" : free >= cap ? "reserved" : "insufficient");
          if (lots.length && free >= cap) open.push({ id, cap, at: now });
          break;
        }
        default: {
          const job = open.splice(Math.floor(next() * open.length), 1)[0];
          if (!job) break;
          const amount = next() < 0.5 ? job.cap : Math.floor(next() * (job.cap + 1));
          expect(await settle(job.id, amount), at).toBe("settled");
          let owed = amount;
          for (const lot of order()) { const take = Math.min(owed, lot.left); lot.left -= take; owed -= take; }
          expect(owed, `${at}: the job's credits were gone`).toBe(0);
        }
      }
      expire();
      const state = await creditAccount(env.DB, user.id);
      if (!state) continue;
      expect(await left(), at).toEqual(Object.fromEntries(lots.map((lot) => [lot.id, lot.left])));
      expect(state.debt, at).toBe(0);
      expect(await differences(), at).toEqual([]);
    }
    expect(held, "no credits were kept past their date, so this proved nothing").toBeGreaterThan(0);
  } finally { clock.mockRestore(); }
}, 30_000);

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
  expect(await env.DB.prepare("SELECT funded_microcredits - spent_microcredits AS n FROM workspace_credit_wallets").first("n")).toBe(4);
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
    await ageReservations(30 * DAY, "never-settled");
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

  it("names a lost dispute and its ledger row when one is without the other", async () => {
    await credit(10, { sourceId: "payment:pi_1" });
    const dispute = (id: string, status: string) => env.DB.prepare("INSERT INTO credit_disputes (id, user_id, payment_ref, status, opened_at, closed_at) VALUES (?, ?, 'pi_1', ?, 1, 2)").bind(id, user.id, status).run();
    await dispute("both", "lost"); await credit(-1, { kind: "dispute_lost", sourceId: "dispute:both" });
    expect(await differences()).toEqual([]);
    await dispute("alone", "lost");
    await dispute("won", "won"); await credit(-1, { kind: "dispute_lost", sourceId: "dispute:won" });
    expect(await differences()).toEqual([
      { check: "lost-dispute-without-ledger-row", count: 1, sample: ["alone"] },
      { check: "ledger-row-without-lost-dispute", count: 1, sample: ["dispute:won"] },
    ]);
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

  it("moves nothing once the admin's session has ended, even for a request already let in", async () => {
    creditPolicy.adjustmentLimitCredits = 10;
    const subject = "108500000000000000049", admin = await makeSuperAdmin(await registerUser("credit-admin@example.test"), subject);
    const actor = await adminActor(admin, subject), input = { userId: user.id, credits: 5, operationId: "adjust-operation-0002", reason: "Goodwill" };
    await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(admin.id).run();
    await expect(adjustCredits(env, actor, input)).rejects.toMatchObject({ status: 403 });
    expect(await creditAccount(env.DB, user.id)).toBeNull();
    // The same person, signed in again, still can.
    const again = await adminActor(await googleSessionFor(admin, subject), subject);
    expect(await adjustCredits(env, again, input)).toMatchObject({ repeated: false });
  });
});

it("does not read the settled history to make a reservation", async () => {
  await fundWallet(user.id, 1000);
  const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN SELECT ${openCaps("?")}`).bind(user.id).all<{ detail: string }>();
  expect(plan.results.map((r) => r.detail).join()).toContain("idx_workspace_credit_reservations_account_open");
});
