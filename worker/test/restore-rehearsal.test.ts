/**
 * #548: restore a project without bringing back deleted media, revoked access
 * or old work. The real Worker, queue consumer and coordinators run on emulated
 * D1, R2 and Durable Objects with synthetic data and a mock provider.
 *
 * A project is backed up at revision 9 and goes on to revision 12. In between,
 * a file and a scene are deleted, a review link and a token are revoked, and a
 * queued job reaches the provider. It is then restored twice: to 9, and to
 * different content that is also numbered 12. Coordinators keep their storage,
 * as they do when a database is restored in place.
 */
import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { json, registerUser, request, requestAs, requestWithBearer, resetDatabase, type TestUser } from "./helpers";
import { createScene, getScene, primitive } from "./scene-fixtures";
import { sceneRequest } from "../services/scene";
import { sweepDeleted } from "../services/deletions";
import { DELETED_DAYS } from "../../shared/schema";
import { insertJob } from "../services/jobs";
import { registerAdapter, type PollResult, type TaskState } from "../services/adapters";
import { handleQueueBatch, type GenerationMessage, type QueueBody } from "../queue";
import { sha256Hex } from "../../shared/export/take-publication";
import { prepareIsolatedRestore, type RecoveryManifest } from "../../scripts/drills/recovery-fence";
import { fromRecords } from "../../scripts/drills/recovery-records";
import { raiseIssuedRevisions, readRestoreRecords } from "../services/restore-records";
import { runRestore, type ProjectBackup, type RestoreRun, type RestoreStores } from "../../scripts/drills/restore-run";
import { readRestoredScope, readRestoredState } from "../services/restored-state";
import { revokeProjectFile } from "../services/file-scan";
import { sweepRevocations } from "../services/withdrawals";
import {
  planReopen, reopenProblems, RESTORED_JOB_REASON, type CurrentCounters, type RestoredState,
} from "../../scripts/drills/recovery-reopen";

// Each test builds a project history and restores it (1 to 2.5 s in CI). A busy runner has exceeded the 5 s default.
vi.setConfig({ testTimeout: 20_000 });

const PASSWORD = "test-password-123", OWNER = "restore@example.test";
const png = (n: number) => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, n]);

let owner: TestUser;
let undo: () => void;
let sent: QueueBody[];
let start: Mock<() => Promise<TaskState>>;
let poll: Mock<() => Promise<PollResult>>;

beforeEach(async () => {
  await resetDatabase();
  for (const { key } of (await env.BUCKET.list()).objects) await env.BUCKET.delete(key);
  owner = await registerUser(OWNER, PASSWORD);
  sent = [];
  env.WITHDRAWAL_RECORD = "on";
  await sweepRevocations(env, Date.now());
  env.TRIPO_API_KEY = "mock";
  start = vi.fn(async () => ({ taskId: `remote-${start.mock.calls.length}`, stage: "model", quality: null }));
  poll = vi.fn(async (): Promise<PollResult> => ({ status: "succeeded", outputs: [{ format: "json", body: "{}", url: "" }] }));
  undo = registerAdapter({ kind: "prompt", provider: "tripo", secret: "TRIPO_API_KEY", start, poll });
  vi.spyOn(env.GENERATION_QUEUE, "send").mockImplementation(async (body) => { sent.push(body as QueueBody); return undefined as never; });
  vi.spyOn(env.GENERATION_QUEUE, "sendBatch").mockImplementation(async (batch) => {
    for (const m of batch) sent.push(m.body as QueueBody);
    return undefined as never;
  });
});
afterEach(() => { undo(); env.WITHDRAWAL_RECORD = "off"; delete env.TRIPO_API_KEY; vi.restoreAllMocks(); });

async function ok<T>(res: Response): Promise<T> {
  if (res.status >= 300) throw new Error(`${res.url} ${res.status} ${await res.text()}`);
  return (await res.json()) as T;
}
const deliver = (bodies: QueueBody[]) => handleQueueBatch({
  queue: "test", ackAll() {}, retryAll() {},
  messages: bodies.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), body, attempts: 1, ack() {}, retry() {} })),
} as unknown as MessageBatch<QueueBody>, env);

/* ---- backup and restore of the emulated stores ---- */

type Row = Record<string, string | number | null>;
interface Copy { rows: Record<string, Row[]>; objects: { key: string; bytes: ArrayBuffer; http?: R2HTTPMetadata; custom?: Record<string, string> }[] }

async function tables() {
  const { results } = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all<{ name: string }>();
  // Admin history and telemetry are append-only and hold no project data.
  return results.map(r => r.name).filter(n => !/^(sqlite_|_cf_|d1_|admin_|telemetry_|request_|auth_events|fleet_)/.test(n));
}
async function copy(): Promise<Copy> {
  const rows: Copy["rows"] = {};
  for (const name of await tables()) rows[name] = (await env.DB.prepare(`SELECT * FROM ${name}`).all<Row>()).results;
  const objects: Copy["objects"] = [];
  for (const { key } of (await env.BUCKET.list()).objects) {
    const o = (await env.BUCKET.get(key))!;
    objects.push({ key, bytes: await o.arrayBuffer(), http: o.httpMetadata, custom: o.customMetadata });
  }
  return { rows, objects };
}
async function restore(backup: Copy) {
  const started = Date.now();
  await env.DB.batch([
    env.DB.prepare("PRAGMA defer_foreign_keys = ON"),
    ...Object.keys(backup.rows).map(name => env.DB.prepare(`DELETE FROM ${name}`)),
    ...Object.entries(backup.rows).flatMap(([name, rows]) => rows.map(row => {
      const cols = Object.keys(row);
      return env.DB.prepare(`INSERT INTO ${name} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`).bind(...Object.values(row));
    })),
  ]);
  const d1 = Date.now();
  for (const { key } of (await env.BUCKET.list()).objects) await env.BUCKET.delete(key);
  for (const o of backup.objects) await env.BUCKET.put(o.key, o.bytes, { httpMetadata: o.http, customMetadata: o.custom });
  return { d1Ms: d1 - started, r2Ms: Date.now() - d1 };
}

/* ---- the fixture ---- */

interface World {
  project: string; scene: string; doomedScene: string; take: string; takeBody: string; draftKey: string;
  keptFile: string; deletedFile: string; keptLink: { id: string; token: string }; revokedLink: { id: string; token: string };
  keptToken: { id: string; token: string }; revokedToken: { id: string; token: string };
  chat: string; task: string; sentJob: string; unsentJob: string; runningJob: string; exportId: string; messages: QueueBody[]; exportMessages: QueueBody[];
  closedAt?: string;
}
/** A new platform in its own place on the 24 × 18 m stage. */
const add = (id: string, place = 0) =>
  [{ type: "add", object: primitive("platform", id, { size: { width: 1, depth: 1, height: 1 }, position: { x: (place % 6) * 3 - 8, y: 0.5, z: Math.floor(place / 6) * 3 - 6 } }) }];
