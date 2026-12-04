import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import app from "../index";
import {
  registerUser,
  requestAs,
  requestWithBearer,
  request,
  json,
  resetDatabase,
  type TestUser,
} from "./helpers";
import { sceneTools, sceneToolInputSchema } from "../../shared/scene-tools";
import type { Scene, SceneObjectInput, SceneLog } from "../../shared/scene";

const object = (id: string, x = 0): SceneObjectInput => ({
  id,
  parentId: null,
  name: id,
  group: "set",
  role: "platform",
  kind: "box",
  params: {},
  position: { x, y: 0.5, z: 0 },
  size: { width: 1, height: 1, depth: 1 },
  rotation: { x: 0, y: 0, z: 0 },
  status: "blockout",
  asset: null,
  material: null,
  notes: null,
  visible: true,
  locked: false,
});

let user: TestUser, other: TestUser, sceneId: string, token: string;

async function makeScene(owner: TestUser) {
  const p = await requestAs(
    owner,
    "/api/projects",
    json("POST", { title: "Orbital Opera", category: "stage-design", chatType: "concept" }),
  );
  const projectId = ((await p.json()) as { id: string }).id;
  const s = await requestAs(owner, `/api/projects/${projectId}/scenes`, json("POST", { title: "Act 1" }));
  const scene = (await s.json()) as Scene;
  await requestAs(
    owner,
    `/api/scenes/${scene.id}/ops`,
    json("POST", {
      baseRevision: 0,
      ops: [
        { type: "add", object: object("truss", 0) },
        { type: "add", object: object("riser", 3) },
      ],
    }),
  );
  return scene.id;
}

async function makeToken(owner: TestUser, clientKind = "blender", extra = {}) {
  const res = await requestAs(owner, "/api/tokens", json("POST", { label: "Blender", clientKind, ...extra }));
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; token: string };
}

