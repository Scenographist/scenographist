import { env } from "cloudflare:test";
import { strFromU8, unzipSync } from "fflate";
import { beforeEach, expect, it } from "vitest";
import {
  accept, acceptAll, assumeAgain, ASSUMED_SIZES_KEY, assumedSizes, assumedSizesSchema, countOpen, marksFromRows, openParts, type AssumedSizes,
} from "../../shared/assumed-sizes";
import { layoutBreakdown, modelBreakdownSchema, normalizeBreakdownRows, type Breakdown } from "../../shared/breakdown";
import { applyOps, bytes, MAX_SCENE_BYTES, MAX_SCENE_LOG_BYTES, MAX_SCENE_OBJECTS, type Scene, type SceneOp } from "../../shared/scene";
import { sceneCreationSchema } from "../../shared/scene-creation";
import { handleExportMessage } from "../services/export/handler";
import { json, registerUser, request, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";

const one = { width: 1, depth: 1, height: 1 };
const setMarks = (value: unknown): SceneOp => ({ type: "set scene setting", key: ASSUMED_SIZES_KEY, value });
const resize = (id: string, width: number): SceneOp => ({ type: "resize", id, size: { ...one, width } });
const marks: AssumedSizes = {
  version: 1,
  room: { assumed: { height: 12 } },
  parts: [{ ids: ["chair-1", "chair-2"], assumed: one }, { ids: ["wall"], assumed: { width: 1 } }],
};
const marked = (): Scene => ({
  id: "s", projectId: "p", title: "Marked", discipline: "stage", revision: 1, bounds: { width: 24, depth: 18, height: 12 },
  settings: { [ASSUMED_SIZES_KEY]: structuredClone(marks) },
  objects: ["chair-1", "chair-2", "wall"].map((id, n) => ({
    ...primitive("box", id, { size: { ...one }, position: { x: n * 3, y: 0.5, z: 0 } }), provenance: "exact" as const,
  })),
});
const ALL = ["width", "depth", "height"];

it("limits what a setting can hold", () => {
  const ok = (value: unknown) => assumedSizesSchema.safeParse(value).success;
  const part = marks.parts[0];
  expect(ok(marks)).toBe(true);
  expect(ok({ version: 1, parts: [] })).toBe(true);
  for (const bad of [
    { ...marks, version: 2 }, { ...marks, note: "x" }, { version: 1 },
    ...[
      { ...part, ids: [] }, { ...part, ids: ["a", "a"] }, { ...part, assumed: {} }, { ...part, assumed: { width: 0 } },
      { ...part, assumed: { width: 10001 } }, { ...part, assumed: { length: 1 } }, { ...part, accepted: ["width", "width"] },
      { ids: ["a"], assumed: { width: 1 }, accepted: ["depth"] }, { ...part, ids: Array.from({ length: 501 }, (_, n) => `o${n}`) },
    ].map((p) => ({ version: 1, parts: [p] })),
    { version: 1, parts: [part, part] },
  ]) expect(ok(bad), JSON.stringify(bad).slice(0, 120)).toBe(false);
});

it("counts parts, the room as one", () => {
  expect(openParts(marked())).toEqual([
    { part: "room", axes: ["height"], units: [] },
    { part: 0, axes: ALL, units: [{ id: "chair-1", axes: ALL }, { id: "chair-2", axes: ALL }] },
    { part: 1, axes: ["width"], units: [{ id: "wall", axes: ["width"] }] },
  ]);
  expect(countOpen(marked())).toBe(3);
  expect(countOpen({ ...marked(), settings: {} })).toBe(0);
});

it("ends a mark when that size changes, for that unit only, and brings it back on undo", () => {
  const changed = applyOps(marked(), [resize("chair-1", 2), resize("wall", 3)]);
  expect(openParts(changed)[1].units).toEqual([{ id: "chair-1", axes: ["depth", "height"] }, { id: "chair-2", axes: ALL }]);
  expect(countOpen(changed)).toBe(2);
  expect(openParts(applyOps(changed, [resize("chair-1", 1), resize("wall", 1)]))).toEqual(openParts(marked()));
  // Within a thousandth of a millimetre it is the same size.
  expect(countOpen(applyOps(marked(), [resize("wall", 1.0000005)]))).toBe(3);
  expect(countOpen(applyOps(marked(), [resize("wall", 1.00001)]))).toBe(2);
});

it("ignores objects that were removed", () => {
  const less = applyOps(marked(), [{ type: "remove", id: "wall" }, { type: "remove", id: "chair-2" }]);
  expect(openParts(less).map((p) => p.units.map((u) => u.id))).toEqual([[], ["chair-1"]]);
});

it("accepts one part or all, and only what is still open", () => {
  const scene = marked(), after = (value: AssumedSizes | null, from = scene) => applyOps(from, [setMarks(value)]);
  const kept = after(accept(scene, 0));
  expect(openParts(kept).map((p) => p.part)).toEqual(["room", 1]);
  expect(assumedSizes(kept)!.parts[0].accepted).toEqual(ALL);
  expect(countOpen(after(accept(scene, "room")))).toBe(2);
  // The wall was resized first: undoing that later still finds it unaccepted.
  const resized = applyOps(scene, [resize("wall", 3)]), all = after(acceptAll(resized), resized);
  expect(countOpen(all)).toBe(0);
  expect(countOpen(applyOps(all, [resize("wall", 1)]))).toBe(1);
  // Taken back, a part is assumed again and the others stay accepted.
  const again = after(assumeAgain(after(acceptAll(scene)), 0));
  expect(openParts(again).map((p) => p.part)).toEqual([0]);
  expect(countOpen(after(assumeAgain(again, "room"), again))).toBe(2);
  expect(assumeAgain({ settings: {} }, "room")).toBeNull();
  // Nothing was changed in place, and a scene without marks has nothing to accept.
  expect(scene).toEqual(marked());
  expect(acceptAll({ ...scene, settings: {} })).toBeNull();
});

const row = { element: "Chair", type: "prop" as const, quantity: 1, size: one, material: "", sourcePhrase: null };
it("makes one entry per row of a parts list, small enough for a full scene", () => {
  const rows = normalizeBreakdownRows([
    { ...row, quantity: 5, assumedSize: one }, { ...row, assumedSize: {} }, row, { ...row, element: "Wall", assumedSize: { height: 1 } },
  ], "");
  const ids = layoutBreakdown(rows).objects.map((o) => o.id);
  expect(marksFromRows(rows, ids, { height: 1 })).toEqual({
    version: 1, room: { assumed: { height: 1 } },
    parts: [{ ids: ids.slice(0, 5), assumed: one }, { ids: [ids[7]], assumed: { height: 1 } }],
  });
  expect(marksFromRows(rows.slice(1, 3), ids)).toBeNull();
  const full = marksFromRows(Array.from({ length: 500 }, () => ({ quantity: 1, assumedSize: one })), Array.from({ length: 500 }, (_, n) => `breakdown-${n + 1}`));
  expect(assumedSizesSchema.safeParse(acceptAll({ ...marked(), settings: { [ASSUMED_SIZES_KEY]: full } })).success).toBe(true);
  expect(bytes(full)).toBeLessThan(50_000);
});

it("keeps a row's marks in one key order, drops the ended ones, and leaves unrecorded rows alone", () => {
  const size = (value: object) => normalizeBreakdownRows([{ ...row, ...value }], "")[0];
  expect(JSON.stringify(size({ assumedSize: { height: 1, width: 1 } }).assumedSize)).toBe('{"width":1,"height":1}');
  expect(size({ size: { ...one, width: 2 }, assumedSize: one }).assumedSize).toEqual({ depth: 1, height: 1 });
  expect(size({ assumedSize: { width: 3 } }).assumedSize).toEqual({});
  expect(size({})).not.toHaveProperty("assumedSize");
});

it("does not let a model say which sizes are assumed", () => {
  const answer = (value: object) => modelBreakdownSchema.safeParse({
    header: { period: "", mood: "", palette: [], performerCount: 0 }, missing: [], rows: [{ ...row, ...value }],
  }).success;
  expect(answer({})).toBe(true);
  expect(answer({ assumedSize: { width: 1 } })).toBe(false);
});

it("reads a creation request with and without the assumed bounds", () => {
  const body = { requestId: crypto.randomUUID(), project: { kind: "existing", id: "p" }, title: "Hall", discipline: "stage" };
  expect(sceneCreationSchema.parse(body)).not.toHaveProperty("assumedBounds");
  expect(sceneCreationSchema.parse({ ...body, assumedBounds: ["height"] }).assumedBounds).toEqual(["height"]);
  for (const assumedBounds of [["length"], ["width", "width"], "height"])
    expect(sceneCreationSchema.safeParse({ ...body, assumedBounds }).success).toBe(false);
});

let user: TestUser;
beforeEach(async () => { await resetDatabase(); user = await registerUser("assumed-sizes@example.test"); });
/** Marks whose values and ids appear nowhere else in the scene, unless read from the setting. */
const secret = { version: 1, room: { assumed: { width: 777.125 } }, parts: [{ ids: ["gone-from-scene"], assumed: { width: 888.375 } }, { ids: ["crate"], assumed: one }] };
async function markedScene() {
  const scene = await createScene(user);
  const object = primitive("box", "crate", { status: "draft", size: one, position: { x: 1, y: 0.5, z: 2 } });
  expect((await edit(user, scene.id, [{ type: "add", object }, setMarks(secret)])).status).toBe(200);
  const take = await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", { name: "A" }));
  expect(take.status).toBe(201);
  return { id: scene.id, takeId: ((await take.json()) as { id: string }).id };
}
const LEAK = /assumed-sizes|gone-from-scene|777\.125|888\.375/;

it("still edits a scene that has marks, and refuses an invalid setting", async () => {
  const { id, takeId } = await markedScene();
  expect((await edit(user, id, [resize("crate", 2)])).status).toBe(200);
  const scene = await getScene(user, id);
  expect(scene.settings[ASSUMED_SIZES_KEY]).toEqual(secret);
  expect(openParts(scene).map((p) => p.axes)).toEqual([["depth", "height"]]);
  expect((await edit(user, id, [setMarks({ ...secret, version: 2 })])).status).toBe(400);
  // The owner's own take keeps the marks.
  const take = await (await requestAs(user, `/api/takes/${takeId}`)).json() as { snapshot: Scene };
  expect(take.snapshot.settings[ASSUMED_SIZES_KEY]).toEqual(secret);
});

it("never sends the marks to a review link", async () => {
  const { id, takeId } = await markedScene();
  const made = await requestAs(user, `/api/scenes/${id}/review-links`, json("POST", { access: "comment", takeId }));
  const { token } = await made.json() as { token: string };
  const opened = await request(`/api/review/${token}`), text = await opened.text();
  expect(opened.status).toBe(200);
  expect(text).not.toMatch(LEAK);
  // Everything else the take holds still arrives.
  const { scene } = JSON.parse(text) as { scene: Scene };
  expect(scene.objects.map((o) => o.id)).toEqual(["crate"]);
  expect(scene.settings).toHaveProperty("blockout");
  expect(await (await request(`/api/review/${token}/comments`)).text()).not.toMatch(LEAK);
});

it("puts no mark in any export package", async () => {
  const { id, takeId } = await markedScene();
  for (const [kind, options] of [["previs", {}], ["stage", {}], ["bim", {}], ["engine", { target: "godot4" }]] as const) {
    const made = await requestAs(user, `/api/scenes/${id}/exports`, json("POST", { kind, options: { ...options, takeId } }));
    expect(made.status).toBe(202);
    const { id: packageId } = await made.json() as { id: string };
    const { results } = await env.DB.prepare("SELECT id FROM export_files WHERE package_id = ?").bind(packageId).all<{ id: string }>();
    for (const file of results) await handleExportMessage({ kind: "export", packageId, fileId: file.id }, env as never);
    await handleExportMessage({ kind: "export", packageId, final: true }, env as never);
    const zip = await requestAs(user, `/api/exports/${packageId}/archive`);
    expect(zip.status).toBe(200);
    const scan = (files: Record<string, Uint8Array>) => {
      for (const [path, data] of Object.entries(files)) {
        expect(strFromU8(data, true), `${kind} ${path}`).not.toMatch(LEAK);
        // An MVR or a workbook is itself an archive.
        if (data[0] === 0x50 && data[1] === 0x4b) scan(unzipSync(data));
      }
    };
    const files = unzipSync(new Uint8Array(await zip.arrayBuffer()));
    expect(Object.keys(files).length).toBeGreaterThan(1);
    scan(files);
  }
});

it("carries the marks of a hand-written list into the scene it makes", async () => {
  const { projectId } = await createScene(user);
  const made = await requestAs(user, "/api/breakdowns/manual", json("POST", { projectId, brief: "Chairs", discipline: "stage", rows: [{ ...row, quantity: 5, assumedSize: one }] }));
  expect(made.status).toBe(201);
  const draft = await made.json() as Breakdown;
  expect(draft.rows[0].assumedSize).toEqual(one);
  const patched = await requestAs(user, `/api/breakdowns/${draft.id}`, json("PATCH", { rows: [{ ...row, quantity: 5, size: { ...one, width: 2 }, assumedSize: one }] }));
  expect(((await patched.json()) as Breakdown).rows[0].assumedSize).toEqual({ depth: 1, height: 1 });
  const confirmed = await requestAs(user, `/api/breakdowns/${draft.id}/confirm`, json("POST", { title: "Chairs in a hall" }));
  expect(confirmed.status).toBe(200);
  const scene = await confirmed.json() as Scene;
  expect(scene.title).toBe("Chairs in a hall");
  // Nobody gave a room, so the one worked out from the chairs is assumed too.
  expect(assumedSizes(scene)).toEqual({
    version: 1, room: { assumed: scene.bounds }, parts: [{ ids: scene.objects.map((o) => o.id), assumed: { depth: 1, height: 1 } }],
  });
  expect(scene.objects).toHaveLength(5);
  expect(countOpen(scene)).toBe(2);
});

it("builds the longest list, every size assumed, inside the scene and log limits", async () => {
  const { projectId } = await createScene(user);
  const rows = Array.from({ length: MAX_SCENE_OBJECTS }, (_, n) => ({ ...row, element: `Part ${n + 1}`, size: { ...one, width: 1 + n / 1000 }, assumedSize: { ...one, width: 1 + n / 1000 } }));
  const draft = await (await requestAs(user, "/api/breakdowns/manual", json("POST", { projectId, brief: "Parts", discipline: "stage", rows }))).json() as Breakdown;
  const confirmed = await requestAs(user, `/api/breakdowns/${draft.id}/confirm`, json("POST", {}));
  expect(confirmed.status, await confirmed.clone().text()).toBe(200);
  const scene = await confirmed.json() as Scene;
  expect(assumedSizes(scene)!.parts).toHaveLength(MAX_SCENE_OBJECTS);
  expect(bytes(scene)).toBeLessThan(MAX_SCENE_BYTES);
  // The change log still holds the change that built it: nothing was cut for size.
  const log = await env.DB.prepare("SELECT entry FROM scene_operations WHERE scene_id = ? ORDER BY revision LIMIT 1").bind(scene.id).first<{ entry: string }>();
  expect(JSON.parse(log!.entry).ops).toHaveLength(MAX_SCENE_OBJECTS + 1);
  expect(bytes(JSON.parse(log!.entry))).toBeLessThan(MAX_SCENE_LOG_BYTES);
  expect((await edit(user, scene.id, [setMarks(acceptAll(scene))])).status).toBe(200);
}, 60_000);
