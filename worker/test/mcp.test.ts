import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index";
import { studio } from "./review-fixture";
import {
  registerUser,
  requestAs,
  requestWithBearer,
  request,
  json,
  resetDatabase,
  type TestUser,
} from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { applyProposal, getProposal } from "../services/mcp/proposals";
import { sceneTools } from "../../shared/scene-tools";
import type { SceneLog } from "../../shared/scene";

const truss = primitive("platform", "truss", {
  name: "Ring truss",
  position: { x: 0, y: 9, z: 0 },
  size: { width: 6, depth: 6, height: 0.4 },
});
const riser = primitive("platform", "riser", { name: "Riser", position: { x: 6, y: 0.5, z: 4 } });
const proscenium = primitive("wall", "proscenium", { name: "Proscenium frame", position: { x: 0, y: 1.5, z: -6 } });

let user: TestUser, other: TestUser, sceneId: string, token: string;

async function makeScene(owner: TestUser) {
  const scene = await createScene(owner);
  const res = await edit(owner, scene.id, [
    { type: "add", object: truss },
    { type: "add", object: riser },
    { type: "add", object: proscenium },
  ]);
  expect(res.status).toBe(200);
  return scene.id;
}

async function makeToken(owner: TestUser, clientKind = "blender", extra = {}) {
  const res = await requestAs(owner, "/api/tokens", json("POST", { label: "Blender", clientKind, ...extra }));
  expect(res.status).toBe(201);
  return (await res.json()) as { id: string; token: string; allowSpending: boolean };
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
  return (await res.json()) as {
    result?: { isError?: boolean; structuredContent: Record<string, any> };
    error?: { code: number; message: string };
  };
}
const sceneJson = (owner: TestUser, id = sceneId) => getScene(owner, id);
const count = async (table: string) =>
  (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
const opsSince = async (since: number) =>
  (await (await requestAs(user, `/api/scenes/${sceneId}/ops?since=${since}`)).json()) as SceneLog[];

beforeEach(async () => {
  await resetDatabase();
  vi.restoreAllMocks();
  user = await registerUser("mcp@example.test");
  other = await registerUser("mcp-other@example.test");
  sceneId = await makeScene(user);
  token = (await makeToken(user)).token;
});
afterEach(() => {
  delete (env as { MESHY_API_KEY?: string }).MESHY_API_KEY;
});

it("keeps storage paths out of MCP snapshots, object reads and revision changes", async () => {
  const key = `users/${user.id}/models/synthetic.glb`;
  const before = (await sceneJson(user)).revision;
  expect((await edit(user, sceneId, [{ type: "set asset", id: "truss", asset: key }])).status).toBe(200);
  for (const [name, args] of [
    ["get_scene", { sceneId }],
    ["get_object", { sceneId, objectId: "truss" }],
    ["changes_since", { sceneId, since: before }],
  ] as const) {
    const response = await rpc(token, "tools/call", { name, arguments: args });
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).not.toContain(key);
    expect(JSON.parse(body).result.isError).toBeUndefined();
  }
  expect((await sceneJson(user)).objects.find(object => object.id === "truss")?.asset).toBe(key);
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
    expect(list[0].allowSpending).toBe(false);
  });

  it("refuses a bearer token on every route but the MCP path, including the token and approval routes", async () => {
    expect((await requestWithBearer(token, "/api/projects")).status).toBe(401);
    expect((await requestWithBearer(token, `/api/scenes/${sceneId}`)).status).toBe(401);
    expect((await requestWithBearer(token, "/api/tokens")).status).toBe(401);
    expect(
      (await requestWithBearer(token, "/api/tokens", json("POST", { label: "x", clientKind: "other" }))).status,
    ).toBe(401);
    expect((await requestWithBearer(token, "/api/live-links")).status).toBe(401);
    expect((await requestWithBearer(token, "/api/live-links/proposals/p/approve", json("POST", {}))).status).toBe(401);
    // A cookie is not accepted on the MCP path.
    expect((await requestAs(user, "/api/mcp", json("POST", { jsonrpc: "2.0", id: 1, method: "ping" }))).status).toBe(401);
  });
});

