/**
 * Deleting an account (#1116, #1117), with synthetic accounts and a stand-in for
 * Stripe. The waiting period used here is made up; the owner has not chosen one.
 */
import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accountPolicy } from "../../shared/account-policy";
import { generateToken, hashToken } from "../auth/session";
import { checkoutRoot, estimateRoot, userRoot } from "../lib/storage-keys";
import { quarantinePrefix } from "../services/project-quarantine";
import { recordCredit } from "../services/credit-ledger";
import { deletionStatus, sweepAccountDeletions } from "../services/account-deletion";
import { WorkSessions } from "../services/sessions";
import { startJob, type GenerationMessage } from "../queue";
import { json, makeSuperAdmin, registerUser, request, requestAs, resetDatabase, sendStripeEvent, type TestUser } from "./helpers";
import { createScene } from "./scene-fixtures";

const DAY = 86_400_000, PASSWORD = "correct-horse-battery";
const settings = env as unknown as Record<string, string | undefined>;
let user: TestUser, sceneId: string, projectId: string;
const ask = (who = user, body: object = { confirm: "delete my account", password: PASSWORD }) => requestAs(who, "/api/account/deletion", json("POST", body));
const signIn = async (email = "leaving@example.test"): Promise<TestUser> => {
  const res = await request("/api/auth/login", json("POST", { email, password: PASSWORD }));
  expect(res.status).toBe(200);
  return { ...user, cookie: res.headers.get("Set-Cookie")!.split(";")[0] };
};
const sweep = (days: number) => sweepAccountDeletions(env, Date.now() + days * DAY);
const row = () => env.DB.prepare("SELECT stage, stopped_subscriptions, finished_at FROM account_deletions WHERE user_id = ?").bind(user.id).first<{ stage: string; stopped_subscriptions: string | null; finished_at: string | null }>();
const reason = async (res: Response) => ((await res.json()) as { details?: { reason?: string } }).details?.reason;

/** Stripe with one subscription of this account. */
function stripe(subscription: { status?: string; cancel_at_period_end?: boolean } = {}) {
  const calls: string[] = [], state = { id: "sub_1", status: "active", customer: "cus_1", cancel_at_period_end: false, items: { data: [] }, ...subscription };
  const control = { calls, state, down: false };
  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET", path = new URL(url).pathname.replace("/v1", "");
    if (control.down) return new Response("{}", { status: 500 });
    if (method !== "GET") calls.push(`${method} ${path}${init.body ? ` ${init.body}` : ""}`);
    if (method === "POST") state.cancel_at_period_end = String(init.body).endsWith("true");
    if (method === "DELETE") state.status = "canceled";
    return Response.json(method === "GET" ? { data: [state], has_more: false } : state);
  }));
  settings.STRIPE_SECRET_KEY = "sk_test_fixture";
  return control;
}
const subscribe = () => env.DB.prepare("UPDATE users SET stripe_customer_id = 'cus_1', subscription_tier = 'studio' WHERE id = ?").bind(user.id).run();

beforeEach(async () => {
  await resetDatabase();
  await env.DB.prepare("DELETE FROM account_deletions").run();
  accountPolicy.deletionGraceDays = 14;
  user = await registerUser("leaving@example.test", PASSWORD);
  ({ id: sceneId, projectId } = await createScene(user));
});
afterEach(() => { accountPolicy.deletionGraceDays = null; delete settings.STRIPE_SECRET_KEY; vi.unstubAllGlobals(); });