/** Read the scene with an API token, as a connected tool does. */
const asTool = (token: string, sceneId: string) => requestWithBearer(token, "/api/mcp",
  json("POST", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_scene", arguments: { sceneId } } }));
const editAt = (user: TestUser, scene: string, baseRevision: number, ops: unknown) =>
  requestAs(user, `/api/scenes/${scene}/ops`, json("POST", { baseRevision, ops }));
async function editTo(scene: string, revision: number, label: string) {
  for (let at = (await getScene(owner, scene)).revision; at < revision; at++)
    expect((await editAt(owner, scene, at, add(`${label}-${at + 1}`, at + 1))).status).toBe(200);
}
const saveDraft = (user: TestUser, project: string, baseVersion: number, brief: string) =>
  requestAs(user, `/api/projects/${project}/brief-draft`, json("PUT", {
    baseVersion, mutationId: crypto.randomUUID(), brief, discipline: "stage", references: [],
  }));

const upload = async (project: string, n: number) => (await ok<{ id: string }>(await requestAs(owner, `/api/projects/${project}/files`, {
  method: "POST", headers: { "Content-Type": "image/png", "X-Filename": `${n}.png` }, body: png(n),
}))).id;

async function seed(): Promise<World> {
  const scene = await createScene(owner), project = scene.projectId;
  const doomed = await ok<{ id: string }>(await requestAs(owner, `/api/projects/${project}/scenes`, json("POST", { title: "Deleted later" })));
  const [keptFile, deletedFile] = [await upload(project, 1), await upload(project, 2)];
  await editTo(scene.id, 7, "early");
  const take = (await ok<{ id: string }>(await requestAs(owner, `/api/scenes/${scene.id}/takes`, json("POST", { name: "Before" })))).id;
  await editTo(scene.id, 9, "early");
  const link = async () => {
    const l = await ok<{ link: { id: string }; token: string }>(await requestAs(owner, `/api/scenes/${scene.id}/review-links`, json("POST", { access: "comment", takeId: take })));
    return { id: l.link.id, token: l.token };
  };
  const token = () => requestAs(owner, "/api/tokens", json("POST", { label: "tool", clientKind: "blender", sceneId: scene.id })).then(r => ok<{ id: string; token: string }>(r));
  const job = async () => (await insertJob(env, { userId: owner.id, projectId: project, request: { kind: "prompt", provider: "tripo", userId: owner.id, prompt: "Synthetic" } })).id;
  expect((await saveDraft(owner, project, 0, "First words")).status).toBe(201);
  const [sentJob, unsentJob, runningJob] = [await job(), await job(), await job()];
  const messages = sent.splice(0) as GenerationMessage[];
  await deliver(messages.filter(m => (m as GenerationMessage).jobId === runningJob));
  const pkg = await ok<{ id: string }>(await requestAs(owner, `/api/scenes/${scene.id}/exports`, json("POST", { kind: "engine", options: { target: "ue5" } })));
  return {
    project, scene: scene.id, doomedScene: doomed.id, take, takeBody: await (await requestAs(owner, `/api/takes/${take}`)).text(),
    draftKey: `users/${owner.id}/projects/${project}/brief-draft.json`, keptFile, deletedFile,
    keptLink: await link(), revokedLink: await link(), keptToken: await token(), revokedToken: await token(),
    chat: await chatWith(project, "Deleted words"),
    task: (await ok<{ id: string }>(await requestAs(owner, "/api/tasks", json("POST", { projectId: project, title: "Deleted later" })))).id,
    sentJob, unsentJob, runningJob, exportId: pkg.id, messages, exportMessages: sent.splice(0),
  };
}
/** A chat whose message is also the project's preview line. */
async function chatWith(project: string, text: string) {
  const { id } = await ok<{ id: string }>(await requestAs(owner, `/api/projects/${project}/chats`, json("POST", { title: "Deleted later" })));
  await env.DB.batch([
    env.DB.prepare("INSERT INTO chat_messages (id, project_id, chat_id, user_id, role, content) VALUES ('m1', ?, ?, ?, 'user', ?)").bind(project, id, owner.id, text),
    env.DB.prepare("UPDATE projects SET last_message = ? WHERE id = ?").bind(text, project),
  ]);
  return id;
}
const preview = (w: World) => env.DB.prepare("SELECT last_message FROM projects WHERE id = ?").bind(w.project).first("last_message");
const fileKey = (w: World, id: string) => `users/${owner.id}/projects/${w.project}/files/${id}`;

/** What happens on the live project after the backup, up to revision 12. */
async function liveOn(w: World) {
  await editTo(w.scene, 12, "live");
  await upload(w.project, 3);
  expect((await saveDraft(owner, w.project, 1, "Later words")).status).toBe(200);
  expect((await requestAs(owner, `/api/projects/${w.project}/files/${w.deletedFile}`, { method: "DELETE" })).status).toBe(204);
  expect((await requestAs(owner, `/api/scenes/${w.doomedScene}`, { method: "DELETE" })).status).toBe(204);
  // Hidden for 30 days first (#353). It is deleted for good, and recorded, by the hourly sweep after that.
  expect(await sweepDeleted(env, Date.now() + (DELETED_DAYS + 1) * 86_400_000)).toEqual({ deleted: 1, failed: 0 });
  expect((await requestAs(owner, `/api/review-links/${w.revokedLink.id}`, { method: "DELETE" })).status).toBe(204);
  expect((await requestAs(owner, `/api/tokens/${w.revokedToken.id}`, { method: "DELETE" })).status).toBe(204);
  for (const path of [`chats/${w.chat}`, `tasks/${w.task}`])
    expect((await requestAs(owner, `/api/${path}`, { method: "DELETE" })).status).toBe(204);
  // Deleted, then uploaded again: it must stay.
  expect((await requestAs(owner, `/api/projects/${w.project}/files/${w.keptFile}`, { method: "DELETE" })).status).toBe(204);
  expect(await upload(w.project, 1)).toBe(w.keptFile);
  await deliver(w.messages.filter(m => (m as GenerationMessage).jobId === w.sentJob));
  expect(start).toHaveBeenCalledTimes(2);
}
const people = { generation: 3, preparedBy: "initiator", verifiedBy: "validator", approvedBy: "resumer", evidenceFreshUntil: 100 };
interface Backup { takenAt: string; manifest: RecoveryManifest; digests: Record<string, string> }

/** Ask the live record and coordinators, as a real restore would. Only the draft version and the unsent job are supplied. */
async function read(w: World, backup: Backup) {
  const { scenes } = await observe(w);
  return fromRecords(backup.manifest,
    { userId: owner.id, takenAt: backup.takenAt, closedAt: w.closedAt!, revisionsKeptSince: backup.takenAt },
    await readRestoreRecords(env, owner.id, scenes.map(s => s.id)), (await readRestoredState(env, owner.id, w.project)).scenes);
}
async function authorize(w: World, backup: Backup) {
  const records = await read(w, backup);
  if (records.state !== "read") throw new Error(records.missing.join(", "));
  const verified = prepareIsolatedRestore(records.backup, { projectId: w.project, ...people, ...records.history }, await graphDigest(w.scene), 10);
  if (verified.state !== "verified") throw new Error("The restore was held");
  const current: CurrentCounters = { sceneRevisions: records.sceneRevisions, briefDraftVersion: 2, briefDraftDiscarded: false, neverDispatched: [w.unsentJob], revokedAdminGrants: records.adminGrants, revokedChecks: records.revokedChecks };
  return { verified, current };
}

/** Read the closed environment straight from its stores. */
async function observe(w: World): Promise<RestoredState> {
  const ids = async (sql: string) => (await env.DB.prepare(sql).all<{ id: string }>()).results.map(r => r.id);
  const media: Record<string, string> = {};
  for (const { key } of (await env.BUCKET.list()).objects)
    if (key !== w.draftKey) media[key] = await sha256Hex(new Uint8Array(await (await env.BUCKET.get(key))!.arrayBuffer()));
  const draft = await env.BUCKET.get(w.draftKey);
  const stored = draft ? await draft.json<{ version: number; discarded?: true }>() : null;
  return {
    scenes: (await env.DB.prepare("SELECT id, revision FROM scenes").all<{ id: string; revision: number }>()).results,
    chats: await ids("SELECT id FROM project_chats"),
    tasks: await ids("SELECT id FROM tasks"),
    media,
    grants: [
      ...(await ids("SELECT id FROM review_links WHERE revoked_at IS NULL")).map(id => `review-link:${id}`),
      ...(await ids("SELECT id FROM api_tokens WHERE revoked_at IS NULL")).map(id => `api-token:${id}`),
    ],
    unfinishedJobs: await ids("SELECT id FROM generation_jobs WHERE status IN ('queued','running')"),
    unfinishedExports: await ids("SELECT id FROM export_packages WHERE status IN ('queued','running') AND cancelled_at IS NULL"),
    adminGrants: await ids("SELECT id FROM admin_grants WHERE revoked_at IS NULL"),
    fileChecks: await ids("SELECT revision AS id FROM project_media_versions WHERE state <> 'revoked'"),
    proposals: await ids("SELECT id FROM mcp_proposals WHERE status = 'pending'"),
    sessions: (await env.DB.prepare("SELECT COUNT(*) AS n FROM sessions").first<{ n: number }>())!.n,
    recoveryLinks: (await env.DB.prepare("SELECT COUNT(*) AS n FROM password_resets").first<{ n: number }>())!.n,
    briefDraft: stored && { version: stored.version, discarded: !!stored.discarded },
  };
}
const graphDigest = async (scene: string) =>
  sha256Hex((await env.DB.prepare("SELECT graph FROM scenes WHERE id = ?").bind(scene).first<{ graph: string }>())!.graph);

async function manifestOf(w: World): Promise<{ manifest: RecoveryManifest; digests: Record<string, string> }> {
  const state = await observe(w);
  return {
    digests: state.media,
    manifest: {
      projectId: w.project, revision: state.scenes.find(s => s.id === w.scene)!.revision, sceneDigest: await graphDigest(w.scene),
      historyThrough: 0, media: Object.keys(state.media), grants: state.grants,
    },
  };
}

async function reconcile(w: World, backup: Backup) {
  const { verified, current } = await authorize(w, backup);
  const plan = planReopen(verified, await observe(w), backup.digests, current, new Date().toISOString());
  if (plan.state !== "ready") throw new Error(plan.missing.join(", "));
  await env.DB.batch(plan.statements.map(s => env.DB.prepare(s.sql).bind(...s.params)));
  for (const key of plan.deleteMedia) await env.BUCKET.delete(key);
  if (plan.briefDraft) {
    const old = await env.BUCKET.get(w.draftKey);
    const text = old && !plan.briefDraft.discarded ? await old.json<object>() : { brief: "", discipline: null, references: [], fields: {}, discarded: true };
    await env.BUCKET.put(w.draftKey, JSON.stringify({ ...text, version: plan.briefDraft.version, base: undefined, mutationId: "" }));
  }
  return { verified, current, plan };
}
async function signIn(): Promise<TestUser> {
  const res = await request("/api/auth/login", json("POST", { email: OWNER, password: PASSWORD }));
  expect(res.status).toBe(200);
  return { ...owner, cookie: (res.headers.get("set-cookie") ?? "").split(";")[0] };
}
const jobRow = (id: string) => env.DB.prepare("SELECT status, status_reason, cost_credits, output_keys, provider_job_id FROM generation_jobs WHERE id = ?")
  .bind(id).first<{ status: string; status_reason: string | null; output_keys: string }>();

/** Back up at 9, build different content also numbered 12 from it, then live on to 12. */
async function timeline() {
  const w = await seed();
  const nine = { takenAt: new Date().toISOString(), copy: await copy(), ...(await manifestOf(w)) };
  await editTo(w.scene, 12, "other");
  const twelve = { takenAt: new Date().toISOString(), copy: await copy(), ...(await manifestOf(w)) };
  await restore(nine.copy);
  await liveOn(w);
  // Closed to people, tools and queues; the hourly run still happens.
  w.closedAt = new Date().toISOString();
  await sweepRevocations(env, Date.now());
  return {
    w, nine, twelve, liveDigest: await graphDigest(w.scene), liveObjects: (await getScene(owner, w.scene)).objects.map(o => o.id),
    liveMedia: Object.keys((await observe(w)).media),
  };
}

it("control: a plain restore brings back the file, the scene, the access and the paid run, and takes an edit made on other content", async () => {
  const { w, twelve, liveDigest } = await timeline();
  await restore(twelve.copy);
  expect(twelve.manifest.revision).toBe(12);
  expect(await graphDigest(w.scene)).not.toBe(liveDigest);
  expect((await requestAs(owner, `/api/projects/${w.project}/files/${w.deletedFile}`)).status).toBe(200);
  expect((await requestAs(owner, `/api/scenes/${w.doomedScene}`)).status).toBe(200);
  expect((await request(`/api/review/${w.revokedLink.token}`)).status).toBe(200);
  expect((await asTool(w.revokedToken.token, w.scene)).status).toBe(200);
  expect(await observe(w)).toMatchObject({ chats: expect.arrayContaining([w.chat]), tasks: [w.task] });
  await deliver(w.messages.filter(m => (m as GenerationMessage).jobId === w.sentJob));
  expect(start).toHaveBeenCalledTimes(3);
  expect((await editAt(owner, w.scene, 12, add("stale"))).status).toBe(200);
});

describe.each([["revision 9", "nine"], ["different content also numbered 12", "twelve"]] as const)("restored to %s", (label, which) => {
  it("reopens above every issued revision with nothing withdrawn, and refuses old editors, messages and attempts", async () => {
    const t = await timeline(), { w } = t, backup = t[which];
    // An editor opened before the restore: coordinators are not restarted, but its session is gone.
    const socket = (await requestAs(owner, `/api/scenes/${w.scene}/live`, { headers: { Upgrade: "websocket" } })).webSocket!;
    socket.accept();
    const began = Date.now();
    const elapsed = await restore(backup.copy);
    const { plan, verified, current } = await reconcile(w, backup);
    const problems = reopenProblems(plan, await observe(w));
    expect(problems).toEqual([]);
    const reopenedMs = Date.now() - began;
    expect(verified.generation).toBe(4);

    // Old session first, then a new sign-in.
    expect((await requestAs(owner, `/api/scenes/${w.scene}`)).status).toBe(401);
    const user = await signIn();
    const scene = await getScene(user, w.scene);
    expect(scene.revision).toBe(13);
    const restoredIds = scene.objects.map(o => o.id);
    expect(restoredIds).toContain("early-9");
    expect(restoredIds).not.toContain("live-12");
    expect(restoredIds.includes("other-12")).toBe(which === "twelve");

    // Work done after the backup is lost, and is counted rather than hidden.
    const lost = {
      sceneEdits: t.liveObjects.filter(id => !restoredIds.includes(id)).length,
      objects: t.liveMedia.filter(key => !(key in plan.media)).length,
      briefDraftVersions: current.briefDraftVersion - 1,
    };
    expect(lost).toEqual({ sceneEdits: 3, objects: 1, briefDraftVersions: 1 });

    // Withdrawn things stay withdrawn; the rest works.
    const file = (id: string) => requestAs(user, `/api/projects/${w.project}/files/${id}`);
    expect((await file(w.deletedFile)).status).toBe(404);
    expect(new Uint8Array(await (await file(w.keptFile)).arrayBuffer())).toEqual(png(1));
    expect((await requestAs(user, `/api/scenes/${w.doomedScene}`)).status).toBe(404);
    expect((await request(`/api/review/${w.revokedLink.token}`)).status).toBe(410);
    expect((await request(`/api/review/${w.keptLink.token}`)).status).toBe(200);
    expect((await asTool(w.revokedToken.token, w.scene)).status).toBe(401);
    expect((await asTool(w.keptToken.token, w.scene)).status).toBe(200);
    // Work saved before the backup still reads the same.
    expect(await (await requestAs(user, `/api/takes/${w.take}`)).text()).toBe(w.takeBody);

    expect((await observe(w)).chats).not.toContain(w.chat);
    expect(await preview(w)).toBeNull();
    expect((await observe(w)).tasks).toEqual([]);

    // A stale editor: every old base is refused, and its open socket is closed; the
    // edit it holds is intact and goes in once it is based on what is there now.
    const draft = { baseRevision: 12, ops: add("unsaved") }, kept = JSON.stringify(draft);
    for (const base of [9, 10, 11, 12]) {
      const res = await editAt(user, w.scene, base, draft.ops);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ details: { revision: 13 } });
    }
    const closed = new Promise<number>(done => socket.addEventListener("close", e => done(e.code), { once: true }));
    socket.send(kept);
    expect(await closed).toBe(4401);
    expect((await getScene(user, w.scene)).revision).toBe(13);
    expect((await saveDraft(user, w.project, 2, "Old tab")).status).toBe(409);
    expect(await (await requestAs(user, `/api/projects/${w.project}/brief-draft`)).json()).toMatchObject({ version: 3, brief: "First words" });
    expect(JSON.stringify(draft)).toBe(kept);
    expect((await editAt(user, w.scene, 13, draft.ops)).status).toBe(200);

    // Every old message again, then both old attempts reporting success.
    const objects = (await env.BUCKET.list()).objects.map(o => o.key).sort();
    const cost = () => env.DB.prepare("SELECT COALESCE(SUM(cost_credits), 0) AS n FROM generation_jobs").first<{ n: number }>();
    const before = await cost();
    expect([w.messages.length, w.exportMessages.length > 1]).toEqual([3, true]);
    await deliver([...w.messages, ...w.exportMessages]);
    for (const id of [w.sentJob, w.unsentJob, w.runningJob])
      expect(await runDurableObjectAlarm(env.GENERATION_JOB.get(env.GENERATION_JOB.idFromName(id))), id).toBe(true);
    expect(start).toHaveBeenCalledTimes(2);
    expect(poll).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
    expect(await cost()).toEqual(before);
    expect((await env.BUCKET.list()).objects.map(o => o.key).sort()).toEqual(objects);
    expect(plan.unresolvedJobs.sort()).toEqual([w.sentJob, w.runningJob].sort());
    for (const id of plan.unresolvedJobs) expect(await jobRow(id)).toMatchObject({ status: "blocked", status_reason: RESTORED_JOB_REASON, output_keys: "[]" });
    expect(await jobRow(w.unsentJob)).toMatchObject({ status: "interrupted" });
    expect((await requestAs(user, `/api/jobs/${w.sentJob}/retry`, json("POST", {}))).status).toBe(409);

    console.log(`REHEARSAL ${JSON.stringify({
      restoredTo: label, reopenedAt: 13, highestIssued: 12, contentFrom: backup.manifest.revision,
      lost,
      removed: { objects: plan.deleteMedia.length, scenes: verified.deletedScenes.length, grants: backup.manifest.grants.length - plan.grants.length },
      unresolvedJobs: plan.unresolvedJobs.length, elapsedMs: { ...elapsed, untilVerified: reopenedMs }, problems,
    })}`);
  });
});

