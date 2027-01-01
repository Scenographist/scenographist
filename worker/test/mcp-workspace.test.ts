/**
 * #1287: connector tools for projects, scenes, takes, exports and jobs.
 * Every tool runs the app's own service, refuses without its permission and
 * across accounts, and a download link opens one package only.
 */
import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { handleQueueBatch, type QueueBody } from "../queue";
import { PACKAGE_LINK_TTL_MS, packageLink } from "../lib/packageDownloads";
import { signHostGrant } from "../lib/hostUrls";
import { MAX_OPEN_EXPORTS_PER_PROJECT } from "../routes/exports";
import { toolList } from "../services/mcp/tools";
import { createScene } from "./scene-fixtures";
import { json, registerUser, request, requestAs, requestWithBearer, resetDatabase, type TestUser } from "./helpers";
import type { Scene } from "../../shared/scene";

let owner: TestUser, other: TestUser, scene: Scene & { projectId: string }, sent: QueueBody[];
const ALL = ["projects:write", "export"];

async function makeToken(user: TestUser, options: Record<string, unknown> = {}) {
  const res = await requestAs(user, "/api/tokens", json("POST", { label: "Synthetic", clientKind: "other", scopes: ALL, ...options }));
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; token: string; scopes: string[] };
}
let rpcId = 0;
const rpc = async (token: string, method: string, params?: unknown) =>
  (await requestWithBearer(token, "/api/mcp", json("POST", { jsonrpc: "2.0", id: ++rpcId, method, ...(params ? { params } : {}) }))).json() as Promise<any>;
const shapes = new Map(toolList().map((t) => [t.name, z.fromJSONSchema(t.outputSchema as never)]));
async function call(token: string, name: string, args: Record<string, unknown> = {}) {
  const { result, error } = await rpc(token, "tools/call", { name, arguments: args });
  if (!result) throw new Error(JSON.stringify(error));
  shapes.get(name)!.parse(result.structuredContent);
  return { failed: !!result.isError, out: result.structuredContent };
}
const refusal = (r: { failed: boolean; out: any }) => (r.failed ? r.out.details?.status : "allowed");
async function deliver(packageId: string) {
  for (const body of sent.filter((m) => m.kind === "export" && m.packageId === packageId))
    await handleQueueBatch({ queue: "scenographist-generation", messages: [{ id: "m", timestamp: new Date(), body, attempts: 1, ack() {}, retry() {} }] } as unknown as MessageBatch<QueueBody>, env);
}
async function finished(token: string, sceneId = scene.id) {
  const { out } = await call(token, "create_export", { sceneId, kind: "stage" });
  await deliver(out.packageId);
  const ready = (await call(token, "get_export", { packageId: out.packageId })).out;
  expect(ready.status).toBe("succeeded");
  return { id: out.packageId as string, path: new URL(ready.download.url).pathname, download: ready.download };
}

beforeEach(async () => {
  await resetDatabase();
  sent = [];
  vi.spyOn(env.GENERATION_QUEUE as unknown as Queue<QueueBody>, "sendBatch").mockImplementation(async (messages) => {
    sent.push(...[...messages].map((m) => m.body));
    return {} as QueueSendBatchResponse;
  });
  owner = await registerUser("workspace-owner@example.test");
  other = await registerUser("workspace-other@example.test");
  scene = (await createScene(owner, { title: "Workspace" })) as typeof scene;
});
afterEach(() => vi.restoreAllMocks());