describe("MCP protocol", () => {
  it("refuses unsupported HTTP protocol versions before executing scene tools", async () => {
    const before = await sceneJson(user);
    const commands = await count("scene_commands"), takes = await count("takes");
    for (const version of ["2026-07-28", "2025-11-25", "2024-11-05", "invalid", "", "2025-06-18, 2025-03-26"]) {
      const init = json("POST", { jsonrpc: "2.0", id: 1, method: "tools/call", params: {
        name: "move", arguments: { sceneId, id: "truss", position: { x: 0, y: 7.5, z: 0 } },
      } });
      const headers = new Headers(init.headers);
      headers.set("MCP-Protocol-Version", version);
      const res = await requestWithBearer(token, "/api/mcp", { ...init, headers });
      expect(res.status, version || "empty header").toBe(400);
      expect((await res.json()) as any).toMatchObject({ error: { message: "Unsupported MCP protocol version" } });
    }
    expect(await sceneJson(user)).toEqual(before);
    expect(await count("scene_commands")).toBe(commands);
    expect(await count("takes")).toBe(takes);
    expect(await count("generation_jobs")).toBe(0);
  });

  it("checks protocol headers on GET and DELETE while preserving authentication", async () => {
    for (const method of ["GET", "DELETE"]) {
      const headers = { "MCP-Protocol-Version": "unsupported" };
      expect((await requestWithBearer(token, "/api/mcp", { method, headers })).status).toBe(400);
      expect((await request("/api/mcp", { method, headers })).status).toBe(401);
      expect((await requestWithBearer(token, "/api/mcp", { method, headers: { "MCP-Protocol-Version": "2025-06-18" } })).status).toBe(405);
    }
  });

  it("keeps both advertised HTTP revisions and headerless legacy negotiation", async () => {
    for (const version of ["2025-06-18", "2025-03-26"]) {
      const init = json("POST", { jsonrpc: "2.0", id: 1, method: "ping" });
      const headers = new Headers(init.headers);
      headers.set("MCP-Protocol-Version", version);
      const res = await requestWithBearer(token, "/api/mcp", { ...init, headers });
      expect(res.status).toBe(200);
      expect((await res.json()) as any).toMatchObject({ result: {} });
    }
    expect((await rpc(token, "ping")).status).toBe(200);
    const init = await rpc(token, "initialize", { protocolVersion: "2026-07-28", capabilities: {}, clientInfo: { name: "newer client", version: "1" } });
    expect((await init.json()) as any).toMatchObject({ result: { protocolVersion: "2025-06-18" } });
  });

  it("lists the #11 registry: same names and input schemas, plus sceneId", async () => {
    const init = (await (
      await rpc(token, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } })
    ).json()) as any;
    expect(init.result.protocolVersion).toBe("2025-06-18");
    expect(init.result.capabilities.tools).toBeDefined();
    const note = await requestWithBearer(token, "/api/mcp", json("POST", { jsonrpc: "2.0", method: "notifications/initialized" }));
    expect(note.status).toBe(202);
    const list = (await (await rpc(token, "tools/list")).json()) as any;
    const byName = new Map<string, any>(list.result.tools.map((t: any) => [t.name, t]));
    for (const tool of sceneTools) {
      const schema = byName.get(tool.name)?.inputSchema;
      expect(schema.properties.sceneId).toMatchObject({ type: "string" });
      const { sceneId: _s, ...properties } = schema.properties;
      expect({ ...schema, properties, required: schema.required.filter((r: string) => r !== "sceneId") }).toEqual(
        tool.jsonSchema,
      );
    }
    expect(byName.get("set material").inputSchema.properties.partId).toEqual({ type: "string", minLength: 1, maxLength: 100 });
    for (const name of ["list_scenes", "get_scene", "get_object", "changes_since", "submit_ops", "apply_proposal", "return_changes", "report_changes"])
      expect(byName.has(name)).toBe(true);
    expect(byName.size).toBe(sceneTools.length + 8);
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
    const foreignRevision = (await sceneJson(other, foreign)).revision;
    const body = await call(token, "get_scene", { sceneId: foreign });
    expect(body.result!.isError).toBe(true);
    expect(body.result!.structuredContent.details.status).toBe(404);
    const move = await call(token, "move", { sceneId: foreign, id: "truss", position: { x: 1, y: 9, z: 0 } });
    expect(move.result!.structuredContent.details.status).toBe(404);
    expect((await sceneJson(other, foreign)).revision).toBe(foreignRevision);
  });

  it("applies a move through the #11 service: revision +1, source mcp, one take, a command the Console undoes", async () => {
    const before = await sceneJson(user);
    const takes = await count("takes");
    const body = await call(token, "move", { sceneId, id: "truss", position: { x: 0, y: 7.5, z: 0 } });
    expect(body.result!.isError).toBeUndefined();
    const result = body.result!.structuredContent;
    expect(result).toMatchObject({ applied: true, cost: "free" });
    expect(result.rows[0]).toMatchObject({ tool: "move", objectId: "truss", cost: "free" });
    const after = await sceneJson(user);
    expect(after.objects.find((o) => o.id === "truss")!.position.y).toBe(7.5);
    expect(result.revision).toBe(after.revision);
    // The move is one batch at the next revision, logged with source mcp; the
    // take that createTake saves afterwards writes its own pointer batch, as on the rail.
    const [batch] = await opsSince(before.revision);
    expect(batch).toMatchObject({ revision: before.revision + 1, source: "mcp" });
    expect(batch.ops.map((o) => o.type)).toEqual(["move"]);
    expect(await count("takes")).toBe(takes + 1);
    const command = await env.DB.prepare("SELECT * FROM scene_commands").first<Record<string, unknown>>();
    expect(command).toMatchObject({ id: result.commandId, batch_revision: before.revision + 1, take_id: result.takeId, credits_charged: 0 });
    // The Console lists it and undoes it like a rail edit.
    const listed = (await (await requestAs(user, `/api/scenes/${sceneId}/commands`)).json()) as any;
    expect(listed.commands.map((c: any) => c.id)).toEqual([result.commandId]);
    const undo = await requestAs(user, `/api/commands/${result.commandId}/undo`, json("POST", {}));
    expect(undo.status).toBe(200);
    const undone = await sceneJson(user);
    expect(undone.objects.find((o) => o.id === "truss")!.position).toEqual(truss.position);
    expect((await opsSince(after.revision)).map((e) => e.source)).toEqual(["mcp"]);
    expect(undone.revision).toBe(after.revision + 1);
  });

  it("sets a whole object's material for free", async () => {
    const body = await call(token, "set material", { sceneId, id: "proscenium", material: "oak" });
    expect(body.result!.structuredContent.cost).toBe("free");
    expect((await sceneJson(user)).objects.find((o) => o.id === "proscenium")!.material).toBe("oak");
  });

  it("rejects a validator violation or a lock with the validator's reason and leaves the scene unchanged", async () => {
    const before = await sceneJson(user);
    const overlap = await call(token, "move", { sceneId, id: "proscenium", position: { x: 6, y: 1.5, z: 4 } });
    expect(overlap.result!.isError).toBe(true);
    expect(overlap.result!.structuredContent.details).toMatchObject({ status: 422, violations: [{ code: "overlap" }] });
    const outside = await call(token, "move", { sceneId, id: "truss", position: { x: 500, y: 9, z: 0 } });
    expect(outside.result!.structuredContent.details.violations[0].code).toBe("out-of-bounds");
    expect(await sceneJson(user)).toEqual(before);

    await edit(user, sceneId, [{ type: "set locked", id: "truss", locked: true }]);
    const locked = await sceneJson(user);
    const refused = await call(token, "move", { sceneId, id: "truss", position: { x: 0, y: 7.5, z: 0 } });
    expect(refused.result!.isError).toBe(true);
    expect(refused.result!.structuredContent.error).toBe("Ring truss is locked: move refused");
    expect(refused.result!.structuredContent.details.violations[0].code).toBe("object-locked");
    expect(await sceneJson(user)).toEqual(locked);
    expect(await count("scene_commands")).toBe(0);
  });

  it("never accepts a provenance field from a tool; an added primitive is tagged exact", async () => {
    const add = { kind: "column", name: "Column", position: { x: 9, y: 1.5, z: -6 }, size: { width: 0.4, depth: 0.4, height: 3 } };
    const body = await call(token, "add", { sceneId, id: "col", ...add, provenance: "visual only" });
    expect(body.result!.isError).toBe(true);
    expect(body.result!.structuredContent.details.status).toBe(400);
    const added = await call(token, "add", { sceneId, id: "col", ...add });
    expect(added.result!.structuredContent.objects[0]).toMatchObject({ id: "col", provenance: "exact" });
  });

  it("returns the same batches as the ops route from changes_since, including app edits", async () => {
    const base = (await sceneJson(user)).revision;
    await edit(user, sceneId, [{ type: "rename", id: "riser", name: "Riser A" }]);
    const body = await call(token, "changes_since", { sceneId, since: base });
    expect(body.result!.structuredContent.batches).toEqual(await opsSince(base));
    expect(body.result!.structuredContent.resync).toBe(false);
  });

  it("reports a conflict when the same object moved in the app and by the tool, and applies neither", async () => {
    const base = (await sceneJson(user)).revision;
    await edit(user, sceneId, [{ type: "move", id: "truss", position: { x: 1, y: 9, z: 0 } }]);
    const mid = await sceneJson(user);
    const body = await call(token, "submit_ops", {
      sceneId,
      baseRevision: base,
      calls: [{ tool: "move", input: { id: "truss", position: { x: -1, y: 9, z: 0 } } }],
    });
    expect(body.result!.isError).toBe(true);
    expect(body.result!.structuredContent.details.conflict).toEqual([{ objectId: "truss", objectName: "Ring truss" }]);
    // #142: the refusal names the current revision to re-read from.
    expect(body.result!.structuredContent.details).toMatchObject({ baseRevision: base, currentRevision: mid.revision });
    expect(body.result!.structuredContent.error ?? JSON.stringify(body.result)).toContain(`revision ${mid.revision}`);
    expect(await sceneJson(user)).toEqual(mid);
    const state = (await (await requestAs(user, `/api/live-links?sceneId=${sceneId}`)).json()) as any;
    const blender = state.clients.find((c: any) => c.kind === "blender");
    expect(blender.state).toBe("out of sync");
    expect(blender.conflicts).toMatchObject([{ objectId: "truss", objectName: "Ring truss" }]);
    // An untouched object rebases cleanly through the #11 service and clears the conflict.
    const ok = await call(token, "submit_ops", {
      sceneId,
      baseRevision: base,
      calls: [{ tool: "set material", input: { id: "riser", material: "black serge" } }],
    });
    expect(ok.result!.isError).toBeUndefined();
    expect(ok.result!.structuredContent.applied).toBe(true);
    const cleared = (await (await requestAs(user, `/api/live-links?sceneId=${sceneId}`)).json()) as any;
    expect(cleared.clients.find((c: any) => c.kind === "blender").conflicts).toEqual([]);
  });
});