it("stays closed when evidence is missing, and when the reconciliation did not run in full", async () => {
  const { w, nine } = await timeline();
  await restore(nine.copy);
  const { verified, current } = await authorize(w, nine);
  const state = await observe(w), at = new Date().toISOString();
  const held = (change: Partial<CurrentCounters>, digests = nine.digests, observed = state) => {
    const plan = planReopen(verified, observed, digests, { ...current, ...change }, at);
    return plan.state === "held" ? plan.missing : [];
  };
  expect(held({ sceneRevisions: {} })).toEqual([`highest revision of scene ${w.scene}`]);
  expect(held({ sceneRevisions: { [w.scene]: 8 } })).toEqual([`highest revision of scene ${w.scene}`]);
  expect(held({ briefDraftVersion: 0 })).toEqual(["highest brief draft version"]);
  const kept = fileKey(w, w.keptFile);
  expect(held({}, { ...nine.digests, [kept]: "0".repeat(64) })).toEqual([`matching bytes for ${kept}`]);
  const { [kept]: _lost, ...rest } = state.media;
  expect(held({}, nine.digests, { ...state, media: rest })).toEqual([`object ${kept}`]);

  const plan = planReopen(verified, state, nine.digests, current, at);
  if (plan.state !== "ready") throw new Error("Expected a plan");
  const open = reopenProblems(plan, state);
  for (const part of [`scene ${w.scene}`, `chat ${w.chat}`, `task ${w.task}`, `scene ${w.doomedScene}`, fileKey(w, w.deletedFile), `review-link:${w.revokedLink.id}`,
    `api-token:${w.revokedToken.id}`, `job ${w.sentJob}`, `job ${w.runningJob}`, `export ${w.exportId}`, "sessions remain", "brief draft"])
    expect(open.filter(p => p.includes(part)), part).toHaveLength(1);
  // Rerunning on a reconciled copy is refused: start again from the backup.
  await reconcile(w, nine);
  const again = planReopen(verified, await observe(w), nine.digests, current, at);
  expect(again.state).toBe("held");
});

