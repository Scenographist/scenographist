// Links that open the client copy of one estimate without an account (#1097). Synthetic data only.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { env } from "cloudflare:test";
import { estimateSchema, type ProjectEstimate } from "../../shared/project-estimates";
import app from "../index";
import { MAX_OPEN_LINKS } from "../services/export/links";
import { estimatePrefix } from "../services/project-estimate-files";
import { sweepRevocations } from "../services/withdrawals";
import { json, registerUser, requestAs, resetDatabase, TEST_ORIGIN, type TestUser } from "./helpers";
import { pdfText } from "./pdf-text";

const line = (id: string, more: object = {}) => ({
  id, label: `SECRET supplier ${id}`, clientLabel: null as string | null, quantity: "2", unit: "each",
  quote: { basis: "supplier-quote", currency: "CAD", unitCost: "10.35", validUntil: "2026-01-10", source: "SECRET source" },
  leadDays: { minimum: 3, maximum: 5, basis: "supplier" }, internalNote: "SECRET note", ...more,
});
const terms = (lines = [line("a", { clientLabel: "Panel" }), line("b")], label = "SECRET cost book") =>
  estimateSchema.parse({ version: 1, label, currency: "CAD", asOf: "2026-01-01", previousId: null, exchangeRates: [], lines });

let owner: TestUser, other: TestUser, project: string, id: string;
const send = async (path: string, init: RequestInit = {}, as = owner) => requestAs(as, path, init);
const save = async (estimate: ProjectEstimate, as = owner, at = project) => {
  const res = await send(`/api/projects/${at}/estimates`, json("POST", estimate), as);
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: string }).id;
};
beforeEach(async () => {
  await resetDatabase();
  env.PACKAGE_SHARING = "on";
  owner = await registerUser("estimate-links@example.test");
  other = await registerUser("estimate-links-other@example.test");
  const res = await send("/api/projects", json("POST", { title: "SECRET pavilion", category: "stage-design", chatType: "concept" }));
  const body = (await res.json()) as { id?: string; project?: { id: string } };
  project = body.id ?? body.project!.id;
  id = await save(terms());
});
afterEach(() => { vi.restoreAllMocks(); delete env.PACKAGE_SHARING; delete env.PACKAGE_RECIPIENT_CLAIMS; env.WITHDRAWAL_RECORD = "off"; });

const links = (estimate = id, at = project) => `/api/projects/${at}/estimates/${estimate}/links`;
type Made = { link: { id: string }; token: string; path: string };
const create = (body: object = {}, path = links(), as = owner) => send(path, json("POST", { recipient: "Library", expiresInHours: 24, ...body }), as);
const link = async (body: object = {}) => { const res = await create(body); expect(res.status).toBe(201); return (await res.json()) as Made; };
const list = async () => ((await (await send(links())).json()) as { links: { id: string; downloads: number; state: string }[] }).links;
let calls = 0;
/** No cookie: the recipient has no session. Another address each time, for the real limiter. */
const open = (path: string, init: RequestInit = {}) => {
  const headers = new Headers(init.headers);
  headers.set("cf-connecting-ip", `198.51.100.${++calls}`);
  return app.fetch(new Request(`${TEST_ORIGIN}/api/package-links/${path}`, { ...init, headers }), env);
};
const statuses = (token: string) => Promise.all([token, `${token}/files/project-estimate.pdf`, `${token}/files/project-estimate.csv`].map(async (p) => (await open(p)).status));
const dead = [404, 404, 404], works = [200, 200, 200];