describe("stale and future revisions (#142)", () => {
  it("refuses a baseRevision ahead of the scene with the current revision", async () => {
    const current = (await sceneJson(user)).revision;
    const body = await call(token, "submit_ops", {
      sceneId,
      baseRevision: current + 5,
      calls: [{ tool: "set material", input: { id: "riser", material: "black serge" } }],
    });
    expect(body.result!.isError).toBe(true);
    expect(body.result!.structuredContent.details).toMatchObject({ status: 409, baseRevision: current + 5, currentRevision: current });
    expect((await sceneJson(user)).revision).toBe(current);
  });
});

describe("token access and project scope (#142)", () => {
  const projectOf = async (id: string) => ((await sceneJson(user, id)) as unknown as { projectId: string }).projectId;

  it("lets a read token list and read, offers it only read tools and refuses every write", async () => {
    const read = (await makeToken(user, "other", { access: "read", sceneId })).token;
    const listed = (await (await rpc(read, "tools/list")).json()) as { result: { tools: { name: string }[] } };
    expect(listed.result.tools.map((t) => t.name).sort()).toEqual(["changes_since", "get_object", "get_scene", "list_scenes"]);
    expect((await call(read, "list_scenes", {})).result!.structuredContent.scenes.map((s: any) => s.id)).toEqual([sceneId]);
    const before = await sceneJson(user);
    expect((await call(read, "get_scene", { sceneId })).result!.structuredContent.revision).toBe(before.revision);
    for (const [name, args] of [
      ["submit_ops", { sceneId, baseRevision: before.revision, calls: [{ tool: "move", input: { id: "truss", position: { x: 1, y: 9, z: 0 } } }] }],
      ["move", { sceneId, id: "truss", position: { x: 1, y: 9, z: 0 } }],
      ["apply_proposal", { proposalId: "prop-x" }],
    ] as const) {
      const body = await call(read, name, args as Record<string, unknown>);
      expect(body.result!.isError, name).toBe(true);
      expect(body.result!.structuredContent.details.status, name).toBe(403);
    }
    expect(await sceneJson(user)).toEqual(before);
  });

  it("limits a project token to that project's scenes, for reads and writes", async () => {
    const projectId = await projectOf(sceneId);
    const elsewhere = await makeScene(user); // a second project of the same owner
    const scoped = (await makeToken(user, "other", { projectId })).token;
    expect((await call(scoped, "list_scenes", {})).result!.structuredContent.scenes.map((s: any) => s.id)).toEqual([sceneId]);
    for (const name of ["get_scene", "changes_since"]) {
      const body = await call(scoped, name, { sceneId: elsewhere, since: 0 });
      expect(body.result!.structuredContent.details.status, name).toBe(404);
    }
    const blocked = await call(scoped, "move", { sceneId: elsewhere, id: "truss", position: { x: 1, y: 9, z: 0 } });
    expect(blocked.result!.structuredContent.details.status).toBe(404);
    const moved = await call(scoped, "move", { sceneId, id: "truss", position: { x: 1, y: 9, z: 0 } });
    expect(moved.result!.isError).toBeUndefined();
    expect((await sceneJson(user)).objects.find((o) => o.id === "truss")!.position.x).toBe(1);
  });

  it("validates the grant when the token is created and keeps old tokens as write tokens", async () => {
    const projectId = await projectOf(sceneId);
    const otherScene = await makeScene(other);
    const otherProject = ((await getScene(other, otherScene)) as unknown as { projectId: string }).projectId;
    const elsewhere = await makeScene(user);
    const create = (body: Record<string, unknown>) =>
      requestAs(user, "/api/tokens", json("POST", { label: "x", clientKind: "other", ...body }));
    expect((await create({ projectId: otherProject })).status).toBe(404);
    expect((await create({ projectId, sceneId: elsewhere })).status).toBe(400);
    expect((await create({ access: "read", allowSpending: true })).status).toBe(400);
    expect((await create({ access: "admin" })).status).toBe(400);
    const listed = (await (await requestAs(user, "/api/tokens")).json()) as { access: string; projectId: string | null }[];
    expect(listed.every((t) => t.access === "write" && t.projectId === null)).toBe(true);
  });

  it("applies a changed grant on the next call", async () => {
    const { id, token: tok } = await makeToken(user, "other", { sceneId });
    expect((await call(tok, "move", { sceneId, id: "truss", position: { x: 2, y: 9, z: 0 } })).result!.isError).toBeUndefined();
    await env.DB.prepare("UPDATE api_tokens SET access = 'read' WHERE id = ?").bind(id).run();
    const body = await call(tok, "move", { sceneId, id: "truss", position: { x: 3, y: 9, z: 0 } });
    expect(body.result!.structuredContent.details.status).toBe(403);
  });
});