it.each(["the database statements", "the object deletes"])("stays closed when interrupted after %s, and a new start from the backup reopens", async (stop) => {
  const { w, nine } = await timeline();
  await restore(nine.copy);
  const { verified, current } = await authorize(w, nine);
  const plan = planReopen(verified, await observe(w), nine.digests, current, new Date().toISOString());
  if (plan.state !== "ready") throw new Error("Expected a plan");
  await env.DB.batch(plan.statements.map(s => env.DB.prepare(s.sql).bind(...s.params)));
  if (stop !== "the database statements")
    for (const key of plan.deleteMedia) await env.BUCKET.delete(key);
  const left = ["the brief draft is not as planned"];
  if (stop === "the database statements") left.unshift(`object ${fileKey(w, w.deletedFile)} is not as planned`);
  expect(reopenProblems(plan, await observe(w))).toEqual(left);
  // Continuing on the changed copy is refused; the backup is untouched, so start again.
  expect(planReopen(verified, await observe(w), nine.digests, current, "now").state).toBe("held");
  await restore(nine.copy);
  const again = await reconcile(w, nine);
  expect(reopenProblems(again.plan, await observe(w))).toEqual([]);
  expect(again.plan.sceneRevisions[w.scene]).toBe(13);
});

it("stays closed when the record itself was put back to the time of the backup", async () => {
  const { w, nine } = await timeline();
  await restore(nine.copy);
  // Every object of the account went back, its witness too.
  await runInDurableObject(env.WITHDRAWAL_LOG.get(env.WITHDRAWAL_LOG.idFromName(`witness:${owner.id}`)), (_, state) => state.storage.deleteAll());
  // As a copy made with the backup would be: nothing after it, and no hourly run since.
  await runInDurableObject(env.WITHDRAWAL_LOG.get(env.WITHDRAWAL_LOG.idFromName(owner.id)), (_, state) => {
    state.storage.sql.exec("DELETE FROM entries");
    state.storage.sql.exec("DELETE FROM state");
  });
  await runInDurableObject(env.WITHDRAWAL_LOG.get(env.WITHDRAWAL_LOG.idFromName("coverage")), (_, state) => {
    state.storage.sql.exec("UPDATE state SET value = ? WHERE key = 'last'", nine.takenAt);
  });
  // And a coordinator below the restored scene.
  await runInDurableObject(env.SCENE_GRAPH.get(env.SCENE_GRAPH.idFromName(w.scene)), (_, state) => {
    state.storage.sql.exec("UPDATE issued_revision SET revision = 7");
  });
  const r = await read(w, nine);
  expect(r.state === "held" && r.missing).toEqual([
    "an hourly run of the withdrawal record after closing",
    `the highest revision of scene ${w.scene}: its coordinator says 7, below the backup's 9`,
  ]);
});

it("does not bring back the text of a brief draft discarded after the backup", async () => {
  const { w, nine } = await timeline();
  await restore(nine.copy);
  const { verified, current } = await authorize(w, nine);
  const plan = planReopen(verified, await observe(w), nine.digests, { ...current, briefDraftVersion: 3, briefDraftDiscarded: true }, "now");
  expect(plan.state === "ready" && plan.briefDraft).toEqual({ version: 4, discarded: true });
  const none = planReopen(verified, { ...(await observe(w)), briefDraft: null }, nine.digests, current, "now");
  expect(none.state === "ready" && none.briefDraft).toEqual({ version: 3, discarded: true });
});