describe("permissions", () => {
  it("a token has no extra permission unless it was asked for", async () => {
    const { scopes, token } = await makeToken(owner, { scopes: undefined });
    expect(scopes).toEqual([]);
    const names = (await rpc(token, "tools/list")).result.tools.map((t: any) => t.name);
    for (const name of ["create_project", "create_scene", "plan_export", "create_export", "get_export"]) {
      expect(names).not.toContain(name);
      const refused = await call(token, name, {});
      expect(refusal(refused), name).toBe(403);
      expect(refused.out.details.permission).toBe(name.startsWith("create_") && name !== "create_export" ? "projects:write" : "export");
    }
    expect((await rpc((await makeToken(owner)).token, "tools/list")).result.tools.map((t: any) => t.name)).toEqual(
      expect.arrayContaining(["create_project", "create_export"]),
    );
  });

  it("the tool list does not send our own fields to clients", async () => {
    const { tools } = (await rpc((await makeToken(owner)).token, "tools/list")).result;
    expect(tools.every((t: any) => !("needs" in t))).toBe(true);
  });

  it("a read-only token cannot be given the permission to start work", async () => {
    const res = await requestAs(owner, "/api/tokens", json("POST", { label: "Reader", clientKind: "other", access: "read", scopes: ALL }));
    expect(res.status).toBe(400);
    expect((await makeToken(owner, { access: "read", scopes: ["export"] })).scopes).toEqual(["export"]);
  });

  it("a write permission that reaches a read-only row by another way is still refused", async () => {
    const { id, token } = await makeToken(owner);
    await env.DB.prepare("UPDATE api_tokens SET access = 'read' WHERE id = ?").bind(id).run();
    expect(refusal(await call(token, "create_project", { title: "No", category: "stage-design" }))).toBe(403);
  });
});

describe("projects, scenes and takes", () => {
  it("starts a project and a scene through the app's own rules, then lists them", async () => {
    const { token } = await makeToken(owner);
    const project = (await call(token, "create_project", { title: "Night Market", category: "stage-design" })).out;
    const made = (await call(token, "create_scene", { projectId: project.id, title: "Main stage", bounds: { width: 10, depth: 8, height: 6 } })).out;
    expect(made).toMatchObject({ projectId: project.id, title: "Main stage", bounds: { width: 10, depth: 8, height: 6 } });
    // Take 1 and the scene are the app's.
    expect((await call(token, "list_takes", { sceneId: made.id })).out.takes).toMatchObject([{ number: 1, current: true }]);
    expect((await requestAs(owner, `/api/scenes/${made.id}`)).status).toBe(200);
    const listed = (await call(token, "list_projects")).out.projects;
    expect(listed.find((p: any) => p.id === project.id)).toMatchObject({ title: "Night Market", sceneCount: 1 });
    // The plan check in the project service applies to a tool as well.
    expect(refusal(await call(token, "create_project", { title: "Big", category: "stage-design", chatType: "production" }))).toBe(403);
    // A value the schema refuses writes nothing.
    expect(refusal(await call(token, "create_project", { title: "", category: "stage-design" }))).toBe(400);
    expect((await call(token, "list_projects")).out.projects).toHaveLength(2);
  });

  it("list_takes never shows who made a take", async () => {
    const { token } = await makeToken(owner);
    const { out } = await call(token, "list_takes", { sceneId: scene.id });
    expect(Object.keys(out.takes[0]).sort()).toEqual(["approved", "createdAt", "current", "id", "name", "number", "sceneRevision", "summary"]);
  });

  it("every tool answers another account as if the record did not exist", async () => {
    const mine = await makeToken(owner);
    const { id } = await finished(mine.token);
    const now = new Date().toISOString();
    await env.DB.prepare(
      "INSERT INTO generation_jobs (id, user_id, project_id, scene_id, kind, provider, prompt, status, created_at, updated_at) VALUES ('job_mine', ?, ?, ?, 'object', 'fal', 'A synthetic chair', 'running', ?, ?)",
    ).bind(owner.id, scene.projectId, scene.id, now, now).run();
    const theirs = (await makeToken(other)).token;
    for (const [name, args] of Object.entries({
      create_scene: { projectId: scene.projectId, title: "Theirs" },
      list_takes: { sceneId: scene.id },
      plan_export: { sceneId: scene.id, kind: "stage" },
      create_export: { sceneId: scene.id, kind: "stage" },
      get_export: { packageId: id },
      get_job: { jobId: "job_mine" },
    }))
      expect(refusal(await call(theirs, name, args)), name).toBe(404);
    expect((await call(theirs, "list_projects")).out.projects).toEqual([]);
    expect(await call(mine.token, "get_job", { jobId: "job_mine" })).toMatchObject({ failed: false, out: { status: "running", sceneId: scene.id } });
  });

  it("a limited token stays in its project or scene", async () => {
    const second = (await createScene(owner, { title: "Second" })) as typeof scene;
    const everything = (await makeToken(owner)).token;
    const elsewhere = await finished(everything, second.id);
    const project = (await makeToken(owner, { projectId: scene.projectId })).token;
    const one = (await makeToken(owner, { sceneId: scene.id })).token;
    expect((await call(project, "list_projects")).out.projects.map((p: any) => p.id)).toEqual([scene.projectId]);
    expect(refusal(await call(project, "create_project", { title: "No", category: "stage-design" }))).toBe(403);
    expect(refusal(await call(project, "create_scene", { projectId: second.projectId, title: "No" }))).toBe(404);
    expect((await call(project, "create_scene", { projectId: scene.projectId, title: "Yes" })).failed).toBe(false);
    expect(refusal(await call(one, "list_projects"))).toBe(403);
    expect(refusal(await call(one, "create_scene", { projectId: scene.projectId, title: "No" }))).toBe(403);
    for (const limited of [project, one]) {
      expect(refusal(await call(limited, "list_takes", { sceneId: second.id }))).toBe(404);
      expect(refusal(await call(limited, "create_export", { sceneId: second.id, kind: "stage" }))).toBe(404);
      expect(refusal(await call(limited, "get_export", { packageId: elsewhere.id }))).toBe(404);
      expect((await call(limited, "plan_export", { sceneId: scene.id, kind: "stage" })).failed).toBe(false);
    }
  });
});

