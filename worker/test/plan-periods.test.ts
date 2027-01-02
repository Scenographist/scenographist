/**
 * #1274, #1278, #1279, #1280: billing periods, use per day and period, the
 * grace period, cancelling, and plans given by an operator. Events are signed
 * with the test secret and every value is made up.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { planRules, type AccountEntitlements, type EntitlementKey, type PlanRefusal } from "../../shared/plans";
import { giveOverride, removeOverride } from "../services/admin/plans";
import { accountPlan } from "../services/entitlements";
import { registerAdapter } from "../services/adapters";
import { insertJob } from "../services/jobs";
import { overrideProvider } from "../services/providers";
import { adminActor, googleSessionFor, json, makeSuperAdmin, registerUser, request, requestAs, resetDatabase, setPlanValue, type TestUser } from "./helpers";
import { createScene, edit, primitive } from "./scene-fixtures";

const T = Date.UTC(2027, 0, 20, 12) / 1000, DAY = 86_400, CUSTOMER = "cus_synthetic_period", MONTH = 31 * DAY;
const undo: (() => unknown)[] = [];
const set: typeof setPlanValue = (...args) => { const back = setPlanValue(...args); undo.push(back); return back; };
let user: TestUser, n = 0, stripe: Record<string, unknown> | null;
const clock = (seconds: number) => vi.setSystemTime(seconds * 1000);

beforeEach(async () => {
  await resetDatabase();
  vi.useFakeTimers({ toFake: ["Date"] });
  clock(T);
  user = await registerUser("periods@example.test");
  stripe = null;
  vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    if (!stripe) throw new Error("unexpected outbound call");
    return Response.json({ has_more: false, data: [stripe] });
  });
});
afterEach(() => {
  while (undo.length) undo.pop()!();
  planRules.graceDays = null; planRules.overrideMaxDays = null;
  vi.useRealTimers(); vi.restoreAllMocks();
});

const subscription = (more: Record<string, unknown> = {}, lookup = "studio") => ({
  id: "sub_synthetic_period", customer: CUSTOMER, status: "active", metadata: { userId: user.id }, created: T - 100,
  current_period_start: T - 10 * DAY, current_period_end: T - 10 * DAY + MONTH, cancel_at_period_end: false, cancel_at: null,
  items: { data: [{ price: { id: "price_synthetic", lookup_key: lookup, product: "prod_synthetic" } }] }, ...more,
});
async function deliver(created: number, object: Record<string, unknown>, type = "customer.subscription.updated") {
  const body = JSON.stringify({ id: `evt_period_${++n}`, livemode: false, created, type, data: { object } }), at = Math.floor(Date.now() / 1000);
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode("whsec_test_secret"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${at}.${body}`));
  const res = await request("/api/stripe/webhook", { method: "POST", body,
    headers: { "stripe-signature": `t=${at},v1=${[...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("")}` } });
  return res.status;
}
const plan = async () => { const { plan, source, until, billing } = await accountPlan(env.DB, user.id); return { plan, source, until, billing }; };
const read = async (key: EntitlementKey) => {
  const body = (await (await requestAs(user, "/api/account/entitlements")).json()) as AccountEntitlements;
  return { ...body, one: body.entitlements.find((e) => e.key === key)! };
};
const iso = (seconds: number) => new Date(seconds * 1000).toISOString();

// ---- Billing periods and the grace period -----------------------------------

describe("the billing period", () => {
  it("is stored from the subscription, wherever this Stripe version puts it", async () => {
    expect(await plan()).toEqual({ plan: "concept", source: "free", until: null, billing: null });
    const start = T - 10 * DAY, end = start + MONTH;
    expect(await deliver(T, subscription())).toBe(200);
    expect(await plan()).toEqual({ plan: "studio", source: "subscription", until: null, billing: { start, end } });
    const { current_period_start: _s, current_period_end: _e, ...bare } = subscription();
    const items = { data: [{ price: { lookup_key: "studio" }, current_period_start: end, current_period_end: end + MONTH }] };
    expect(await deliver(T + 1, { ...bare, items })).toBe(200);
    expect((await plan()).billing).toEqual({ start: end, end: end + MONTH });
  });

  it("says when a cancelled plan ends, and stops saying it after a resume", async () => {
    const end = T - 10 * DAY + MONTH;
    await deliver(T, subscription({ cancel_at_period_end: true }));
    expect(await plan()).toMatchObject({ plan: "studio", until: end });
    expect(await read("project.count")).toMatchObject({ until: iso(end), period: { start: iso(end - MONTH), end: iso(end) } });
    await deliver(T + 1, subscription());
    expect(await plan()).toMatchObject({ plan: "studio", until: null });
    await deliver(T + 2, subscription({ cancel_at: T + DAY }));
    expect(await plan()).toMatchObject({ until: T + DAY });
    // Cancelled at once.
    await deliver(T + 3, subscription({ status: "canceled" }), "customer.subscription.deleted");
    expect(await plan()).toEqual({ plan: "concept", source: "free", until: null, billing: null });
  });

  it("ends a cancelled plan by its stored date when Stripe's own event never arrives", async () => {
    const end = T - 10 * DAY + MONTH;
    await deliver(T, subscription({ cancel_at_period_end: true }));
    clock(end + 3 * DAY - 1);
    expect(await plan()).toMatchObject({ plan: "studio", until: end });
    clock(end + 3 * DAY);
    expect(await plan()).toMatchObject({ plan: "concept", source: "free", until: null });
  });

  it("ends the same in either order, and reads Stripe when two events of one second disagree about the end", async () => {
    await deliver(T + 1, subscription({ cancel_at_period_end: true }));
    await deliver(T, subscription());
    expect(await plan()).toMatchObject({ until: T - 10 * DAY + MONTH });
    stripe = subscription();
    await deliver(T + 1, subscription());
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(await plan()).toMatchObject({ until: null });
  });

  it("fills in dates for a plan stored before they were recorded, without asking Stripe", async () => {
    await env.DB.prepare("UPDATE users SET subscription_tier = 'studio', subscription_status = 'active', subscription_event_at = ?, stripe_customer_id = ? WHERE id = ?").bind(T, CUSTOMER, user.id).run();
    expect(await deliver(T, subscription())).toBe(200);
    expect((await plan()).billing).not.toBeNull();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it("keeps the dates of an event that came before the account was linked", async () => {
    await deliver(T, subscription({ metadata: {}, cancel_at_period_end: true }));
    expect(await plan()).toMatchObject({ plan: "concept" });
    await deliver(T + 1, { customer: CUSTOMER, metadata: { userId: user.id } }, "checkout.session.completed");
    expect(await plan()).toMatchObject({ plan: "studio", until: T - 10 * DAY + MONTH, billing: { end: T - 10 * DAY + MONTH } });
  });
});

describe("a failed payment", () => {
  const late = (at: number) => deliver(at, subscription({ status: "past_due" }));

  it("ends the plan at once while no grace period is decided", async () => {
    await deliver(T, subscription());
    await late(T + 1);
    expect(await plan()).toMatchObject({ plan: "concept", source: "free" });
  });

  it("keeps the plan for the days decided, from the first failure, and then drops it without any job", async () => {
    planRules.graceDays = 3;
    await deliver(T, subscription({}, "production"));
    await deliver(T + 1, subscription({ status: "past_due" }, "production"));
    // Stripe tries again and fails again. The days do not start over.
    clock(T + DAY); await deliver(T + DAY, subscription({ status: "past_due" }, "production"));
    const ends = T + 1 + 3 * DAY;
    clock(ends - 1);
    expect(await plan()).toMatchObject({ plan: "production", source: "grace", until: ends });
    clock(ends);
    expect(await plan()).toMatchObject({ plan: "concept", source: "free", until: null });
    // Paid at last.
    await deliver(ends, subscription({}, "production"));
    expect(await plan()).toMatchObject({ plan: "production", source: "subscription" });
    // A later failure starts its own days.
    await deliver(ends + 1, subscription({ status: "past_due" }, "production"));
    expect(await plan()).toMatchObject({ source: "grace", until: ends + 1 + 3 * DAY });
  });

  it("tells the account once, however often Stripe tries again, and again after it was paid (#1093)", async () => {
    const notices = async (who = user) => (await (await requestAs(who, "/api/notifications")).json()) as { unread: number; notifications: Record<string, unknown>[] };
    const other = await registerUser("other-periods@example.test");
    await deliver(T, subscription());
    expect((await notices()).unread).toBe(0);
    await late(T + 1);
    await late(T + DAY);
    // Arrives late, from before the failure.
    await deliver(T, subscription());
    expect(await notices()).toMatchObject({ unread: 1, notifications: [{ kind: "invoice.payment_failed", text: "A payment did not go through", href: "/settings" }] });
    await deliver(T + 2 * DAY, subscription());
    expect((await notices()).unread).toBe(1);
    await late(T + 3 * DAY);
    expect((await notices()).unread).toBe(2);
    expect((await notices(other)).unread).toBe(0);
  });

  it("makes one notice when two deliveries of the failure race", async () => {
    await deliver(T, subscription());
    expect(await Promise.all([late(T + 1), late(T + 2)])).toEqual([200, 200]);
    expect((await env.DB.prepare("SELECT user_id, kind FROM notifications").all()).results).toEqual([{ user_id: user.id, kind: "invoice.payment_failed" }]);
  });

  it.each(["unpaid", "canceled", "incomplete", "paused"])("gives no grace to a subscription that is %s", async (status) => {
    planRules.graceDays = 3;
    await deliver(T, subscription());
    await deliver(T + 1, subscription({ status }));
    expect(await plan()).toMatchObject({ plan: "concept", source: "free" });
  });
});

// ---- Use per day and period -------------------------------------------------

describe("generations in a day and in a period", () => {
  let scene: string;
  const job = () => insertJob(env, { userId: user.id, sceneId: scene, objectId: "deck",
    request: { kind: "object", provider: "tripo", quality: "draft", userId: user.id, sceneId: scene, objectId: "deck", prompt: "Synthetic" } as never });
  const refused = async (work: Promise<unknown>) => (await work.then(() => null, (e) => ({ status: e.status, ...(e.details as PlanRefusal) })));
  beforeEach(async () => {
    const settings = env as unknown as Record<string, unknown>;
    settings.TRIPO_API_KEY = "synthetic"; undo.push(() => { settings.TRIPO_API_KEY = undefined; });
    undo.push(overrideProvider("tripo", { termsStatus: "confirmed", checkedOn: "2026-12-26", doc: "synthetic" }),
      registerAdapter({ kind: "object", provider: "tripo", secret: "TRIPO_API_KEY", start: async () => ({ taskId: "t", stage: "model", quality: "draft" }), poll: async () => ({ status: "running", progress: 1 }) } as never));
    vi.spyOn(env.GENERATION_QUEUE as unknown as Queue, "send").mockResolvedValue(undefined as never);
    scene = (await createScene(user)).id;
    expect((await edit(user, scene, [{ type: "add", object: primitive("platform", "deck") }])).status).toBe(200);
  });

  it("allows exactly the last one when several arrive together", async () => {
    set("concept", "jobs.day", 2); set("studio", "jobs.day", 50);
    const all = await Promise.all([job(), job(), job(), job()].map(refused));
    expect(all.filter((r) => r === null)).toHaveLength(2);
    expect(all.filter((r) => r !== null)).toEqual(Array(2).fill({
      status: 429, reason: "plan_limit", entitlement: "jobs.day", plan: "concept", limit: 2, used: 2, upgradeTo: "studio", resetsAt: "2027-01-21T00:00:00.000Z" }));
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM generation_jobs").first("n")).toBe(2);
    expect((await read("jobs.day")).one).toMatchObject({ limit: 2, used: 2, resetsAt: "2027-01-21T00:00:00.000Z" });
  });

  it("counts each job of a run, one request sent twice only once, and none of a run that does not fit", async () => {
    set("concept", "jobs.day", 3);
    const input = { userId: user.id, sceneId: scene, objectId: "deck", request: { kind: "object", provider: "tripo", quality: "draft", userId: user.id, sceneId: scene, objectId: "deck", prompt: "Synthetic" } as never };
    const twice = await Promise.allSettled([insertJob(env, { ...input, operation: "same" }), insertJob(env, { ...input, operation: "same" })]);
    expect(twice.some((r) => r.status === "fulfilled")).toBe(true);
    await insertJob(env, { ...input, operation: "same" });
    expect((await read("jobs.period")).one).toMatchObject({ used: 1 });
    const run = (prompt: string) => requestAs(user, `/api/scenes/${scene}/dress-all`, json("POST", { objects: ["deck", "second"].map((objectId) => ({ objectId, quality: "draft", provider: "tripo", prompt })) }));
    expect((await edit(user, scene, [{ type: "add", object: primitive("platform", "second", { position: { x: 5, y: 0.5, z: 0 } }) }])).status).toBe(200);
    expect((await run("Oak")).status).toBe(202);
    expect((await read("jobs.period")).one).toMatchObject({ used: 3 });
    const late = await run("Ash");
    expect(late.status).toBe(429);
    expect(((await late.json()) as { details: PlanRefusal }).details).toMatchObject({ reason: "plan_limit", entitlement: "jobs.day", limit: 3, used: 3 });
    expect((await read("jobs.period")).one).toMatchObject({ used: 3 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM generation_jobs").first("n")).toBe(3);
  });

  it("starts again at the second the day ends, with nothing running to reset it", async () => {
    set("concept", "jobs.day", 1);
    clock(Date.UTC(2027, 0, 20, 23, 59, 59) / 1000);
    expect(await refused(job())).toBeNull();
    expect(await refused(job())).toMatchObject({ entitlement: "jobs.day" });
    clock(Date.UTC(2027, 0, 21) / 1000);
    expect((await read("jobs.day")).one.used).toBe(0);
    expect(await refused(job())).toBeNull();
    // The month went on counting.
    expect((await read("jobs.period")).one).toMatchObject({ used: 2, resetsAt: "2027-02-01T00:00:00.000Z" });
  });

  it("follows the paid period, and a late renewal event changes nothing", async () => {
    const end = T - 10 * DAY + MONTH;
    await deliver(T, subscription());
    set("studio", "jobs.period", 1);
    expect(await refused(job())).toBeNull();
    clock(end - 1);
    expect(await refused(job())).toMatchObject({ entitlement: "jobs.period", used: 1, resetsAt: iso(end) });
    clock(end);
    expect(await refused(job())).toBeNull();
    // Stripe has not said when this period ends.
    expect(await refused(job())).toMatchObject({ used: 1, resetsAt: null });
    clock(end + 3600);
    await deliver(end + 3600, subscription({ current_period_start: end, current_period_end: end + MONTH }));
    expect(await refused(job())).toMatchObject({ used: 1, resetsAt: iso(end + MONTH) });
  });

  it("counts while nothing is decided, and stays counted when the job is deleted or fails", async () => {
    expect(await refused(job())).toBeNull();
    await env.DB.prepare("DELETE FROM generation_jobs WHERE user_id = ?").bind(user.id).run();
    expect((await read("jobs.day")).one).toMatchObject({ state: "undecided", limit: null, used: 1 });
    const other = await registerUser("periods-other@example.test");
    expect((await accountPlan(env.DB, other.id)).periods.day).toEqual({ start: Date.UTC(2027, 0, 20) / 1000, end: Date.UTC(2027, 0, 21) / 1000 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM usage_counters WHERE user_id = ?").bind(other.id).first("n")).toBe(0);
  });
});

// ---- Plans given by an operator ---------------------------------------------

describe("an operator's override", () => {
  let admin: TestUser;
  beforeEach(async () => { admin = await makeSuperAdmin(await registerUser("plan-admin@example.test"), "108500000000000000050"); });
  const give = (body: object, to = user.id) => requestAs(admin, `/api/admin/users/${to}/plan-overrides`, json("POST", { days: 7, reason: "Partner test", ...body }));
  const audits = async () => (await env.DB.prepare("SELECT action, outcome FROM admin_audit WHERE action LIKE '%-plan' ORDER BY rowid").all()).results.map((r) => `${r.action} ${r.outcome}`);

  it("is refused while no rule is approved", async () => {
    expect((await give({ plan: "studio" })).status).toBe(503);
    expect(await plan()).toMatchObject({ plan: "concept" });
  });

  it("applies above the subscription, survives its events, and ends by itself", async () => {
    planRules.overrideMaxDays = 30;
    expect((await give({ plan: "production" })).status).toBe(201);
    expect(await plan()).toMatchObject({ plan: "production", source: "override", until: T + 7 * DAY });
    await deliver(T + 1, subscription());
    expect(await plan()).toMatchObject({ plan: "production", source: "override" });
    expect(await env.DB.prepare("SELECT subscription_tier AS t FROM users WHERE id = ?").bind(user.id).first("t")).toBe("studio");
    clock(T + 7 * DAY);
    expect(await plan()).toMatchObject({ plan: "studio", source: "subscription" });
    expect(await audits()).toEqual(["admin.give-plan success"]);
  });

  it("never takes away what the person pays for, and brings no monthly credits", async () => {
    planRules.overrideMaxDays = 30;
    set("studio", "project.count", 5); set("production", "project.count", 50); set("production", "export.kinds", ["bim"]);
    set("studio", "credits.monthly", 200); set("production", "credits.monthly", 900);
    expect((await give({ plan: "studio" })).status).toBe(201);
    expect((await give({ entitlement: "project.count", value: 10 })).status).toBe(201);
    expect((await give({ entitlement: "export.kinds", value: ["stage"] })).status).toBe(201);
    expect(await plan()).toMatchObject({ plan: "studio", source: "override" });
    expect([(await read("project.count")).one.limit, (await read("credits.monthly")).one.limit]).toEqual([10, null]);
    // The person buys the larger plan while the gift still runs.
    await deliver(T + 1, subscription({}, "production"));
    expect(await plan()).toMatchObject({ plan: "production", source: "subscription", until: null });
    expect([(await read("project.count")).one.limit, (await read("credits.monthly")).one.limit]).toEqual([50, 900]);
    expect((await read("export.kinds")).one.included).toEqual(["bim", "stage"]);
    // A larger gift than the paid plan: the credits stay those of the invoice.
    await deliver(T + 2, subscription({}, "studio"));
    expect((await give({ plan: "production", days: 3 })).status).toBe(201);
    expect(await plan()).toMatchObject({ plan: "production", source: "override", until: T + 3 * DAY });
    expect((await read("credits.monthly")).one.limit).toBe(200);
    clock(T + 3 * DAY);
    expect(await plan()).toMatchObject({ plan: "studio", source: "subscription" });
  });

  it("can lift one value, shows it to the operator and the account, and can be removed", async () => {
    planRules.overrideMaxDays = 30;
    set("concept", "project.count", 1);
    const first = () => requestAs(user, "/api/projects", json("POST", { title: "P", category: "set-design", chatType: "concept" }));
    expect([(await first()).status, (await first()).status]).toEqual([201, 403]);
    const { override } = (await (await give({ entitlement: "project.count", value: 3 })).json()) as { override: { id: string } };
    expect((await first()).status).toBe(201);
    expect((await read("project.count")).one).toMatchObject({ limit: 3, used: 2 });
    const view = async () => (await (await requestAs(admin, `/api/admin/users/${user.id}/plan`)).json()) as { overrides: { active: boolean }[] };
    expect(await view()).toMatchObject({ subscription: { plan: "concept", status: null }, entitlements: { plan: "concept" }, overrides: [{ id: override.id, value: 3, active: true, grantedBy: admin.id }] });
    expect(JSON.stringify(await view())).not.toContain("periods@example.test");
    const remove = () => requestAs(admin, `/api/admin/users/${user.id}/plan-overrides/${override.id}/remove`, json("POST", { reason: "Test over" }));
    expect([(await remove()).status, (await remove()).status]).toEqual([200, 404]);
    expect((await first()).status).toBe(403);
    expect((await view()).overrides[0].active).toBe(false);
    expect(await audits()).toEqual(["admin.give-plan success", "admin.remove-plan success", "admin.remove-plan refused"]);
  });

  it("refuses its maker, unknown accounts, too many days, and values that mean nothing", async () => {
    planRules.overrideMaxDays = 30;
    const cases: [object, number, string?][] = [
      [{ plan: "studio" }, 409, admin.id], [{ plan: "studio" }, 404, "nobody"], [{ plan: "studio", days: 31 }, 409], [{ plan: "enterprise" }, 400], [{}, 400],
      [{ plan: "studio", entitlement: "project.count", value: 1 }, 400], [{ entitlement: "project.count" }, 400], [{ entitlement: "project.count", value: -1 }, 400],
      [{ entitlement: "team.seats", value: 5 }, 400], [{ entitlement: "export.kinds", value: ["dwg"] }, 400], [{ entitlement: "credits.monthly", value: 100 }, 400],
      [{ plan: "studio", days: 0 }, 400], [{ plan: "studio", reason: "" }, 400],
    ];
    for (const [body, status, to] of cases) expect((await give(body, to)).status, JSON.stringify(body)).toBe(status);
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM plan_overrides").first("n")).toBe(0);
    expect((await requestAs(user, `/api/admin/users/${user.id}/plan`)).status).toBeGreaterThanOrEqual(403);
  });

  it("changes nothing once the admin's session has ended, even for a request already let in", async () => {
    planRules.overrideMaxDays = 30;
    const subject = "108500000000000000050", input = { userId: user.id, plan: "studio", days: 7, reason: "Partner test" };
    const { id } = await giveOverride(env, await adminActor(admin, subject), input);
    const late = await adminActor(admin, subject), remove = { userId: user.id, overrideId: id, reason: "Test over" };
    await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?").bind(admin.id).run();
    await expect(giveOverride(env, late, input)).rejects.toMatchObject({ status: 403 });
    await expect(removeOverride(env, late, remove)).rejects.toMatchObject({ status: 403 });
    expect(await env.DB.prepare("SELECT COUNT(*) AS n, COUNT(removed_at) AS removed FROM plan_overrides").first()).toEqual({ n: 1, removed: 0 });
    // The same person, signed in again, still can.
    expect(await removeOverride(env, await adminActor(await googleSessionFor(admin, subject), subject), remove)).toMatchObject({ id });
  });
});

it("opens the billing portal with the pinned configuration only, and refuses a malformed one", async () => {
  const settings = env as unknown as Record<string, unknown>;
  await env.DB.prepare("UPDATE users SET stripe_customer_id = ? WHERE id = ?").bind(CUSTOMER, user.id).run();
  const bodies: string[] = [];
  vi.mocked(globalThis.fetch).mockImplementation(async (_url, init) => { bodies.push(String(init?.body)); return Response.json({ id: "bps_1", url: "https://billing.stripe.com/x" }); });
  const open = () => requestAs(user, "/api/stripe/portal", json("POST", {}));
  undo.push(() => { settings.STRIPE_PORTAL_CONFIGURATION = undefined; });
  expect((await open()).status).toBe(200);
  settings.STRIPE_PORTAL_CONFIGURATION = "bpc_Synthetic1";
  expect((await open()).status).toBe(200);
  settings.STRIPE_PORTAL_CONFIGURATION = "not-an-id";
  expect((await open()).status).toBe(503);
  expect(bodies.map((b) => new URLSearchParams(b).get("configuration"))).toEqual([null, "bpc_Synthetic1"]);
});