it("stays closed when the record has a gap, has an unanswered deletion, or was off", async () => {
  const { w, nine } = await timeline();
  await restore(nine.copy);
  const record = env.WITHDRAWAL_LOG.get(env.WITHDRAWAL_LOG.idFromName(owner.id));
  const missing = async () => { const r = await read(w, nine); return r.state === "held" ? r.missing : []; };
  expect(await missing()).toEqual([]);

  const asked = await record.ask({ kind: "task", id: "half-deleted" });
  expect(await missing()).toEqual([`a decision on entry ${asked}: was task half-deleted deleted?`]);
  await record.settle(asked);
  await runInDurableObject(record, (_, state) => { state.storage.sql.exec("DELETE FROM entries WHERE seq = 3"); });
  expect(await missing()).toEqual(["entry 3 of the withdrawal record"]);

  env.WITHDRAWAL_RECORD = "off";
  await sweepRevocations(env, Date.now());
  expect(await missing()).toHaveLength(3);
});

it("reads a deleted scene's highest revision from its coordinator", async () => {
  const { w } = await timeline();
  const { issuedRevisions } = await readRestoreRecords(env, owner.id, [w.scene, w.doomedScene, "never-existed"]);
  expect(issuedRevisions).toEqual({ [w.scene]: 12, [w.doomedScene]: expect.any(Number), "never-existed": null });
});

/* ---- the whole database, through the runner ---- */

const operators = { generation: 3, preparedBy: "initiator", verifiedBy: "validator", approvedBy: "resumer", evidenceFreshUntil: Number.MAX_SAFE_INTEGER };
/** What a person must answer for every restore, and the schema the Worker under test has. */
const settled = { migration: env.TEST_MIGRATIONS!.at(-1)!.name, signInsCheckedBy: "validator", plansCheckedBy: "validator" };
const stores = (change: Partial<RestoreStores> = {}): RestoreStores => ({
  scope: () => readRestoredScope(env),
  observe: (userId, projectId) => readRestoredState(env, userId, projectId),
  records: (userId, sceneIds) => readRestoreRecords(env, userId, sceneIds),
  raiseRevisions: revisions => raiseIssuedRevisions(env, revisions),
  apply: async statements => { await env.DB.batch(statements.map(s => env.DB.prepare(s.sql).bind(...s.params))); },
  removeMedia: async keys => { for (const key of keys) await env.BUCKET.delete(key); },
  writeDraft: async (userId, projectId, draft) => {
    const key = `users/${userId}/projects/${projectId}/brief-draft.json`, old = await env.BUCKET.get(key);
    const text = old && !draft.discarded ? await old.json<object>() : { brief: "", discipline: null, references: [], fields: {}, discarded: true };
    await env.BUCKET.put(key, JSON.stringify({ ...text, version: draft.version, base: undefined, mutationId: "" }));
  },
  ...change,
});
/** Two accounts in one database: the usual project, and a neighbour with one scene edited only after the backup. */
async function twoAccounts() {
  const w = await seed();
  const neighbour = await registerUser("neighbour@example.test");
  // Created and not edited, so the backup has it at 0.
  const scene = await ok<{ id: string; projectId: string }>(await requestAs(neighbour, "/api/scenes/create", json("POST", {
    requestId: crypto.randomUUID(), project: { kind: "new", title: "Neighbour", category: "stage-design" }, title: "Untouched", discipline: "stage",
  })));
  const at = new Date().toISOString(), taken = await copy();
  const backupOf = async (userId: string, projectId: string, sceneId: string, draft: ProjectBackup["draft"], neverDispatched: string[] = []): Promise<ProjectBackup> => {
    const state = await readRestoredState(env, userId, projectId), digest = await graphDigest(sceneId);
    return { userId, draft, neverDispatched, mediaDigests: state.media, sceneRevisions: Object.fromEntries(state.scenes.map(s => [s.id, s.revision])), observedSceneDigest: digest, manifest: {
      projectId, revision: state.scenes.find(s => s.id === sceneId)!.revision, sceneDigest: digest, historyThrough: 0, media: Object.keys(state.media), grants: state.grants } };
  };
  const projects = [
    await backupOf(owner.id, w.project, w.scene, { briefDraftVersion: 2, briefDraftDiscarded: false }, [w.unsentJob]),
    await backupOf(neighbour.id, scene.projectId, scene.id, { briefDraftVersion: 0, briefDraftDiscarded: false }),
  ];
  await liveOn(w);
  expect((await editAt(neighbour, scene.id, 0, add("after-backup"))).status).toBe(200);
  const closedAt = new Date().toISOString();
  await sweepRevocations(env, Date.now());
  await restore(taken);
  const run: RestoreRun = { target: "local", takenAt: at, closedAt, revisionsKeptSince: at, authority: operators, now: Date.now(), ...settled, projects,
    recentlyDeletedCheckedBy: { [owner.id]: "validator", [neighbour.id]: "validator" } };
  return { w, neighbour, scene, taken, run };
}
const everything = async () => JSON.stringify(await copy(), (_, v) => v instanceof ArrayBuffer ? [...new Uint8Array(v)] : v);

it("runner: reopens every project of a restored database, or changes nothing", async () => {
  const { w, neighbour, scene, taken, run } = await twoAccounts();
  const before = await everything();
  const held = async (change: Partial<RestoreRun>, s = stores()) => {
    const out = await runRestore({ ...run, ...change }, s);
    expect(await everything()).toBe(before);
    return out.state === "held" ? out.missing : [out.state];
  };
  expect(await held({ target: "production" })).toEqual([expect.stringContaining("the owner's approval")]);
  expect(await held({ projects: run.projects.slice(0, 1) })).toEqual([`a backup of project ${scene.projectId}, which is in the restored copy`]);
  expect(await held({ projects: [...run.projects, run.projects[0]] })).toEqual(["one backup for each project, not two"]);
  expect(await held({ authority: { ...operators, approvedBy: "initiator" } })).toHaveLength(2);
  expect(await held({}, stores({ records: async () => { throw new Error("no answer"); } }))).toEqual(["a complete reading: no answer"]);

  // One neighbour's lost coordinator keeps everyone closed. The backup has the scene at 0, as if never edited.
  const coordinator = env.SCENE_GRAPH.get(env.SCENE_GRAPH.idFromName(scene.id));
  await runInDurableObject(coordinator, (_, state) => state.storage.deleteAll());
  expect(await held({})).toEqual([`${scene.projectId}: the highest revision of scene ${scene.id}: it was edited while recording was on, and its coordinator has no number`]);

  // A person finds the number elsewhere.
  const [mine, theirs] = run.projects, answered = { ...run, projects: [mine, { ...theirs, highest: { [scene.id]: 1 } }] };
  const stopped = await runRestore(answered, stores({ removeMedia: async () => { throw new Error("lost connection"); } }));
  expect(stopped).toEqual({ state: "stopped", problems: ["the run was interrupted: lost connection"] });
  // Continuing on the changed copy is refused. Starting again from the backup works.
  const again = await runRestore(answered, stores());
  expect(again.state === "held" && again.missing).toEqual(expect.arrayContaining([`${w.project}: an unchanged copy of the backup: scene ${w.scene} is at 13, and the backup has 9`]));
  await restore(taken);
  // The stopped run had already told the coordinators 13 and 2, so this one opens above them.
  const done = await runRestore(answered, stores());
  expect(done).toMatchObject({ state: "ready-to-open", generation: 4, sceneRevisions: { [w.scene]: 14, [scene.id]: 3 } });
  expect(done.state === "ready-to-open" && done.unresolvedJobs.sort()).toEqual([w.sentJob, w.runningJob].sort());
  expect((await requestAs(neighbour, `/api/scenes/${scene.id}`)).status).toBe(401);
  const user = await signIn();
  expect((await requestAs(user, `/api/projects/${w.project}/files/${w.deletedFile}`)).status).toBe(404);
  expect((await editAt(user, w.scene, 12, add("stale"))).status).toBe(409);
});

