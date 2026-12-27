import { env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerAdapter, type ProviderAdapter } from "../services/adapters";
import { overrideProvider } from "../services/providers";
import { candidateJob, withPalette } from "../services/dress";
import { insertJob } from "../services/jobs";
import { OBJECT_PROMPT_LIMIT } from "../services/generation";
import {
  applyOps,
  materialUsage,
  paletteConstraint,
  validateScene,
  PARTS_MATERIALS_KEY,
  SceneValidationError,
  type Scene,
  type SceneObjectInput,
} from "../../shared/scene";
import { json, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";

const obj = (id: string, x: number, material: string | null = null): SceneObjectInput => ({
  id, parentId: null, name: id, group: "set", role: "", kind: "box", params: {},
  position: { x, y: 0.5, z: 0 }, size: { width: 1, height: 1, depth: 1 },
  rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null, material,
  notes: null, visible: true, locked: false,
});
const part = (id: string, parentId: string | null, materialId: string | null = null): SceneObjectInput => ({
  ...obj(id, 0), parentId, group: "set", kind: "part",
  params: { name: id, meshRef: 0, source: "manual", confidence: null, hidden: false, materialId },
});
const palette = (locked = false) => ({
  materials: [
    { id: "oak", name: "Oak", color: "#a07850", roughness: 0.7, metalness: 0 },
    { id: "steel", name: "Steel", color: "#8899aa", roughness: 0.3, metalness: 1 },
  ],
  locked,
});

let user: TestUser, other: TestUser, scene: Scene;
/** New scenes start at the revision that recorded Take 1 (#10); r(n) counts edits after it. */
let r0 = 0;
const r = (n: number) => r0 + n;
const ops = (operations: unknown[], baseRevision: number) =>
  json("POST", { baseRevision, ops: operations });
const post = (path: string, body: unknown, u = user) => requestAs(u, path, json("POST", body));
const snap = async () => (await (await requestAs(user, `/api/scenes/${scene.id}`)).json()) as Scene;

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("materials@example.test");
  other = await registerUser("materials-other@example.test");
  const p = await post("/api/projects", { title: "Bar", category: "set-design", chatType: "concept" });
  const projectId = ((await p.json()) as { id: string }).id;
  scene = (await (await post(`/api/projects/${projectId}/scenes`, { title: "Bar" })).json()) as Scene;
  r0 = scene.revision;
  const res = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
    { type: "add", object: obj("counter", -2, "Oak veneer") },
    { type: "add", object: obj("stool", 2, "Oak veneer") },
    { type: "add", object: obj("rail", 0, "Brass") },
    { type: "add", object: part("counter-top", "counter") },
  ], r(0)));
  expect(res.status).toBe(200);
  scene = (await res.json()) as Scene;
});