describe("exports", () => {
  it("answers with an id at once, then reports progress and a link", async () => {
    const { token } = await makeToken(owner);
    const plan = (await call(token, "plan_export", { sceneId: scene.id, kind: "stage" })).out;
    expect(await env.DB.prepare("SELECT COUNT(*) AS n FROM export_packages").first("n")).toBe(0);
    const made = (await call(token, "create_export", { sceneId: scene.id, kind: "stage" })).out;
    expect(made.status).toBe("queued");
    const queued = (await call(token, "get_export", { packageId: made.packageId })).out;
    expect(queued).toMatchObject({ status: "queued", download: null, progress: { done: 0, total: plan.files.length } });
    await deliver(made.packageId);
    const ready = (await call(token, "get_export", { packageId: made.packageId })).out;
    expect(ready).toMatchObject({ status: "succeeded", progress: { done: plan.files.length, total: plan.files.length } });
    const zip = await request(new URL(ready.download.url).pathname);
    expect(zip.status).toBe(200);
    // The same bytes the app's own ZIP download gives.
    const app = await requestAs(owner, `/api/exports/${made.packageId}/archive`);
    expect(new Uint8Array(await zip.arrayBuffer())).toEqual(new Uint8Array(await app.arrayBuffer()));
    expect(JSON.stringify(ready)).not.toMatch(/users\/|r2Key/);
  });

  it("a repeated requestId returns the first package, and the open-package bound holds", async () => {
    const { token } = await makeToken(owner);
    const args = { sceneId: scene.id, kind: "stage", requestId: "one" };
    const first = (await call(token, "create_export", args)).out;
    expect((await call(token, "create_export", args)).out.packageId).toBe(first.packageId);
    expect(refusal(await call(token, "create_export", { ...args, kind: "bim" }))).toBe(409);
    // Another connection's "one" is its own.
    const second = (await makeToken(owner)).token;
    expect((await call(second, "create_export", args)).out.packageId).not.toBe(first.packageId);
    for (let i = 2; i < MAX_OPEN_EXPORTS_PER_PROJECT; i++) await call(token, "create_export", { sceneId: scene.id, kind: "stage" });
    expect(refusal(await call(token, "create_export", { sceneId: scene.id, kind: "stage" }))).toBe(429);
  });

  it("spends the same request budget as the app's Export button", async () => {
    const { token } = await makeToken(owner);
    const limit = vi.fn(async () => ({ success: false }));
    const had = Object.getOwnPropertyDescriptor(env, "RL_GENERATION");
    Object.defineProperty(env, "RL_GENERATION", { value: { limit }, configurable: true, writable: true });
    try {
      expect(refusal(await call(token, "create_export", { sceneId: scene.id, kind: "stage" }))).toBe(429);
    } finally {
      if (had) Object.defineProperty(env, "RL_GENERATION", had);
      else delete (env as unknown as Record<string, unknown>).RL_GENERATION;
    }
    expect(limit).toHaveBeenCalledWith({ key: `RL_GENERATION:user:${owner.id}` });
  });
});

