import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { json, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { createApp } from "../index";
import {
  COMMAND_JSON_SCHEMA,
  modelTools,
  planCommands,
  type CommandModelRequest,
  type PlanRow,
} from "../services/sceneCommands";
import type { RuleProposal } from "../services/ruleProposal";
import { AUTHORING_REQUIREMENTS } from "../../shared/authoring-constraints";
import { proposeCadPart } from "../../shared/cad-part";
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
/** Rules answer first, so the model's own tests ask for something the rules do not read. */
const propose = async (instruction = "bring the ring truss closer to the deck", extra: Record<string, unknown> = {}) => {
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

  it("reads a simple change by rules, without asking the model, and applies and undoes it", async () => {
    reply = new Error("the model must not be asked");
    const { status, body } = await propose("lower the ring truss by 1.5 m");
    expect(status).toBe(200);
    expect(body).toMatchObject({ reader: "rules", reason: null, message: null, examples: [], discarded: 0 });
    expect(body.rows).toEqual([expect.objectContaining({ kind: "operation", call: lower, free: true, summary: "move Ring truss, height 9.0 m to 7.5 m, free" })]);
    expect(seen).toBeNull();
    const res = await apply([(body.rows[0] as { call: unknown }).call]);
    expect(res.status).toBe(201);
    const height = async () => (await getScene(user, scene.id)).objects.find((o) => o.id === "truss")!.position.y;
    expect(await height()).toBe(7.5);
    const { command } = (await res.json()) as { command: { id: string } };
    expect((await call(`/api/commands/${command.id}/undo`, json("POST", {}))).status).toBe(200);
    expect(await height()).toBe(9);
  });

  it("changes a height with the base in place, as one step that undoes as one", async () => {
    const truss = async () => (await getScene(user, scene.id)).objects.find((o) => o.id === "truss")!;
    const before = await truss(), base = before.position.y - before.size.height / 2;
    const { body } = await propose("make the ring truss 20 cm taller");
    expect(body.rows).toEqual([expect.objectContaining({ kind: "operation", changes: [expect.objectContaining({ field: "height" })], ops: [expect.objectContaining({ type: "resize" }), expect.objectContaining({ type: "move" })] })]);
    const res = await apply([(body.rows[0] as { call: unknown }).call]);
    expect(res.status).toBe(201);
    const after = await truss();
    expect(after.size.height).toBeCloseTo(before.size.height + 0.2, 9);
    expect(after.position.y - after.size.height / 2).toBeCloseTo(base, 9);
    // Both operations are in one saved batch.
    const { command } = (await res.json()) as { command: { id: string; batchRevision: number } };
    expect(command.batchRevision).toBe(scene.revision + 1);
    expect((await call(`/api/commands/${command.id}/undo`, json("POST", {}))).status).toBe(200);
    expect(await truss()).toMatchObject({ size: before.size, position: before.position });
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

describe("rules, where no model may run", () => {
  /** The deployed app: its own default model, which is refused, and a binding that must stay unused. */
  const ask = async (instruction: string, extra: Record<string, unknown> = {}, as = user) => {
    const run = vi.spyOn(env.AI, "run").mockRejectedValue(new Error("no model may be called"));
    const res = await requestAs(as, `/api/scenes/${scene.id}/commands/propose`, json("POST", { instruction, ...extra }));
    expect(run).not.toHaveBeenCalled();
    return { status: res.status, body: (await res.json()) as RuleProposal & { revision: number; error?: string } };
  };
  const NOT_READ = "I can't read that yet. I can change the width, depth, position, turn or material of an object you name.";
  const operation = async (instruction: string, extra?: Record<string, unknown>) => {
    const { body } = await ask(instruction, extra);
    const [row] = body.rows as Extract<PlanRow, { kind: "operation" }>[];
    return [row?.kind, row?.objectId, ...(row?.changes ?? []).map((c) => [c.field, c.before, c.after])];
  };
  const twins = async () => {
    await edit(user, scene.id, ["one", "two"].map((id, i) => ({ type: "add" as const, object: primitive("column", id, { name: "Column", position: { x: 9, y: 1.5, z: 4 * i } }) })));
    scene = await getScene(user, scene.id);
  };

  it("proposes a named change, or a change to the one selected object, and saves nothing", async () => {
    expect(await operation("lower the ring truss by 1.5 m")).toEqual(["operation", "truss", ["height", 9, 7.5]]);
    expect(await operation("widen by 20 cm", { selection: ["truss"] })).toEqual(["operation", "truss", ["width", 6, 6.2]]);
    expect(await operation("make it 5 m deep", { selection: ["truss"] })).toEqual(["operation", "truss", ["depth", 6, 5]]);
    expect(await getScene(user, scene.id)).toEqual(scene);
  });

  it("follows an exact name over another selection, and an object picked in the text over both", async () => {
    expect(await operation("make the ring truss 5 m wide", { selection: ["platform-a"] })).toEqual(["operation", "truss", ["width", 6, 5]]);
    // The rail writes a picked object as "@Name" in the text.
    expect(await operation("make @Ring truss 5 m wide", { mentions: ["truss"], selection: ["platform-a"] })).toEqual(["operation", "truss", ["width", 6, 5]]);
    expect(await operation("make it 5 m wide", { mentions: ["truss"], selection: ["platform-a", "gone"] })).toEqual(["operation", "truss", ["width", 6, 5]]);
  });

  it("asks one question with a fixed code and wording", async () => {
    const { status, body } = await ask("move the ring truss 1 m left");
    expect(status).toBe(200);
    expect(body).toEqual({ revision: scene.revision, reader: "rules", rows: [], discarded: 0, reason: "unknown-observer", examples: [],
      message: "Whose left or right? Say stage left, stage right, house left or house right." });
  });

  it("offers a choice between two with one name, and the answer settles it, also for the object measured from", async () => {
    await twins();
    for (const [words, field] of [["widen the column by 20 cm", "width"], ["put the ring truss 1 m upstage of the column, centre to centre", "z"]]) {
      const { body } = await ask(words, { selection: ["proscenium"] });
      expect(body).toMatchObject({ reason: null, rows: [{ kind: "choice", candidates: [{ id: "one" }, { id: "two" }] }] });
      const [kind, id, ...changes] = await operation(words, { mentions: ["two"], selection: ["proscenium"] });
      expect([kind, id]).toEqual(["operation", field === "width" ? "two" : "truss"]);
      expect(changes.map((c) => c![0])).toContain(field);
    }
  });

  it("settles a request that names two objects of one name, or says why it cannot", async () => {
    await twins();
    const both = "put the column 2 m upstage of the column, centre to centre", it = "put it 2 m upstage of the column, centre to centre";
    expect((await ask(both)).body).toMatchObject({ rows: [{ kind: "choice", candidates: [{ id: "one" }, { id: "two" }] }] });
    expect(await operation(both, { mentions: ["one"] })).toEqual(["operation", "one", ["z", 0, 2]]);
    expect(await operation(it, { selection: ["two"] })).toEqual(["operation", "two", ["z", 4, -2]]);
    // The answer names the column measured from. "It" is still the selection.
    expect((await operation(it, { mentions: ["one"], selection: ["truss"] }))[1]).toBe("truss");
    expect((await ask(it, { mentions: ["one"] })).body).toMatchObject({ reason: "unknown-object", rows: [] });
    // A choice between two that are both picked already would come back for ever.
    expect((await ask(both.replaceAll("the column", "@Column"), { mentions: ["one", "two"] })).body).toMatchObject({
      reason: "same-name", rows: [], message: "Several objects share that name, so this cannot tell which one is meant. Rename one, or change it in the inspector.",
    });
  });

  it("goes on to the next question once the object measured from is picked", async () => {
    await twins();
    const words = "put the ring truss 1 m upstage of the column";
    expect((await ask(words)).body).toMatchObject({ rows: [{ kind: "choice" }] });
    expect((await ask(words, { mentions: ["two"] })).body).toMatchObject({ reason: "unknown-measure", rows: [] });
  });

  it("says what can be asked when it cannot read the request, with examples that all work here", async () => {
    await edit(user, scene.id, [{ type: "set locked", id: "truss", locked: true }]);
    for (const words of ["make it feel warmer", "widen by 20 cm", "\u00e9largis la fosse", "add a bench"]) {
      const { status, body } = await ask(words);
      expect(status).toBe(200);
      expect(body).toMatchObject({ reader: "rules", reason: "not-read", message: NOT_READ, rows: [] });
      expect(body.examples).toHaveLength(3);
      expect(body.examples.join()).not.toContain("Ring truss");
      for (const example of body.examples) expect((await operation(example))[0], example).toBe("operation");
    }
  });

  it("offers no example in an empty scene", async () => {
    await edit(user, scene.id, scene.objects.map((o) => ({ type: "remove" as const, id: o.id })));
    expect((await ask("make it feel warmer")).body).toMatchObject({ message: NOT_READ, examples: [] });
  });

  it("shows a locked object's refusal, and does not offer a CAD part a size that Apply refuses", async () => {
    const spec = proposeCadPart("panel width 2000mm depth 10cm height 1m");
    const made = await call(`/api/scenes/${scene.id}/cad-parts/apply`, json("POST", { operationId: "panel", baseRevision: scene.revision, spec }));
    const { objectId } = (await made.json()) as { objectId: string };
    expect((await ask("make it 1 m wide", { selection: [objectId] })).body).toMatchObject({ reason: "cad-part", rows: [], message: expect.stringContaining("CAD part") });
    expect((await operation("move it 50 cm upstage", { selection: [objectId] }))[0]).toBe("operation");
    await edit(user, scene.id, [{ type: "set locked", id: "truss", locked: true }]);
    expect((await ask("lower the ring truss by 1.5 m")).body).toMatchObject({ reason: null, rows: [{ kind: "blocked", reason: "Ring truss is locked: move refused" }] });
  }, 10_000);

  it("keeps another person out", async () => {
    expect((await ask("lower the ring truss by 1.5 m", { selection: ["truss"] }, other)).status).toBe(404);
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

  it("refuses regenerate before any write while its generator is paused (#1329)", async () => {
    (env as { MESHY_API_KEY?: string }).MESHY_API_KEY = "fake";
    await env.DB.prepare("INSERT INTO service_switches (name, scope, paused, reason, changed_at, changed_by) VALUES ('generation.meshy', 'all', 1, NULL, ?, 'test')").bind(new Date().toISOString()).run();
    const res = await apply([lower, { tool: "regenerate", input: { id: "proscenium", quality: "draft" } }]);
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

  describe("an undo that stopped on the way", () => {
    const undoIt = (id: string) => call(`/api/commands/${id}/undo`, json("POST", {}));
    const applied = async () => ((await (await apply([lower])).json()) as { command: { id: string } }).command.id;
    const height = async () => (await getScene(user, scene.id)).objects.find((o) => o.id === "truss")!.position.y;
    const listed = async () => ((await (await call(`/api/scenes/${scene.id}/commands`)).json()) as { commands: { undoneAt: string | null }[] }).commands[0];

    it("is finished by the next one when the scene was not written yet", async () => {
      const id = await applied();
      await env.DB.prepare("UPDATE scene_commands SET undone_at = '2026-01-01T00:00:00Z' WHERE id = ?").bind(id).run();
      // Nothing was taken back, so nothing says that it was.
      expect((await listed()).undoneAt).toBeNull();
      expect((await undoIt(id)).status).toBe(200);
      expect(await height()).toBe(9);
      expect((await listed()).undoneAt).toBe("2026-01-01T00:00:00Z");
      expect((await undoIt(id)).status).toBe(409);
    });

    it.each([["the claim is still there", "undo_revision = NULL"], ["the claim was given back", "undo_revision = NULL, undone_at = NULL"]])(
      "does not write twice when only its receipt is missing, and %s", async (_what, lost) => {
        const id = await applied();
        expect((await undoIt(id)).status).toBe(200);
        const [receipt] = await commandRows();
        await env.DB.prepare(`UPDATE scene_commands SET ${lost} WHERE id = ?`).bind(id).run();
        // An edit after it is no reason to refuse, and stays.
        expect((await edit(user, scene.id, [{ type: "move", id: "truss", position: { x: 0, y: 8, z: 0 } }])).status).toBe(200);
        const { revision } = await getScene(user, scene.id);
        expect((await undoIt(id)).status).toBe(200);
        expect((await getScene(user, scene.id)).revision).toBe(revision);
        expect(await height()).toBe(8);
        expect((await commandRows())[0].undo_revision).toBe(receipt.undo_revision);
      });

    it("writes once when it arrives four times at once", async () => {
      const id = await applied(), { revision } = await getScene(user, scene.id);
      const all = (await Promise.all([0, 1, 2, 3].map(() => undoIt(id)))).map((r) => r.status);
      expect(all).toContain(200);
      expect(all.every((s) => s === 200 || s === 409)).toBe(true);
      expect((await getScene(user, scene.id)).revision).toBe(revision + 1);
      expect(await height()).toBe(9);
      expect((await listed()).undoneAt).not.toBeNull();
    });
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

describe("one command per operation id, and no undo over later edits (#552)", () => {
  const guard = (baseRevision = scene.revision, operationId: string = crypto.randomUUID()) => ({ operationId, baseRevision });
  const guarded = (calls: unknown[], g: unknown) =>
    call(`/api/scenes/${scene.id}/commands/apply`, json("POST", { instruction: "guarded", calls, guard: g }));
  const undo = (id: string) => call(`/api/commands/${id}/undo`, json("POST", {}));
  const commandOf = async (res: Response) => ((await res.json()) as { command: { id: string } }).command.id;
  const object = async (id: string) => (await getScene(user, scene.id)).objects.find((o) => o.id === id);
  const railBatches = async () => (await log(scene.revision)).filter((e) => e.source === "rail").length;
  const column = { tool: "add", input: { id: "col", kind: "column", name: "Column", position: { x: 9, y: 1.5, z: -6 }, size: { width: 0.4, depth: 0.4, height: 3 } } };

  it("answers a retry after a lost response with the first result and writes nothing", async () => {
    const g = guard();
    const first = await guarded([lower], g);
    expect(first.status).toBe(201);
    const a = (await first.json()) as Record<string, unknown>;
    const before = await getScene(user, scene.id);
    // Someone else's edit in between must not make the retry fail or reapply.
    await edit(user, scene.id, [{ type: "rename", id: "truss", name: "Halo" }]);
    const again = await guarded([lower], g);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ command: a.command, takeId: a.takeId, takeName: a.takeName, summary: a.summary, replayed: true });
    expect((await getScene(user, scene.id)).revision).toBe(before.revision + 1);
    expect(await commandRows()).toHaveLength(1);
  });

  it("applies once when the same request arrives four times at once", async () => {
    const g = guard();
    const all = await Promise.all([0, 1, 2, 3].map(() => guarded([lower], g)));
    expect(all.map((r) => r.status).sort()).toEqual([200, 200, 200, 201]);
    expect(await railBatches()).toBe(1);
    expect(await commandRows()).toHaveLength(1);
    expect((await guarded([lower], g)).status).toBe(200);
  });

  it("finishes a delivery that committed the batch and then stopped, without applying it again", async () => {
    const g = guard();
    const id = await commandOf(await guarded([column], g));
    await env.DB.prepare("DELETE FROM scene_commands").run();
    const again = await guarded([column], g);
    expect(again.status).toBe(201);
    expect(await commandOf(again)).toBe(id);
    expect(await railBatches()).toBe(1);
    expect((await undo(id)).status).toBe(200);
    expect(await object("col")).toBeUndefined();
  });

  it("starts and charges a paid job once across duplicates and a retry", async () => {
    (env as { MESHY_API_KEY?: string }).MESHY_API_KEY = "fake";
    vi.spyOn(env.GENERATION_QUEUE, "send").mockResolvedValue(undefined as never);
    const calls = [{ tool: "regenerate", input: { id: "proscenium", quality: "draft" } }], g = guard();
    await Promise.all([guarded(calls, g), guarded(calls, g)]);
    expect((await guarded(calls, g)).status).toBe(200);
    expect((await env.DB.prepare("SELECT id FROM generation_jobs").all()).results).toHaveLength(1);
    expect(await commandRows()).toMatchObject([{ credits_charged: 20 }]);
  });

  it("refuses a stale preview, a reused id with another selection, and a malformed guard", async () => {
    const g = guard();
    await edit(user, scene.id, [{ type: "move", id: "platform-a", position: { x: -7, y: 0.5, z: 4 } }]);
    const stale = await guarded([lower], g);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ details: { revision: scene.revision + 1 } });
    expect(await commandRows()).toHaveLength(0);
    const fresh = guard(scene.revision + 1);
    expect((await guarded([lower], fresh)).status).toBe(201);
    expect((await guarded([column], fresh)).status).toBe(409);
    expect((await guarded([lower], { operationId: "x", baseRevision: 1 })).status).toBe(400);
    expect((await guarded([lower], { operationId: crypto.randomUUID() })).status).toBe(400);
  });

  it("answers once when the scene refuses a CAD part, instead of retrying without end", async () => {
    const spec = proposeCadPart("panel width 2000mm depth 10cm height 1m");
    const made = await call(`/api/scenes/${scene.id}/cad-parts/apply`, json("POST", { operationId: "panel", baseRevision: scene.revision, spec }));
    expect(made.status).toBe(200);
    const { objectId } = (await made.json()) as { objectId: string };
    const before = await getScene(user, scene.id);
    const resize = { tool: "resize", input: { id: objectId, size: { width: 1, depth: 0.1, height: 1 } } };
    const res = await guarded([resize], guard(before.revision));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("Use CAD Apply") });
    expect(await getScene(user, scene.id)).toEqual(before);
    expect(await commandRows()).toHaveLength(0);
  }, 10_000);

  it.each([
    ["moved again", [{ type: "move", id: "truss", position: { x: 1, y: 8, z: 0 } }]],
    ["removed", [{ type: "remove", id: "truss" }]],
  ])("refuses undo when the object was %s, names it and keeps the later edit", async (_name, ops) => {
    const id = await commandOf(await apply([lower, { tool: "set material", input: { id: "proscenium", material: "oak" } }]));
    await edit(user, scene.id, ops as never);
    const later = await getScene(user, scene.id);
    const res = await undo(id);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("Ring truss"), details: { objectIds: ["truss"] } });
    expect(await getScene(user, scene.id)).toEqual(later);
    expect((await commandRows())[0].undone_at).toBeNull();
  });

  it("undoes only the fields the command changed, and leaves frozen takes byte-identical", async () => {
    const snapshots = async () =>
      (await env.DB.prepare("SELECT id, snapshot FROM takes WHERE scene_id = ? ORDER BY number").bind(scene.id).all()).results;
    const id = await commandOf(await apply([lower]));
    const frozen = await snapshots();
    await edit(user, scene.id, [{ type: "set material", id: "truss", material: "oak" }]);
    expect((await undo(id)).status).toBe(200);
    expect(await object("truss")).toMatchObject({ position: { x: 0, y: 9, z: 0 }, material: "oak" });
    expect(await snapshots()).toEqual(frozen);
  });

  it("refuses an undo that would now break a separation rule, and keeps the later edit", async () => {
    const at = (id: string, x: number) => primitive("box", id, { position: { x, y: 1, z: 6 }, size: { width: 1, height: 1, depth: 1 } });
    const setup = await edit(user, scene.id, [
      { type: "add", object: at("a", 0) }, { type: "add", object: at("b", 4) },
      { type: "set scene setting", key: AUTHORING_REQUIREMENTS, value: [{ id: "clear-pair", requirement: "Keep check points apart", kind: "minimum-centre-distance", objects: ["a", "b"], metres: 3 }] },
    ]);
    expect(setup.status, await setup.clone().text()).toBe(200);
    // A leaves, B moves up behind it: 3 m apart. Putting A back would leave 2 m.
    const applied = await apply([{ tool: "move", input: { id: "a", position: { x: -1, y: 1, z: 6 } } }]);
    expect(applied.status, await applied.clone().text()).toBe(201);
    const id = await commandOf(applied);
    expect((await edit(user, scene.id, [{ type: "move", id: "b", position: { x: 2, y: 1, z: 6 } }])).status).toBe(200);
    const before = await getScene(user, scene.id);
    const refused = await undo(id);
    expect(refused.status).toBe(422);
    expect(JSON.stringify(await refused.json())).toContain("Keep check points apart");
    expect(await getScene(user, scene.id)).toEqual(before);
    // Once there is room again, the same undo works.
    expect((await edit(user, scene.id, [{ type: "move", id: "b", position: { x: 4, y: 1, z: 6 } }])).status).toBe(200);
    expect((await undo(id)).status).toBe(200);
    expect((await object("a"))?.position.x).toBe(0);
  });

  it("refuses to undo an added object that was edited or given a child", async () => {
    const first = await commandOf(await apply([column]));
    await edit(user, scene.id, [{ type: "set notes", id: "col", notes: "holds the sign" }]);
    expect((await undo(first)).status).toBe(409);
    const second = await commandOf(await apply([{ ...column, input: { ...column.input, id: "col-2", position: { x: 9, y: 1.5, z: 0 } } }]));
    await edit(user, scene.id, [{ type: "reparent", id: "platform-a", parentId: "col-2" }]);
    expect((await undo(second)).status).toBe(409);
    expect(await object("col")).toBeTruthy();
    expect(await object("col-2")).toBeTruthy();
  });

  it("has nothing to undo when an added object is already gone", async () => {
    const id = await commandOf(await apply([column]));
    await edit(user, scene.id, [{ type: "remove", id: "col" }]);
    const before = await getScene(user, scene.id);
    expect((await undo(id)).status).toBe(200);
    expect((await getScene(user, scene.id)).revision).toBe(before.revision);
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
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum) return false;
    if (typeof schema.exclusiveMinimum === "number" && value <= schema.exclusiveMinimum) return false;
    if (typeof schema.maximum === "number" && value > schema.maximum) return false;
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
    "place equipment": {
      good: [{ type: "lighting-bar" }, { type: "projector", id: "p", name: "Main", on: "s", turn: 10, position: { x: 0, y: 1, z: 0 } }, { type: "led-screen", size: { width: 4, depth: 0.1, height: 2 } }],
      bad: [{}, { type: "spaceship" }, { type: "truss", length: 6 }, { type: "speaker-point", side: "top" }, { type: "truss", size: { width: 0, depth: 1, height: 1 } }, { type: "truss", turn: 400 }, { type: "light-wash", along: -1 }],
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
      const op = t.toOp!(samples[t.name].good[0] as never, () => "new-id", scene);
      expect(op.type).toBe(t.operation);
      expect(operationSchema.safeParse(op).success).toBe(true);
    }
    expect(modelTools().map((t) => t.input_schema)).toEqual(sceneTools.map((t) => t.jsonSchema));
    const anyOf = (COMMAND_JSON_SCHEMA.properties.calls.items as { anyOf: { properties: { input: unknown } }[] }).anyOf;
    expect(anyOf.map((a) => a.properties.input)).toEqual(sceneTools.map((t) => t.jsonSchema));
    expect(findTool("move")!.input).toBe(sceneTools[0].input);
  });
});

describe("placing equipment (#1154)", () => {
  const rig = [
    { tool: "place equipment", input: { type: "lighting-bar", id: "bar" } },
    { tool: "place equipment", input: { type: "light-fresnel", id: "f1", on: "bar" } },
    { tool: "place equipment", input: { type: "light-fresnel", id: "f2", on: "bar" } },
  ];
  const rowCalls = (rows: PlanRow[]) => rows.map((r) => (r.kind === "choice" ? null : r.call));

  it("refuses equipment under the id of an object the same request removes, in either order", () => {
    const id = scene.objects[0].id, calls = [{ tool: "remove", input: { id } }, { tool: "place equipment", input: { type: "led-screen", id } }];
    for (const order of [calls, [...calls].reverse()]) {
      const { rows } = planCommands(scene, order, null, { regenerateCredits: () => 0 });
      expect(rows.find((r) => r.kind !== "choice" && r.tool === "place equipment")).toMatchObject({ kind: "blocked", reason: "Object id already exists" });
    }
  });

  it("hangs lights on a bar from the same request, applies them as one batch and undoes them", async () => {
    reply = { calls: rig };
    const { body } = await propose("add a lighting bar with two fresnels");
    expect(body.rows.map((r) => r.kind)).toEqual(["operation", "operation", "operation"]);
    // Where each one goes is written into the call.
    expect(body.rows[2]).toMatchObject({ call: { input: { on: "bar", along: 1.25, name: "fresnel 2" } } });
    const res = await apply(rowCalls(body.rows), "add a lighting bar with two fresnels");
    expect(res.status).toBe(201);
    const { command } = (await res.json()) as { command: { id: string; batchRevision: number } };
    const after = await getScene(user, scene.id);
    expect(command.batchRevision).toBe(scene.revision + 1);
    for (const [i, id] of ["f1", "f2"].entries()) {
      const row = body.rows[i + 1];
      const added = after.objects.find((o) => o.id === id)!;
      expect(added.kind).toBe("fixture");
      expect(row.kind === "operation" && row.op?.type === "add" && row.op.object.position).toEqual(added.position);
    }
    expect((await call(`/api/commands/${command.id}/undo`, json("POST", {}))).status).toBe(200);
    expect((await getScene(user, scene.id)).objects.map((o) => o.id)).toEqual(scene.objects.map((o) => o.id));
  });

  it("moves nothing when a row is unchecked, and refuses a light whose bar was", async () => {
    reply = { calls: rig };
    const { body } = await propose("add a lighting bar with two fresnels");
    const [bar, , second] = rowCalls(body.rows);
    const orphan = await apply([second]);
    expect(orphan.status).toBe(422);
    expect(await orphan.text()).toContain("Object not found: bar");
    expect((await getScene(user, scene.id)).revision).toBe(scene.revision);
    expect((await apply([bar, second])).status).toBe(201);
    expect((await getScene(user, scene.id)).objects.find((o) => o.id === "f2")!.params).toMatchObject({ offset: 1.25 });
  });

  it("hangs a light on a bar the same request moves, in either order", async () => {
    reply = { calls: rig.slice(0, 1) };
    expect((await apply(rowCalls((await propose("a bar")).body.rows))).status).toBe(201);
    const bar = (await getScene(user, scene.id)).objects.find((o) => o.id === "bar")!;
    const move = { tool: "move", input: { id: "bar", position: { ...bar.position, y: bar.position.y - 2 } } }, light = rig[1];
    for (const calls of [[move, light], [light, move]]) {
      reply = { calls };
      const { body } = await propose("lower the bar and add a light");
      // The rows keep the order of the request.
      expect(body.rows.map((r) => r.kind === "operation" && r.tool)).toEqual(calls.map((c) => c.tool));
      const done = await apply(rowCalls(body.rows));
      expect(done.status).toBe(201);
      const after = await getScene(user, scene.id), at = (id: string) => after.objects.find((o) => o.id === id)!.position;
      expect(at("bar").y).toBeCloseTo(bar.position.y - 2, 9);
      expect(at("f1").y).toBeCloseTo(at("bar").y - 0.25, 9);
      const { command } = (await done.json()) as { command: { id: string } };
      expect((await call(`/api/commands/${command.id}/undo`, json("POST", {}))).status).toBe(200);
    }
  });

  it("shows why a piece cannot be placed, and waits when it names an unclear object", () => {
    const plan = (input: object, ambiguity: { phrase: string; candidates: string[] } | null = null) =>
      planCommands(scene, [{ tool: "place equipment", input }], ambiguity, { regenerateCredits: () => 0 });
    expect(plan({ type: "light-wash" }).rows[0]).toMatchObject({ kind: "blocked", reason: "A light needs a lighting bar or truss. Add one first." });
    expect(plan({ type: "light-wash", on: "truss" }).rows[0]).toMatchObject({ kind: "blocked", reason: "Ring truss is not a lighting bar" });
    const unclear = plan({ type: "seating", on: "platform-a" }, { phrase: "the platform", candidates: ["platform-a", "platform-b"] });
    expect(unclear.rows.map((r) => r.kind)).toEqual(["choice"]);
    expect(unclear.discarded).toBe(1);
  });
});