describe("routes", () => {
  it("require a session and the owner", async () => {
    expect((await request(`/api/scenes/${scene.id}/materials/init`, json("POST", { baseRevision: r(1) }))).status).toBe(401);
    expect((await post(`/api/scenes/${scene.id}/materials/init`, { baseRevision: r(1) }, other)).status).toBe(404);
    expect((await post(`/api/scenes/${scene.id}/materials/init`, { baseRevision: r(1), extra: 1 })).status).toBe(400);
  });

  it("creates the palette from legacy names so every value resolves", async () => {
    const res = await post(`/api/scenes/${scene.id}/materials/init`, { baseRevision: r(1) });
    expect(res.status).toBe(200);
    const next = (await res.json()) as Scene;
    expect(next.revision).toBe(r(2));
    const pal = next.settings[PARTS_MATERIALS_KEY] as { materials: { id: string; name: string }[] };
    expect(pal.materials.map((m) => m.name).sort()).toEqual(["Brass", "Oak veneer"]);
    const oak = pal.materials.find((m) => m.name === "Oak veneer")!.id;
    expect(next.objects.find((o) => o.id === "stool")!.material).toBe(oak);
    expect(validateScene(next)).toEqual([]);
  });

  it("replaces a material in one batch and reports the count", async () => {
    let next = (await (await post(`/api/scenes/${scene.id}/materials/init`, { baseRevision: r(1) })).json()) as Scene;
    const pal = next.settings[PARTS_MATERIALS_KEY] as { materials: { id: string; name: string }[] };
    const oak = pal.materials.find((m) => m.name === "Oak veneer")!.id;
    const brass = pal.materials.find((m) => m.name === "Brass")!.id;
    const preview = await post(`/api/scenes/${scene.id}/materials/replace`, { baseRevision: r(2), from: oak, to: brass, dryRun: true });
    const impact:any=await preview.json();
    expect(impact).toMatchObject({ changed: 2, revision:r(2) });
    expect(impact.affected.map((o:any)=>o.id).sort()).toEqual(['counter','counter-top','stool']);
    expect(impact.surfaces.map((o:any)=>o.objectId).sort()).toEqual(['counter','stool']);
    expect((await snap()).revision).toBe(r(2));
    const res = await post(`/api/scenes/${scene.id}/materials/replace`, { baseRevision: r(2), from: oak, to: brass });
    const body = (await res.json()) as { scene: Scene; changed: number };
    expect(body.changed).toBe(2);
    expect(body.scene.revision).toBe(r(3));
    expect(materialUsage(body.scene).get(brass)!.count).toBe(3);
  });

  it("changes nothing when a replace is refused", async () => {
    await post(`/api/scenes/${scene.id}/materials/init`, { baseRevision: r(1) });
    const res = await post(`/api/scenes/${scene.id}/materials/replace`, { baseRevision: r(2), from: "mat-1", to: "nope" });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { details: { code: string }[] }).details[0].code).toBe("unknown-material");
    expect((await snap()).revision).toBe(r(2));
  });

  it("refuses set material with an unknown id or a foreign part", async () => {
    await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "set material", id: "counter", material: null },
      { type: "set material", id: "stool", material: null },
      { type: "set material", id: "rail", material: null },
      { type: "set scene setting", key: PARTS_MATERIALS_KEY, value: palette() },
    ], r(1)));
    const unknown = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "set material", id: "counter", material: "marble" },
    ], r(2)));
    expect(unknown.status).toBe(422);
    const foreign = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "set material", id: "stool", partId: "counter-top", material: "oak" },
    ], r(2)));
    expect(((await foreign.json()) as { details: { code: string }[] }).details[0].code).toBe("foreign-part");
    const ok = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "set material", id: "counter", partId: "counter-top", material: "steel" },
    ], r(2)));
    const next = (await ok.json()) as Scene;
    expect(next.objects.find((o) => o.id === "counter-top")!.params.materialId).toBe("steel");
    expect(next.objects.find((o) => o.id === "counter")!.material).toBeNull();
  });

  it("refuses deleting a material in use, with the count", async () => {
    await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "set material", id: "rail", material: null },
      { type: "set material", id: "stool", material: null },
      { type: "set material", id: "counter", material: null },
      { type: "set scene setting", key: PARTS_MATERIALS_KEY, value: palette() },
      { type: "set material", id: "rail", material: "steel" },
      { type: "set material", id: "stool", material: "steel" },
    ], r(1)));
    const res = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "set scene setting", key: PARTS_MATERIALS_KEY, value: { ...palette(), materials: palette().materials.slice(0, 1) } },
    ], r(2)));
    expect(res.status).toBe(422);
    const detail = ((await res.json()) as { details: { code: string; message: string }[] }).details[0];
    expect(detail.code).toBe("material-in-use");
    expect(detail.message).toMatch(/2 surfaces/);
  });

  it("hides and deletes a part through ordinary ops, leaving other parts", async () => {
    const add = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "add", object: part("counter-front", "counter") },
    ], r(1)));
    expect(add.status).toBe(200);
    const top = scene.objects.find((o) => o.id === "counter-top")!;
    await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "set params", id: "counter-top", params: { ...top.params, hidden: true } },
    ], r(2)));
    await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([{ type: "remove", id: "counter-front" }], r(3)));
    const s = await snap();
    expect(s.objects.find((o) => o.id === "counter-top")!.params.hidden).toBe(true);
    expect(s.objects.some((o) => o.id === "counter-front")).toBe(false);
  });

  it("refuses a part whose parent does not exist", async () => {
    const res = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "add", object: part("orphan", "nothing") },
    ], r(1)));
    expect(res.status).toBe(422);
    const res2 = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "add", object: part("orphan", null) },
    ], r(1)));
    expect(((await res2.json()) as { details: { code: string }[] }).details[0].code).toBe("missing-parent");
  });

  it("uploaded meshes and their parts are visual only without a generation-job record", async () => {
    const key = `users/${user.id}/uploads/external.glb`;
    const res = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "set asset", id: "counter", asset: key },
    ], r(1)));
    expect(res.status).toBe(200);
    const next = await res.json() as Scene;
    expect(next.objects.find((o) => o.id === "counter")!.provenance).toBe("visual only");
    expect(next.objects.find((o) => o.id === "counter-top")!.provenance).toBe("visual only");
    expect(next.objects.find((o) => o.id === "stool")!.provenance).toBe("exact");
    const logs = await (await requestAs(user, `/api/scenes/${scene.id}/ops?since=${r(1)}`)).json() as { provenance: Record<string, string> }[];
    expect(logs.at(-1)?.provenance["counter-top"]).toBe("visual only");
  });

  it("repairs legacy asset labels and records untouched mesh-part changes in the operation log", async () => {
    const legacy = structuredClone(scene);
    legacy.objects.find((o) => o.id === "counter")!.asset = `users/${user.id}/uploads/legacy.glb`;
    await env.DB.prepare("UPDATE scenes SET graph=? WHERE id=?").bind(JSON.stringify(legacy), scene.id).run();
    const response = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "rename", id: "rail", name: "Brass rail" },
    ], r(1)));
    expect(response.status).toBe(200);
    const next = await response.json() as Scene;
    expect(next.objects.find((o) => o.id === "counter")!.provenance).toBe("visual only");
    expect(next.objects.find((o) => o.id === "counter-top")!.provenance).toBe("visual only");
    const logs = await (await requestAs(user, `/api/scenes/${scene.id}/ops?since=${r(1)}`)).json() as { provenance: Record<string, string> }[];
    expect(logs.at(-1)?.provenance).toMatchObject({ counter: "visual only", "counter-top": "visual only" });
  });

  it("does not certify imported meshes added inline or taint independent authored children", async () => {
    const imported = { ...obj("imported", -6), asset: `users/${user.id}/uploads/original.glb` };
    const res = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "add", object: part("imported-part", "imported") },
      { type: "add", object: imported },
      { type: "add", object: { ...obj("authored", 6), parentId: "imported" } },
    ], r(1)));
    expect(res.status).toBe(200);
    const next = await res.json() as Scene;
    expect(next.objects.find((o) => o.id === "imported")!.provenance).toBe("visual only");
    expect(next.objects.find((o) => o.id === "imported-part")!.provenance).toBe("visual only");
    expect(next.objects.find((o) => o.id === "authored")!.provenance).toBe("exact");
    const removedAsset = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "set asset", id: "imported", asset: null },
    ], r(2)));
    expect(removedAsset.status).toBe(200);
    expect(((await removedAsset.json()) as Scene).objects.find((o) => o.id === "imported")!.provenance).toBe("visual only");
  });

  it("a part drawn on a generated object is visual only, like its parent", async () => {
    const key = `users/${user.id}/models/job-gen.glb`;
    await env.DB.prepare(
      "INSERT INTO generation_jobs (id, user_id, mode, prompt, status, r2_key) VALUES ('job-gen', ?, '3D', 'a stool', 'succeeded', ?)",
    ).bind(user.id, key).run();
    let res = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([{ type: "set asset", id: "stool", asset: key }], r(1)));
    expect(res.status).toBe(200);
    expect(((await res.json()) as Scene).objects.find((o) => o.id === "stool")!.provenance).toBe("visual only");
    // A manual part, sent exactly as the Studio part view sends it.
    res = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([{ type: "add", object: part("stool-seat", "stool") }], r(2)));
    expect(res.status).toBe(200);
    expect(((await res.json()) as Scene).objects.find((o) => o.id === "stool-seat")!.provenance).toBe("visual only");
    // A part of a drawn (exact) parent stays exact.
    expect((await snap()).objects.find((o) => o.id === "counter-top")!.provenance).toBe("exact");
  });

  it("existing parts follow a parent that becomes generated", async () => {
    const key = `users/${user.id}/models/job-gen2.glb`;
    await env.DB.prepare(
      "INSERT INTO generation_jobs (id, user_id, mode, prompt, status, r2_key) VALUES ('job-gen2', ?, '3D', 'a counter', 'succeeded', ?)",
    ).bind(user.id, key).run();
    const res = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([{ type: "set asset", id: "counter", asset: key }], r(1)));
    expect(res.status).toBe(200);
    expect(((await res.json()) as Scene).objects.find((o) => o.id === "counter-top")!.provenance).toBe("visual only");
  });

  it("nested parts inherit provenance regardless of document order, without tainting authored objects", async () => {
    const key = `users/${user.id}/models/nested-gen.glb`;
    await env.DB.prepare(
      "INSERT INTO generation_jobs (id, user_id, mode, prompt, status, r2_key) VALUES ('nested-gen', ?, '3D', 'a stool', 'succeeded', ?)",
    ).bind(user.id, key).run();
    const child = { ...obj("authored-child", 2), parentId: "stool" };
    // The descendant precedes its parent; hierarchy order is not constrained.
    let res = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "add", object: part("nested-leaf", "nested-region") },
      { type: "add", object: part("nested-region", "stool") },
      { type: "add", object: child },
      { type: "add", object: part("authored-part", "authored-child") },
    ], r(1)));
    expect(res.status).toBe(200);
    res = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "set asset", id: "stool", asset: key },
    ], r(2)));
    expect(res.status).toBe(200);
    const next = await res.json() as Scene;
    expect(next.objects.find((o) => o.id === "nested-region")!.provenance).toBe("visual only");
    expect(next.objects.find((o) => o.id === "nested-leaf")!.provenance).toBe("visual only");
    expect(next.objects.find((o) => o.id === "authored-child")!.provenance).toBe("exact");
    expect(next.objects.find((o) => o.id === "authored-part")!.provenance).toBe("exact");
  });

  it("generated parents keep their tag when a part's material changes", async () => {
    // A part added by a model-proposed batch is visual only; material changes never certify it.
    const s = await snap();
    const next = applyOps(s, [{ type: "set material", id: "counter", partId: "counter-top", material: "Walnut" }]);
    expect(next.objects.find((o) => o.id === "counter-top")!.provenance).toBe(s.objects.find((o) => o.id === "counter-top")!.provenance);
  });
});

