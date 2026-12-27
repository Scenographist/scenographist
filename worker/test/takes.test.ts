import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { createTake } from "../services/takes";
import { ApiError } from "../lib/errors";
import {
  diffScenes,
  summarise,
  takeLimitViolation,
  takesSettings,
  type Take, workingSceneDiffers } from "../../shared/takes";
import type { Scene, SceneObject } from "../../shared/scene";

let user: TestUser, other: TestUser, scene: Scene;
beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("takes@example.test");
  other = await registerUser("other@example.test");
  scene = await createScene(user);
  vi.restoreAllMocks();
});

const list = async (who = user) => {
  const res = await requestAs(who, `/api/scenes/${scene.id}/takes`);
  return { status: res.status, body: res.status === 200 ? ((await res.json()) as { takes: Take[] }) : null };
};
const save = async (body: Record<string, unknown> = {}) => {
  const res = await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", body));
  expect(res.status).toBe(201);
  return (await res.json()) as Take;
};
const truss = (y = 9) =>
  primitive("platform", "truss", {
    name: "Ring truss",
    position: { x: 0, y, z: 0 },
    size: { width: 6, depth: 6, height: 0.4 },
  });
const jobCount = async () =>
  (await env.DB.prepare("SELECT COUNT(*) AS n FROM generation_jobs").first<{ n: number }>())!.n;

describe("Take 1 and the tree", () => {
  it("creates Take 1 with every scene and marks it Current", async () => {
    const { body } = await list();
    expect(body!.takes).toHaveLength(1);
    expect(body!.takes[0]).toMatchObject({ number: 1, name: "Take 1", current: true, approved: false, parentTakeId: null });
    expect(takesSettings(await getScene(user, scene.id)).currentTakeId).toBe(body!.takes[0].id);
  });

  it("backfills Take 1 for a scene that has none", async () => {
    await env.DB.prepare("DELETE FROM takes").run();
    const { body } = await list();
    expect(body!.takes).toHaveLength(1);
  });

  it("stores a snapshot that later edits do not change", async () => {
    await edit(user, scene.id, [{ type: "add", object: truss() }]);
    const take = await save({ name: "Truss up" });
    await edit(user, scene.id, [{ type: "move", id: "truss", position: { x: 0, y: 7.5, z: 0 } }]);
    const read = (await (await requestAs(user, `/api/takes/${take.id}`)).json()) as Take;
    expect(read.snapshot!.objects[0].position.y).toBe(9);
    expect(read.name).toBe("Truss up");
  });

  it("writes the one-line change in code: lowered ring truss 1.5 m", async () => {
    await edit(user, scene.id, [{ type: "add", object: truss() }]);
    await save();
    await edit(user, scene.id, [{ type: "move", id: "truss", position: { x: 0, y: 7.5, z: 0 } }]);
    const take = await save();
    expect(take.summary).toBe("lowered ring truss 1.5 m");
    expect(take.number).toBe(3);
  });

  it("branches: an older take with a child gets a second child", async () => {
    const [first] = (await list()).body!.takes;
    await edit(user, scene.id, [{ type: "add", object: truss() }]);
    const second = await save();
    expect(second.parentTakeId).toBe(first.id);
    const res = await requestAs(user, `/api/takes/${first.id}/branch`, json("POST", {}));
    expect(res.status).toBe(201);
    const branch = (await res.json()) as Take;
    expect(branch.parentTakeId).toBe(first.id);
    const takes = (await list()).body!.takes;
    expect(takes.filter((t) => t.parentTakeId === first.id)).toHaveLength(2);
    expect(takes.filter((t) => t.current)).toHaveLength(1);
    expect(takes.find((t) => t.current)!.id).toBe(branch.id);
    expect((await getScene(user, scene.id)).objects).toHaveLength(0);
  });
});