it("lets a recipient with no session read and download the named lines only, and counts it", async () => {
  const { token, path, link: made } = await link();
  expect(path).toBe(`/package/${token}`);
  const res = await open(token), text = await res.text();
  expect([res.status, res.headers.get("Cache-Control")]).toEqual([200, "private, no-store"]);
  expect(JSON.parse(text)).toMatchObject({ kind: "estimate", recipient: "Library", estimate: { total: "20.70", rows: [{ item: "Panel", quantity: "2", amount: "20.70" }] } });
  expect((await list())[0].downloads).toBe(0);
  const csv = await open(`${token}/files/project-estimate.csv`), sheet = await csv.text();
  expect([csv.status, csv.headers.get("Content-Disposition")]).toEqual([200, 'attachment; filename="project-estimate.csv"']);
  const pdf = new Uint8Array(await (await open(`${token}/files/project-estimate.pdf`)).arrayBuffer());
  expect(sheet).toContain("Panel");
  expect((await pdfText(pdf)).text).toContain("Panel");
  for (const said of [text, sheet, (await pdfText(pdf)).text]) for (const hidden of ["SECRET", owner.id, owner.email, project, "10.35"]) expect(said).not.toContain(hidden);
  // Only asking, or asking for something else, is not a download.
  await open(`${token}/files/project-estimate.csv`, { method: "HEAD" });
  for (const nothing of ["files/other.pdf", "files/toString", "archive"]) expect((await open(`${token}/${nothing}`)).status, nothing).toBe(404);
  env.PACKAGE_RECIPIENT_CLAIMS = "on";
  expect((await open(`${token}/claims`, json("POST", {}))).status).toBe(404);
  expect((await list())[0]).toMatchObject({ downloads: 2, state: "active" });
  const one = (await (await send(`${links()}/${made.id}`)).json()) as { downloads: { path: string }[] };
  expect(one.downloads.map((d) => d.path).sort()).toEqual(["project-estimate.csv", "project-estimate.pdf"]);
});

it("opens the version it was made for, also after a revision", async () => {
  const { token } = await link();
  await save({ ...terms([line("a", { clientLabel: "Panel", quantity: "9" })]), previousId: id });
  expect(await (await open(token)).json()).toMatchObject({ estimate: { rows: [{ quantity: "2" }] } });
});

it("gives one answer for every link that does not work", async () => {
  const { token, link: made } = await link(), locked = await link({ password: "first-word" });
  const said = async (path: string) => { const { correlationId: _id, ...body } = (await (await open(path)).json()) as Record<string, unknown>; return body; };
  const unknown = await said("nothing-here");
  const refused = async (what: string) => {
    expect(await statuses(token), what).toEqual(dead);
    expect(await said(token), what).toEqual(unknown);
    if (what !== "revoked") expect(await said(locked.token), what).toEqual(unknown);
    expect((await open(`${token}/unlock`, json("POST", { password: "x" }))).status, what).toBe(404);
  };
  const back = async () => expect(await statuses(token)).toEqual(works);
  const set = (sql: string, ...values: unknown[]) => env.DB.prepare(sql).bind(...values).run();
  const later = new Date(Date.now() + 3_600_000).toISOString(), past = "2026-01-01T00:00:00.000Z";
  await back();
  expect(await said("est_nothing-here")).toEqual(unknown);
  env.PACKAGE_SHARING = "yes"; await refused("not exactly on");
  env.PACKAGE_SHARING = "on"; await back();
  await set("UPDATE estimate_share_grants SET expires_at = ?", past); await refused("expired");
  await set("UPDATE estimate_share_grants SET expires_at = ?", later); await back();
  await send(`/api/projects/${project}/estimates/${id}/archive`, { method: "POST" }); await refused("archived");
  await send(`/api/projects/${project}/estimates/${id}/archive`, { method: "DELETE" }); await back();
  await set("UPDATE projects SET deleted_at = ? WHERE id = ?", past, project); await refused("project deleted");
  await set("UPDATE projects SET deleted_at = NULL WHERE id = ?", project); await back();
  await set("INSERT INTO account_deletions (user_id, requested_at, delete_after) VALUES (?, ?, ?)", owner.id, past, later); await refused("account leaving");
  await set("DELETE FROM account_deletions"); await back();
  const key = estimatePrefix(owner.id, project) + id, before = await (await env.BUCKET.get(key))!.text();
  await env.BUCKET.put(key, before.replace("10.35", "99.35")); await refused("stored terms changed");
  await env.BUCKET.put(key, before); await back();
  expect((await send(`${links()}/${made.id}`, { method: "DELETE" })).status).toBe(200); await refused("revoked");
});

it("refuses a download of a link revoked while the estimate was being read", async () => {
  const { token, link: made } = await link(), get = env.BUCKET.get.bind(env.BUCKET);
  vi.spyOn(env.BUCKET, "get").mockImplementation((async (key: string, ...rest: []) => {
    await env.DB.prepare("UPDATE estimate_share_grants SET revoked_at = '2026-01-01T00:00:00.000Z' WHERE id = ?").bind(made.id).run();
    return get(key, ...rest);
  }) as never);
  expect((await open(`${token}/files/project-estimate.pdf`)).status).toBe(404);
  expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM estimate_downloads").first("n")).toBe(0);
});