describe("asking", () => {
  it("is refused while the owner has chosen no waiting period, with nothing changed", async () => {
    for (const days of [null, 0, -1, 1.5, 1000]) {
      accountPolicy.deletionGraceDays = days;
      expect((await ask()).status).toBe(503);
      expect(await (await requestAs(user, "/api/account/deletion")).json()).toMatchObject({ available: false, reason: "not_configured", pending: null });
    }
    expect(await row()).toBeNull();
    expect((await requestAs(user, `/api/scenes/${sceneId}`)).status).toBe(200);
  });

  it("needs the exact words and the right password", async () => {
    expect((await ask(user, { password: PASSWORD })).status).toBe(400);
    expect(await reason(await ask(user, { confirm: "delete my account" }))).toBe("password_required");
    expect(await reason(await ask(user, { confirm: "delete my account", password: "wrong-password-1" }))).toBe("password_wrong");
    expect(await row()).toBeNull();
  });

  it("needs a recent sign-in when the account has no password", async () => {
    await env.DB.prepare("UPDATE users SET password_hash = NULL, google_id = 'g-1' WHERE id = ?").bind(user.id).run();
    await env.DB.prepare("UPDATE sessions SET expires_at = expires_at - 3600 WHERE user_id = ?").bind(user.id).run();
    expect(await reason(await ask(user, { confirm: "delete my account" }))).toBe("sign_in_again");
    await env.DB.prepare("UPDATE sessions SET expires_at = expires_at + 3600 WHERE user_id = ?").bind(user.id).run();
    expect((await ask(user, { confirm: "delete my account" })).status).toBe(202);
  });

  it("is refused for anyone the permanent admin record names", async () => {
    const admin = await makeSuperAdmin(await registerUser("leaving-admin@example.test", PASSWORD), "108500000000000000077");
    expect(await reason(await ask(admin))).toBe("admin_record");
    expect((await deletionStatus(env, admin.id)).reason).toBe("admin_record");
  });

  it("ends every kind of access at once, and leaves another account alone", async () => {
    const other = await registerUser("staying@example.test", PASSWORD);
    const secondDevice = await signIn(), bearer = generateToken(), at = new Date().toISOString();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO api_tokens (id, user_id, token_hash, label, client_kind, created_at) VALUES ('t1', ?, ?, 'x', 'blender', ?)").bind(user.id, await hashToken(bearer), at),
      env.DB.prepare("INSERT INTO generation_jobs (id, user_id, project_id, scene_id, status, prompt, created_at) VALUES ('j1', ?, ?, ?, 'queued', 'x', ?)").bind(user.id, projectId, sceneId, at),
    ]);
    const created = await requestAs(user, `/api/scenes/${sceneId}/review-links`, json("POST", { access: "view" }));
    expect(created.status).toBe(201);
    const link = ((await created.json()) as { token: string }).token;
    const review = () => request(`/api/review/${link}`), mcp = () => request("/api/mcp", { ...json("POST", {}), headers: { "Content-Type": "application/json", Authorization: `Bearer ${bearer}` } });
    expect((await review()).status).toBe(200);
    expect((await mcp()).status).not.toBe(401);

    const res = await ask();
    expect(res.status).toBe(202);
    const { deleteAfter } = await res.json() as { deleteAfter: string };
    expect(Math.round((Date.parse(deleteAfter) - Date.now()) / DAY)).toBe(14);
    for (const who of [user, secondDevice]) expect((await requestAs(who, "/api/projects")).status).toBe(401);
    expect((await mcp()).status).toBe(401);
    expect((await review()).status).toBe(404);
    expect(await env.DB.prepare("SELECT status FROM generation_jobs WHERE id = 'j1'").first("status")).not.toBe("queued");
    expect((await requestAs(other, "/api/projects")).status).toBe(200);
  });

  it("lets the person sign in only to look at the deletion or cancel it", async () => {
    await ask();
    const back = await signIn();
    expect(await (await requestAs(back, "/api/auth/user")).json()).toMatchObject({ deleteAfter: expect.any(String) });
    for (const [method, path] of [["GET", "/api/projects"], ["GET", `/api/scenes/${sceneId}`], ["POST", "/api/projects"], ["GET", "/api/admin/overview"], ["POST", "/api/tokens"]] as const) {
      const res = await requestAs(back, path, method === "GET" ? {} : json("POST", {}));
      expect([path, res.status, path.includes("admin") ? "account_deleting" : await reason(res)]).toEqual([path, 403, "account_deleting"]);
    }
    expect((await requestAs(back, "/api/account/deletion")).status).toBe(200);
    expect((await requestAs(back, "/api/account/deletion/cancel", json("POST", {}))).status).toBe(200);
    expect((await requestAs(back, `/api/scenes/${sceneId}`)).status).toBe(200);
    expect(await sweep(100)).toEqual({ deleted: 0, unfinished: 0, failed: 0 });
  });
});

