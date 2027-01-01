/** Taking a whole account away (#1118), with synthetic accounts. */
import { env } from "cloudflare:test";
import { strFromU8, unzipSync } from "fflate";
import { beforeEach, expect, it } from "vitest";
import { hashToken } from "../auth/session";
import { exportFiles, EXPORTED, exportParts, NOT_EXPORTED } from "../services/account-export";
import { quarantinePrefix } from "../services/project-quarantine";
import { EXPORT_PAGE, WorkSessions } from "../services/sessions";
import { reserveWorkspaceCredits } from "../services/workspace-credits";
import { recordCredit } from "../services/credit-ledger";
import { fundWallet, json, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene } from "./scene-fixtures";

let user: TestUser, other: TestUser, sceneId: string, projectId: string;
const unzip = async (res: Response) => unzipSync(new Uint8Array(await res.arrayBuffer()));
const put = (who: TestUser, path: string, body = path) => env.BUCKET.put(`users/${who.id}/${path}`, body);
interface Links { records: { url: string }; files: { url: string; files: number; bytes: number }[] }
const links = async (who = user) => (await (await requestAs(who, "/api/account/export")).json()) as Links;

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("export@example.test");
  other = await registerUser("export-other@example.test");
  ({ id: sceneId, projectId } = await createScene(user, { title: "Mine" }));
  await createScene(other, { title: "Not mine" });
});

it("covers every table that names an account: exported, or left out for a stated reason", async () => {
  const { results } = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'd1_%'").all<{ name: string }>();
  const columns = new Map<string, string[]>();
  for (const { name } of results) columns.set(name, (await env.DB.prepare(`PRAGMA table_info(${name})`).all<{ name: string }>()).results.map((c) => c.name));
  // By the link to the account, not by the column's name: project_media_versions calls it tenant_id.
  const mine: string[] = [];
  for (const [name, c] of columns) {
    const { results: keys } = await env.DB.prepare(`PRAGMA foreign_key_list(${name})`).all<{ table: string; on_delete: string }>();
    if (c.includes("user_id") || keys.some((k) => k.table === "users" && k.on_delete === "CASCADE")) mine.push(name);
  }
  expect(mine.filter((name) => !(name in EXPORTED) && !(name in NOT_EXPORTED))).toEqual([]);
  // A new secret column in an exported table has to be left out by name.
  for (const [name, { omit = [] }] of Object.entries(EXPORTED)) {
    expect([name, omit.filter((column) => !columns.get(name)!.includes(column))]).toEqual([name, []]);
    expect([name, columns.get(name)!.filter((c) => /hash|secret|credential|password/.test(c) && !omit.includes(c))]).toEqual([name, []]);
  }
});

it("gives every work session with all its messages, and nothing of a deleted one or of anyone else", async () => {
  const store = new WorkSessions(env), word = (i: number) => ({ id: `m${i}`, role: "user" as const, text: `Message ${i} “é”`, refs: [] });
  const make = (who: TestUser, id: string, project: string) => store.create(who.id, { id, projectId: project, sceneId: null, title: id });
  const count = EXPORT_PAGE + 2;
  await make(user, "long", projectId); await make(user, "empty", projectId); await make(user, "gone", projectId);
  for (let i = 1; i <= count; i++) await store.note(user.id, "long", word(i));
  await store.pin(user.id, "long", { id: "pin", text: "Keep the aisle clear" });
  await store.saveDraft(user.id, "long", { version: 0, text: "Half a thought", refs: [] });
  await store.note(user.id, "gone", { ...word(1), text: "Removed by its owner" });
  await store.delete(user.id, "gone", async () => {});
  const theirs = await createScene(other, { title: "Also not mine" });
  await make(other, "theirs", theirs.projectId); await store.note(other.id, "theirs", { ...word(1), text: "Somebody else's words" });
  // A project in Recently deleted is in the archive with everything in it.
  await env.DB.prepare("UPDATE projects SET deleted_at = ? WHERE id = ?").bind(new Date().toISOString(), projectId).run();

  const raw = strFromU8((await unzip(await requestAs(user, (await links()).records.url)))["data/work_sessions.json"]);
  const all = JSON.parse(raw) as { session: { id: string }; draft: { text: string }; pins: { text: string }[]; messages: { seq: number; text: string }[] }[];
  expect(all.map((s) => s.session.id)).toEqual(["empty", "long"]);
  expect(all[0].messages).toEqual([]);
  expect(all[1].messages.map((m) => [m.seq, m.text])).toEqual(Array.from({ length: count }, (_, i) => [i + 1, `Message ${i + 1} “é”`]));
  expect(all[1]).toMatchObject({ draft: { text: "Half a thought" }, pins: [{ text: "Keep the aisle clear" }] });
  expect(raw).not.toMatch(/Removed by its owner|Somebody else/);
});

