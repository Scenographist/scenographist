/**
 * #547: credits left reserved by an unknown outcome are settled only by an
 * admin who states what the provider's records show. Synthetic data throughout.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { json, makeSuperAdmin, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { settleHeldCredits } from "../services/admin/credits";
import { recoverySection } from "../services/recovery/consistency";
import { reserveWorkspaceCredits, settleWorkspaceCredits, workspaceCreditBalance } from "../services/workspace-credits";

const CAP = 3_000_000, JOB = "image:synthetic-operation-1", EVIDENCE = "Checked the provider log for that hour";
let admin: TestUser, second: TestUser, person: TestUser;
const actor = () => ({ userId: admin.id, googleSub: "sub-admin" });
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
interface Listed { userId: string; jobId: string; reference: string; [field: string]: unknown }
const held = async (cursor = "") =>
  (await (await requestAs(admin, `/api/admin/credits/held${cursor && `?cursor=${cursor}`}`)).json()) as { count: number; nextCursor: string | null; items: Listed[] };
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
  const { reference } = (await held()).items[0];
  expect(reference).toMatch(/^([0-9a-f]{8}-){2}[0-9a-f]{8}$/);
  const res = await settle({ outcome });
  expect([res.status, await res.json()]).toEqual([200, { settled: { userId: person.id, jobId: JOB, outcome, charged: settled, released: CAP - settled } }]);
  expect(await row()).toEqual({ settled, incurred });
  expect(await workspaceCreditBalance(env.DB, person.id)).toEqual({ available: CAP * 10 - settled, reserved: 0, spent: settled });
  expect(await audit()).toEqual([{ actor: admin.id, target: `${person.id} ${reference} ${JOB}`, reason: `${outcome}: ${EVIDENCE}`, outcome: "success" }]);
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
  await expect(settleHeldCredits(env, { ...actor(), googleSub: "another" }, { userId: person.id, jobId: JOB, outcome: "not-run", evidence: EVIDENCE }))
    .rejects.toMatchObject({ status: 403 });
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

it("reaches every held request, page by page and oldest first, with the true total", async () => {
  await env.DB.prepare("INSERT INTO workspace_credit_wallets (user_id, funded_microcredits) VALUES (?1, 1), (?2, 1)").bind(person.id, second.id).run();
  const now = Math.floor(Date.now() / 1000);
  // Three share each second, over two accounts, and the two oldest are from before times were recorded.
  const rows = Array.from({ length: 125 }, (_, i) => ({ user: i % 2 ? person.id : second.id, job: `image:${String(i).padStart(4, "0")}`, at: i < 2 ? null : now - 90_000 + Math.floor(i / 3) }));
  await env.DB.batch(rows.map((r) => env.DB.prepare(
    "INSERT INTO workspace_credit_reservations (user_id, job_id, quote_id, quote_version, cap_microcredits, created_at) VALUES (?, ?, 'generation.image', '3:x', 1, ?)").bind(r.user, r.job, r.at)));
  const pages = [await held()];
  // One of the page that was read is settled before the next is asked for.
  expect((await settle({ userId: pages[0].items[3].userId, jobId: pages[0].items[3].jobId })).status).toBe(200);
  while (pages.at(-1)!.nextCursor) pages.push(await held(pages.at(-1)!.nextCursor!));
  expect(pages.map((p) => [p.count, p.items.length])).toEqual([[125, 50], [124, 50], [124, 25]]);
  const expected = [...rows].sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || (a.user < b.user ? -1 : a.user > b.user ? 1 : 0) || (a.job < b.job ? -1 : 1));
  expect(pages.flatMap((p) => p.items.map((i) => i.jobId))).toEqual(expected.map((r) => r.job));
  expect((await requestAs(admin, "/api/admin/credits/held?cursor=none")).status).toBe(400);
});

it("names a request itself, whatever id was chosen for it, on the page and in the audit history", async () => {
  // Shaped like a secret, so admins see it as [redacted].
  const ids = ["image:a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6", "image:b1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6"];
  for (const id of ids) await hold(person, id);
  await hold(second, ids[0]);
  const { items } = await held();
  expect(new Set(items.map((i) => i.reference)).size).toBe(3);
  expect(items[0]).toMatchObject({ capability: "generation.image", provider: "workersai", providerJobId: null, status: null, waits: null, since: expect.any(String) });
  const chosen = items.find((i) => i.jobId === ids[1])!;
  expect((await settle({ jobId: ids[1] })).status).toBe(200);
  const { entries } = (await (await requestAs(admin, "/api/admin/audit?action=admin.settle-credits")).json()) as { entries: { target: string }[] };
  expect(entries[0].target).toBe(`${person.id} ${chosen.reference} image:[redacted]`);
  expect((await held()).items.map((i) => i.reference)).not.toContain(chosen.reference);
});