/** The figures of docs/project-restore-rehearsal.md. Small on purpose: local emulation says nothing about real speed. */
it("runner: times a whole recovery of ten accounts and counts what is lost", async () => {
  const PROJECTS = 10, SCENES = 5, FILES = 3, LATER = 2;
  const made: { user: TestUser; project: string; scenes: string[] }[] = [];
  // `editTo` and `upload` act for `owner`, so each account takes that place in turn.
  for (let p = 0; p < PROJECTS; p++) {
    owner = await registerUser(`recovery-${p}@example.test`, PASSWORD);
    const first = await createScene(owner), scenes = [first.id];
    while (scenes.length < SCENES)
      scenes.push((await ok<{ id: string }>(await requestAs(owner, `/api/projects/${first.projectId}/scenes`, json("POST", { title: `S${scenes.length}` })))).id);
    for (const id of scenes) await editTo(id, 1, "kept");
    for (let f = 0; f < FILES; f++) await upload(first.projectId, f);
    made.push({ user: owner, project: first.projectId, scenes });
  }
  const takenAt = new Date().toISOString(), backupStart = Date.now(), taken = await copy(), backupMs = Date.now() - backupStart;
  const projects: ProjectBackup[] = [];
  for (const { user, project, scenes } of made) {
    const state = await readRestoredState(env, user.id, project), digest = await graphDigest(scenes[0]);
    projects.push({ userId: user.id, draft: { briefDraftVersion: 0, briefDraftDiscarded: false }, mediaDigests: state.media, observedSceneDigest: digest,
      sceneRevisions: Object.fromEntries(state.scenes.map(s => [s.id, s.revision])),
      manifest: { projectId: project, revision: 1, sceneDigest: digest, historyThrough: 0, media: Object.keys(state.media), grants: state.grants } });
  }
  // Work after the backup: two edits in one scene of each project, one new file, and one file deleted.
  for (const { user, project, scenes } of made) {
    owner = user;
    await editTo(scenes[0], 1 + LATER, "later");
    await upload(project, 9);
    expect((await requestAs(owner, `/api/projects/${project}/files/${await sha256Hex(png(0))}`, { method: "DELETE" })).status).toBe(204);
  }
  const lastWork = Date.now(), closedAt = new Date().toISOString();
  await sweepRevocations(env, Date.now());
  const live = new Map<string, number>(), files = (await env.BUCKET.list()).objects.length;
  for (const { id, revision } of (await env.DB.prepare("SELECT id, revision FROM scenes").all<{ id: string; revision: number }>()).results) live.set(id, revision);

  const began = Date.now(), copied = await restore(taken), copiedAt = Date.now();
  const out = await runRestore({ target: "local", takenAt, closedAt, revisionsKeptSince: takenAt, authority: operators, now: Date.now(), ...settled, projects,
    recentlyDeletedCheckedBy: Object.fromEntries(made.map(m => [m.user.id, "validator"])) }, stores());
  const done = Date.now();
  expect(out.state).toBe("ready-to-open");
  let lostEdits = 0;
  for (const [index, { user: account, project, scenes }] of made.entries()) {
    const res = await request("/api/auth/login", json("POST", { email: `recovery-${index}@example.test`, password: PASSWORD }));
    expect(res.status).toBe(200);
    const user = { ...account, cookie: (res.headers.get("set-cookie") ?? "").split(";")[0] };
    const back = await getScene(user, scenes[0]);
    lostEdits += live.get(scenes[0])! - projects[index].sceneRevisions[scenes[0]];
    expect(back.revision).toBe(2 + LATER);
    expect(back.objects.map(o => o.id).filter(id => id.startsWith("later"))).toEqual([]);
    expect((await editAt(user, scenes[0], 1 + LATER, add("stale", 9))).status).toBe(409);
    expect((await requestAs(user, `/api/projects/${project}/files/${await sha256Hex(png(0))}`)).status).toBe(404);
  }
  expect(lostEdits).toBe(PROJECTS * LATER);
  expect((await env.BUCKET.list()).objects.length).toBe(files - PROJECTS);
  console.log(`RECOVERY ${JSON.stringify({ accounts: PROJECTS, projects: PROJECTS, scenes: PROJECTS * SCENES, files: PROJECTS * FILES,
    ms: { backup: backupMs, ...copied, reconcileAndReadBack: done - copiedAt, untilReadyToOpen: done - began },
    lost: { sceneEdits: lostEdits, files: PROJECTS, workSinceBackupMs: lastWork - Date.parse(takenAt) }, returned: { deletedFiles: 0, staleEditsAccepted: 0 } })}`);
}, 60_000);

it("runner: a second restore opens above the first, so an edit made against the first is refused", async () => {
  const { w, neighbour, scene, taken, run } = await twoAccounts();
  expect(await runRestore(run, stores())).toMatchObject({ state: "ready-to-open", sceneRevisions: { [w.scene]: 13, [scene.id]: 2 } });
  // Nobody edits. Another restore of the same scenes follows.
  await restore(taken);
  expect(await runRestore(run, stores())).toMatchObject({ state: "ready-to-open", sceneRevisions: { [w.scene]: 14, [scene.id]: 3 } });
  const user = await signIn();
  for (const base of [9, 12, 13]) expect((await editAt(user, w.scene, base, add("first-restore"))).status).toBe(409);
  expect((await editAt(user, w.scene, 14, add("first-restore"))).status).toBe(200);
  expect(neighbour.id).not.toBe(owner.id);
});

it("runner: changes nothing in the copy when a coordinator cannot be told its new revision", async () => {
  const { run } = await twoAccounts(), before = await everything();
  expect(await runRestore(run, stores({ raiseRevisions: async () => { throw new Error("no answer"); } })))
    .toEqual({ state: "stopped", problems: ["the run was interrupted: no answer"] });
  expect(await everything()).toBe(before);
  // Told, but it did not keep it: read back before opening.
  const out = await runRestore(run, stores({ raiseRevisions: async () => {} }));
  expect(out.state === "stopped" && out.problems).toEqual([expect.stringMatching(/coordinator of scene .* is at 12, expected 13/), expect.stringMatching(/is at 1, expected 2/)]);
});

it("runner: does not open when an edit or a deletion got through while it ran", async () => {
  const { w, taken, run } = await twoAccounts();
  const during = (act: () => Promise<unknown>) => { const s = stores(); return { ...s, writeDraft: async (...a: Parameters<typeof s.writeDraft>) => { await s.writeDraft(...a); await act(); } }; };
  const edited = await runRestore(run, during(async () => expect((await editAt(await signIn(), w.scene, 13, add("during"))).status).toBe(200)));
  expect(edited.state === "stopped" && edited.problems.filter(p => !p.includes("sessions"))).toEqual([
    `${w.project}: scene ${w.scene} is at 14, expected 13`, `${w.project}: the coordinator of scene ${w.scene} is at 14, expected 13`]);
  await restore(taken);
  const deleted = await runRestore(run, during(() => record().withdrawn([{ kind: "chat", id: "deleted-during" }])));
  expect(deleted).toEqual({ state: "stopped", problems: [`${w.project}: the withdrawal record changed while the restore ran`] });
});

it("runner: holds for another schema, unsettled sign-ins or plans, and files of a project the copy does not have", async () => {
  const { neighbour, run } = await twoAccounts();
  await env.BUCKET.put(`users/${neighbour.id}/projects/made-later/files/x`, "synthetic");
  await env.BUCKET.put("users/gone/image.png", "synthetic");
  const before = await everything();
  const missing = async (change: Partial<RestoreRun>) => { const r = await runRestore({ ...run, ...change }, stores()); return r.state === "held" ? r.missing : [r.state]; };
  const files = [`the files of account gone`, "the files of project made-later"].map(i => `a decision by hand on ${i}, which belongs to no restored project`);
  expect((await missing({})).sort()).toEqual(files);
  await env.BUCKET.delete(["users/gone/image.png", `users/${neighbour.id}/projects/made-later/files/x`]);
  expect(await missing({ migration: "0099_later.sql" })).toEqual([expect.stringContaining(`its last migration is ${settled.migration}, and the Worker was built with 0099_later.sql`)]);
  expect(await missing({ signInsCheckedBy: " ", plansCheckedBy: undefined })).toEqual([expect.stringContaining("passwords and Google links"), expect.stringContaining("plan with Stripe")]);
  await env.BUCKET.put(`users/${neighbour.id}/projects/made-later/files/x`, "synthetic");
  await env.BUCKET.put("users/gone/image.png", "synthetic");
  expect(await everything()).toBe(before);
});

