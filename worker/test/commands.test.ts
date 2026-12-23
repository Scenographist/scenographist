import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json, registerUser, request, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { createApp } from "../index";
import {
  COMMAND_JSON_SCHEMA,
  modelTools,
  planCommands,
  type CommandModelRequest,
  type PlanRow,
} from "../services/sceneCommands";
import { findTool, sceneTools } from "../../shared/scene-tools";
import { defaultBlockoutSettings, operationSchema, type Scene, type SceneLog } from "../../shared/scene";

/** Canned model output; Workers AI is not available in local tests. */
let reply: unknown = { calls: [] };
let seen: CommandModelRequest | null = null;
const app = createApp(undefined, {}, async (_env, req) => {
  seen = req;
  if (reply instanceof Error) throw reply;
  return reply;
});
async function call(path: string, init: RequestInit = {}, as = user) {
  const headers = new Headers(init.headers);
  headers.set("Cookie", as.cookie);
  return app.fetch(new Request(`https://example.com${path}`, { ...init, headers }), env);
}

let user: TestUser, other: TestUser, scene: Scene;
const truss = primitive("platform", "truss", {
  name: "Ring truss",
  position: { x: 0, y: 9, z: 0 },
  size: { width: 6, depth: 6, height: 0.4 },
});
const platformA = primitive("platform", "platform-a", { name: "Stepped platform A", position: { x: -6, y: 0.5, z: 4 } });
const platformB = primitive("platform", "platform-b", { name: "Stepped platform B", position: { x: 6, y: 0.5, z: 4 } });
const proscenium = primitive("wall", "proscenium", {
  name: "Proscenium frame",
  position: { x: 0, y: 1.5, z: -6 },
  material: "brushed steel",
});

beforeEach(async () => {
  await resetDatabase();
  vi.restoreAllMocks();
  user = await registerUser("rail@example.test");
  other = await registerUser("other@example.test");
  scene = await createScene(user);
  const res = await edit(user, scene.id, [
    { type: "add", object: truss },
    { type: "add", object: platformA },
    { type: "add", object: platformB },
    { type: "add", object: proscenium },
  ]);
  expect(res.status).toBe(200);
  scene = await getScene(user, scene.id);
  reply = { calls: [] };
  seen = null;
});
afterEach(() => {
  delete (env as { MESHY_API_KEY?: string }).MESHY_API_KEY;
});

const lower = { tool: "move", input: { id: "truss", position: { x: 0, y: 7.5, z: 0 } } };
const propose = async (instruction = "lower the ring truss by 1.5 m", extra: Record<string, unknown> = {}) => {
  const res = await call(`/api/scenes/${scene.id}/commands/propose`, json("POST", { instruction, ...extra }));
  return { status: res.status, body: (await res.json()) as { rows: PlanRow[]; discarded: number; error?: string } };
};
const apply = (calls: unknown[], instruction = "lower the ring truss by 1.5 m") =>
  call(`/api/scenes/${scene.id}/commands/apply`, json("POST", { instruction, calls }));
const commandRows = async () =>
  (await env.DB.prepare("SELECT * FROM scene_commands").all<Record<string, unknown>>()).results;
const takeCount = async () =>
  (await env.DB.prepare("SELECT COUNT(*) AS n FROM takes WHERE scene_id = ?").bind(scene.id).first<{ n: number }>())!.n;
const log = async (since: number) =>
  (await (await call(`/api/scenes/${scene.id}/ops?since=${since}`)).json()) as SceneLog[];

describe("routes", () => {
  it("401 without a session, 404 for another user's scene, 400 for unknown fields", async () => {
    expect((await request(`/api/scenes/${scene.id}/commands/propose`, json("POST", { instruction: "x" }))).status).toBe(401);
    expect((await call(`/api/scenes/${scene.id}/commands/propose`, json("POST", { instruction: "x" }), other)).status).toBe(404);
    expect((await call(`/api/scenes/${scene.id}/commands/apply`, json("POST", { instruction: "x", calls: [lower] }), other)).status).toBe(404);
    expect((await call(`/api/scenes/${scene.id}/commands`, {}, other)).status).toBe(404);
    expect((await call(`/api/scenes/${scene.id}/commands/propose`, json("POST", { instruction: "x", cost: 0 }))).status).toBe(400);
    expect((await call(`/api/scenes/${scene.id}/commands/apply`, json("POST", { instruction: "x", calls: [{ ...lower, credits: 0 }] }))).status).toBe(400);
    expect((await call(`/api/commands/cmd-nope/undo`, json("POST", {}))).status).toBe(404);
  });

  it("returns 503 and no rows when the model call fails", async () => {
    reply = new Error("AI down");
    const { status, body } = await propose();
    expect(status).toBe(503);
    expect(body.rows).toBeUndefined();
    reply = "not json";
    expect((await propose()).status).toBe(503);
  });
});