describe("Connect directory data (#141)", () => {
  it("reports each token's last exchange and conflicts, and a revoke from the list blocks the next call", async () => {
    const { id, token: tok } = await makeToken(user, "other", { sceneId });
    const listed = async () =>
      ((await (await requestAs(user, "/api/tokens")).json()) as { id: string; lastExchangeAt: string | null; conflictScenes: number }[]).find(
        (t) => t.id === id,
      )!;
    expect(await listed()).toMatchObject({ lastExchangeAt: null, conflictScenes: 0 });
    // One successful read.
    const base = (await call(tok, "get_scene", { sceneId })).result!.structuredContent.revision;
    expect((await listed()).lastExchangeAt).not.toBeNull();
    // A refused stale write leaves a conflict on the scene.
    await edit(user, sceneId, [{ type: "move", id: "truss", position: { x: 1, y: 9, z: 0 } }]);
    await call(tok, "submit_ops", { sceneId, baseRevision: base, calls: [{ tool: "move", input: { id: "truss", position: { x: 2, y: 9, z: 0 } } }] });
    expect((await listed()).conflictScenes).toBe(1);
    // Another user never sees this token.
    const theirs = (await (await requestAs(other, "/api/tokens")).json()) as { id: string }[];
    expect(theirs.some((t) => t.id === id)).toBe(false);
    // Revoke, as the directory does, then the token's next call fails.
    expect((await requestAs(user, `/api/tokens/${id}`, { method: "DELETE" })).status).toBe(204);
    expect((await rpc(tok, "tools/list")).status).toBe(401);
  });
});