it("gives every record of the account, no secret, and nothing of anyone else", async () => {
  await requestAs(user, `/api/scenes/${sceneId}/review-links`, json("POST", { access: "view" }));
  const at = new Date().toISOString();
  await env.DB.batch(Array.from({ length: 450 }, (_, i) => env.DB.prepare(
    "INSERT INTO tasks (id, user_id, title, status, priority, created_at, updated_at) VALUES (?, ?, ?, 'todo', 'medium', ?, ?)").bind(`t${i}`, user.id, `Task ${i} “é”\n`, at, at)));
  // This table has no row ids, so its pages follow the job id.
  await fundWallet(user.id, 1000); await fundWallet(other.id, 1000);
  const jobs = Array.from({ length: 5 }, (_, i) => `job-${i}`);
  for (const job of [...jobs].reverse()) await reserveWorkspaceCredits(env.DB, user.id, job, { id: "q", version: "v", capMicrocredits: 1 });
  await reserveWorkspaceCredits(env.DB, other.id, "job-other", { id: "q", version: "v", capMicrocredits: 1 });
  await recordCredit(env.DB, { userId: user.id, kind: "adjustment", microcredits: 1, sourceId: "adjustment:x", actorUserId: "operator-id", reason: "Typed by an operator" });
  EXPORTED.workspace_credit_reservations.page = 2;
  for (const [who, plan] of [[user, "plan-mine"], [other, "plan-other"]] as const) await env.DB.batch([
    env.DB.prepare("INSERT INTO generation_plans (id, user_id, request_id, request_sha256, plan_json, created_at, updated_at) VALUES (?1, ?2, ?1, 'x', '{}', ?3, ?3)").bind(plan, who.id, at),
    env.DB.prepare("INSERT INTO generation_plan_steps (plan_id, step_id, user_id, updated_at) VALUES (?, 'image', ?, ?)").bind(plan, who.id, at),
  ]);
  const res = await requestAs(user, (await links()).records.url);
  expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  const archive = await unzip(res), all = Object.values(archive).map((b) => strFromU8(b)).join("\n");
  const read = (name: string) => JSON.parse(strFromU8(archive[`data/${name}.json`])) as Record<string, unknown>[];
  expect(Object.keys(archive).sort()).toEqual(["README.txt", ...Object.keys(EXPORTED).map((t) => `data/${t}.json`), "data/work_sessions.json"].sort());
  expect(read("users")).toMatchObject([{ id: user.id, email: user.email }]);
  expect(read("scenes")).toMatchObject([{ id: sceneId, title: "Mine" }]);
  expect(read("tasks").map((t) => t.title)).toEqual(Array.from({ length: 450 }, (_, i) => `Task ${i} “é”\n`));
  expect(read("review_links")).toHaveLength(1);
  expect(read("workspace_credit_reservations").map((r) => r.job_id)).toEqual(jobs);
  expect(read("credit_ledger")).toHaveLength(2);
  expect(read("generation_plans").map((r) => r.id)).toEqual(["plan-mine"]);
  expect(read("generation_plan_steps").map((r) => r.plan_id)).toEqual(["plan-mine"]);
  expect(read("sprints")).toEqual([]);
  for (const hidden of ["Typed by an operator", "operator-id", "job-other", "plan-other", other.id, other.email, "Not mine", "_row", await hashToken(user.cookie.split("=")[1])]) expect([hidden, all.includes(hidden)]).toEqual([hidden, false]);
  for (const { password_hash, token_hash } of [await env.DB.prepare("SELECT password_hash FROM users WHERE id = ?").bind(user.id).first<Record<string, string>>(), await env.DB.prepare("SELECT token_hash FROM review_links").first<Record<string, string>>()].map((r) => ({ password_hash: "", token_hash: "", ...r })))
    expect(all).not.toContain(password_hash || token_hash);
});

