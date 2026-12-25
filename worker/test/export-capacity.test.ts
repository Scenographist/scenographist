/** Per-project export bound (#577): a burst is refused before it is queued, and nothing already saved is affected. */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { handleQueueBatch, type QueueBody } from "../queue";
import { MAX_OPEN_EXPORTS_PER_PROJECT as CAP } from "../routes/exports";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";

let owner: TestUser, projectId: string, sceneId: string, sent: QueueBody[];
const project = async (user: TestUser) =>
  ((await (await requestAs(user, "/api/projects", json("POST", { title: "Capacity", category: "stage-design", chatType: "concept" }))).json()) as { id: string }).id;
const scene = async (user: TestUser, id: string) =>
  ((await (await requestAs(user, `/api/projects/${id}/scenes`, json("POST", { title: "Capacity" }))).json()) as { id: string }).id;
async function create(user = owner, id = sceneId, headers: Record<string, string> = {}) {
  const init = json("POST", { kind: "stage" });
  const res = await requestAs(user, `/api/scenes/${id}/exports`, { ...init, headers: { ...(init.headers as Record<string, string>), ...headers } });
  return { status: res.status, body: (await res.json()) as { id: string; error?: string } };
}
async function deliver(packageId: string) {
  for (const body of sent.filter((m) => m.kind === "export" && m.packageId === packageId))
    await handleQueueBatch({ queue: "scenographist-generation", messages: [{ id: "m", timestamp: new Date(), body, attempts: 1, ack() {}, retry() {} }] } as unknown as MessageBatch<QueueBody>, env);
}
const count = (table: string) => env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<number>("n");

beforeEach(async () => {
  await resetDatabase();
  sent = [];
  vi.spyOn(env.GENERATION_QUEUE as unknown as Queue<QueueBody>, "sendBatch").mockImplementation(async (messages) => {
    sent.push(...[...messages].map((m) => m.body));
    return {} as QueueSendBatchResponse;
  });
  owner = await registerUser("capacity@example.test");
  projectId = await project(owner);
  sceneId = await scene(owner, projectId);
});
afterEach(() => vi.restoreAllMocks());

it("accepts exactly the bound when requests arrive together, and a refusal leaves nothing behind", async () => {
  const results = await Promise.all(Array.from({ length: CAP + 3 }, () => create()));
  expect(results.map((r) => r.status).sort()).toEqual([...Array(CAP).fill(202), ...Array(3).fill(429)]);
  expect(results.find((r) => r.status === 429)!.body.error).toMatch(/already has 4 exports in progress/);
  expect(await count("export_packages")).toBe(CAP);
  expect(await count("export_dispatches")).toBe(CAP);
  const accepted = new Set(results.filter((r) => r.status === 202).map((r) => r.body.id));
  const rows = (await env.DB.prepare("SELECT DISTINCT package_id FROM export_files").all<{ package_id: string }>()).results;
  expect(new Set(rows.map((r) => r.package_id))).toEqual(accepted);
  expect(new Set(sent.map((m) => (m as { packageId: string }).packageId))).toEqual(accepted);
});

it("the insert itself holds the bound when the first check saw room", async () => {
  for (let i = 0; i < CAP; i++) expect((await create()).status).toBe(202);
  const prepare = env.DB.prepare.bind(env.DB);
  let hidden = 0;
  vi.spyOn(env.DB, "prepare").mockImplementation((sql: string) =>
    sql.startsWith("SELECT COUNT(*) FROM export_packages") && !hidden++ ? prepare("SELECT 0 AS 'COUNT(*)' WHERE ? IS NOT NULL AND ? IS NOT NULL") : prepare(sql));
  expect((await create()).status).toBe(429);
  expect(hidden).toBe(2);
  expect(await count("export_packages")).toBe(CAP);
});

it("counts the whole project, and no other project or owner", async () => {
  const second = await scene(owner, projectId);
  for (let i = 0; i < CAP; i++) expect((await create(owner, i % 2 ? second : sceneId)).status).toBe(202);
  expect((await create(owner, second)).status).toBe(429);
  expect((await create(owner, await scene(owner, await project(owner)))).status).toBe(202);
  const other = await registerUser("capacity-other@example.test");
  expect((await create(other, await scene(other, await project(other)))).status).toBe(202);
});

it("finishing or cancelling a package makes room", async () => {
  const ids: string[] = [];
  for (let i = 0; i < CAP; i++) ids.push((await create()).body.id);
  expect((await create()).status).toBe(429);
  await deliver(ids[0]);
  expect((await create()).status).toBe(202);
  expect((await create()).status).toBe(429);
  expect((await requestAs(owner, `/api/exports/${ids[1]}/cancel`, json("POST", {}))).status).toBe(200);
  expect((await create()).status).toBe(202);
});

it("a package still counts while it is running", async () => {
  for (let i = 0; i < CAP; i++) expect((await create()).status).toBe(202);
  await env.DB.prepare("UPDATE export_packages SET status = 'running'").run();
  expect((await create()).status).toBe(429);
  expect(await count("export_packages")).toBe(CAP);
});

it("while full, a repeated request, earlier packages, planning and editing still work", async () => {
  const done = (await create()).body.id;
  await deliver(done);
  const first = (await create(owner, sceneId, { "Idempotency-Key": "capacity-1" })).body.id;
  for (let i = 1; i < CAP; i++) await create();
  expect((await create()).status).toBe(429);
  expect(await create(owner, sceneId, { "Idempotency-Key": "capacity-1" })).toMatchObject({ status: 202, body: { id: first } });
  const archive = await requestAs(owner, `/api/exports/${done}/archive`);
  expect(archive.status).toBe(200);
  await archive.arrayBuffer();
  expect((await requestAs(owner, `/api/scenes/${sceneId}/exports/plan`, json("POST", { kind: "stage" }))).status).toBe(200);
  const { revision } = (await (await requestAs(owner, `/api/scenes/${sceneId}`)).json()) as { revision: number };
  const edit = await requestAs(owner, `/api/scenes/${sceneId}/ops`, json("POST", { baseRevision: revision, ops: [{ type: "add", object: {
    id: "flat", parentId: null, name: "Flat", group: "set", role: "scenery", kind: "box", params: {}, position: { x: 0, y: 0.5, z: 0 }, size: { width: 1, height: 1, depth: 1 },
    rotation: { x: 0, y: 0, z: 0 }, status: "draft", asset: null, material: null, notes: null, visible: true, locked: false,
  } }] }));
  expect(edit.status).toBe(200);
});