describe("the subscription", () => {
  it("stops renewing on request, and renews again when the deletion is cancelled", async () => {
    await subscribe();
    const pay = stripe();
    await ask();
    expect(pay.calls).toEqual(["POST /subscriptions/sub_1 cancel_at_period_end=true"]);
    expect(await (await requestAs(await signIn(), "/api/account/deletion/cancel", json("POST", {}))).json()).toEqual({ subscription: "renews" });
    expect(pay.state.cancel_at_period_end).toBe(false);
  });

  it("does not restart a subscription its owner had already ended", async () => {
    await subscribe();
    const pay = stripe({ cancel_at_period_end: true });
    await ask();
    expect(await (await requestAs(await signIn(), "/api/account/deletion/cancel", json("POST", {}))).json()).toEqual({ subscription: "unchanged" });
    expect(pay.calls).toEqual([]);
  });

  it("ends access even when Stripe is down, tells it later, and deletes nothing until it has answered", async () => {
    await subscribe();
    const pay = stripe();
    pay.down = true;
    expect((await ask()).status).toBe(202);
    expect((await requestAs(user, "/api/projects")).status).toBe(401);
    expect(await sweep(15)).toMatchObject({ deleted: 0, failed: 1 });
    expect(await env.DB.prepare("SELECT count(*) AS n FROM projects WHERE user_id = ?").bind(user.id).first("n")).toBe(1);
    expect((await row())?.stage).toBe("waiting");
    pay.down = false;
    await sweep(1);
    expect((await row())?.stopped_subscriptions).toBe('{"ids":["sub_1"],"done":true}');
    expect(await sweep(15)).toMatchObject({ deleted: 1, failed: 0 });
    expect(pay.calls).toEqual(["POST /subscriptions/sub_1 cancel_at_period_end=true", "DELETE /subscriptions/sub_1"]);
  });
});