describe("restore, approve and rename", () => {
  it("replaces the working graph, raises the revision and keeps Approved and the camera", async () => {
    await edit(user, scene.id, [{ type: "add", object: truss() }]);
    const saved = await save();
    expect((await requestAs(user, `/api/takes/${saved.id}/approve`, json("POST", {}))).status).toBe(200);
    await edit(user, scene.id, [
      { type: "move", id: "truss", position: { x: 2, y: 7.5, z: 0 } },
      { type: "add", object: primitive("column", "col", { position: { x: -8, y: 1.5, z: 0 } }) },
    ]);
    const later = await save();
    const before = await getScene(user, scene.id);
    const res = await requestAs(user, `/api/takes/${saved.id}/restore`, json("POST", {}));
    expect(res.status).toBe(200);
    const after = await getScene(user, scene.id);
    expect(after.revision).toBeGreaterThan(before.revision);
    expect(after.objects.map((o) => [o.id, o.position])).toEqual([["truss", { x: 0, y: 9, z: 0 }]]);
    const pointers = takesSettings(after);
    expect(pointers.currentTakeId).toBe(saved.id);
    expect(pointers.approvedTakeId).toBe(saved.id);
    expect(pointers.camera).toEqual(takesSettings(before).camera);
    // Approve moves; only one Approved and one Current.
    await requestAs(user, `/api/takes/${later.id}/approve`, json("POST", {}));
    const takes = (await list()).body!.takes;
    expect(takes.filter((t) => t.approved).map((t) => t.id)).toEqual([later.id]);
    expect(takes.filter((t) => t.current).map((t) => t.id)).toEqual([saved.id]);
    expect(await jobCount()).toBe(0);
  });

  it("restores the current take over a changed scene, and again without a further change (#846)", async () => {
    await edit(user, scene.id, [{ type: "add", object: truss() }]);
    const saved = await save();
    const snapshot = ((await (await requestAs(user, `/api/takes/${saved.id}`)).json()) as Take).snapshot!;
    // Saving moved Current, which is not a difference.
    expect(workingSceneDiffers(snapshot, await getScene(user, scene.id))).toBe(false);
    await edit(user, scene.id, [
      { type: "resize", id: "truss", size: { width: 8, depth: 6, height: 0.4 } },
      { type: "add", object: primitive("column", "col", { position: { x: -8, y: 1.5, z: 0 } }) },
    ]);
    const live = await getScene(user, scene.id);
    expect(workingSceneDiffers(snapshot, live)).toBe(true);
    const restore = (body: unknown) => requestAs(user, `/api/takes/${saved.id}/restore`, json("POST", body));
    for (const baseRevision of [live.revision, undefined]) {
      expect((await restore(baseRevision === undefined ? {} : { baseRevision })).status).toBe(200);
      const after = await getScene(user, scene.id);
      expect(after.objects.map((o) => [o.id, o.size.width])).toEqual([["truss", 6]]);
      expect(workingSceneDiffers(snapshot, after)).toBe(false);
      expect(takesSettings(after).currentTakeId).toBe(saved.id);
    }
    // The saved take itself is never written.
    expect(((await (await requestAs(user, `/api/takes/${saved.id}`)).json()) as Take).snapshot).toEqual(snapshot);
    expect(await jobCount()).toBe(0);
  });

  it("a restore chosen for an older revision is refused and changes nothing", async () => {
    await edit(user, scene.id, [{ type: "add", object: truss() }]);
    const saved = await save();
    await edit(user, scene.id, [{ type: "move", id: "truss", position: { x: 1, y: 9, z: 0 } }]);
    const seen = await getScene(user, scene.id);
    await edit(user, scene.id, [{ type: "move", id: "truss", position: { x: 2, y: 9, z: 0 } }]);
    const before = await getScene(user, scene.id);
    const res = await requestAs(user, `/api/takes/${saved.id}/restore`, json("POST", { baseRevision: seen.revision }));
    expect(res.status).toBe(409);
    expect(await getScene(user, scene.id)).toEqual(before);
    expect((await requestAs(user, `/api/takes/${saved.id}/restore`, json("POST", { baseRevision: -1 }))).status).toBe(400);
  });

  it("a branch chosen for an older revision is refused and changes nothing", async () => {
    const [first] = (await list()).body!.takes;
    await edit(user, scene.id, [{ type: "add", object: truss() }]);
    const before = await getScene(user, scene.id), takes = (await list()).body!.takes;
    const branch = (body: unknown) => requestAs(user, `/api/takes/${first.id}/branch`, json("POST", body));
    const refused = await branch({ baseRevision: before.revision - 1 });
    expect(refused.status).toBe(409);
    // The same refusal answers Restore and Branch, so it names neither.
    expect(((await refused.json()) as { error: string }).error).toBe("The working scene changed after you chose this take");
    expect(await getScene(user, scene.id)).toEqual(before);
    expect((await list()).body!.takes).toEqual(takes);
    expect((await branch({ baseRevision: before.revision })).status).toBe(201);
  });

  it("the current take of a scene with a changed locked object is refused with the violation", async () => {
    await edit(user, scene.id, [{ type: "add", object: truss() }]);
    const saved = await save();
    await edit(user, scene.id, [{ type: "move", id: "truss", position: { x: 1, y: 9, z: 0 } }]);
    await edit(user, scene.id, [{ type: "set locked", id: "truss", locked: true }]);
    const before = await getScene(user, scene.id);
    const res = await requestAs(user, `/api/takes/${saved.id}/restore`, json("POST", { baseRevision: before.revision }));
    expect(res.status).toBe(422);
    expect(((await res.json()) as { details: { code: string }[] }).details[0].code).toBe("object-locked");
    expect(await getScene(user, scene.id)).toEqual(before);
  });

  it("saving the working scene moves the revision by one, which the restore after it relies on", async () => {
    const [first] = (await list()).body!.takes;
    await edit(user, scene.id, [{ type: "add", object: truss() }]);
    const kept = await save();
    const res = await requestAs(user, `/api/takes/${first.id}/restore`, json("POST", { baseRevision: kept.sceneRevision + 1 }));
    expect(res.status).toBe(200);
    expect((await getScene(user, scene.id)).objects).toEqual([]);
    expect((await list()).body!.takes.find((t) => t.current)!.id).toBe(first.id);
  });

  it("a refused restore leaves Current unchanged and returns the typed violation", async () => {
    const [first] = (await list()).body!.takes;
    await edit(user, scene.id, [{ type: "add", object: { ...truss(), locked: true } }]);
    const locked = await save();
    const res = await requestAs(user, `/api/takes/${first.id}/restore`, json("POST", {}));
    expect(res.status).toBe(422);
    expect(((await res.json()) as { details: { code: string }[] }).details[0].code).toBe("object-locked");
    expect(takesSettings(await getScene(user, scene.id)).currentTakeId).toBe(locked.id);
  });

  it("renames and attaches only the owner's thumbnail keys", async () => {
    const [first] = (await list()).body!.takes;
    const renamed = await requestAs(user, `/api/takes/${first.id}`, json("PATCH", { name: "Opening night" }));
    expect(renamed.status).toBe(200);
    expect((await list()).body!.takes[0].name).toBe("Opening night");
    const foreign = await requestAs(user, `/api/takes/${first.id}`, json("PATCH", { thumbnailKey: `users/${other.id}/x.png` }));
    expect(foreign.status).toBe(400);
    const own = await requestAs(user, `/api/takes/${first.id}`, json("PATCH", { thumbnailKey: `users/${user.id}/t.png` }));
    expect(((await own.json()) as Take).thumbnailKey).toBe(`users/${user.id}/t.png`);
    expect((await requestAs(user, `/api/takes/${first.id}`, json("PATCH", { colour: "red" }))).status).toBe(400);
  });

  it("shares asset keys between takes and restores the earlier asset", async () => {
    const keyA = `users/${user.id}/models/a.glb`,
      keyB = `users/${user.id}/models/b.glb`;
    await edit(user, scene.id, [{ type: "add", object: { ...truss(), asset: keyA } }]);
    const a = await save();
    await save();
    const both = await Promise.all(
      (await list()).body!.takes.slice(1).map(async (t) => ((await (await requestAs(user, `/api/takes/${t.id}`)).json()) as Take).snapshot!.objects[0].asset),
    );
    expect(both).toEqual([keyA, keyA]);
    await edit(user, scene.id, [{ type: "set asset", id: "truss", asset: keyB }]);
    await save();
    await requestAs(user, `/api/takes/${a.id}/restore`, json("POST", {}));
    expect((await getScene(user, scene.id)).objects[0].asset).toBe(keyA);
    const listed = await env.BUCKET.list({ prefix: `users/${user.id}/` });
    expect(listed.objects).toHaveLength(0);
  });
});