it.each(["in the backup", "made after the backup"])("runner: a file whose safety check was withdrawn stays unusable, with its check %s", async (when) => {
  const check = (w: World) => env.DB.prepare(`INSERT INTO project_media_versions (project_id, tenant_id, source_id, revision, digest, byte_length, policy_version, verifier, media_type, state, attempts, created_at, updated_at)
    VALUES (?, ?, 'project-file:synthetic:image/png', ?, ?, 9, 'v', 'synthetic', 'image/png', 'released', 1, 1, 1)`).bind(w.project, owner.id, w.keptFile, w.keptFile).run();
  const { w, taken, run } = await twoAccounts();
  await check(w);
  const backup = when === "in the backup" ? { ...taken, rows: { ...taken.rows, project_media_versions: (await copy()).rows.project_media_versions } } : taken;
  // The request itself could not record it; the hourly run does.
  if (when === "in the backup") env.WITHDRAWAL_RECORD = "off";
  expect(await revokeProjectFile(env, owner.id, w.project, w.keptFile)).toBe(1);
  env.WITHDRAWAL_RECORD = "on";
  await sweepRevocations(env, Date.now());
  expect((await record().history()).entries.filter(e => e.kind === "file-check")).toMatchObject([{ id: w.keptFile, projectId: w.project, change: "withdrawn" }]);
  await restore(backup);
  const file = async () => (await requestAs(await signIn(), `/api/projects/${w.project}/files/${w.keptFile}`)).status;
  expect(await file()).toBe(200);
  await restore(backup);
  expect((await runRestore(run, stores())).state).toBe("ready-to-open");
  expect(await file()).toBe(404);
});

it("runner: does not bring back a proposal to approve or a deleted task without a project", async () => {
  const { w, taken, run } = await twoAccounts();
  const now = new Date().toISOString();
  const rows = { ...taken.rows,
    tasks: [...taken.rows.tasks, { ...taken.rows.tasks[0], id: "personal", project_id: null }],
    mcp_proposals: [{ id: "asked", user_id: owner.id, scene_id: w.scene, token_id: w.keptToken.id, client_kind: "blender", calls: "[]", rows: "[]", credits: 0, revision: 9, status: "pending", command_id: null, created_at: now, decided_at: null }] };
  await record().withdrawn([{ kind: "task", id: "personal" }]);
  await restore({ ...taken, rows });
  expect((await runRestore(run, stores())).state).toBe("ready-to-open");
  expect(await env.DB.prepare("SELECT status FROM mcp_proposals WHERE id = 'asked'").first("status")).toBe("rejected");
  expect(await env.DB.prepare("SELECT count(*) AS n FROM tasks WHERE id = 'personal'").first("n")).toBe(0);
});

it("runner: holds for work and access that belongs to no restored project", async () => {
  const { run } = await twoAccounts();
  const visitor = await registerUser("no-project@example.test");
  const { id } = await ok<{ id: string }>(await requestAs(visitor, "/api/tokens", json("POST", { label: "tool", clientKind: "blender" })));
  const out = await runRestore(run, stores());
  expect(out.state === "held" && out.missing).toEqual([`a decision by hand on API token ${id}, which belongs to no restored project`]);
});

const record = () => env.WITHDRAWAL_LOG.get(env.WITHDRAWAL_LOG.idFromName(owner.id));
/** Everything one object stores, and a way to put it back, as point-in-time recovery of that object alone would. */
async function snapshot(name: string) {
  const stub = env.WITHDRAWAL_LOG.get(env.WITHDRAWAL_LOG.idFromName(name));
  const saved = await runInDurableObject(stub, (_, state) => ["entries", "state", "edited_scenes"].map(table => {
    const exists = state.storage.sql.exec("SELECT 1 FROM sqlite_master WHERE name = ?", table).toArray().length;
    return { table, rows: exists ? state.storage.sql.exec(`SELECT * FROM ${table}`).toArray() : [] };
  }));
  return () => runInDurableObject(stub, (_, state) => {
    for (const { table, rows } of saved) {
      state.storage.sql.exec(`DELETE FROM ${table}`);
      for (const row of rows) state.storage.sql.exec(`INSERT INTO ${table} VALUES (${Object.keys(row).map(() => "?").join(",")})`, ...Object.values(row));
    }
  });
}

it("runner: holds when one account's record alone was put back to just after the backup", async () => {
  const w = await seed();
  // The first entries, so the record is not simply empty at the backup.
  expect((await requestAs(owner, `/api/projects/${w.project}/files/${await upload(w.project, 9)}`, { method: "DELETE" })).status).toBe(204);
  const takenAt = new Date().toISOString(), taken = await copy(), before = await record().history();
  const state = await readRestoredState(env, owner.id, w.project), digest = await graphDigest(w.scene);
  const project: ProjectBackup = { userId: owner.id, neverDispatched: [w.unsentJob], draft: { briefDraftVersion: 2, briefDraftDiscarded: false },
    mediaDigests: state.media, sceneRevisions: Object.fromEntries(state.scenes.map(s => [s.id, s.revision])), observedSceneDigest: digest, manifest: { projectId: w.project, revision: state.scenes.find(s => s.id === w.scene)!.revision,
      sceneDigest: digest, historyThrough: before.through, media: Object.keys(state.media), grants: state.grants } };
  const putBack = await snapshot(owner.id);
  await liveOn(w);
  const after = (await record().history()).through;
  expect(after).toBeGreaterThan(before.through);
  const closedAt = new Date().toISOString();
  await sweepRevocations(env, Date.now());
  await restore(taken);
  const run: RestoreRun = { target: "local", takenAt, closedAt, revisionsKeptSince: takenAt, authority: operators, now: Date.now(), ...settled, projects: [project],
    recentlyDeletedCheckedBy: { [owner.id]: "validator" } };
  const now = await snapshot(owner.id);
  await putBack();
  // The scenes were edited before the backup, the hourly run is recent and the length matches the backup: only the witness knows.
  const contents = await everything();
  expect(await runRestore(run, stores())).toEqual({ state: "held", missing: [
    `${w.project}: a complete withdrawal record: it ends at entry ${before.through}, and its witness saw entry ${after}`] });
  expect(await everything()).toBe(contents);
  // With the real record back, the same backup reopens, and what was deleted stays deleted.
  await now();
  expect((await runRestore(run, stores())).state).toBe("ready-to-open");
  expect((await requestAs(await signIn(), `/api/projects/${w.project}/files/${w.deletedFile}`)).status).toBe(404);
});

it("runner: restores one account from an isolated copy that holds only that account, and touches nobody else", async () => {
  const { w, neighbour, scene, run } = await twoAccounts();
  // The operator removes the other account from the isolated copy first.
  await env.DB.prepare("DELETE FROM users WHERE id = ?").bind(neighbour.id).run();
  const theirRecord = await env.WITHDRAWAL_LOG.get(env.WITHDRAWAL_LOG.idFromName(neighbour.id)).history();
  const one = { ...run, projects: run.projects.filter(p => p.userId === owner.id) };
  // Giving the other account's backup as well is refused, not ignored.
  const both = await runRestore(run, stores());
  expect(both.state === "held" && both.missing).toEqual([`project ${scene.projectId} in the restored copy`]);
  // So is one account's backup under the other's name.
  const swapped = await runRestore({ ...one, projects: one.projects.map(p => ({ ...p, userId: neighbour.id })) }, stores());
  expect(swapped.state === "held" && swapped.missing).toEqual([`a backup of project ${w.project}, which is in the restored copy`]);
  expect(await runRestore(one, stores())).toMatchObject({ state: "ready-to-open", sceneRevisions: { [w.scene]: 13 } });
  expect(await env.WITHDRAWAL_LOG.get(env.WITHDRAWAL_LOG.idFromName(neighbour.id)).history()).toEqual(theirRecord);
  // Running it again on the copy it changed is refused and changes nothing more.
  const reopened = await everything();
  expect((await runRestore(one, stores())).state).toBe("held");
  expect(await everything()).toBe(reopened);
});

