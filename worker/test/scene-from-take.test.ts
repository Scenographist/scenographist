/** POST /api/takes/:id/scene: a separate scene from a take. Synthetic users, scenes and bytes only. */
import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { proposeCadPart } from "../../shared/cad-part";
import type { CadApplyReceipt } from "../../shared/native-cad/saved";
import { MAX_SCENE_OBJECTS, type Scene } from "../../shared/scene";
import type { Take } from "../../shared/takes";
import { defaultWorldParams, type WorldParams } from "../../shared/world";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { expireDeleted, json, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";

let user: TestUser;
beforeEach(async () => { await resetDatabase(); user = await registerUser("separate-design@example.test"); });

const body = (title = "Option B") => ({ requestId: crypto.randomUUID(), title });
const start = (take: string, input: unknown, owner = user) => requestAs(owner, `/api/takes/${take}/scene`, json("POST", input));
const started = async (take: string, input: unknown = body()) => {
  const res = await start(take, input);
  expect(res.status).toBe(201);
  return (await res.json()) as Scene;
};
const save = async (scene: string) => {
  const res = await requestAs(user, `/api/scenes/${scene}/takes`, json("POST", { name: "Frozen" }));
  expect(res.status).toBe(201);
  return (await res.json()) as Take;
};
const takesOf = async (scene: string) =>
  ((await (await requestAs(user, `/api/scenes/${scene}/takes`)).json()) as { takes: Take[] }).takes;
const count = (table: string) => env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<number>("n");
/** Every stored row of a scene and its takes and changes, exactly as stored. */
const rows = async (scene: string) => (await env.DB.batch([
  env.DB.prepare("SELECT * FROM scenes WHERE id = ?").bind(scene),
  env.DB.prepare("SELECT * FROM takes WHERE scene_id = ? ORDER BY number").bind(scene),
  env.DB.prepare("SELECT * FROM scene_operations WHERE scene_id = ? ORDER BY revision").bind(scene),
])).map((r) => r.results);
const setSnapshot = async (take: string, change: (snapshot: Scene) => void) => {
  const snapshot = JSON.parse((await env.DB.prepare("SELECT snapshot FROM takes WHERE id = ?").bind(take).first<string>("snapshot"))!) as Scene;
  change(snapshot);
  await env.DB.prepare("UPDATE takes SET snapshot = ? WHERE id = ?").bind(JSON.stringify(snapshot), take).run();
};

/** A deck with a stored model, frozen in a take and approved, then moved on in the working scene. */
async function fixture() {
  const scene = await createScene(user);
  const mesh = `users/${user.id}/models/job.glb`;
  await env.BUCKET.put(mesh, new Uint8Array([1, 2, 3]));
  expect((await edit(user, scene.id, [{ type: "add", object: primitive("platform", "deck", { asset: mesh }) }])).status).toBe(200);
  const take = await save(scene.id);
  expect((await requestAs(user, `/api/takes/${take.id}/approve`, json("POST", {}))).status).toBe(200);
  expect((await edit(user, scene.id, [{ type: "move", id: "deck", position: { x: 3, y: 0.5, z: 0 } }])).status).toBe(200);
  return { scene, take, mesh };
}

it("starts an ordinary scene from the frozen take and leaves the first scene byte for byte as it was", async () => {
  const { scene, take, mesh } = await fixture();
  const before = await rows(scene.id);
  const frozen = ((await (await requestAs(user, `/api/takes/${take.id}`)).json()) as Take).snapshot!;
  const made = await started(take.id, body("  Option B  "));
  expect(made).toEqual({ ...frozen, id: made.id, title: "Option B", revision: 0, settings: { ...frozen.settings, takes: expect.objectContaining({ approvedTakeId: null }) } });
  expect(made.id).not.toBe(scene.id);
  expect(made.projectId).toBe(scene.projectId);
  // Its model opens, its stage is that of what it holds, and nothing was queued or copied.
  expect((await requestAs(user, `/api/assets/${made.objects[0].asset}`)).status).toBe(200);
  expect(await env.DB.prepare("SELECT stage FROM scenes WHERE id = ?").bind(made.id).first("stage")).toBe("dressed");
  expect((await env.BUCKET.list({ prefix: `users/${user.id}/` })).objects.map((o) => o.key)).toEqual([mesh]);
  expect(await count("generation_jobs")).toBe(0);

  const [first, ...rest] = await takesOf(made.id);
  expect(rest).toEqual([]);
  expect(first).toMatchObject({ number: 1, name: "Take 1", parentTakeId: null, current: true, approved: false, sceneRevision: 0 });

  // It is edited, undone and saved on its own.
  expect((await edit(user, made.id, [{ type: "move", id: "deck", position: { x: -3, y: 0.5, z: 0 } }])).status).toBe(200);
  expect(await save(made.id)).toMatchObject({ number: 2, parentTakeId: first.id });
  const restored = await requestAs(user, `/api/takes/${first.id}/restore`, json("POST", {}));
  expect(restored.status).toBe(200);
  expect(((await restored.json()) as Scene).objects).toEqual(made.objects);
  expect(await rows(scene.id)).toEqual(before);
});

it("makes one scene for one request id, whether it is sent at once, again or changed", async () => {
  const { scene, take } = await fixture();
  const other = (await takesOf(scene.id))[0];
  const input = body(), scenes = (await count("scenes"))!, takes = (await count("takes"))!;
  const replies = await Promise.all([start(take.id, input), start(take.id, input), start(take.id, input)]);
  expect(replies.map((r) => r.status)).toEqual([201, 201, 201]);
  const ids = await Promise.all(replies.map(async (r) => ((await r.json()) as Scene).id));
  expect(new Set(ids).size).toBe(1);
  expect((await edit(user, ids[0], [{ type: "rename", id: "deck", name: "Edited" }])).status).toBe(200);
  expect(await started(take.id, input)).toMatchObject({ id: ids[0], objects: [{ name: "Edited" }] });
  // The same id cannot mean another title, another take or a free creation.
  expect((await start(take.id, { ...input, title: "Option C" })).status).toBe(409);
  expect((await start(other.id, input)).status).toBe(409);
  expect((await requestAs(user, "/api/scenes/create", json("POST", { ...input, project: { kind: "existing", id: scene.projectId }, discipline: "stage" }))).status).toBe(409);
  expect([await count("scenes"), await count("takes")]).toEqual([scenes + 1, takes + 1]);

  const outcome = async () => (await requestAs(user, `/api/scene-creations/${input.requestId}`)).json();
  expect(await outcome()).toEqual({ state: "saved", scene: { id: ids[0], projectId: scene.projectId, title: "Option B" } });
  // A repeat never brings a deleted scene back.
  expect((await requestAs(user, `/api/scenes/${ids[0]}`, { method: "DELETE" })).status).toBe(204);
  expect((await start(take.id, input)).status).toBe(409);
  expect(await outcome()).toEqual({ state: "deleted" });
});

it("keeps nothing of an interrupted write and finishes it on the next try", async () => {
  const { take } = await fixture();
  const input = body(), scenes = await count("scenes");
  await env.DB.prepare("CREATE TRIGGER fail_take BEFORE INSERT ON takes BEGIN SELECT RAISE(ABORT, 'simulated interruption'); END").run();
  try { expect((await start(take.id, input)).status).toBe(500); }
  finally { await env.DB.prepare("DROP TRIGGER fail_take").run(); }
  expect(await count("scenes")).toBe(scenes);
  expect((await requestAs(user, `/api/scene-creations/${input.requestId}`)).status).toBe(404);
  const made = await started(take.id, input);
  expect(await started(take.id, input)).toEqual(made);
  expect(await count("scenes")).toBe(scenes! + 1);
});

it("answers another account 404 whatever it sends, and refuses a bad body or no session", async () => {
  const { take } = await fixture();
  const other = await registerUser("separate-design-other@example.test");
  const input = body(), scenes = await count("scenes");
  await started(take.id, input);
  for (const sent of [input, body(), {}, { ...body(), projectId: "x" }]) expect((await start(take.id, sent, other)).status).toBe(404);
  expect((await requestAs(other, `/api/scene-creations/${input.requestId}`)).status).toBe(404);
  expect((await request(`/api/takes/${take.id}/scene`, json("POST", input))).status).toBe(401);
  for (const sent of [{}, { ...body(), title: "  " }, { ...body(), requestId: "one" }, { ...body(), projectId: "x" }]) expect((await start(take.id, sent)).status).toBe(400);
  expect((await start("take_missing", body())).status).toBe(404);
  expect(await count("scenes")).toBe(scenes! + 1);
  expect(await count("scene_creations")).toBe(1);
});

it("edits a CAD part in the copy without touching the part it came from", async () => {
  const scene = await createScene(user);
  const apply = (id: string, input: object) => requestAs(user, `/api/scenes/${id}/cad-parts/apply`, json("POST", input));
  const spec = proposeCadPart("panel width 2000mm depth 10cm height 1m");
  const first = (await (await apply(scene.id, { operationId: "create-panel", baseRevision: scene.revision, spec })).json()) as CadApplyReceipt;
  const take = await save(scene.id), before = await rows(scene.id);
  const made = await started(take.id);
  expect((await requestAs(user, `/api/assets/${made.objects[0].asset}`)).status).toBe(200);
  const history = () => requestAs(user, `/api/scenes/${made.id}/cad-parts/${first.objectId}/history`).then((r) => r.json());
  expect(await history()).toEqual([]);

  const cut = structuredClone(spec);
  cut.components[0].subtract = [{ id: "opening", center: { x: 0, y: 0, z: 0 }, size: { width: 0.4, height: 0.5, depth: 0.1 } }];
  const changed = await apply(made.id, { operationId: "cut-opening", objectId: first.objectId, baseRevision: 0, spec: cut });
  expect(changed.status).toBe(200);
  const receipt = (await changed.json()) as CadApplyReceipt;
  expect(receipt).toMatchObject({ objectId: first.objectId, sceneRevision: 1 });
  expect(receipt.params.meshSha256).not.toBe(first.params.meshSha256);
  expect((await requestAs(user, `/api/assets/${(await getScene(user, made.id)).objects[0].asset}`)).status).toBe(200);
  expect(await history()).toEqual([receipt]);
  expect(await rows(scene.id)).toEqual(before);
  expect((await getScene(user, scene.id)).objects[0].params).toEqual(first.params);
});

it("does not say a world is being generated in a scene no job will reach", async () => {
  const scene = await createScene(user);
  const splatKey = `users/${user.id}/worlds/w/one.spz`;
  const world = (id: string, params: Partial<WorldParams>) => ({
    type: "add" as const,
    object: { ...primitive("volume", id), kind: "world", group: "world" as const, params: defaultWorldParams({ generationTag: crypto.randomUUID(), ...params }) },
  });
  expect((await edit(user, scene.id, [world("new", { state: "queued" }), world("again", { state: "running", splatKey }), world("failed", { state: "failed", error: "No answer" })])).status).toBe(200);
  const made = await started((await save(scene.id)).id);
  expect(made.objects.map((o) => o.params)).toMatchObject([
    { state: "empty", generationTag: null }, { state: "succeeded", splatKey, generationTag: null }, { state: "failed", error: "No answer" },
  ]);
});

it("refuses a take today's rules would not let anyone edit, or one naming another account's file, and writes nothing", async () => {
  const { scene, take } = await fixture();
  const other = await registerUser("separate-design-files@example.test");
  const good = (await env.DB.prepare("SELECT snapshot FROM takes WHERE id = ?").bind(take.id).first<string>("snapshot"))!;
  const scenes = await count("scenes");
  const bad: [string, (s: Scene) => void][] = [
    ["too many objects", (s) => { s.objects = Array.from({ length: MAX_SCENE_OBJECTS + 1 }, (_, i) => ({ ...s.objects[0], id: `o${i}` })); }],
    ["too many bytes", (s) => { s.objects = Array.from({ length: MAX_SCENE_OBJECTS }, (_, i) => ({ ...s.objects[0], id: `o${i}`, parentId: null, kind: "figure", params: {}, asset: null, notes: "x".repeat(2000) })); }],
    ["outside the scene", (s) => { s.objects[0].position.x = 500; }],
    ["an unknown setting", (s) => { s.settings.unknown = 1; }],
    ["another account's model", (s) => { s.objects[0].asset = `users/${other.id}/models/job.glb`; }],
    ["another project's CAD mesh", (s) => { s.objects[0].asset = `users/${user.id}/projects/elsewhere/cad/${"a".repeat(64)}.glb`; }],
  ];
  for (const [what, change] of bad) {
    await env.DB.prepare("UPDATE takes SET snapshot = ? WHERE id = ?").bind(good, take.id).run();
    await setSnapshot(take.id, change);
    const res = await start(take.id, body());
    expect(res.status, what).toBe(422);
    expect(await res.text(), what).not.toContain(other.id);
  }
  // The project is the scene's own, whatever a damaged take says.
  await env.DB.prepare("UPDATE takes SET snapshot = ? WHERE id = ?").bind(good, take.id).run();
  await setSnapshot(take.id, (s) => { s.projectId = "elsewhere"; });
  expect([await count("scenes"), await count("scene_creations")]).toEqual([scenes, 0]);
  expect((await started(take.id)).projectId).toBe(scene.projectId);
});

it("refuses a deleted scene or project, and deleting either scene leaves the other whole", async () => {
  const { scene, take, mesh } = await fixture();
  const second = await started(take.id), third = await started(take.id);
  const drop = async (path: string) => expect((await requestAs(user, path, { method: "DELETE" })).status).toBe(204);
  await drop(`/api/scenes/${second.id}`);
  await expireDeleted();
  expect((await requestAs(user, `/api/assets/${mesh}`)).status).toBe(200);
  expect((await getScene(user, scene.id)).objects).toHaveLength(1);

  await drop(`/api/scenes/${scene.id}`);
  expect((await start(take.id, body())).status).toBe(404);
  await expireDeleted();
  expect((await getScene(user, third.id)).objects).toEqual(third.objects);
  expect((await requestAs(user, `/api/assets/${mesh}`)).status).toBe(200);

  const [left] = await takesOf(third.id);
  await drop(`/api/projects/${scene.projectId}`);
  expect((await start(left.id, body())).status).toBe(404);
  await expireDeleted();
  expect([await count("scenes"), await count("takes")]).toEqual([0, 0]);
});

it("labels a mesh, its parts and a world visual only, as an edit or a restore does, when an older take calls them exact", async () => {
  const { take } = await fixture();
  const region = (meshRef: number) => ({ name: "Seat", meshRef, source: "manual" as const, confidence: null, hidden: false, materialId: null });
  await setSnapshot(take.id, (s) => {
    const deck = { ...s.objects[0], provenance: "exact" as const };
    s.objects = [
      { ...deck, id: "inner", kind: "part", asset: null, parentId: "region", params: region(1) },
      { ...deck, id: "region", kind: "part", asset: null, parentId: "deck", params: region(0) },
      deck,
      { ...deck, id: "drawn", asset: null, parentId: "deck" },
      { ...deck, id: "world", kind: "world", group: "world", asset: null, params: defaultWorldParams({}) as unknown as Scene["objects"][number]["params"] },
    ];
  });
  const made = await started(take.id);
  const labels = (s: Scene) => Object.fromEntries(s.objects.map((o) => [o.id, o.provenance]));
  const expected = { inner: "visual only", region: "visual only", deck: "visual only", drawn: "exact", world: "visual only" };
  expect(labels(made)).toEqual(expected);
  const [first] = await takesOf(made.id);
  expect(labels(((await (await requestAs(user, `/api/takes/${first.id}`)).json()) as Take).snapshot!)).toEqual(expected);
  const restored = await requestAs(user, `/api/takes/${take.id}/restore`, json("POST", {}));
  expect(restored.status).toBe(200);
  expect(labels((await restored.json()) as Scene)).toEqual(expected);
});

it("answers a repeat with its scene after the first scene is deleted, for good too, and only for the account that sent it", async () => {
  const { scene, take } = await fixture();
  const other = await registerUser("separate-design-repeat@example.test");
  const input = body(), made = await started(take.id, input);
  expect((await requestAs(user, `/api/scenes/${scene.id}`, { method: "DELETE" })).status).toBe(204);
  for (const removed of [async () => {}, expireDeleted]) {
    await removed();
    expect(await started(take.id, input)).toEqual(made);
    expect((await start(take.id, input, other)).status).toBe(404);
    for (const sent of [body(), { ...input, title: "Option C" }, {}]) expect((await start(take.id, sent)).status).toBe(404);
  }
  expect(await count("scenes")).toBe(1);
});

it("answers 404 when the project is deleted while the scene is being started, and writes no scene", async () => {
  const { scene, take } = await fixture();
  const scenes = await count("scenes");
  // The deletion lands between reserving the ids and writing the scene.
  await env.DB.prepare(`CREATE TRIGGER delete_meanwhile AFTER INSERT ON scene_creations BEGIN
    UPDATE projects SET deleted_at = '2026-01-01T00:00:00.000Z'; UPDATE scenes SET deleted_at = '2026-01-01T00:00:00.000Z', deleted_with_project = 1; END`).run();
  try {
    expect((await start(take.id, body())).status).toBe(404);
    await env.DB.prepare("UPDATE projects SET deleted_at = NULL").run();
    // A free scene in an existing project is written by the same statements.
    expect((await requestAs(user, "/api/scenes/create", json("POST", { ...body(), project: { kind: "existing", id: scene.projectId }, discipline: "stage" }))).status).toBe(404);
  } finally { await env.DB.prepare("DROP TRIGGER delete_meanwhile").run(); }
  expect(await count("scenes")).toBe(scenes);
});