describe("Connect directory readback against the stored link (#141)", () => {
  it("a refused stale write records the conflict but never moves the last successful exchange", async () => {
    const project = (await env.DB.prepare("SELECT project_id FROM scenes WHERE id = ?").bind(sceneId).first<{ project_id: string }>())!.project_id;
    const { id, token: tok } = await makeToken(user, "other", { projectId: project });
    const listed = async () =>
      ((await (await requestAs(user, "/api/tokens")).json()) as {
        id: string; projectId: string | null; lastExchangeAt: string | null; conflictScenes: number;
      }[]).find((t) => t.id === id)!;
    const link = () =>
      env.DB.prepare("SELECT scene_id, last_seen_at, last_revision, conflicts FROM scene_links WHERE token_id = ?")
        .bind(id)
        .first<{ scene_id: string; last_seen_at: string; last_revision: number; conflicts: string }>();

    // One successful read; pin its time so a later write would be visible.
    const base = (await call(tok, "get_scene", { sceneId })).result!.structuredContent.revision as number;
    const readAt = "2026-12-01T09:00:00.000Z";
    await env.DB.prepare("UPDATE scene_links SET last_seen_at = ? WHERE token_id = ?").bind(readAt, id).run();
    expect(await listed()).toMatchObject({ projectId: project, lastExchangeAt: readAt, conflictScenes: 0 });
    expect(await link()).toMatchObject({ scene_id: sceneId, last_seen_at: readAt, last_revision: base, conflicts: "[]" });

    // The app moves the truss; the tool then writes from the stale revision and is refused.
    await edit(user, sceneId, [{ type: "move", id: "truss", position: { x: 1, y: 9, z: 0 } }]);
    const current = (await sceneJson(user)).revision;
    const refused = await call(tok, "submit_ops", {
      sceneId, baseRevision: base, calls: [{ tool: "move", input: { id: "truss", position: { x: 2, y: 9, z: 0 } } }],
    });
    expect(refused.result!.structuredContent.details).toMatchObject({ status: 409, baseRevision: base, currentRevision: current });
    expect(await listed()).toMatchObject({ projectId: project, lastExchangeAt: readAt, conflictScenes: 1 });
    expect(await link()).toMatchObject({ last_seen_at: readAt, last_revision: base });

    // Re-reading is a successful exchange again, at the current revision.
    await call(tok, "get_scene", { sceneId });
    const reread = await link();
    expect(reread!.last_revision).toBe(current);
    expect(Date.parse(reread!.last_seen_at)).toBeGreaterThan(Date.parse(readAt));
  });

  it("a first refused write from a token that never read the scene shows no exchange", async () => {
    const { id, token: tok } = await makeToken(user, "other", { sceneId });
    const base = (await sceneJson(user)).revision;
    await edit(user, sceneId, [{ type: "move", id: "truss", position: { x: 1, y: 9, z: 0 } }]);
    await call(tok, "submit_ops", { sceneId, baseRevision: base, calls: [{ tool: "move", input: { id: "truss", position: { x: 2, y: 9, z: 0 } } }] });
    const row = ((await (await requestAs(user, "/api/tokens")).json()) as { id: string; lastExchangeAt: string | null; conflictScenes: number }[]).find((t) => t.id === id)!;
    expect(row).toMatchObject({ lastExchangeAt: null, conflictScenes: 1 });
  });
});