describe("while the account waits", () => {
  it("starts no job that was still queued, gives its credits back, and stops more than one pass can", async () => {
    const at = new Date().toISOString();
    const add = (count: number) => env.DB.batch(Array.from({ length: count }, (_, i) => env.DB.prepare(
      `INSERT INTO generation_jobs (id, user_id, project_id, kind, status, prompt, provider, scene_id, object_id, quality, cost_credits, request_json, created_at, updated_at)
       VALUES (?, ?, ?, 'object', 'queued', 'x', 'tripo', ?, 'o', 'draft', 5, '{}', ?, ?)`).bind(`left-${i}`, user.id, projectId, sceneId, at, at)));
    const open = () => env.DB.prepare("SELECT count(*) AS n FROM generation_jobs WHERE user_id = ? AND status = 'queued'").bind(user.id).first<number>("n");
    await add(205);
    const message = { jobId: "left-204", userId: user.id, kind: "object", provider: "tripo", sceneId, objectId: "o" } as unknown as GenerationMessage;
    await env.DB.prepare("INSERT INTO account_deletions (user_id, requested_at, delete_after) VALUES (?, ?, ?)").bind(user.id, at, new Date(Date.now() + DAY).toISOString()).run();
    expect(await startJob(message, env)).toBe("skipped");
    expect(await env.DB.prepare("SELECT status FROM generation_jobs WHERE id = 'left-204'").first("status")).toBe("cancelled");
    await sweep(0);
    expect(await open()).toBe(4);
    await sweep(0);
    expect(await open()).toBe(0);
  // It really cancels 205 jobs, one after another.
  }, 20_000);

  it("tells Stripe again when a subscription starts meanwhile", async () => {
    await subscribe();
    const pay = stripe({ cancel_at_period_end: true });
    await ask();
    expect(pay.calls).toEqual([]);
    // Paid in a checkout page that was still open.
    Object.assign(pay.state, { cancel_at_period_end: false });
    const at = Math.floor(Date.now() / 1000), object = { ...pay.state, items: { data: [{ price: { lookup_key: "studio_monthly" }, current_period_start: at, current_period_end: at + 2_592_000 }] } };
    expect((await sendStripeEvent({ livemode: false, id: "evt_late", type: "customer.subscription.created", created: at, data: { object } })).status).toBe(200);
    await sweep(0);
    expect(pay.calls).toEqual(["POST /subscriptions/sub_1 cancel_at_period_end=true"]);
    // Stripe's own event about that change starts nothing new.
    expect((await sendStripeEvent({ livemode: false, id: "evt_own", type: "customer.subscription.updated", created: at + 1, data: { object: { ...object, cancel_at_period_end: true } } })).status).toBe(200);
    await sweep(0);
    expect(pay.calls).toHaveLength(1);
  });

  it("renews again when the person cancels while Stripe is being told", async () => {
    await subscribe();
    const pay = stripe(), answer = globalThis.fetch;
    let cancelled = false;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      const res = await answer(url, init);
      if (init.method === "POST" && !cancelled) { cancelled = true; await env.DB.prepare("DELETE FROM account_deletions WHERE user_id = ?").bind(user.id).run(); }
      return res;
    });
    await ask();
    expect(cancelled && pay.state.cancel_at_period_end).toBe(false);
    expect(pay.calls).toHaveLength(2);
  });

  it("tells Stripe nothing when the person cancels while the subscriptions are read", async () => {
    await subscribe();
    const pay = stripe(), answer = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      await env.DB.prepare("DELETE FROM account_deletions WHERE user_id = ?").bind(user.id).run();
      return answer(url, init);
    });
    await ask();
    expect(pay.calls).toEqual([]);
  });

  it("shows an operator the stuck ones, and lets their owner back in", async () => {
    const admin = await makeSuperAdmin(await registerUser("operator@example.test"), "108500000000000000077");
    await ask();
    // Given an admin role while waiting. The grant names the account for good.
    await makeSuperAdmin(user, "108500000000000000078");
    const list = async () => (await (await requestAs(admin, "/api/admin/account-deletions")).json()) as { count: number; items: object[] };
    expect(await list()).toMatchObject({ count: 1, items: [{ userId: user.id, stage: "waiting", stuck: false }] });
    await env.DB.prepare("UPDATE account_deletions SET delete_after = ?").bind(new Date(Date.now() - 2 * DAY).toISOString()).run();
    expect(await sweep(0)).toMatchObject({ failed: 1 });
    expect(await list()).toMatchObject({ items: [{ stage: "waiting", stuck: true, reason: "admin_record" }] });
    const back = await signIn();
    expect((await requestAs(back, "/api/account/deletion/cancel", json("POST", {}))).status).toBe(200);
    expect((await requestAs(back, `/api/scenes/${sceneId}`)).status).toBe(200);
    expect((await env.DB.prepare("SELECT action FROM admin_audit WHERE target = ? AND action LIKE 'account.%' ORDER BY rowid").bind(user.id).all()).results.map((r) => r.action)).toEqual(["account.ask-deletion", "account.cancel-deletion"]);
  });

  it("deletes nothing when the person cancelled and asked again between looking and beginning", async () => {
    await subscribe();
    const pay = stripe({ cancel_at_period_end: true });
    await ask();
    const answer = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      await env.DB.prepare("UPDATE account_deletions SET delete_after = '9999-01-01'").run();
      return answer(url, init);
    });
    // Asked for by its owner a moment ago, so the date in the first list is old.
    await env.DB.prepare("UPDATE account_deletions SET stopped_subscriptions = '{\"ids\":[],\"done\":true}'").run();
    expect(await sweep(15)).toEqual({ deleted: 0, unfinished: 1, failed: 0 });
    expect([(await row())?.stage, pay.calls]).toEqual(["waiting", []]);
    expect(await env.DB.prepare("SELECT count(*) AS n FROM projects WHERE user_id = ?").bind(user.id).first("n")).toBe(1);
  });

  it("refuses an API token that appears after access ended", async () => {
    const bearer = generateToken();
    const mcp = () => request("/api/mcp", { ...json("POST", {}), headers: { "Content-Type": "application/json", Authorization: `Bearer ${bearer}` } });
    await env.DB.prepare("INSERT INTO api_tokens (id, user_id, token_hash, label, client_kind, created_at) VALUES ('t2', ?, ?, 'x', 'blender', ?)").bind(user.id, await hashToken(bearer), new Date().toISOString()).run();
    expect((await mcp()).status).not.toBe(401);
    await env.DB.prepare("INSERT INTO account_deletions (user_id, requested_at, delete_after) VALUES (?, 'x', '9999-01-01')").bind(user.id).run();
    expect((await mcp()).status).toBe(401);
  });
});

