/**
 * #1204: random histories against the credit ledger. Stripe events arrive late, twice, out of
 * order, at the same moment, and with a failing database, between jobs that reserve and settle.
 * What an account ends with must depend on what happened, not on how it was delivered.
 * All events are synthetic. A failure names its seed: run that one alone to repeat it.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { planMatrix } from "../../shared/plans";
import { creditPolicy } from "../services/credit-policy";
import { expireCredits, reconcileCredits } from "../services/credit-ledger";
import { reserveWorkspaceCredits, settleWorkspaceCredits } from "../services/workspace-credits";
import { registerUser, resetDatabase, sendStripeEvent, type TestUser } from "./helpers";

const M = 1_000_000, NOW = Math.floor(Date.now() / 1000), DAY = 86_400;

/** mulberry32: the same seed gives the same history. */
const random = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

beforeEach(async () => {
  await resetDatabase();
  vi.spyOn(console, "error").mockImplementation(() => {});
  creditPolicy.monthly = { lifetime: "period" };
  planMatrix.studio["credits.monthly"] = 100;
  creditPolicy.topUps = { packs: [{ id: "ten", credits: 10, amount: 1000, currency: "eur", priceId: "p" }], lifetime: "never", perDay: 99, maxBalanceCredits: 9999 };
});
afterEach(() => {
  creditPolicy.monthly = null; creditPolicy.topUps = null; planMatrix.studio["credits.monthly"] = null;
  vi.restoreAllMocks();
});

type Totals = { funded: number; spent: number; debt: number; lots: number; ledger: number; reserved: number };
const totals = (userId: string) => env.DB.prepare(`SELECT w.funded_microcredits AS funded, w.spent_microcredits AS spent, w.debt_microcredits AS debt,
    (SELECT COALESCE(SUM(remaining_microcredits), 0) FROM credit_lots WHERE user_id = w.user_id) AS lots,
    (SELECT COALESCE(SUM(microcredits), 0) FROM credit_ledger WHERE user_id = w.user_id) AS ledger,
    (SELECT COALESCE(SUM(cap_microcredits), 0) FROM workspace_credit_reservations WHERE user_id = w.user_id AND settlement_event_id IS NULL) AS reserved
  FROM workspace_credit_wallets w WHERE w.user_id = ?`).bind(userId).first<Totals>();

/** One statement of the write fails, as when the database is interrupted. */
async function interrupted<T>(table: string, work: () => Promise<T>): Promise<T> {
  await env.DB.prepare(`CREATE TRIGGER interruption BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'synthetic interruption'); END`).run();
  try { return await work(); } finally { await env.DB.prepare("DROP TRIGGER interruption").run(); }
}