it("gives every file, and answers a link only with the account's own files", async () => {
  await put(user, `projects/${projectId}/files/a`, "one"); await put(user, "models/b.glb", "two"); await put(other, "models/c.glb", "three");
  await env.BUCKET.put(`project-estimates/${user.id}/${projectId}/d`, "four");
  const [part, ...more] = (await links()).files;
  expect(more).toEqual([]);
  const res = await requestAs(user, part.url), length = Number(res.headers.get("Content-Length")), body = await res.clone().arrayBuffer();
  expect(body.byteLength).toBe(length);
  const archive = await unzip(res);
  expect(Object.fromEntries(Object.entries(archive).map(([k, v]) => [k, strFromU8(v)]))).toEqual({
    [`files/projects/${projectId}/files/a`]: "one", "files/models/b.glb": "two", [`estimates/${projectId}/d`]: "four" });
  // Someone else's link, or a link whose files are gone.
  expect((await requestAs(other, part.url)).status).toBe(404);
  expect((await request(part.url)).status).toBe(401);
  await env.BUCKET.delete(`users/${user.id}/models/b.glb`);
  expect((await requestAs(user, part.url)).status).toBe(404);
  expect((await links(await registerUser("export-empty@example.test"))).files).toEqual([]);
});

it("divides many files into parts that together hold each file once", async () => {
  const names = Array.from({ length: 7 }, (_, i) => `models/${i}`);
  for (const name of names) await put(user, name, "x".repeat(10));
  for (const [limit, sizes] of [[{ files: 3, bytes: 1000 }, [3, 3, 1]], [{ files: 100, bytes: 25 }, [2, 2, 2, 1]], [{ files: 100, bytes: 5 }, [1, 1, 1, 1, 1, 1, 1]]] as const) {
    const parts = await exportParts(env, user.id, limit);
    expect(parts.map((p) => p.files)).toEqual(sizes);
    const got = (await Promise.all(parts.map((p) => exportFiles(env, user.id, p.first, p.last, limit)))).flat().map((e) => e.name);
    expect(got).toEqual(names.map((n) => `files/${n}`));
  }
});

it("leaves out private copies of uploads, and a file whose safety check was withdrawn (#363)", async () => {
  await put(user, `projects/${projectId}/files/${"a".repeat(64)}`); await put(user, `projects/${projectId}/files/${"b".repeat(64)}`);
  await env.BUCKET.put(`${await quarantinePrefix(user.id, projectId)}copy`, "refused");
  await env.DB.prepare(
    `INSERT INTO project_media_versions (project_id, tenant_id, source_id, revision, digest, byte_length, policy_version, verifier, media_type, state, attempts, created_at, updated_at)
     VALUES (?1, ?2, 'project-file:synthetic:image/png', ?3, ?3, 1, 'v1', 'synthetic', 'image/png', 'revoked', 1, 0, 0)`,
  ).bind(projectId, user.id, "b".repeat(64)).run();
  const { files } = await links();
  expect(files).toHaveLength(1);
  expect(Object.keys(await unzip(await requestAs(user, files[0].url)))).toEqual([`files/projects/${projectId}/files/${"a".repeat(64)}`]);
});
