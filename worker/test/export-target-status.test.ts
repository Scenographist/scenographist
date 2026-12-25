import { env } from "cloudflare:test";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { strFromU8, unzipSync } from "fflate";
import { handleQueueBatch, type QueueBody } from "../queue";
import type { PackageTarget } from "../services/export/target-status";
import type { Scene, SceneObjectInput } from "../../shared/scene";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";

// #842: what the preview says about each target, checked against the files written.
let user: TestUser, scene: Scene, sent: QueueBody[];
type Plan = { files: { path: string }[]; targets: PackageTarget[]; complete: boolean };
beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("targets@example.test");
  scene = await createScene(user);
  sent = [];
  vi.spyOn(env.GENERATION_QUEUE as unknown as Queue<QueueBody>, "sendBatch").mockImplementation(async (messages) => {
    sent.push(...[...messages].map((m) => m.body));
    return {} as QueueSendBatchResponse;
  });
});
afterEach(() => vi.restoreAllMocks());

async function add(...objects: SceneObjectInput[]) {
  scene = await getScene(user, scene.id);
  expect((await edit(user, scene.id, objects.map((object) => ({ type: "add", object }))))).toMatchObject({ status: 200 });
}
async function plan(kind = "stage", options: object = {}) {
  const res = await requestAs(user, `/api/scenes/${scene.id}/exports/plan`, json("POST", { kind, options }));
  expect(res.status).toBe(200);
  const p = (await res.json()) as Plan;
  return { ...p, of: (id: string) => p.targets.find((t) => t.id === id)!.inPackage };
}
/** Export it, run the queue, and return the written files by path. */
async function written(options: object = {}) {
  const res = await requestAs(user, `/api/scenes/${scene.id}/exports`, json("POST", { kind: "stage", options }));
  expect(res.status).toBe(202);
  const { id } = (await res.json()) as { id: string };
  const messages = sent.splice(0).map((body, i) => ({ id: `m${i}`, timestamp: new Date(), body, attempts: 1, ack() {}, retry() {} }));
  await handleQueueBatch({ queue: "scenographist-generation", messages, ackAll() {}, retryAll() {} } as unknown as MessageBatch<QueueBody>, env);
  const done = (await (await requestAs(user, `/api/exports/${id}`)).json()) as { status: string; files: { path: string }[] };
  expect(done.status).toBe("succeeded");
  return new Map(await Promise.all(done.files.map(async ({ path }) =>
    [path, new Uint8Array(await (await requestAs(user, `/api/exports/${id}/files/${path}`)).arrayBuffer())] as const)));
}
const promised = (p: Plan) => p.targets.flatMap((t) => t.inPackage.paths).sort();
const fixture = (id: string, address: number, extra: Partial<SceneObjectInput> = {}) => primitive("fixture", id, {
  group: "lights", size: { width: 0.3, depth: 0.3, height: 0.4 }, position: { x: address / 100, y: 3, z: 0 },
  params: { type: "profile", mode: "1ch", channel: address, universe: 1, address, colour: "#ffffff", purpose: "", positionId: null, offset: 0, focus: { x: 0, y: 0, z: 0 }, beamAngle: 26 },
  ...extra,
});

it("explains a no-light blockout: three files, everything else not needed, and the pack still complete", async () => {
  await add(primitive("platform", "deck"));
  const p = await plan();
  expect(p.of("stage-dxf")).toEqual({ state: "included", paths: ["stage/layout.dxf"], reason: null });
  expect(p.of("stage-plan").paths).toEqual(["stage/ground-plan.pdf", "stage/section.pdf"]);
  for (const [id, text] of [["stage-mvr", "no lighting fixtures"], ["stage-cutlist", "No object in this scene has a build sheet"], ["stage-materials", "No object has a scene material"]])
    expect(p.of(id)).toMatchObject({ state: "optional", paths: [], reason: expect.stringContaining(text) });
  expect(p.complete).toBe(true);
  expect(promised(p)).toEqual([...(await written()).keys()].sort());
});

it("includes the rig, material list and cut list once the scene has them, and the written files are the promised ones", async () => {
  await add(primitive("platform", "deck", { material: "oak", size: { width: 4, depth: 3, height: 1 }, position: { x: 0, y: 0.5, z: 0 }, params: { deckThickness: 0.1 } }), fixture("lx-1", 1), fixture("lx-2", 2));
  expect((await requestAs(user, `/api/scenes/${scene.id}/objects/deck/build-sheet`)).status).toBe(200);
  const p = await plan();
  expect(p.of("stage-mvr")).toEqual({ state: "included", paths: ["stage/rig.mvr"], reason: null });
  expect(p.of("stage-materials").paths).toEqual(["materials.json"]);
  expect(p.of("stage-cutlist").paths).toEqual(["cut-lists/deck.csv"]);
  expect(p.complete).toBe(true);
  const files = await written();
  expect([...files.keys()].sort()).toEqual(promised(p));
  // Read without the app's reader: both fixtures are in the archive.
  const xml = strFromU8(unzipSync(files.get("stage/rig.mvr")!)["GeneralSceneDescription.xml"]);
  expect(xml.match(/<Fixture /g)).toHaveLength(2);
  expect(strFromU8(files.get("cut-lists/deck.csv")!)).toContain("# Cut list");
});

it("names what is hidden or left out by an option, and does not call that pack complete", async () => {
  await add(primitive("platform", "deck", { material: "oak" }), fixture("lx-1", 1, { status: "draft" }), fixture("lx-2", 2, { status: "draft", visible: false }));
  const partial = await plan();
  expect(partial.of("stage-mvr")).toEqual({ state: "included", paths: ["stage/rig.mvr"], reason: "1 lighting fixture is not in it: 1 hidden in the scene." });
  expect(partial.complete).toBe(false);

  const options = { blockout: "omit" };
  const without = await plan("stage", options);
  expect(without.of("stage-materials")).toEqual({ state: "omitted", paths: [], reason: "1 object with a material is not written: 1 left out by the package options." });
  expect(without.complete).toBe(false);
  expect([...(await written(options)).keys()].sort()).toEqual(promised(without));

  await edit(user, scene.id, [{ type: "set visible", id: "lx-1", visible: false }]);
  expect((await plan()).of("stage-mvr")).toEqual({ state: "omitted", paths: [], reason: "2 lighting fixtures are not written: 2 hidden in the scene." });
});

it("gives the reason for every pack's target, and separates a format nobody can write from a file that is off", async () => {
  await add(primitive("wall", "wall"));
  for (const kind of ["previs", "stage", "engine", "bim"]) {
    const p = await plan(kind);
    expect(promised(p), kind).toEqual(p.files.map((f) => f.path).sort());
    for (const t of p.targets) expect(!!t.inPackage.paths.length || !!t.inPackage.reason, `${kind} ${t.id}`).toBe(true);
  }
  expect((await plan("bim")).of("bim-dwg").state).toBe("unavailable");
  expect((await plan("engine")).of("engine-collision")).toMatchObject({ state: "included", reason: null });
  const off = await plan("engine", { collision: false });
  expect(off.of("engine-collision")).toMatchObject({ state: "omitted", reason: "1 solid object is not written: 1 turned off by the Collision option." });
  expect(off.complete).toBe(false);
});