async function play(seed: number, user: TestUser, expiring: boolean) {
  const next = random(seed), chance = (p: number) => next() < p, pick = (n: number) => Math.floor(next() * n);
  let n = 0;
  const event = (type: string, object: object) => ({ id: `evt_${seed}_${++n}`, object: "event", livemode: false, created: NOW, type, data: { object } });
  const queue: object[] = [];
  // What must be left when everything has arrived: worked out from the facts alone, in whole credits.
  let brought = 0;
  for (let p = 0; p < 5; p++) {
    const pi = `pi_${seed}_${p}`;
    if (expiring && chance(0.5)) {
      queue.push(event("invoice.paid", { id: `in_${seed}_${p}`, object: "invoice", customer: "cus_1", status: "paid", billing_reason: "subscription_cycle", amount_paid: 1000, currency: "eur",
        payment_intent: pi, subscription_details: { metadata: { userId: user.id } }, lines: { data: [{ price: { lookup_key: "studio" }, period: { end: NOW + (chance(0.5) ? -DAY : DAY) } }] } }));
    } else {
      brought += 10;
      queue.push(event("checkout.session.completed", { id: `cs_${pi}`, object: "checkout.session", mode: "payment", payment_status: "paid", payment_intent: pi, customer: "cus_1",
        client_reference_id: user.id, amount_subtotal: 1000, amount_total: 1000, currency: "eur", metadata: { userId: user.id, packId: "ten", purpose: "credit_top_up" } }));
    }
    if (chance(0.3)) {
      const dispute = { id: `dp_${pi}`, object: "dispute", amount: 1000, payment_intent: pi };
      const lost = chance(0.5);
      queue.push(event("charge.dispute.created", { ...dispute, status: "needs_response" }), event("charge.dispute.closed", { ...dispute, status: lost ? "lost" : "won" }));
      if (lost) brought -= 10;
    } else for (let r = 0; r < pick(3); r++) {
      const amount = 100 * (1 + pick(5)), refund = { id: `re_${pi}_${r}`, object: "refund", amount, payment_intent: pi };
      queue.push(event("refund.updated", { ...refund, status: "succeeded" }));
      if (chance(0.4)) queue.push(event("refund.failed", { ...refund, status: "failed" }));
      else brought -= amount / 100;
    }
  }
  const facts = [...queue];
  for (const body of facts) if (chance(0.3)) queue.push(body);
  const open: { job: string; cap: number }[] = [];
  let jobs = 0, spent = 0;

  const deliver = async (body: object) => { if ((await sendStripeEvent(body)).status !== 200) queue.push(body); };
  const take = () => queue.splice(pick(queue.length), 1)[0];
  const reserve = async () => {
    const job = `job-${seed}-${++jobs}`, cap = (1 + pick(6)) * M;
    if (await reserveWorkspaceCredits(env.DB, user.id, job, { id: "q", version: "v", capMicrocredits: cap }) === "reserved") open.push({ job, cap });
  };
  const settle = async (interrupt = false) => {
    if (!open.length) return;
    const { job, cap } = open.splice(pick(open.length), 1)[0], actual = chance(0.3) ? 0 : Math.floor(next() * cap);
    const once = () => settleWorkspaceCredits(env.DB, user.id, job, `${job}:end`, actual);
    if (interrupt) await interrupted("credit_ledger", () => expect(once()).rejects.toThrow(/interruption/));
    // The report arrives twice at once, as after a lost answer.
    expect((await Promise.all([once(), once()])).sort()).toEqual(["settled", "unchanged"]);
    spent += actual;
  };

  for (let step = 0; queue.length || open.length; step++) {
    expect(step, `seed ${seed} never settles`).toBeLessThan(400);
    if (queue.length && chance(0.15)) {
      const body = take();
      await interrupted(["credit_lots", "credit_postings", "stripe_events"][pick(3)], () => deliver(body));
    } else if (open.length && chance(0.1)) {
      await settle(true);
    } else {
      const together = Array.from({ length: 1 + pick(3) }, () => queue.length && chance(0.6) ? take() : null);
      await Promise.all(together.map((body) => (body ? deliver(body) : step < 60 && chance(0.6) ? reserve() : settle())));
    }
    if (expiring && chance(0.2)) await expireCredits(env.DB, chance(0.5) ? user.id : null).run();
    const now = await totals(user.id);
    if (!now) continue;
    const balance = now.funded - now.spent;
    expect([seed, step, now.ledger, now.lots - now.debt]).toEqual([seed, step, balance, balance]);
    // Below zero only as recorded debt.
    if (balance < 0) expect(now.debt).toBeGreaterThan(0);
  }
  return { brought: brought * M, spent, open: await totals(user.id) };
}

const SEEDS = Array.from({ length: 12 }, (_, i) => i + 1);

it.each(SEEDS)("ends with exactly what was bought, less refunds and use, however it arrived (seed %i)", async (seed) => {
  const user = await registerUser(`random-${seed}@example.test`);
  const { brought, spent, open } = await play(seed, user, false);
  expect(open).toMatchObject({ funded: brought, spent, ledger: brought - spent, reserved: 0 });
  expect((await reconcileCredits(env.DB)).differences).toEqual([]);
});

it.each(SEEDS)("stays in balance while credits also expire (seed %i)", async (seed) => {
  const user = await registerUser(`random-${seed}@example.test`);
  const { spent, open } = await play(100 + seed, user, true);
  expect(open).toMatchObject({ spent, reserved: 0 });
  expect((await reconcileCredits(env.DB)).differences).toEqual([]);
});