describe("propose", () => {
  it("lowers Ring truss 9.0 m to 7.5 m, free, and changes nothing until apply", async () => {
    reply = { calls: [lower] };
    const { status, body } = await propose();
    expect(status).toBe(200);
    expect(body.rows).toHaveLength(1);
    expect(body.rows[0]).toMatchObject({
      kind: "operation",
      tool: "move",
      objectName: "Ring truss",
      credits: 0,
      free: true,
      summary: "move Ring truss, height 9.0 m to 7.5 m, free",
      changes: [{ field: "height", before: 9, after: 7.5, unit: "m" }],
    });
    expect((await getScene(user, scene.id)).revision).toBe(scene.revision);
    // The model saw the registry's tools and a compact listing.
    expect(seen!.tools.map((t) => t.name)).toEqual(sceneTools.map((t) => t.name));
    expect(seen!.scene.objects.find((o) => o.id === "truss")).toMatchObject({ name: "Ring truss", locked: false });
  });

  it("prices regenerate in credits and keeps move, resize, rotate, material, add and remove free", async () => {
    (env as { MESHY_API_KEY?: string }).MESHY_API_KEY = "fake";
    reply = {
      calls: [
        lower,
        { tool: "resize", input: { id: "platform-a", size: { width: 2, depth: 2, height: 0.8 } } },
        { tool: "rotate", input: { id: "platform-b", rotation: { x: 0, y: 90, z: 0 } } },
        { tool: "set material", input: { id: "proscenium", material: "oak" } },
        { tool: "add", input: { kind: "column", name: "Column", position: { x: 9, y: 1.5, z: -6 }, size: { width: 0.4, depth: 0.4, height: 3 } } },
        { tool: "remove", input: { id: "platform-b" } },
        { tool: "regenerate", input: { id: "proscenium", quality: "final" } },
      ],
    };
    const { body } = await propose();
    const rows = body.rows as Extract<PlanRow, { kind: "operation" }>[];
    expect(rows.map((r) => r.kind)).toEqual(Array(7).fill("operation"));
    expect(rows.slice(0, 6).every((r) => r.free && r.credits === 0)).toBe(true);
    expect(rows[3].summary).toBe("set material Proscenium frame, material brushed steel to oak, free");
    expect(rows[6]).toMatchObject({ tool: "regenerate", free: false, credits: 30 });
    expect(rows[6].summary).toMatch(/30 credits$/);
    // The add row names the id apply will use.
    expect(typeof rows[4].call.input.id).toBe("string");
  });

  it("returns a choice for an ambiguous 'the platform' and no operation on either", async () => {
    reply = {
      calls: [{ tool: "move", input: { id: "platform-a", position: { x: -6, y: 1, z: 4 } } }],
      ambiguity: { phrase: "the platform", candidates: ["platform-a", "platform-b"] },
    };
    const { body } = await propose("raise the platform");
    expect(body.rows).toEqual([
      {
        kind: "choice",
        phrase: "the platform",
        candidates: [
          { id: "platform-a", name: "Stepped platform A" },
          { id: "platform-b", name: "Stepped platform B" },
        ],
      },
    ]);
    // A chosen object comes back as a mention.
    reply = { calls: [] };
    await propose("raise the platform", { mentions: ["platform-b", "not-here"] });
    expect(seen!.mentions).toEqual(["platform-b"]);
  });

  it("disables rows that break a lock with the validator's reason; apply rejects them", async () => {
    await edit(user, scene.id, [{ type: "set locked", id: "truss", locked: true }]);
    scene = await getScene(user, scene.id);
    reply = { calls: [lower] };
    const { body } = await propose();
    expect(body.rows[0]).toMatchObject({
      kind: "blocked",
      violation: { code: "object-locked" },
      reason: "Ring truss is locked: move refused",
    });
    const res = await apply([lower]);
    expect(res.status).toBe(422);
    expect(((await res.json()) as { details: { code: string }[] }).details[0].code).toBe("object-locked");

    await edit(user, scene.id, [
      { type: "set locked", id: "truss", locked: false },
      { type: "set scene setting", key: "blockout", value: { ...defaultBlockoutSettings, structureLocked: true } },
    ]);
    const structure = await propose();
    expect(structure.body.rows[0]).toMatchObject({ kind: "blocked", violation: { code: "structure-locked" } });
  });

  it("never lets an unknown id, an out-of-bounds move, an overlap or a bad schema reach the scene", () => {
    const rows = planCommands(
      scene,
      [
        { tool: "move", input: { id: "ghost", position: { x: 0, y: 1, z: 0 } } },
        { tool: "move", input: { id: "truss", position: { x: 0, y: 40, z: 0 } } },
        { tool: "move", input: { id: "platform-b", position: { x: -6, y: 0.5, z: 4 } } },
        { tool: "move", input: { id: "truss", position: { x: "high" } } },
        { tool: "teleport", input: { id: "truss" } },
        { tool: "regenerate", input: { id: "ghost" } },
      ],
      null,
      { regenerateCredits: () => 1 },
    );
    expect(rows.discarded).toBe(2);
    expect(rows.rows.map((r) => r.kind)).toEqual(["blocked", "blocked", "blocked", "blocked"]);
    expect(rows.rows.map((r) => (r as { violation: { code: string } }).violation.code)).toEqual([
      "invalid-operation",
      "out-of-bounds",
      "overlap",
      "invalid-operation",
    ]);
  });
});