it("asks for its password everywhere, and a pass opens that link only", async () => {
  const one = await link({ password: "first-word" }), two = await link({ password: "second-word" });
  expect(await statuses(one.token)).toEqual([401, 401, 401]);
  expect((await open(`${one.token}/unlock`, json("POST", { password: "second-word" }))).status).toBe(401);
  const { grant } = (await (await open(`${one.token}/unlock`, json("POST", { password: "first-word" }))).json()) as { grant: string };
  const pass = { headers: { "X-Package-Grant": grant } };
  expect((await open(one.token, pass)).status).toBe(200);
  expect((await open(`${one.token}/files/project-estimate.csv?grant=${encodeURIComponent(grant)}`)).status).toBe(200);
  expect((await open(two.token, pass)).status).toBe(401);
  const rows = JSON.stringify((await env.DB.prepare("SELECT * FROM estimate_share_grants").all()).results) + JSON.stringify(await list());
  for (const secret of [one.token, two.token, "first-word"]) expect(rows).not.toContain(secret);
  expect(JSON.stringify(await list())).not.toMatch(/hash/i);
});

it("counts password guesses for the link, whatever address they come from", async () => {
  const { token } = await link({ password: "first-word" }), answers: number[] = [];
  for (let i = 0; i < 12; i++) answers.push((await open(`${token}/unlock`, json("POST", { password: "wrong" }))).status);
  expect(answers.filter((s) => s === 401).length).toBeLessThanOrEqual(10);
  expect(answers.at(-1)).toBe(429);
});

it("is the owner's to make, list and end, and needs something to show", async () => {
  const { link: made } = await link();
  for (const [path, init] of [[links(), {}], [links(), json("POST", { recipient: "x", expiresInHours: 1 })], [`${links()}/${made.id}`, {}], [`${links()}/${made.id}`, { method: "DELETE" }]] as const)
    expect((await send(path, init, other)).status).toBe(404);
  expect((await list())[0].state).toBe("active");
  // Another estimate of the same project does not reach this link.
  const second = await save(terms([line("z", { clientLabel: "Rail" })], "Second"));
  for (const method of ["GET", "DELETE"]) expect((await send(`${links(second)}/${made.id}`, { method })).status).toBe(404);
  expect((await list())[0].state).toBe("active");
  for (const bad of [{ recipient: undefined }, { recipient: " " }, { expiresInHours: undefined }, { expiresInHours: 0 }, { expiresInHours: 9000 }, { password: "abc" }, { extra: 1 }])
    expect((await create(bad)).status, JSON.stringify(bad)).toBe(400);
  const unnamed = await save(terms([line("q")], "Nothing for the client"));
  expect((await create({}, links(unnamed))).status).toBe(400);
  await send(`/api/projects/${project}/estimates/${second}/archive`, { method: "POST" });
  expect((await create({}, links(second))).status).toBe(409);
  env.PACKAGE_SHARING = undefined;
  expect((await create()).status).toBe(503);
  expect((await send(`${links()}/${made.id}`, { method: "DELETE" })).status).toBe(200);
});

it("holds the number of open links to a limit", async () => {
  const { link: made } = await link();
  await env.DB.batch(Array.from({ length: MAX_OPEN_LINKS - 1 }, (_, i) => env.DB.prepare(
    "INSERT INTO estimate_share_grants SELECT 'esl_' || ?1, project_id, user_id, estimate_id, recipient, 'hash' || ?1, NULL, expires_at, NULL, 0, NULL, created_at FROM estimate_share_grants WHERE id = ?2").bind(i, made.id)));
  expect((await create()).status).toBe(409);
  await send(`${links()}/${made.id}`, { method: "DELETE" });
  expect((await create()).status).toBe(201);
});

it("has a revoked link written to the withdrawal record, also when only the hourly job can", async () => {
  const one = await link(), two = await link();
  env.WITHDRAWAL_RECORD = "on";
  const ids = async () => (await env.WITHDRAWAL_LOG.get(env.WITHDRAWAL_LOG.idFromName(owner.id)).history()).entries.map((e) => `${e.kind} ${e.id}`).sort();
  await send(`${links()}/${one.link.id}`, { method: "DELETE" });
  expect(await ids()).toEqual([`estimate-link ${one.link.id}`]);
  await env.DB.prepare("UPDATE estimate_share_grants SET revoked_at = ? WHERE id = ?").bind(new Date().toISOString(), two.link.id).run();
  await sweepRevocations(env, Date.now());
  expect(await ids()).toEqual([one, two].map((l) => `estimate-link ${l.link.id}`).sort());
});
