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
import { env, runDurableObjectAlarm } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { json, registerUser, request, requestAs, requestWithBearer, resetDatabase, type TestUser } from "./helpers";
import { createScene, getScene, primitive } from "./scene-fixtures";
import { sceneRequest } from "../services/scene";
import { insertJob } from "../services/jobs";
import { registerAdapter, type PollResult, type TaskState } from "../services/adapters";
import { handleQueueBatch, type GenerationMessage, type QueueBody } from "../queue";
import { sha256Hex } from "../../shared/export/take-publication";
import { prepareIsolatedRestore, type RecoveryManifest, type RestoreAuthority } from "../../scripts/drills/recovery-fence";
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
afterEach(() => { undo(); delete env.TRIPO_API_KEY; vi.restoreAllMocks(); });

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
  sentJob: string; unsentJob: string; runningJob: string; exportId: string; messages: QueueBody[]; exportMessages: QueueBody[];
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
    sentJob, unsentJob, runningJob, exportId: pkg.id, messages, exportMessages: sent.splice(0),
  };
}
const fileKey = (w: World, id: string) => `users/${owner.id}/projects/${w.project}/files/${id}`;

/** What happens on the live project after the backup, up to revision 12. */
async function liveOn(w: World) {
  await editTo(w.scene, 12, "live");
  await upload(w.project, 3);
  expect((await saveDraft(owner, w.project, 1, "Later words")).status).toBe(200);
  expect((await requestAs(owner, `/api/projects/${w.project}/files/${w.deletedFile}`, { method: "DELETE" })).status).toBe(204);
  expect((await requestAs(owner, `/api/scenes/${w.doomedScene}`, { method: "DELETE" })).status).toBe(204);
  expect((await requestAs(owner, `/api/review-links/${w.revokedLink.id}`, { method: "DELETE" })).status).toBe(204);
  expect((await requestAs(owner, `/api/tokens/${w.revokedToken.id}`, { method: "DELETE" })).status).toBe(204);
  await deliver(w.messages.filter(m => (m as GenerationMessage).jobId === w.sentJob));
  expect(start).toHaveBeenCalledTimes(2);
}
const ledger = (w: World): RestoreAuthority => ({
  projectId: w.project, generation: 3, historyThrough: 14, preparedBy: "initiator", verifiedBy: "validator", approvedBy: "resumer", evidenceFreshUntil: 100,
  withdrawals: [
    { target: "media" as const, id: fileKey(w, w.deletedFile) }, { target: "scene" as const, id: w.doomedScene },
    { target: "grant" as const, id: `review-link:${w.revokedLink.id}` }, { target: "grant" as const, id: `api-token:${w.revokedToken.id}` },
  ].map((x, i) => ({ ...x, sequence: 11 + i, projectId: w.project })),
});
const counters = (w: World): CurrentCounters => ({
  sceneRevisions: { [w.scene]: 12 }, briefDraftVersion: 2, briefDraftDiscarded: false, neverDispatched: [w.unsentJob],
});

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
    media,
    grants: [
      ...(await ids("SELECT id FROM review_links WHERE revoked_at IS NULL")).map(id => `review-link:${id}`),
      ...(await ids("SELECT id FROM api_tokens WHERE revoked_at IS NULL")).map(id => `api-token:${id}`),
    ],
    unfinishedJobs: await ids("SELECT id FROM generation_jobs WHERE status IN ('queued','running')"),
    unfinishedExports: await ids("SELECT id FROM export_packages WHERE status IN ('queued','running') AND cancelled_at IS NULL"),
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
      historyThrough: 10, media: Object.keys(state.media), grants: state.grants,
    },
  };
}

async function reconcile(w: World, backup: { manifest: RecoveryManifest; digests: Record<string, string> }) {
  const verified = prepareIsolatedRestore(backup.manifest, ledger(w), await graphDigest(w.scene), 10);
  if (verified.state !== "verified") throw new Error("The restore was held");
  const plan = planReopen(verified, await observe(w), backup.digests, counters(w), new Date().toISOString());
  if (plan.state !== "ready") throw new Error(plan.missing.join(", "));
  await env.DB.batch(plan.statements.map(s => env.DB.prepare(s.sql).bind(...s.params)));
  for (const key of plan.deleteMedia) await env.BUCKET.delete(key);
  if (plan.briefDraft) {
    const old = await env.BUCKET.get(w.draftKey);
    const text = old && !plan.briefDraft.discarded ? await old.json<object>() : { brief: "", discipline: null, references: [], fields: {}, discarded: true };
    await env.BUCKET.put(w.draftKey, JSON.stringify({ ...text, version: plan.briefDraft.version, base: undefined, mutationId: "" }));
  }
  return { verified, plan };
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
  const nine = { copy: await copy(), ...(await manifestOf(w)) };
  await editTo(w.scene, 12, "other");
  const twelve = { copy: await copy(), ...(await manifestOf(w)) };
  await restore(nine.copy);
  await liveOn(w);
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
  await deliver(w.messages.filter(m => (m as GenerationMessage).jobId === w.sentJob));
  expect(start).toHaveBeenCalledTimes(3);
  expect((await editAt(owner, w.scene, 12, add("stale"))).status).toBe(200);
});