describe("paid tools are two-step", () => {
  beforeEach(() => {
    (env as { MESHY_API_KEY?: string }).MESHY_API_KEY = "fake";
    vi.spyOn(env.GENERATION_QUEUE, "send").mockResolvedValue(undefined as never);
  });

  it("returns the cost from the price table and changes nothing; a token without allow spending waits for the app", async () => {
    const before = await sceneJson(user);
    const first = await call(token, "regenerate", { sceneId, id: "proscenium", quality: "draft" });
    const quote = first.result!.structuredContent;
    expect(quote).toMatchObject({ applied: false, cost: { credits: 20 } });
    expect(quote.rows[0]).toMatchObject({ tool: "regenerate", objectId: "proscenium", cost: { credits: 20 } });
    expect(await sceneJson(user)).toEqual(before);
    expect(await count("generation_jobs")).toBe(0);
    expect(await count("scene_commands")).toBe(0);

    // The token may not confirm it.
    const second = await call(token, "apply_proposal", { proposalId: quote.proposalId });
    expect(second.result!.isError).toBe(true);
    expect(second.result!.structuredContent.details).toMatchObject({ status: 403, approval: "pending" });
    expect(await count("generation_jobs")).toBe(0);

    // The user approves it in the app; the #9 jobs service starts one job.
    const pending = (await (await requestAs(user, `/api/live-links/proposals?sceneId=${sceneId}`)).json()) as any;
    expect(pending.proposals.map((p: any) => [p.id, p.credits])).toEqual([[quote.proposalId, 20]]);
    expect((await requestAs(other, `/api/live-links/proposals/${quote.proposalId}/approve`, json("POST", {}))).status).toBe(404);
    const approved = await requestAs(user, `/api/live-links/proposals/${quote.proposalId}/approve`, json("POST", {}));
    expect(approved.status).toBe(201);
    expect((await approved.json()) as any).toMatchObject({ command: { creditsCharged: 20 }, jobs: [expect.any(String)] });
    expect(await count("generation_jobs")).toBe(1);
    const status = await call(token, "apply_proposal", { proposalId: quote.proposalId });
    expect(status.result!.structuredContent).toMatchObject({ applied: true, status: "applied" });
    expect((await requestAs(user, `/api/live-links/proposals/${quote.proposalId}/approve`, json("POST", {}))).status).toBe(409);
    expect(await count("generation_jobs")).toBe(1);
  });

  it("a token created with allow spending applies the rows its second call names", async () => {
    const spender = await makeToken(user, "other", { allowSpending: true });
    expect(spender.allowSpending).toBe(true);
    const first = await call(spender.token, "submit_ops", {
      sceneId,
      baseRevision: (await sceneJson(user)).revision,
      calls: [
        { tool: "move", input: { id: "truss", position: { x: 0, y: 8, z: 0 } } },
        { tool: "regenerate", input: { id: "proscenium" } },
      ],
    });
    const quote = first.result!.structuredContent;
    expect(quote).toMatchObject({ applied: false, cost: { credits: 20 } });
    expect(quote.rows.map((r: any) => r.cost)).toEqual(["free", { credits: 20 }]);
    expect((await sceneJson(user)).objects.find((o) => o.id === "truss")!.position.y).toBe(9);
    // Another token cannot apply it.
    const stranger = await call(token, "apply_proposal", { proposalId: quote.proposalId });
    expect(stranger.result!.structuredContent.details.status).toBe(404);

    const second = await call(spender.token, "apply_proposal", { proposalId: quote.proposalId, rows: [1] });
    expect(second.result!.isError).toBeUndefined();
    expect(second.result!.structuredContent).toMatchObject({ applied: true, cost: { credits: 20 } });
    expect(second.result!.structuredContent.jobs).toHaveLength(1);
    expect(await count("generation_jobs")).toBe(1);
    // Only the named row applied.
    expect((await sceneJson(user)).objects.find((o) => o.id === "truss")!.position.y).toBe(9);
    const again = await call(spender.token, "apply_proposal", { proposalId: quote.proposalId });
    expect(again.result!.structuredContent).toMatchObject({ applied: true, status: "applied" });
    expect(await count("generation_jobs")).toBe(1);
  });

  it("reaches the owner's open Studio and dashboard count until it is answered (#1094)", async () => {
    const editor = await studio(user, sceneId);
    const waiting = async () => (await (await requestAs(user, "/api/dashboard/needs-you")).json()) as any;
    try {
      const id = (await call(token, "regenerate", { sceneId, id: "proscenium" })).result!.structuredContent.proposalId;
      expect(await editor.next()).toEqual({ type: "proposal" });
      const needs = await waiting();
      expect(needs.proposals).toMatchObject({ count: 1, scenes: [{ sceneId, count: 1 }] });
      expect(needs.items).toMatchObject([{ id: `proposal:${id}`, kind: "proposal", text: "A change from blender needs approval · 20 credits", href: `/studio/${sceneId}` }]);
      expect(((await (await requestAs(other, "/api/dashboard/needs-you")).json()) as any).proposals.count).toBe(0);
      const told = async (who: typeof user) => ((await (await requestAs(who, "/api/auth/user")).json()) as any).waiting.proposals;
      expect([await told(user), await told(other)]).toEqual([1, 0]);
      await requestAs(user, `/api/live-links/proposals/${id}/reject`, json("POST", {}));
      expect(await editor.next()).toEqual({ type: "proposal" });
      expect((await waiting()).proposals.count).toBe(0);
    } finally { editor.ws.close(1000); }
  });

  it.each([
    ["it waited more than 7 days", "It waited more than 7 days.", (id: string) => env.DB.prepare("UPDATE mcp_proposals SET created_at = ? WHERE id = ?").bind(new Date(Date.now() - 7 * 86_400_000 - 1000).toISOString(), id).run()],
    ["its app was disconnected", "The app that made it is no longer connected.", () => env.DB.prepare("UPDATE api_tokens SET revoked_at = ?").bind(new Date().toISOString()).run()],
  ])("cannot be approved once expired because %s, says why, and can be dismissed (#1094)", async (_name, reason, expire) => {
    const spender = await makeToken(user, "other", { allowSpending: true });
    const id = (await call(spender.token, "regenerate", { sceneId, id: "proscenium" })).result!.structuredContent.proposalId;
    const listed = async () => ((await (await requestAs(user, `/api/live-links/proposals?sceneId=${sceneId}`)).json()) as any).proposals;
    expect(await listed()).toMatchObject([{ id, status: "pending", expiredReason: null }]);
    await expire(id);
    expect(await listed()).toMatchObject([{ id, status: "expired", expiredReason: expect.stringContaining(reason) }]);
    expect(((await (await requestAs(user, "/api/dashboard/needs-you")).json()) as any).proposals.count).toBe(0);
    const refused = await requestAs(user, `/api/live-links/proposals/${id}/approve`, json("POST", {}));
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as any).error).toContain(reason);
    if (reason.startsWith("It waited")) {
      const tool = await call(spender.token, "apply_proposal", { proposalId: id });
      expect(tool.result!.structuredContent.details).toMatchObject({ status: 409, proposal: "expired" });
    }
    expect(await count("generation_jobs")).toBe(0);
    expect((await requestAs(user, `/api/live-links/proposals/${id}/reject`, json("POST", {}))).status).toBe(200);
    expect(await listed()).toEqual([]);
  });

  it("a proposal just inside its 7 days still applies (#1094)", async () => {
    const id = (await call(token, "regenerate", { sceneId, id: "proscenium" })).result!.structuredContent.proposalId;
    await env.DB.prepare("UPDATE mcp_proposals SET created_at = ? WHERE id = ?").bind(new Date(Date.now() - 7 * 86_400_000 + 60_000).toISOString(), id).run();
    expect((await requestAs(user, `/api/live-links/proposals/${id}/approve`, json("POST", {}))).status).toBe(201);
  });

  it("a token stops at its own spending limits, and the person can still approve more", async () => {
    // One regeneration costs 20 credits here.
    const quote = async (secret: string) => (await call(secret, "regenerate", { sceneId, id: "proscenium" })).result!.structuredContent.proposalId as string;
    const confirm = async (secret: string, proposalId: string) => (await call(secret, "apply_proposal", { proposalId })).result!;
    for (const limits of [{ spendLimitTotal: 39 }, { spendLimitDay: 39 }]) {
      const spender = await makeToken(user, "other", { allowSpending: true, ...limits });
      const proposals = [await quote(spender.token), await quote(spender.token)];
      const answers = await Promise.all(proposals.map((id) => confirm(spender.token, id)));
      expect(answers.filter((r) => !r.isError)).toHaveLength(1);
      const refused = answers.findIndex((r) => r.isError);
      expect(JSON.stringify(answers[refused])).toContain("more than this token may spend");
      const listed = ((await (await requestAs(user, "/api/tokens")).json()) as any[]).find((t) => t.id === spender.id);
      expect(listed).toMatchObject({ spendLimitTotal: null, spendLimitDay: null, ...limits, spentByToken: 20 });
      // The refused one still waits for the person, whose approval does not use up the token's limit.
      expect((await requestAs(user, `/api/live-links/proposals/${proposals[refused]}/approve`, json("POST", {}))).status).toBe(201);
      await env.DB.prepare("UPDATE mcp_proposals SET decided_at = '2026-01-01T00:00:00.000Z' WHERE token_id = ?").bind(spender.id).run();
      const next = await confirm(spender.token, await quote(spender.token));
      // Another day gives the day limit back, never the total.
      expect(!next.isError).toBe("spendLimitDay" in limits);
    }
    expect((await requestAs(user, "/api/tokens", json("POST", { label: "x", clientKind: "other", spendLimitTotal: 5 }))).status).toBe(400);
  });

  it("counts a proposal that failed after its work began, and not one that began nothing (#1264)", async () => {
    const { token: secret, id } = await makeToken(user, "other", { allowSpending: true, spendLimitTotal: 39 });
    const quote = async () => (await call(secret, "regenerate", { sceneId, id: "proscenium" })).result!.structuredContent.proposalId as string;
    const confirm = async (proposalId: string) => (await call(secret, "apply_proposal", { proposalId })).result;
    const spent = async () => ((await (await requestAs(user, "/api/tokens")).json()) as any[]).find((t) => t.id === id).spentByToken;
    const failing = async (table: string, work: () => Promise<unknown>) => {
      await env.DB.prepare(`CREATE TRIGGER synthetic_failure BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'synthetic'); END`).run();
      try { return await work(); } finally { await env.DB.prepare("DROP TRIGGER synthetic_failure").run(); }
    };
    const first = await quote(), second = await quote();
    await failing("scene_commands", () => confirm(first));
    expect(await spent()).toBe(0);
    // Refused when the job was about to be saved: nothing started, so it can be confirmed again.
    const recovery = vi.spyOn(env.GENERATION_JOB, "get").mockReturnValue({ fetch: async () => new Response(null, { status: 500 }) } as never);
    expect((await confirm(first))!.isError).toBe(true);
    recovery.mockRestore();
    expect([await spent(), await count("generation_jobs"), await count("scene_commands")]).toEqual([0, 0, 0]);
    await failing("takes", () => confirm(first));
    expect(await count("generation_jobs")).toBe(1);
    expect(await spent()).toBe(20);
    expect((await confirm(second))!.structuredContent.details).toMatchObject({ status: 403, violations: { reason: "token_spend_limit" } });
    // The same proposal again is not counted twice, and starts nothing twice.
    expect(JSON.stringify(await confirm(first))).not.toContain("token_spend_limit");
    expect([await spent(), await count("generation_jobs")]).toEqual([20, 1]);
  });

  it("lets a token that ended meanwhile, or may not spend, confirm nothing", async () => {
    for (const change of ["revoked_at = '2026-01-01T00:00:00.000Z'", "expires_at = '2026-01-01T00:00:00.000Z'", "allow_spending = 0"]) {
      const { token: secret, id } = await makeToken(user, "other", { allowSpending: true });
      const proposalId = (await call(secret, "regenerate", { sceneId, id: "proscenium" })).result!.structuredContent.proposalId as string;
      await env.DB.prepare(`UPDATE api_tokens SET ${change} WHERE id = ?`).bind(id).run();
      await expect(applyProposal(env, user.id, proposalId, { tokenId: id }), change).rejects.toMatchObject({ status: 403, details: { reason: "token_ended" } });
      // Still unanswered; it shows as expired once its app is disconnected.
      expect((await getProposal(env, user.id, proposalId)).status).toBe(change.startsWith("revoked") ? "expired" : "pending");
    }
    expect(await count("generation_jobs")).toBe(0);
  });

  it("places equipment where the proposal showed it, whatever is unchecked or changes later", async () => {
    const spender = await makeToken(user, "other", { allowSpending: true });
    const revision = async () => (await sceneJson(user)).revision, find = async (id: string) => (await sceneJson(user)).objects.find((o) => o.id === id)!;
    const submit = async (...calls: object[]) => (await call(spender.token, "submit_ops", { sceneId, baseRevision: await revision(), calls })).result!;
    const place = (input: object) => ({ tool: "place equipment", input });
    const paid = { tool: "regenerate", input: { id: "proscenium" } };
    expect((await submit(place({ type: "lighting-bar", id: "bar" }), place({ type: "projection-screen", id: "screen" }))).isError).toBeUndefined();
    const quote = (await submit(place({ type: "light-wash", id: "l1", on: "bar" }), place({ type: "light-wash", id: "l2", on: "bar" }), place({ type: "projector", id: "p", on: "screen" }), paid)).structuredContent;
    expect(quote).toMatchObject({ applied: false });
    const { proposals } = (await (await requestAs(user, `/api/live-links/proposals?sceneId=${sceneId}`)).json()) as any;
    const shown = proposals.find((p: any) => p.id === quote.proposalId).rows.map((r: any) => r.call.input);
    expect(shown[1]).toMatchObject({ along: 1.25 });
    expect((await submit({ tool: "rotate", input: { id: "screen", rotation: { x: 0, y: 90, z: 0 } } })).isError).toBeUndefined();
    const applied = (await call(spender.token, "apply_proposal", { proposalId: quote.proposalId, rows: [1, 2] })).result!;
    expect(applied.isError).toBeUndefined();
    expect((await find("l2")).params).toMatchObject({ offset: 1.25 });
    expect((await find("p")).position).toEqual(shown[2].position);
  });

  it("refuses to place something on an object that changed since the revision named", async () => {
    const revision = async () => (await sceneJson(user)).revision;
    await call(token, "submit_ops", { sceneId, baseRevision: await revision(), calls: [{ tool: "place equipment", input: { type: "lighting-bar", id: "bar" } }] });
    const base = await revision(), bar = (await sceneJson(user)).objects.find((o) => o.id === "bar")!;
    await call(token, "submit_ops", { sceneId, baseRevision: base, calls: [{ tool: "move", input: { id: "bar", position: { ...bar.position, y: bar.position.y - 1 } } }] });
    const late = await call(token, "submit_ops", { sceneId, baseRevision: base, calls: [{ tool: "place equipment", input: { type: "light-wash", on: "bar" } }] });
    expect(late.result!.structuredContent.details).toMatchObject({ status: 409, conflict: [{ objectId: "bar" }] });
  });

  it("a rejected proposal never applies", async () => {
    const first = await call(token, "regenerate", { sceneId, id: "proscenium" });
    const id = first.result!.structuredContent.proposalId;
    expect((await requestAs(user, `/api/live-links/proposals/${id}/reject`, json("POST", {}))).status).toBe(200);
    const status = await call(token, "apply_proposal", { proposalId: id });
    expect(status.result!.structuredContent.details.status).toBe(409);
    expect((await requestAs(user, `/api/live-links/proposals/${id}/approve`, json("POST", {}))).status).toBe(409);
    expect(await count("generation_jobs")).toBe(0);
  });
});