let rpcId = 0;
async function rpc(tok: string, method: string, params?: unknown, envOverride?: unknown) {
  const init = json("POST", { jsonrpc: "2.0", id: ++rpcId, method, ...(params ? { params } : {}) });
  if (envOverride) {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${tok}`);
    headers.set("cf-connecting-ip", "198.51.100.40");
    return app.fetch(new Request("https://example.com/api/mcp", { ...init, headers }), envOverride as typeof env);
  }
  return requestWithBearer(tok, "/api/mcp", init);
}
async function call(tok: string, name: string, args: Record<string, unknown>) {
  const res = await rpc(tok, "tools/call", { name, arguments: args });
  expect(res.status).toBe(200);
  const body = (await res.json()) as {
    result?: { isError?: boolean; structuredContent: Record<string, any> };
    error?: { code: number; message: string };
  };
  return body;
}
async function sceneJson(owner: TestUser, id = sceneId) {
  return (await (await requestAs(owner, `/api/scenes/${id}`)).json()) as Scene;
}

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("mcp@example.test");
  other = await registerUser("mcp-other@example.test");
  sceneId = await makeScene(user);
  token = (await makeToken(user)).token;
});

describe("MCP authentication", () => {
  it("returns 401 with no token, an unknown token and a revoked token", async () => {
    expect((await request("/api/mcp", json("POST", { jsonrpc: "2.0", id: 1, method: "ping" }))).status).toBe(401);
    expect((await rpc("sgt_not-a-token", "ping")).status).toBe(401);
    const t = await makeToken(user, "unity");
    expect((await rpc(t.token, "ping")).status).toBe(200);
    expect((await requestAs(user, `/api/tokens/${t.id}`, { method: "DELETE" })).status).toBe(204);
    expect((await rpc(t.token, "ping")).status).toBe(401);
  });

  it("shows the token once and stores only its hash", async () => {
    const row = await env.DB.prepare("SELECT token_hash FROM api_tokens").all<{ token_hash: string }>();
    expect(row.results.map((r) => r.token_hash)).not.toContain(token);
    const list = (await (await requestAs(user, "/api/tokens")).json()) as Record<string, unknown>[];
    expect(list[0]).not.toHaveProperty("token");
  });

  it("refuses a bearer token on every route but the MCP path, including the token routes", async () => {
    expect((await requestWithBearer(token, "/api/projects")).status).toBe(401);
    expect((await requestWithBearer(token, `/api/scenes/${sceneId}`)).status).toBe(401);
    expect((await requestWithBearer(token, "/api/tokens")).status).toBe(401);
    expect(
      (await requestWithBearer(token, "/api/tokens", json("POST", { label: "x", clientKind: "other" }))).status,
    ).toBe(401);
    expect((await requestWithBearer(token, "/api/live-links")).status).toBe(401);
    // A cookie is not accepted on the MCP path.
    expect((await requestAs(user, "/api/mcp", json("POST", { jsonrpc: "2.0", id: 1, method: "ping" }))).status).toBe(401);
  });
});

describe("MCP protocol", () => {
  it("initializes, accepts the initialized notification and lists the registry tools", async () => {
    const init = (await (await rpc(token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } })).json()) as any;
    expect(init.result.protocolVersion).toBe("2025-06-18");
    expect(init.result.capabilities.tools).toBeDefined();
    const note = await requestWithBearer(token, "/api/mcp", json("POST", { jsonrpc: "2.0", method: "notifications/initialized" }));
    expect(note.status).toBe(202);
    const list = (await (await rpc(token, "tools/list")).json()) as any;
    const byName = new Map<string, any>(list.result.tools.map((t: any) => [t.name, t]));
    for (const tool of sceneTools)
      expect(byName.get(tool.name)?.inputSchema).toEqual(sceneToolInputSchema(tool));
    for (const name of ["list_scenes", "get_scene", "get_object", "changes_since", "submit_ops"])
      expect(byName.has(name)).toBe(true);
    expect(byName.size).toBe(sceneTools.length + 5);
  });

  it("answers unknown methods with a JSON-RPC error", async () => {
    const res = (await (await rpc(token, "resources/list")).json()) as any;
    expect(res.error.code).toBe(-32601);
  });
});

describe("MCP scene tools", () => {
  it("reads a scene as the same JSON as the app route", async () => {
    const body = await call(token, "get_scene", { sceneId });
    expect(body.result!.structuredContent).toEqual(await sceneJson(user));
    const one = await call(token, "get_object", { sceneId, objectId: "truss" });
    expect(one.result!.structuredContent.object.provenance).toBe("exact");
    const list = await call(token, "list_scenes", {});
    expect(list.result!.structuredContent.scenes.map((s: any) => s.id)).toEqual([sceneId]);
  });

  it("returns 404 for another user's scene", async () => {
    const foreign = await makeScene(other);
    const body = await call(token, "get_scene", { sceneId: foreign });
    expect(body.result!.isError).toBe(true);
    expect(body.result!.structuredContent.details.status).toBe(404);
    const move = await call(token, "move_object", { sceneId: foreign, baseRevision: 1, id: "truss", position: { x: 1, y: 0.5, z: 0 } });
    expect(move.result!.structuredContent.details.status).toBe(404);
  });

  it("applies a move: the revision rises by one and the log records source mcp", async () => {
    const before = await sceneJson(user);
    const body = await call(token, "move_object", {
      sceneId,
      baseRevision: before.revision,
      id: "truss",
      position: { x: -2, y: 0.5, z: 0 },
    });
    expect(body.result!.isError).toBeUndefined();
    expect(body.result!.structuredContent.cost).toBe("free");
    const after = await sceneJson(user);
    expect(after.revision).toBe(before.revision + 1);
    expect(after.objects.find((o) => o.id === "truss")!.position.x).toBe(-2);
    const log = (await (await requestAs(user, `/api/scenes/${sceneId}/ops?since=${before.revision}`)).json()) as SceneLog[];
    expect(log.map((e) => e.source)).toEqual(["mcp"]);
  });

  it("rejects a validator violation with its reason and leaves the scene unchanged", async () => {
    const before = await sceneJson(user);
    const overlap = await call(token, "move_object", { sceneId, baseRevision: before.revision, id: "truss", position: { x: 3, y: 0.5, z: 0 } });
    expect(overlap.result!.isError).toBe(true);
    expect(overlap.result!.structuredContent.details.violations[0].code).toBe("overlap");
    const outside = await call(token, "move_object", { sceneId, baseRevision: before.revision, id: "truss", position: { x: 500, y: 0.5, z: 0 } });
    expect(outside.result!.structuredContent.details.violations[0].code).toBe("out-of-bounds");
    expect(await sceneJson(user)).toEqual(before);
  });

  it("never accepts a provenance field from a tool", async () => {
    const before = await sceneJson(user);
    const body = await call(token, "add_object", {
      sceneId,
      baseRevision: before.revision,
      object: { ...object("flat", -6), provenance: "exact" },
    });
    expect(body.result!.isError).toBe(true);
    const added = await call(token, "add_object", { sceneId, baseRevision: before.revision, object: object("flat", -6) });
    expect(added.result!.structuredContent.objects[0].provenance).toBe("exact");
  });

  it("returns the same batches as the ops route from changes_since, including app edits", async () => {
    const base = (await sceneJson(user)).revision;
    await requestAs(user, `/api/scenes/${sceneId}/ops`, json("POST", { baseRevision: base, ops: [{ type: "rename", id: "riser", name: "Riser A" }] }));
    const body = await call(token, "changes_since", { sceneId, since: base });
    const route = await (await requestAs(user, `/api/scenes/${sceneId}/ops?since=${base}`)).json();
    expect(body.result!.structuredContent.batches).toEqual(route);
    expect(body.result!.structuredContent.resync).toBe(false);
    const gap = await call(token, "changes_since", { sceneId, since: 0 });
    expect(gap.result!.structuredContent.resync).toBe(false);
  });

  it("reports a conflict when the same object moved in the app and by the tool", async () => {
    const base = (await sceneJson(user)).revision;
    await requestAs(user, `/api/scenes/${sceneId}/ops`, json("POST", { baseRevision: base, ops: [{ type: "move", id: "truss", position: { x: -1, y: 0.5, z: 0 } }] }));
    const mid = await sceneJson(user);
    const body = await call(token, "submit_ops", {
      sceneId,
      baseRevision: base,
      ops: [{ type: "move", id: "truss", position: { x: -3, y: 0.5, z: 0 } }],
    });
    expect(body.result!.isError).toBe(true);
    expect(body.result!.structuredContent.details.conflict).toEqual([{ objectId: "truss", objectName: "truss" }]);
    expect(await sceneJson(user)).toEqual(mid);
    const state = (await (await requestAs(user, `/api/live-links?sceneId=${sceneId}`)).json()) as any;
    const blender = state.clients.find((c: any) => c.kind === "blender");
    expect(blender.state).toBe("out of sync");
    expect(blender.conflicts).toEqual([{ objectId: "truss", objectName: "truss" }]);
    // An untouched object rebases cleanly and clears the conflict.
    const ok = await call(token, "submit_ops", { sceneId, baseRevision: base, ops: [{ type: "rename", id: "riser", name: "R" }] });
    expect(ok.result!.isError).toBeUndefined();
  });
});

describe("Live link state", () => {
  it("passes through not installed, waiting, connected and out of sync", async () => {
    const state = async () =>
      ((await (await requestAs(user, `/api/live-links?sceneId=${sceneId}`)).json()) as any).clients as any[];
    let rows = await state();
    expect(rows.map((r) => r.kind)).toEqual(["blender", "unreal", "unity"]);
    expect(rows.find((r) => r.kind === "unreal").state).toBe("not installed");
    expect(rows.find((r) => r.kind === "blender").state).toBe("waiting");
    await call(token, "get_scene", { sceneId });
    rows = await state();
    expect(rows.find((r) => r.kind === "blender")).toMatchObject({ state: "connected", sceneId, sceneTitle: "Act 1", pendingOut: 0 });
    const s = await sceneJson(user);
    await requestAs(user, `/api/scenes/${sceneId}/ops`, json("POST", { baseRevision: s.revision, ops: [{ type: "rename", id: "riser", name: "Q" }] }));
    rows = await state();
    expect(rows.find((r) => r.kind === "blender")).toMatchObject({ state: "out of sync", pendingOut: 1 });
    expect((await requestAs(other, `/api/live-links?sceneId=${sceneId}`)).status).toBe(404);
  });
});

describe("MCP rate limit", () => {
  it("returns 429 on the MCP limiter without spending the browser's budget", async () => {
    const refused = { limit: async () => ({ success: false }) };
    const stubbed = { ...env, RL_MCP: refused };
    expect((await rpc(token, "ping", undefined, stubbed)).status).toBe(429);
    const res = await app.fetch(
      new Request("https://example.com/api/projects", { headers: { Cookie: user.cookie, "cf-connecting-ip": "198.51.100.40" } }),
      stubbed as typeof env,
    );
    expect(res.status).toBe(200);
    // And the MCP path does not consume RL_DEFAULT.
    const noDefault = { ...env, RL_DEFAULT: refused };
    expect((await rpc(token, "ping", undefined, noDefault)).status).toBe(200);
  });
});
