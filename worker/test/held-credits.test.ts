/**
 * #547: credits left reserved by an unknown outcome are settled only by an
 * admin who states what the provider's records show. Synthetic data throughout.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { adminActor, json, makeSuperAdmin, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { settleHeldCredits } from "../services/admin/credits";
import { recoverySection } from "../services/recovery/consistency";
import { reserveWorkspaceCredits, settleWorkspaceCredits, workspaceCreditBalance } from "../services/workspace-credits";

const CAP = 3_000_000, JOB = "image:synthetic-operation-1", EVIDENCE = "Checked the provider log for that hour";
let admin: TestUser, second: TestUser, person: TestUser;
const actor = () => adminActor(admin, "sub-admin");
const HOUR = 3600;

const hold = async (user = person, job = JOB, quoteId = "generation.image", age = HOUR) => {
  await env.DB.prepare("INSERT OR IGNORE INTO workspace_credit_wallets (user_id, funded_microcredits) VALUES (?, ?)").bind(user.id, CAP * 10).run();
  expect(await reserveWorkspaceCredits(env.DB, user.id, job, { id: quoteId, version: "3:x", capMicrocredits: CAP })).toBe("reserved");
  await env.DB.prepare("UPDATE workspace_credit_reservations SET created_at = created_at - ? WHERE user_id = ? AND job_id = ?").bind(age, user.id, job).run();
};
const settle = (body: object = {}, who = admin) =>
  requestAs(who, "/api/admin/credits/settle", json("POST", { userId: person.id, jobId: JOB, outcome: "not-run", evidence: EVIDENCE, ...body }));
const row = () => env.DB.prepare("SELECT settled_microcredits AS settled, incurred_microcredits AS incurred FROM workspace_credit_reservations WHERE user_id = ? AND job_id = ?").bind(person.id, JOB).first();
const audit = async () => (await env.DB.prepare("SELECT actor_user_id AS actor, target, reason, outcome FROM admin_audit WHERE action = 'admin.settle-credits'").all()).results;
const OPEN = { settled: null, incurred: 0 };

beforeEach(async () => {
  await resetDatabase();
  admin = await makeSuperAdmin(await registerUser("admin@example.test"), "sub-admin");
  second = await makeSuperAdmin(await registerUser("second@example.test"), "sub-second");
  person = await registerUser("person@example.test");
});
afterEach(() => vi.restoreAllMocks());

it.each([
  ["not-run", 0, 0], ["made-not-delivered", 0, CAP], ["delivered", CAP, CAP],
] as const)("settles %s once, with its audit row", async (outcome, settled, incurred) => {
  await hold();
  const res = await settle({ outcome });
  expect([res.status, await res.json()]).toEqual([200, { settled: { userId: person.id, jobId: JOB, outcome, charged: settled, released: CAP - settled } }]);
  expect(await row()).toEqual({ settled, incurred });
  expect(await workspaceCreditBalance(env.DB, person.id)).toEqual({ available: CAP * 10 - settled, reserved: 0, spent: settled });
  expect(await audit()).toEqual([{ actor: admin.id, target: `${person.id} ${JOB}`, reason: `${outcome}: ${EVIDENCE}`, outcome: "success" }]);
  expect((await settle({ outcome: "delivered" }, second)).status).toBe(409);
  expect(await row()).toEqual({ settled, incurred });
  expect(await recoverySection(env)).toMatchObject({ data: { heldCredits: { count: 0 } } });
});

it("has no outcome for unknown, and needs evidence without private details", async () => {
  await hold();
  for (const body of [{ outcome: "unknown" }, { outcome: undefined }, { evidence: "" }, { evidence: "asked person@example.test" }, { amount: 1 }])
    expect((await settle(body)).status, JSON.stringify(body)).toBe(400);
  expect([await row(), await audit()]).toEqual([OPEN, []]);
});

it("lists held credits of every account, oldest first, and leaves out requests that may still run", async () => {
  await hold(person, JOB, undefined, HOUR);
  await hold(second, "image:older", undefined, HOUR * 2);
  await hold(person, "image:recent", undefined, 600);
  const listed = (await (await requestAs(admin, "/api/admin/credits/held")).json()) as { count: number; items: { userId: string; jobId: string }[] };
  expect(listed.count).toBe(2);
  expect(listed.items.map((i) => [i.userId, i.jobId])).toEqual([[second.id, "image:older"], [person.id, JOB]]);
  expect((await requestAs(person, "/api/admin/credits/held")).status).toBe(403);
  expect(await row()).toEqual(OPEN);
});

it("refuses the person, a recent request, a missing one, one without a fixed price and one's own", async () => {
  await hold(person, JOB, undefined, 600);
  expect((await settle({}, person)).status).toBe(403);
  expect((await settle()).status).toBe(409);
  expect((await settle({ jobId: "image:none" })).status).toBe(404);
  // The same operation id in another account is another reservation.
  expect((await settle({ userId: second.id })).status).toBe(404);
  await hold(person, "job-metered", "metered");
  expect((await settle({ jobId: "job-metered" })).status).toBe(409);
  await hold(admin);
  expect((await settle({ userId: admin.id })).status).toBe(409);
  expect((await settle({ userId: admin.id }, second)).status).toBe(200);
  expect(await row()).toEqual(OPEN);
  expect((await audit()).map((a) => a.outcome)).toEqual(["refused", "refused", "refused", "refused", "refused", "success"]);
});

it("does nothing for an admin who lost access after the request was let in", async () => {
  await hold();
  const input = { userId: person.id, jobId: JOB, outcome: "not-run", evidence: EVIDENCE } as const;
  const letIn = await actor();
  await expect(settleHeldCredits(env, { ...letIn, googleSub: "another" }, input)).rejects.toMatchObject({ status: 403 });
  // The admin right is still there, but the session has ended.
  await env.DB.prepare("DELETE FROM sessions WHERE id = ?").bind(letIn.sessionId).run();
  await expect(settleHeldCredits(env, letIn, input)).rejects.toMatchObject({ status: 403 });
  expect(await row()).toEqual(OPEN);
});

it("settles nothing if the audit row cannot be written", async () => {
  await hold();
  await env.DB.prepare("CREATE TRIGGER refuse_audit BEFORE INSERT ON admin_audit WHEN NEW.action = 'admin.settle-credits' BEGIN SELECT RAISE(ABORT, 'synthetic'); END").run();
  try {
    expect((await settle({ outcome: "delivered" })).status).toBe(500);
  } finally {
    await env.DB.prepare("DROP TRIGGER refuse_audit").run();
  }
  expect(await row()).toEqual(OPEN);
});

it("lets exactly one win when two admins and the request itself settle at once", async () => {
  await hold();
  const [a, b, late] = await Promise.all([
    settle({ outcome: "not-run" }), settle({ outcome: "delivered" }, second),
    settleWorkspaceCredits(env.DB, person.id, JOB, `${JOB}:end`, CAP),
  ]);
  expect([a.ok, b.ok, late === "settled"].filter(Boolean)).toHaveLength(1);
  expect((await audit()).filter((x) => x.outcome === "success")).toHaveLength(late === "settled" ? 0 : 1);
  // A request that finishes later still cannot change what was recorded.
  const before = await row();
  await settleWorkspaceCredits(env.DB, person.id, JOB, "another-event", 0);
  expect(await row()).toEqual(before);
});