describe("download links", () => {
  const status = async (path: string) => {
    const res = await request(path);
    await res.body?.cancel();
    return res.status;
  };

  it("opens its own package only", async () => {
    const { token } = await makeToken(owner);
    const a = await finished(token), b = await finished(token);
    expect(await status(a.path)).toBe(200);
    // One link's signature does not carry another package's name.
    const [payload] = b.path.split("/").pop()!.split("."), [, signature] = a.path.split("/").pop()!.split(".");
    expect(await status(`/api/package-downloads/${payload}.${signature}`)).toBe(404);
    // Nor does the link open anything else, or a host-files link open a package.
    expect((await requestWithBearer(a.path.split("/").pop()!, `/api/exports/${a.id}`)).status).toBe(401);
    const host = await signHostGrant(env.SESSION_SECRET, { m: "GET", k: `users/${owner.id}/x`, e: Date.now() + 60_000, u: owner.id, j: "job" });
    expect(await status(`/api/package-downloads/${host}`)).toBe(404);
  });

  it("expires after ten minutes", async () => {
    const { id: tokenId, token } = await makeToken(owner);
    const { id, path, download } = await finished(token);
    expect(Date.parse(download.expiresAt) - Date.now()).toBeLessThanOrEqual(PACKAGE_LINK_TTL_MS);
    expect(PACKAGE_LINK_TTL_MS).toBe(600_000);
    const at = async (age: number) =>
      new URL((await packageLink(env.SESSION_SECRET, "https://example.com", { kind: "export", id, userId: owner.id, tokenId }, Date.now() - age)).url).pathname;
    expect(await status(await at(PACKAGE_LINK_TTL_MS - 5_000))).toBe(200);
    expect(await status(await at(PACKAGE_LINK_TTL_MS + 1))).toBe(404);
    expect(await status(path)).toBe(200);
  });

  it("stops when the connection is revoked, loses the permission, or no longer reaches the scene", async () => {
    const second = (await createScene(owner, { title: "Second" })) as typeof scene;
    const { id: tokenId, token } = await makeToken(owner);
    const { path } = await finished(token);
    const row = (sql: string, ...values: unknown[]) => env.DB.prepare(`UPDATE api_tokens SET ${sql} WHERE id = ?`).bind(...values, tokenId).run();
    await row("scopes = 'projects:write'");
    expect(await status(path)).toBe(404);
    await row("scopes = 'export', project_id = ?", second.projectId);
    expect(await status(path)).toBe(404);
    await row("project_id = NULL, scene_id = ?", second.id);
    expect(await status(path)).toBe(404);
    await row("scene_id = NULL");
    expect(await status(path)).toBe(200);
    expect((await requestAs(owner, `/api/tokens/${tokenId}`, { method: "DELETE" })).ok).toBe(true);
    expect(await status(path)).toBe(404);
  });

  it("stops when the scene is deleted, and the tool then reads the package as missing", async () => {
    const { token } = await makeToken(owner);
    const { id, path } = await finished(token);
    expect((await requestAs(owner, `/api/scenes/${scene.id}`, { method: "DELETE" })).ok).toBe(true);
    expect(await status(path)).toBe(404);
    expect(refusal(await call(token, "get_export", { packageId: id }))).toBe(404);
  });

  it("does not sign for another account's package", async () => {
    const mine = await finished((await makeToken(owner)).token);
    const theirs = await makeToken(other);
    const forged = await packageLink(env.SESSION_SECRET, "https://example.com", { kind: "export", id: mine.id, userId: other.id, tokenId: theirs.id });
    expect(await status(new URL(forged.url).pathname)).toBe(404);
  });
});