describe("apply and undo", () => {
  it("applies the checked rows as one rail batch, one take, one command row", async () => {
    const takes = await takeCount();
    const res = await apply([lower, { tool: "set material", input: { id: "proscenium", material: "oak" } }]);
    expect(res.status).toBe(201);
    const body = (await res.json()) as { command: { id: string; batchRevision: number }; summary: string; takeId: string };
    expect(body.summary).toBe("move Ring truss, height 9.0 m to 7.5 m, free; set material Proscenium frame, material brushed steel to oak, free");
    const after = await getScene(user, scene.id);
    expect(after.objects.find((o) => o.id === "truss")!.position.y).toBe(7.5);
    expect(after.objects.find((o) => o.id === "proscenium")!.material).toBe("oak");
    expect(await takeCount()).toBe(takes + 1);
    const [row] = await commandRows();
    expect(row).toMatchObject({ batch_revision: body.command.batchRevision, take_id: body.takeId, credits_charged: 0, undone_at: null });
    expect(Object.keys(row)).not.toContain("ops");
    const entry = (await log(body.command.batchRevision - 1))[0];
    expect(entry).toMatchObject({ revision: body.command.batchRevision, source: "rail" });
    expect(entry.ops.map((o) => o.type)).toEqual(["move", "set material"]);
  });

  it("keeps authored primitives exact and imported meshes visual only across command moves", async () => {
    await edit(user, scene.id, [{ type: "set asset", id: "platform-a", asset: `users/${user.id}/models/a.glb` }]);
    expect((await getScene(user, scene.id)).objects.find((o) => o.id === "platform-a")!.provenance).toBe("visual only");
    const res = await apply([
      { tool: "add", input: { id: "col", kind: "column", name: "Column", position: { x: 9, y: 1.5, z: -6 }, size: { width: 0.4, depth: 0.4, height: 3 } } },
      { tool: "move", input: { id: "platform-a", position: { x: -7, y: 0.5, z: 4 } } },
    ]);
    expect(res.status).toBe(201);
    const after = await getScene(user, scene.id);
    expect(after.objects.find((o) => o.id === "col")!.provenance).toBe("exact");
    expect(after.objects.find((o) => o.id === "platform-a")!.provenance).toBe("visual only");
    expect((await apply([{ tool: "move", input: { id: "truss", position: { x: 0, y: 8, z: 0 }, provenance: "exact" } }])).status).toBe(400);
  });

  it("prices on the server and starts exactly one job per regenerate row", async () => {
    (env as { MESHY_API_KEY?: string }).MESHY_API_KEY = "fake";
    const send = vi.spyOn(env.GENERATION_QUEUE, "send").mockResolvedValue(undefined as never);
    const res = await apply([{ tool: "regenerate", input: { id: "proscenium", quality: "draft" } }], "regenerate the proscenium");
    expect(res.status).toBe(201);
    const body = (await res.json()) as { command: { creditsCharged: number; batchRevision: number | null }; jobs: string[] };
    expect(body.jobs).toHaveLength(1);
    expect(body.command).toMatchObject({ creditsCharged: 20, batchRevision: null });
    expect(send).toHaveBeenCalledTimes(1);
    const jobs = await env.DB.prepare("SELECT object_id, cost_credits FROM generation_jobs").all();
    expect(jobs.results).toEqual([{ object_id: "proscenium", cost_credits: 20 }]);
  });

  it("refuses regenerate before any write when the provider is not configured", async () => {
    const res = await apply([lower, { tool: "regenerate", input: { id: "proscenium" } }]);
    expect(res.status).toBe(503);
    expect((await getScene(user, scene.id)).revision).toBe(scene.revision);
    expect(await commandRows()).toHaveLength(0);
  });

  it("undo restores position, size, rotation, material and removed objects as one batch; a second undo is 409", async () => {
    // An edit after Take 1 and before the command, which undo must keep.
    await edit(user, scene.id, [{ type: "move", id: "platform-b", position: { x: 7, y: 0.5, z: 4 } }]);
    const before = await getScene(user, scene.id);
    const applied = await apply([
      lower,
      { tool: "resize", input: { id: "platform-a", size: { width: 2, depth: 2, height: 0.8 } } },
      { tool: "rotate", input: { id: "platform-b", rotation: { x: 0, y: 90, z: 0 } } },
      { tool: "set material", input: { id: "proscenium", material: "oak" } },
      { tool: "add", input: { id: "col", kind: "column", name: "Column", position: { x: 9, y: 1.5, z: -6 }, size: { width: 0.4, depth: 0.4, height: 3 } } },
    ]);
    expect(applied.status).toBe(201);
    const { command } = (await applied.json()) as { command: { id: string } };
    // A later edit to another object survives the undo.
    await edit(user, scene.id, [{ type: "set notes", id: "truss", notes: "check rigging" }]);
    const mid = await getScene(user, scene.id);
    const res = await call(`/api/commands/${command.id}/undo`, json("POST", {}));
    expect(res.status).toBe(200);
    const after = await getScene(user, scene.id);
    expect(after.revision).toBe(mid.revision + 1);
    for (const id of ["truss", "platform-a", "platform-b", "proscenium"]) {
      const a = after.objects.find((o) => o.id === id)!,
        b = before.objects.find((o) => o.id === id)!;
      expect([a.position, a.size, a.rotation, a.material]).toEqual([b.position, b.size, b.rotation, b.material]);
    }
    expect(after.objects.some((o) => o.id === "col")).toBe(false);
    expect(after.objects.find((o) => o.id === "truss")!.notes).toBe("check rigging");
    const [undo] = await log(mid.revision);
    expect(undo.source).toBe("rail");
    const [row] = await commandRows();
    expect(row.undo_revision).toBe(after.revision);
    expect(row.undone_at).not.toBeNull();
    expect((await call(`/api/commands/${command.id}/undo`, json("POST", {}))).status).toBe(409);
    expect((await call(`/api/commands/${command.id}/undo`, json("POST", {}), other)).status).toBe(404);
  });

  it("undo brings back a removed object", async () => {
    const applied = await apply([{ tool: "remove", input: { id: "platform-b" } }], "remove platform B");
    const { command } = (await applied.json()) as { command: { id: string } };
    expect((await getScene(user, scene.id)).objects.some((o) => o.id === "platform-b")).toBe(false);
    expect((await call(`/api/commands/${command.id}/undo`, json("POST", {}))).status).toBe(200);
    const back = (await getScene(user, scene.id)).objects.find((o) => o.id === "platform-b")!;
    expect(back).toMatchObject({ name: "Stepped platform B", position: platformB.position, provenance: "exact" });
  });
});