describe("deleting for good", () => {
  /** Accounting and the admin record. They hold an opaque id, and no name or address. */
  const KEPT = ["account_deletions", "credit_disputes", "credit_ledger", "credit_lots", "credit_postings", "usage_events", "workspace_credit_reservations", "workspace_credit_wallets"];

  /** Every table that names an account, in user_id or in a link that goes with it, and whether its rows go when the account's row does. */
  async function accountTables() {
    const { results } = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%'").all<{ name: string }>();
    const found: { name: string; column: string; goes: boolean }[] = [];
    for (const { name } of results) {
      const [columns, keys] = await env.DB.batch<Record<string, string>>([env.DB.prepare(`PRAGMA table_info(${name})`), env.DB.prepare(`PRAGMA foreign_key_list(${name})`)]);
      const link = keys.results.find((k) => k.table === "users" && k.on_delete === "CASCADE")?.from;
      const column = columns.results.some((c) => c.name === "user_id") ? "user_id" : link;
      if (column) found.push({ name, column, goes: column === link });
    }
    return found;
  }

  it("covers every table that names an account: it goes with the account, or it is listed as kept", async () => {
    const results = await accountTables();
    expect(results.length).toBeGreaterThan(20);
    // admin_grants refuses the deletion instead: see "is refused for anyone the permanent admin record names".
    expect(results.filter((t) => !t.goes).map((t) => t.name).sort()).toEqual([...KEPT, "admin_grants"].sort());
  });

  it("waits for the period, then leaves no row and no file, and keeps the accounting", async () => {
    const other = await registerUser("neighbour@example.test", PASSWORD), theirs = await createScene(other);
    await recordCredit(env.DB, { userId: user.id, kind: "top_up", microcredits: 5, sourceId: `payment:${user.id}` });
    const mine = [`${userRoot(user.id)}exports/a.zip`, `${userRoot(user.id)}models/b.glb`, `${userRoot(user.id)}projects/${projectId}/files/c`, `${estimateRoot(user.id)}p/d.json`, checkoutRoot(user.id), `${await quarantinePrefix(user.id, "gone-project")}copy`];
    const kept = [`${userRoot(other.id)}exports/a.zip`, checkoutRoot(other.id)];
    for (const key of [...mine, ...kept]) await env.BUCKET.put(key, "x");
    await env.DB.prepare("INSERT INTO project_media_versions (project_id, tenant_id, source_id, revision, digest, byte_length, policy_version, verifier, state, created_at, updated_at) VALUES (?, ?, 's', 'r', 'd', 1, 'v', 'v', 'pending', 0, 0)").bind(projectId, user.id).run();
    // The text of a work session is in its own object, not in the database.
    const sessions = new WorkSessions(env), id = "private-talk";
    await sessions.create(user.id, { id, projectId, sceneId: null, title: "Private" });
    await sessions.note(user.id, id, { id: "m1", role: "user", text: "Only for me", refs: [] });
    const talk = env.WORK_SESSION.get(env.WORK_SESSION.idFromName(`${user.id}/${id}`));
    await ask();
    expect(await sweep(13)).toEqual({ deleted: 0, unfinished: 0, failed: 0 });
    expect(await env.BUCKET.head(mine[0])).not.toBeNull();

    expect(await sweep(15)).toEqual({ deleted: 1, unfinished: 0, failed: 0 });
    for (const key of mine) expect([key, await env.BUCKET.head(key)]).toEqual([key, null]);
    for (const key of kept) expect(await env.BUCKET.head(key)).not.toBeNull();
    for (const { name, column } of await accountTables()) {
      const left = await env.DB.prepare(`SELECT count(*) AS n FROM ${name} WHERE ${column} = ?`).bind(user.id).first<number>("n");
      if (!KEPT.includes(name)) expect([name, left]).toEqual([name, 0]);
    }
    expect(await talk.get(user.id)).toEqual({ problem: "not-found" });
    expect(await runInDurableObject(talk, (_, state) => JSON.stringify(state.storage.sql.exec("SELECT * FROM messages").toArray()))).toBe("[]");
    expect(await env.DB.prepare("SELECT microcredits FROM credit_ledger WHERE user_id = ?").bind(user.id).first("microcredits")).toBe(5);
    expect(await row()).toMatchObject({ stage: "deleted", finished_at: expect.any(String) });
    expect((await requestAs(other, `/api/scenes/${theirs.id}`)).status).toBe(200);
    // The address is free again, and the new account has nothing of the old one.
    const again = await registerUser("leaving@example.test", PASSWORD);
    expect(again.id).not.toBe(user.id);
    expect(await sweep(16)).toEqual({ deleted: 0, unfinished: 0, failed: 0 });
  });

  it("tells Stripe nothing and deletes nothing in read-only mode, and goes on when it ends", async () => {
    await subscribe();
    const control = stripe();
    control.down = true;
    expect((await ask()).status).toBe(202);
    control.down = false;
    await env.DB.prepare("INSERT INTO service_switches (name, scope, paused, changed_at, changed_by) VALUES ('changes', 'all', 1, ?, 'test')").bind(new Date().toISOString()).run();
    for (const days of [1, 15]) expect(await sweep(days)).toEqual({ deleted: 0, unfinished: 0, failed: 0 });
    expect(control.calls).toEqual([]);
    expect(await row()).toMatchObject({ stage: "waiting" });
    await env.DB.prepare("DELETE FROM service_switches").run();
    expect((await sweep(15)).deleted).toBe(1);
    expect(control.calls.length).toBeGreaterThan(0);
  });

  it("takes up a deletion that stopped half way, and can no longer be cancelled then", async () => {
    await ask();
    const back = await signIn();
    const list = vi.spyOn(env.BUCKET, "list").mockRejectedValue(new Error("storage down"));
    try { expect(await sweep(15)).toMatchObject({ failed: 1 }); } finally { list.mockRestore(); }
    expect((await row())?.stage).toBe("deleting");
    expect(await reason(await requestAs(back, "/api/account/deletion/cancel", json("POST", {})))).toBe("too_late");
    expect(((await (await requestAs(back, "/api/projects")).json()) as { error: string }).error).toBe("This account is being deleted.");
    expect(await sweep(15)).toMatchObject({ deleted: 1 });
    expect((await row())?.stage).toBe("deleted");
  });

  it("deletes a large account over several runs", async () => {
    const at = new Date().toISOString();
    await env.DB.batch(Array.from({ length: 24 }, (_, i) => env.DB.prepare(
      "INSERT INTO projects (id, user_id, title, category, chat_type, created_at, updated_at) VALUES (?, ?, 'x', 'set-design', 'concept', ?, ?)").bind(`many-${i}`, user.id, at, at)));
    await ask();
    expect(await sweep(15)).toEqual({ deleted: 0, unfinished: 1, failed: 0 });
    expect(await sweep(15)).toEqual({ deleted: 1, unfinished: 0, failed: 0 });
  });

  it("notes the account in the withdrawal record, so that a restored backup does not bring it back unnoticed", async () => {
    settings.WITHDRAWAL_RECORD = "on";
    try {
      await ask();
      await sweep(15);
      const history = await env.WITHDRAWAL_LOG.get(env.WITHDRAWAL_LOG.idFromName(user.id)).history();
      expect(history.entries.at(-1)).toMatchObject({ kind: "account", id: user.id, change: "withdrawn", settledAt: expect.any(String) });
    } finally { delete settings.WITHDRAWAL_RECORD; }
  });
});
