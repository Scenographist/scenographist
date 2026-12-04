import { beforeEach, describe, expect, it } from "vitest";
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
  const res = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
    { type: "add", object: obj("counter", -2, "Oak veneer") },
    { type: "add", object: obj("stool", 2, "Oak veneer") },
    { type: "add", object: obj("rail", 0, "Brass") },
    { type: "add", object: part("counter-top", "counter") },
  ], 0));
  expect(res.status).toBe(200);
  scene = (await res.json()) as Scene;
});

describe("routes", () => {
  it("require a session and the owner", async () => {
    expect((await request(`/api/scenes/${scene.id}/materials/init`, json("POST", { baseRevision: 1 }))).status).toBe(401);
    expect((await post(`/api/scenes/${scene.id}/materials/init`, { baseRevision: 1 }, other)).status).toBe(404);
    expect((await post(`/api/scenes/${scene.id}/materials/init`, { baseRevision: 1, extra: 1 })).status).toBe(400);
  });

  it("creates the palette from legacy names so every value resolves", async () => {
    const res = await post(`/api/scenes/${scene.id}/materials/init`, { baseRevision: 1 });
    expect(res.status).toBe(200);
    const next = (await res.json()) as Scene;
    expect(next.revision).toBe(2);
    const pal = next.settings[PARTS_MATERIALS_KEY] as { materials: { id: string; name: string }[] };
    expect(pal.materials.map((m) => m.name).sort()).toEqual(["Brass", "Oak veneer"]);
    const oak = pal.materials.find((m) => m.name === "Oak veneer")!.id;
    expect(next.objects.find((o) => o.id === "stool")!.material).toBe(oak);
    expect(validateScene(next)).toEqual([]);
  });

  it("replaces a material in one batch and reports the count", async () => {
    let next = (await (await post(`/api/scenes/${scene.id}/materials/init`, { baseRevision: 1 })).json()) as Scene;
    const pal = next.settings[PARTS_MATERIALS_KEY] as { materials: { id: string; name: string }[] };
    const oak = pal.materials.find((m) => m.name === "Oak veneer")!.id;
    const brass = pal.materials.find((m) => m.name === "Brass")!.id;
    const preview = await post(`/api/scenes/${scene.id}/materials/replace`, { baseRevision: 2, from: oak, to: brass, dryRun: true });
    expect(await preview.json()).toEqual({ changed: 2 });
    expect((await snap()).revision).toBe(2);
    const res = await post(`/api/scenes/${scene.id}/materials/replace`, { baseRevision: 2, from: oak, to: brass });
    const body = (await res.json()) as { scene: Scene; changed: number };
    expect(body.changed).toBe(2);
    expect(body.scene.revision).toBe(3);
    expect(materialUsage(body.scene).get(brass)!.count).toBe(3);
  });

  it("changes nothing when a replace is refused", async () => {
    await post(`/api/scenes/${scene.id}/materials/init`, { baseRevision: 1 });
    const res = await post(`/api/scenes/${scene.id}/materials/replace`, { baseRevision: 2, from: "mat-1", to: "nope" });
    expect(res.status).toBe(422);
    expect(((await res.json()) as { details: { code: string }[] }).details[0].code).toBe("unknown-material");
    expect((await snap()).revision).toBe(2);
  });

  it("refuses set material with an unknown id or a foreign part", async () => {
    await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "set material", id: "counter", material: null },
      { type: "set material", id: "stool", material: null },
      { type: "set material", id: "rail", material: null },
      { type: "set scene setting", key: PARTS_MATERIALS_KEY, value: palette() },
    ], 1));
    const unknown = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "set material", id: "counter", material: "marble" },
    ], 2));
    expect(unknown.status).toBe(422);
    const foreign = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "set material", id: "stool", partId: "counter-top", material: "oak" },
    ], 2));
    expect(((await foreign.json()) as { details: { code: string }[] }).details[0].code).toBe("foreign-part");
    const ok = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "set material", id: "counter", partId: "counter-top", material: "steel" },
    ], 2));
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
    ], 1));
    const res = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "set scene setting", key: PARTS_MATERIALS_KEY, value: { ...palette(), materials: palette().materials.slice(0, 1) } },
    ], 2));
    expect(res.status).toBe(422);
    const detail = ((await res.json()) as { details: { code: string; message: string }[] }).details[0];
    expect(detail.code).toBe("material-in-use");
    expect(detail.message).toMatch(/2 surfaces/);
  });

  it("hides and deletes a part through ordinary ops, leaving other parts", async () => {
    const add = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "add", object: part("counter-front", "counter") },
    ], 1));
    expect(add.status).toBe(200);
    const top = scene.objects.find((o) => o.id === "counter-top")!;
    await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "set params", id: "counter-top", params: { ...top.params, hidden: true } },
    ], 2));
    await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([{ type: "remove", id: "counter-front" }], 3));
    const s = await snap();
    expect(s.objects.find((o) => o.id === "counter-top")!.params.hidden).toBe(true);
    expect(s.objects.some((o) => o.id === "counter-front")).toBe(false);
  });

  it("refuses a part whose parent does not exist", async () => {
    const res = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "add", object: part("orphan", "nothing") },
    ], 1));
    expect(res.status).toBe(422);
    const res2 = await requestAs(user, `/api/scenes/${scene.id}/ops`, ops([
      { type: "add", object: part("orphan", null) },
    ], 1));
    expect(((await res2.json()) as { details: { code: string }[] }).details[0].code).toBe("missing-parent");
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