/** Minimal JSON Schema check for the subset the registry uses. */
function conforms(schema: Record<string, unknown>, value: unknown): boolean {
  const type = schema.type as string | string[] | undefined;
  const types = Array.isArray(type) ? type : type ? [type] : [];
  const kind = value === null ? "null" : typeof value;
  if (types.length && !types.some((t) => t === kind || (t === "integer" && Number.isInteger(value))))
    return false;
  if (schema.enum && !(schema.enum as unknown[]).includes(value)) return false;
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength) return false;
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) return false;
  }
  if (kind === "object" && value !== null && schema.properties) {
    const props = schema.properties as Record<string, Record<string, unknown>>;
    const v = value as Record<string, unknown>;
    if (((schema.required as string[]) ?? []).some((k) => !(k in v))) return false;
    if (schema.additionalProperties === false && Object.keys(v).some((k) => !(k in props))) return false;
    return Object.entries(v).every(([k, x]) => conforms(props[k], x));
  }
  return true;
}

describe("scene tools registry", () => {
  const samples: Record<string, { good: unknown[]; bad: unknown[] }> = {
    move: { good: [{ id: "a", position: { x: 1, y: 2, z: 3 } }], bad: [{ id: "a" }, { id: "a", position: { x: 1, y: 2 } }, { id: "a", position: { x: 1, y: 2, z: 3 }, extra: 1 }] },
    resize: { good: [{ id: "a", size: { width: 1, depth: 2, height: 3 } }], bad: [{ id: "a", size: { width: 1 } }, { size: { width: 1, depth: 2, height: 3 } }] },
    rotate: { good: [{ id: "a", rotation: { x: 0, y: 90, z: 0 } }], bad: [{ id: "a", rotation: { y: 90 } }] },
    "set material": { good: [{ id: "a", material: "oak" }, { id: "a", material: null }], bad: [{ id: "a" }, { id: "a", material: 3 }] },
    add: {
      good: [{ kind: "wall", name: "W", position: { x: 0, y: 1, z: 0 }, size: { width: 1, depth: 1, height: 1 } }],
      bad: [{ kind: "spaceship", name: "W", position: { x: 0, y: 1, z: 0 }, size: { width: 1, depth: 1, height: 1 } }, { kind: "wall", name: "W" }],
    },
    remove: { good: [{ id: "a" }], bad: [{}, { id: "a", why: "x" }] },
    regenerate: { good: [{ id: "a" }, { id: "a", quality: "final", prompt: "oak frame" }], bad: [{ id: "a", quality: "ultra" }, { id: "" }] },
  };

  it("zod and the hand-written JSON Schema agree on every tool", () => {
    expect(Object.keys(samples).sort()).toEqual(sceneTools.map((t) => t.name).sort());
    for (const t of sceneTools)
      for (const [expected, values] of [[true, samples[t.name].good], [false, samples[t.name].bad]] as const)
        for (const value of values) {
          expect(t.input.safeParse(value).success, `${t.name} zod ${JSON.stringify(value)}`).toBe(expected);
          expect(conforms(t.jsonSchema, value), `${t.name} json ${JSON.stringify(value)}`).toBe(expected);
        }
  });

  it("every tool but regenerate maps to a #3 operation; model and apply read the same registry", () => {
    const opTypes = operationSchema.options.map((o) => o.shape.type.value);
    for (const t of sceneTools) {
      if (t.name === "regenerate") {
        expect(t.operation).toBeNull();
        expect(t.spendsCredits).toBe(true);
        continue;
      }
      expect(opTypes).toContain(t.operation);
      expect(t.spendsCredits).toBe(false);
      const op = t.toOp!(samples[t.name].good[0] as never, () => "new-id");
      expect(op.type).toBe(t.operation);
      expect(operationSchema.safeParse(op).success).toBe(true);
    }
    expect(modelTools().map((t) => t.input_schema)).toEqual(sceneTools.map((t) => t.jsonSchema));
    const anyOf = (COMMAND_JSON_SCHEMA.properties.calls.items as { anyOf: { properties: { input: unknown } }[] }).anyOf;
    expect(anyOf.map((a) => a.properties.input)).toEqual(sceneTools.map((t) => t.jsonSchema));
    expect(findTool("move")!.input).toBe(sceneTools[0].input);
  });
});