describe("Live link state", () => {
  it("hides a project-limited or expired connection outside its usable scope", async () => {
    const { projectId } = await getScene(user, sceneId);
    const elsewhere = await makeScene(user);
    const create = (expiresInDays: number) => requestAs(user, "/api/tokens", json("POST", {
      label: "Synthetic project grant", clientKind: "unreal", access: "read", projectId, expiresInDays,
    }));
    expect((await create(31)).status).toBe(400);
    const response = await create(1);
    expect(response.status).toBe(201);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const grant = await response.json() as { id: string; token: string; createdAt: string; expiresAt: string };
    expect(Date.parse(grant.expiresAt) - Date.parse(grant.createdAt)).toBe(86_400_000);
    const row = async (id: string) => {
      const body = await (await requestAs(user, `/api/live-links?sceneId=${id}`)).json() as { clients: { kind: string; state: string }[] };
      return body.clients.find(client => client.kind === "unreal");
    };
    expect(await row(elsewhere)).toMatchObject({ state: "not installed" });
    expect(await row(sceneId)).toMatchObject({ state: "waiting" });
    expect((await call(grant.token, "get_scene", { sceneId })).result?.isError).toBeUndefined();
    expect(await row(sceneId)).toMatchObject({ state: "connected" });
    // A fixture clock boundary: the next HTTP read uses the same grant policy.
    await env.DB.prepare("UPDATE api_tokens SET expires_at = ? WHERE id = ?").bind("2000-01-01T00:00:00.000Z", grant.id).run();
    expect((await rpc(grant.token, "tools/call", { name: "get_scene", arguments: { sceneId } })).status).toBe(401);
    expect(await row(sceneId)).toMatchObject({ state: "not installed" });
    const list = await requestAs(user, "/api/tokens");
    expect(list.headers.get("Cache-Control")).toBe("private, no-store");
    expect(await list.text()).not.toContain(grant.token);
  });

  it("passes through not installed, waiting, connected and out of sync", async () => {
    const state = async () =>
      ((await (await requestAs(user, `/api/live-links?sceneId=${sceneId}`)).json()) as any).clients as any[];
    let rows = await state();
    expect(rows.map((r) => r.kind)).toEqual(["blender", "unreal", "unity"]);
    expect(rows.find((r) => r.kind === "unreal").state).toBe("not installed");
    expect(rows.find((r) => r.kind === "blender").state).toBe("waiting");
    await call(token, "get_scene", { sceneId });
    rows = await state();
    expect(rows.find((r) => r.kind === "blender")).toMatchObject({ state: "connected", sceneId, pendingOut: 0 });
    await edit(user, sceneId, [{ type: "rename", id: "riser", name: "Q" }]);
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
    const noDefault = { ...env, RL_DEFAULT: refused };
    expect((await rpc(token, "ping", undefined, noDefault)).status).toBe(200);
  });
});