it("runner: does not treat credits as restored; a named person must have checked them", async () => {
  const { run } = await twoAccounts();
  await env.DB.prepare("INSERT INTO workspace_credit_wallets (user_id, funded_microcredits) VALUES (?, 1000000)").bind(owner.id).run();
  const need = [`a person who checked the credits of account ${owner.id}, which this restore does not repair`];
  const before = await everything();
  for (const creditsCheckedBy of [undefined, {}, { [owner.id]: " " }, { someone: "validator" }])
    expect(await runRestore({ ...run, creditsCheckedBy }, stores())).toEqual({ state: "held", missing: need });
  expect(await everything()).toBe(before);
  expect((await runRestore({ ...run, creditsCheckedBy: { [owner.id]: "validator" } }, stores())).state).toBe("ready-to-open");
});

describe("Recently deleted, whose deletions can still be undone", () => {
  const mark = (table: string, id: string, at: string) => env.DB.prepare(`UPDATE ${table} SET deleted_at = ? WHERE id = ?`).bind(at, id).run();
  const since = (records: Awaited<ReturnType<typeof readRestoreRecords>>, recentlyDeleted: string[] | null, liveNewest: string | null) => ({ ...records, recentlyDeleted, liveNewest });

  it("reads each account's own, and finds none before the migration", async () => {
    const { w, neighbour, scene } = await twoAccounts(), at = new Date().toISOString();
    await mark("scenes", w.scene, at);
    await mark("projects", scene.projectId, at);
    expect((await readRestoreRecords(env, owner.id, [], env.DB)).recentlyDeleted).toEqual([`scene ${w.scene}`]);
    expect((await readRestoreRecords(env, neighbour.id, [], env.DB)).recentlyDeleted).toEqual([`project ${scene.projectId}`]);
    expect((await readRestoreRecords(env, owner.id, [])).recentlyDeleted).toBeNull();
    const columns = ["projects deleted_at TEXT", "scenes deleted_at TEXT"].map(c => c.split(" "));
    const run = (queries: string[]) => env.DB.batch(queries.map(q => env.DB.prepare(q)));
    await run(columns.flatMap(([table, name]) => [`DROP INDEX ${table}_deleted`, `ALTER TABLE ${table} DROP COLUMN ${name}`]));
    try {
      expect((await readRestoreRecords(env, owner.id, [], env.DB)).recentlyDeleted).toEqual([]);
    } finally {
      await run(columns.flatMap(([table, name, type]) => [`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`,
        `CREATE INDEX ${table}_deleted ON ${table}(${name}) WHERE ${name} IS NOT NULL`]));
    }
  });

  it("runner: holds while the copy has one live, and keeps it deleted once it is marked again", async () => {
    const { w, neighbour, scene, run } = await twoAccounts(), at = new Date().toISOString();
    // What the maintenance Worker reads from the replaced database. The copy, from the backup, has all of it live.
    const gone: Record<string, string[]> = { [owner.id]: [`scene ${w.scene}`, "scene made-after-the-backup"], [neighbour.id]: [`project ${scene.projectId}`] };
    const newest = new Date().toISOString();
    const live = stores({ records: async (userId, ids) => since(await readRestoreRecords(env, userId, ids), gone[userId], newest) });
    const before = await everything(), why = "marked as deleted in the copy: it was in Recently deleted, and this backup has it live";
    // A name does not answer this one: the item is known.
    expect(await runRestore(run, live)).toEqual({ state: "held", missing: [`${w.project}: scene ${w.scene} ${why}`, `${scene.projectId}: project ${scene.projectId} ${why}`] });
    expect(await everything()).toBe(before);

    await mark("scenes", w.scene, at);
    await mark("projects", scene.projectId, at);
    // The runner is used well after the deletion.
    expect(await runRestore({ ...run, now: Date.now() + 3_600_000 }, live)).toMatchObject({ state: "ready-to-open", sceneRevisions: { [w.scene]: 13 } });
    // The hourly sweep brings back what was saved after its deletion. Renumbering is not that.
    expect(await sweepDeleted(env, Date.now())).toEqual({ deleted: 0, failed: 0 });
    expect((await readRestoreRecords(env, owner.id, [], env.DB)).recentlyDeleted).toEqual([`scene ${w.scene}`]);
    expect((await readRestoreRecords(env, neighbour.id, [], env.DB)).recentlyDeleted).toEqual([`project ${scene.projectId}`]);
  });

  it("runner: does not take a database put back in place for the replaced one", async () => {
    const { w, neighbour, scene, run } = await twoAccounts(), before = await everything();
    // Time Travel restores in place, so the copy and the "replaced" database are one. It answers, and has nothing deleted.
    const same = stores({ records: (userId, ids) => readRestoreRecords(env, userId, ids, env.DB) });
    const confirmed = { ...run, recentlyDeletedCheckedBy: undefined, replacedDatabaseCheckedBy: "validator" };
    const need = (project: string, user: string, why = "shows nothing later than the backup, so it may have been put back in time") => `${project}: a person who settled what account ${user} had in Recently deleted: the replaced database ${why}`;
    const unconfirmed = "has nobody who confirmed that it was never put back in time";
    expect(await runRestore({ ...run, recentlyDeletedCheckedBy: undefined }, same)).toEqual({ state: "held", missing: [need(w.project, owner.id, unconfirmed), need(scene.projectId, neighbour.id, unconfirmed)] });
    expect(await runRestore(confirmed, same)).toEqual({ state: "held", missing: [need(w.project, owner.id), need(scene.projectId, neighbour.id)] });
    // An empty database is no witness either, whoever vouches for it.
    const rest = await readRestoreRecords(env, owner.id, [], env.DB);
    const empty = stores({ records: async (userId, ids) => ({ ...(await readRestoreRecords(env, userId, ids)), liveRevisions: {}, liveNewest: null, recentlyDeleted: [] }) });
    const held = await runRestore(run, empty);
    expect(held.state === "held" && held.missing.join()).toContain(`scene ${w.scene} is not in that database`);
    expect(await everything()).toBe(before);
    // Real use after the backup is seen, whichever of the two changed it.
    expect(Date.parse(rest.liveNewest!)).toBeLessThanOrEqual(Date.parse(run.takenAt));
    await mark("scenes", w.scene, new Date(Date.parse(run.takenAt) + 60_000).toISOString());
    expect(Date.parse((await readRestoreRecords(env, owner.id, [], env.DB)).liveNewest!)).toBeGreaterThan(Date.parse(run.takenAt));
    // That marking makes the copy look used, so the times alone must not release it.
    const second = await runRestore({ ...run, recentlyDeletedCheckedBy: { [neighbour.id]: "validator" } }, same);
    expect(second).toEqual({ state: "held", missing: [need(w.project, owner.id, unconfirmed)] });
  });

  it("runner: needs a named person when the replaced database cannot be read", async () => {
    const { w, neighbour, scene, run } = await twoAccounts(), before = await everything();
    const need = (project: string, user: string) => `${project}: a person who settled what account ${user} had in Recently deleted: the replaced database could not be read`;
    expect(await runRestore({ ...run, recentlyDeletedCheckedBy: undefined }, stores())).toEqual({ state: "held", missing: [need(w.project, owner.id), need(scene.projectId, neighbour.id)] });
    expect(await runRestore({ ...run, recentlyDeletedCheckedBy: { [owner.id]: "validator", [neighbour.id]: " " } }, stores())).toEqual({ state: "held", missing: [need(scene.projectId, neighbour.id)] });
    expect(await everything()).toBe(before);
  });
});