describe("isolation", () => {
  it("returns 404 for another user's scene and takes on every route", async () => {
    const [first] = (await list()).body!.takes;
    expect((await list(other)).status).toBe(404);
    const routes: [string, string, unknown?][] = [
      ["POST", `/api/scenes/${scene.id}/takes`, {}],
      ["GET", `/api/takes/${first.id}`],
      ["PATCH", `/api/takes/${first.id}`, { name: "x" }],
      ["POST", `/api/takes/${first.id}/restore`, {}],
      ["POST", `/api/takes/${first.id}/branch`, {}],
      ["POST", `/api/takes/${first.id}/approve`, {}],
      ["GET", `/api/takes/${first.id}/diff/${first.id}`],
    ];
    for (const [method, path, body] of routes) {
      const res = await requestAs(other, path, body === undefined ? { method } : json(method, body));
      expect(res.status, `${method} ${path}`).toBe(404);
    }
  });
});

describe("pure take modules", () => {
  const object = (id: string, over: Partial<SceneObject> = {}): SceneObject => ({
    ...primitive("platform", id),
    provenance: "exact",
    ...over,
  });

  it("returns each of the five kinds with deltas and provenance", () => {
    const a = {
      objects: [
        object("moved"),
        object("resized"),
        object("swapped", { asset: "users/u/a.glb", provenance: "visual only" }),
        object("removed"),
      ],
    };
    const b = {
      objects: [
        object("moved", { position: { x: 0, y: -1, z: 0 } }),
        object("resized", { size: { width: 3, depth: 2, height: 1 } }),
        object("swapped", { asset: "users/u/b.glb", provenance: "visual only" }),
        object("added"),
      ],
    };
    const d = diffScenes(a, b);
    expect(d.map((x) => x.kind).sort()).toEqual(["added", "moved", "removed", "resized", "swapped"]);
    expect(d.find((x) => x.kind === "moved")!.delta!.y).toBeCloseTo(-1.5, 9);
    expect(d.find((x) => x.kind === "resized")!.after!.width).toBe(3);
    const swapped = d.find((x) => x.kind === "swapped")!;
    expect(swapped.provenance).toBe("visual only");
    // A swap with an unchanged box reports no size change.
    expect(d.filter((x) => x.objectId === "swapped").map((x) => x.kind)).toEqual(["swapped"]);
    expect(diffScenes(a, { objects: a.objects.map((o) => ({ ...o, position: { ...o.position, x: 0.01 } })) })).toEqual([]);
  });

  it("workingSceneDiffers sees what the listed differences leave out, and not what a restore cannot write", () => {
    const a = { objects: [object("one"), object("two")], bounds: { width: 10, depth: 10, height: 5 }, settings: { x: { b: 1, a: 2 } } };
    const same = {
      objects: [object("two", { provenance: "visual only" }), object("one")],
      bounds: { height: 5, depth: 10, width: 10 },
      settings: { takes: { currentTakeId: "t" }, x: { a: 2, b: 1 } },
    };
    expect(workingSceneDiffers(a, same)).toBe(false);
    const tiny = { ...a, objects: [object("one", { position: { ...object("one").position, x: object("one").position.x + 0.01 } }), object("two")] };
    expect(diffScenes(a, tiny)).toEqual([]);
    expect(workingSceneDiffers(a, tiny)).toBe(true);
    expect(workingSceneDiffers(a, { ...a, objects: [object("one", { notes: "check" }), object("two")] })).toBe(true);
    expect(workingSceneDiffers(a, { ...a, settings: { x: { a: 3, b: 1 } } })).toBe(true);
    expect(workingSceneDiffers(a, { ...a, bounds: { ...a.bounds, width: 11 } })).toBe(true);
    expect(workingSceneDiffers(a, { ...a, objects: [object("one")] })).toBe(true);
  });

  it("summarises a 1.5 m drop without a model call", () => {
    const d = diffScenes(
      { objects: [object("t", { name: "Ring truss", position: { x: 0, y: 9, z: 0 } })] },
      { objects: [object("t", { name: "Ring truss", position: { x: 0, y: 7.5, z: 0 } })] },
    );
    expect(summarise(d)).toBe("lowered ring truss 1.5 m");
    expect(summarise([])).toBe("no changes");
  });

  it("refuses an over-limit snapshot with a reason", async () => {
    expect(takeLimitViolation({ objects: [] }, { bytes: 10, objects: 5 })).toMatch(/at most 10 bytes/);
    expect(takeLimitViolation({ objects: [object("a"), object("b")] }, { bytes: 1e6, objects: 1 })).toMatch(/at most 1$/);
    let error: unknown;
    try {
      await createTake(env, user.id, scene.id, {}, { bytes: 100, objects: 500 });
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(422);
    expect((error as ApiError).message).toMatch(/bytes/);
  });

  it("diff route reports differences between two takes", async () => {
    const [first] = (await list()).body!.takes;
    await edit(user, scene.id, [{ type: "add", object: truss() }]);
    const second = await save();
    const res = await requestAs(user, `/api/takes/${first.id}/diff/${second.id}`);
    const body = (await res.json()) as { differences: { kind: string; provenance: string }[]; summary: string };
    expect(body.differences).toEqual([expect.objectContaining({ kind: "added", provenance: "exact" })]);
    expect(body.summary).toBe("added ring truss");
  });
});