describe.each([["revision 9", "nine"], ["different content also numbered 12", "twelve"]] as const)("restored to %s", (label, which) => {
  it("reopens above every issued revision with nothing withdrawn, and refuses old editors, messages and attempts", async () => {
    const t = await timeline(), { w } = t, backup = t[which];
    // An editor opened before the restore keeps its socket: coordinators are not restarted here.
    const socket = (await sceneRequest(env, owner.id, w.scene, "/live")).webSocket!;
    socket.accept();
    const began = Date.now();
    const elapsed = await restore(backup.copy);
    const { plan, verified } = await reconcile(w, backup);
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
      briefDraftVersions: counters(w).briefDraftVersion - 1,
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

    // A stale editor: every old base is refused, by request and by socket; the
    // edit it holds is intact and goes in once it is based on what is there now.
    const draft = { baseRevision: 12, ops: add("unsaved") }, kept = JSON.stringify(draft);
    for (const base of [9, 10, 11, 12]) {
      const res = await editAt(user, w.scene, base, draft.ops);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ details: { revision: 13 } });
    }
    const reply = new Promise<{ status: number }>(done => socket.addEventListener("message", e => done(JSON.parse(e.data as string)), { once: true }));
    socket.send(kept);
    expect(await reply).toMatchObject({ status: 409 });
    socket.close(1000);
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
  const verified = prepareIsolatedRestore(nine.manifest, ledger(w), await graphDigest(w.scene), 10);
  if (verified.state !== "verified") throw new Error("Expected a verified restore");
  const state = await observe(w), at = new Date().toISOString();
  const held = (current: Partial<CurrentCounters>, digests = nine.digests, observed = state) => {
    const plan = planReopen(verified, observed, digests, { ...counters(w), ...current }, at);
    return plan.state === "held" ? plan.missing : [];
  };
  expect(held({ sceneRevisions: {} })).toEqual([`highest revision of scene ${w.scene}`]);
  expect(held({ sceneRevisions: { [w.scene]: 8 } })).toEqual([`highest revision of scene ${w.scene}`]);
  expect(held({ briefDraftVersion: 0 })).toEqual(["highest brief draft version"]);
  const kept = fileKey(w, w.keptFile);
  expect(held({}, { ...nine.digests, [kept]: "0".repeat(64) })).toEqual([`matching bytes for ${kept}`]);
  const { [kept]: _lost, ...rest } = state.media;
  expect(held({}, nine.digests, { ...state, media: rest })).toEqual([`object ${kept}`]);

  const plan = planReopen(verified, state, nine.digests, counters(w), at);
  if (plan.state !== "ready") throw new Error("Expected a plan");
  const open = reopenProblems(plan, state);
  for (const part of [`scene ${w.scene}`, `scene ${w.doomedScene}`, fileKey(w, w.deletedFile), `review-link:${w.revokedLink.id}`,
    `api-token:${w.revokedToken.id}`, `job ${w.sentJob}`, `job ${w.runningJob}`, `export ${w.exportId}`, "sessions remain", "brief draft"])
    expect(open.filter(p => p.includes(part)), part).toHaveLength(1);
  // Rerunning on a reconciled copy is refused: start again from the backup.
  await reconcile(w, nine);
  const again = planReopen(verified, await observe(w), nine.digests, counters(w), at);
  expect(again.state).toBe("held");
});

it("does not bring back the text of a brief draft discarded after the backup", async () => {
  const { w, nine } = await timeline();
  await restore(nine.copy);
  const verified = prepareIsolatedRestore(nine.manifest, ledger(w), await graphDigest(w.scene), 10);
  if (verified.state !== "verified") throw new Error("Expected a verified restore");
  const plan = planReopen(verified, await observe(w), nine.digests, { ...counters(w), briefDraftVersion: 3, briefDraftDiscarded: true }, "now");
  expect(plan.state === "ready" && plan.briefDraft).toEqual({ version: 4, discarded: true });
  const none = planReopen(verified, { ...(await observe(w)), briefDraft: null }, nine.digests, counters(w), "now");
  expect(none.state === "ready" && none.briefDraft).toEqual({ version: 3, discarded: true });
});