describe("palette lock", () => {
  const base = { settings: {} } as Pick<Scene, "settings">;
  it("names only palette materials when locked", () => {
    expect(paletteConstraint(base)).toBeNull();
    expect(paletteConstraint({ settings: { [PARTS_MATERIALS_KEY]: palette(false) } })).toBeNull();
    expect(paletteConstraint({ settings: { [PARTS_MATERIALS_KEY]: palette(true) } })).toBe(
      "Use only these materials: Oak, Steel.",
    );
  });
  it("applyOps throws a typed violation for an unknown palette id", () => {
    const s: Scene = { ...scene, settings: { [PARTS_MATERIALS_KEY]: palette() } } as Scene;
    expect(() => applyOps(s, [{ type: "set material", id: "rail", material: "gold" }])).toThrow(SceneValidationError);
  });
});

describe("palette lock in dress (#9)", () => {
  const fake: ProviderAdapter = {
    kind: "object",
    provider: "tripo",
    secret: "TRIPO_API_KEY",
    start: async () => ({ taskId: "t", stage: "fake", quality: "draft" }),
    poll: async () => ({ status: "running" }),
  };
  let restore: (() => unknown)[] = [];
  beforeEach(() => {
    restore = [
      registerAdapter(fake),
      overrideProvider("tripo", { termsStatus: "confirmed", checkedOn: "2026-12-04", doc: "Tripo" }),
    ];
    (env as { TRIPO_API_KEY?: string }).TRIPO_API_KEY = "fake-key";
    vi.spyOn(env.GENERATION_QUEUE, "send").mockResolvedValue(undefined as never);
  });
  afterEach(() => {
    restore.forEach((r) => r());
    vi.restoreAllMocks();
    delete (env as { TRIPO_API_KEY?: string }).TRIPO_API_KEY;
  });
  const lock = async (locked: boolean) => {
    const s = await snap();
    const res = await requestAs(user, `/api/scenes/${s.id}/ops`, ops([
      { type: "set scene setting", key: PARTS_MATERIALS_KEY, value: palette(locked) },
      { type: "set material", id: "counter", material: "oak" },
      { type: "set material", id: "stool", material: "oak" },
      { type: "set material", id: "rail", material: "steel" },
    ], s.revision));
    expect(res.status).toBe(200);
  };
  const rows = async () =>
    (await env.DB.prepare("SELECT prompt, refined_prompt, request_json FROM generation_jobs ORDER BY created_at, candidate_index")
      .all<{ prompt: string; refined_prompt: string; request_json: string }>()).results;

  it("stores the constraint in the sent prompt and request_json of every new object job", async () => {
    await lock(true);
    const res = await post(`/api/scenes/${scene.id}/dress`, { objectId: "counter", quality: "draft", provider: "tripo" });
    expect(res.status).toBe(202);
    const designer = await post(`/api/scenes/${scene.id}/dress`, {
      objectId: "stool", quality: "draft", provider: "tripo", prompt: "A tall bar stool in gold leaf",
    });
    expect(designer.status).toBe(202);
    const [a, b] = await rows();
    for (const row of [a, b]) {
      expect(row.refined_prompt.endsWith("Use only these materials: Oak, Steel.")).toBe(true);
      expect(JSON.parse(row.request_json).prompt).toBe(row.refined_prompt);
      expect(row.refined_prompt.length).toBeLessThanOrEqual(OBJECT_PROMPT_LIMIT);
    }
    // The designer's own words are kept as written; only the sent prompt is constrained.
    expect(b.prompt).toBe("A tall bar stool in gold leaf");
  });

  it("applies the current palette to a new candidate, replacing the stored one", async () => {
    await lock(false);
    expect((await post(`/api/scenes/${scene.id}/dress`, { objectId: "counter", quality: "draft", provider: "tripo" })).status).toBe(202);
    let s = await snap();
    await insertJob(env, await candidateJob(env, user.id, s, s.objects.find((o) => o.id === "counter")!, { quality: "draft" }));
    expect((await rows())[0].refined_prompt).not.toMatch(/Use only these materials/);
    await lock(true);
    s = await snap();
    await insertJob(env, await candidateJob(env, user.id, s, s.objects.find((o) => o.id === "counter")!, { quality: "draft" }));
    const latest = (await rows())[2];
    expect(latest.refined_prompt.match(/Use only these materials/g)).toHaveLength(1);
    expect(JSON.parse(latest.request_json).prompt).toBe(latest.refined_prompt);
  });

  it("keeps the constraint whole when the lead is too long", () => {
    const locked = { settings: { [PARTS_MATERIALS_KEY]: palette(true) } };
    const out = withPalette("x".repeat(900), locked);
    expect(out.length).toBeLessThanOrEqual(OBJECT_PROMPT_LIMIT);
    expect(out.endsWith("Use only these materials: Oak, Steel.")).toBe(true);
    expect(withPalette(out, { settings: {} })).not.toMatch(/Use only/);
  });
});

describe("parts when the object is regenerated", () => {
  it("keeps parts and their materials but clears meshRef when the asset changes", () => {
    const s = { ...scene, settings: { [PARTS_MATERIALS_KEY]: palette() } } as Scene;
    const withMat = applyOps(s, [{ type: "set material", id: "counter", partId: "counter-top", material: "oak" }]);
    const same = applyOps(withMat, [{ type: "set asset", id: "counter", asset: null }]);
    expect(same.objects.find((o) => o.id === "counter-top")!.params.meshRef).toBe(0);
    const next = applyOps(withMat, [{ type: "set asset", id: "counter", asset: "users/u/assets/new.glb" }]);
    const p = next.objects.find((o) => o.id === "counter-top")!;
    expect(p.params).toMatchObject({ meshRef: null, materialId: "oak", name: "counter-top" });
    expect(next.objects.filter((o) => o.kind === "part")).toHaveLength(1);
  });
});
