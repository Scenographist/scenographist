import { env } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { writeScene } from "../services/scene";
import {
  applyOps,
  blockoutKinds,
  blockoutSettings,
  defaultBlockoutSettings,
  kindRegistry,
  SceneValidationError,
  type Scene,
} from "../../shared/scene";
import {
  edgeSnap,
  elementCount,
  footprintArea,
  gridSnap,
  planEdges,
  snapCoordinate,
  tallestPoint,
} from "../../shared/blockout-geometry";

let user: TestUser, other: TestUser, scene: Scene;
beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("blockout@example.test");
  other = await registerUser("other@example.test");
  scene = await createScene(user);
});

const lockSetting = (structureLocked: boolean) => ({
  type: "set scene setting",
  key: "blockout",
  value: { ...defaultBlockoutSettings, structureLocked },
});

describe("primitive kinds", () => {
  it("adds each of the eight kinds with status blockout and provenance exact", async () => {
    expect(blockoutKinds).toHaveLength(8);
    const objects = blockoutKinds.map((kind, i) =>
      primitive(kind, kind, { position: { x: -10 + i * 2.5, y: 0, z: 0 } }),
    );
    for (const o of objects) o.position.y = o.size.height / 2;
    const res = await edit(user, scene.id, objects.map((object) => ({ type: "add", object })));
    expect(res.status).toBe(200);
    const saved = await getScene(user, scene.id);
    expect(saved.objects.map((o) => o.kind)).toEqual([...blockoutKinds]);
    for (const o of saved.objects) {
      expect(o.status).toBe("blockout");
      expect(o.provenance).toBe("exact");
    }
    expect(saved.objects.find((o) => o.kind === "figure")!.size.height).toBe(1.75);
  });

  it("refuses an unregistered kind, unknown params and non-positive sizes with 400", async () => {
    const bad = [
      primitive("wall", "a", { kind: "pyramid" }),
      primitive("platform", "b", { params: { deckThickness: 0.1, colour: "red" } }),
      primitive("stair", "c", { params: { riser: -0.2, going: 0.3 } }),
      primitive("platform", "d", { params: { deckThickness: 0 } }),
    ];
    for (const object of bad) {
      const res = await edit(user, scene.id, [{ type: "add", object }]);
      expect(res.status, object.id).toBe(400);
    }
    const zero = await edit(user, scene.id, [
      { type: "add", object: primitive("wall", "e", { size: { width: 0, depth: 1, height: 1 } }) },
    ]);
    expect([400, 422]).toContain(zero.status);
    expect((await getScene(user, scene.id)).objects).toHaveLength(0);
  });

  it("refuses a stair whose steps do not fit its depth", async () => {
    const res = await edit(user, scene.id, [
      {
        type: "add",
        object: primitive("stair", "s", {
          size: { width: 1, depth: 1, height: 1 },
          position: { x: 0, y: 0.5, z: 0 },
          params: { riser: 0.2, going: 0.3 },
        }),
      },
    ]);
    expect(res.status).toBe(422);
    const body = (await res.json()) as { details: { code: string }[] };
    expect(body.details[0].code).toBe("stair-geometry");
  });

  it("ignores client provenance: requests with a provenance field are refused", async () => {
    const res = await edit(user, scene.id, [
      { type: "add", object: { ...primitive("wall"), provenance: "exact" } },
    ]);
    expect(res.status).toBe(400);
  });

  it("returns 404 for another user's scene", async () => {
    const res = await requestAs(
      other,
      `/api/scenes/${scene.id}/ops`,
      json("POST", { baseRevision: 0, ops: [{ type: "add", object: primitive("wall") }] }),
    );
    expect(res.status).toBe(404);
  });
});

describe("blockout settings", () => {
  it("stores structure lock, CL, SL and north only in scene.settings.blockout", async () => {
    expect(blockoutSettings(scene)).toEqual(defaultBlockoutSettings);
    const value = { structureLocked: true, centreLine: 1.5, settingLine: -4, northAngle: 30 };
    const res = await edit(user, scene.id, [
      { type: "set scene setting", key: "blockout", value },
    ]);
    expect(res.status).toBe(200);
    expect((await getScene(user, scene.id)).settings.blockout).toEqual(value);
    const bad = await edit(user, scene.id, [
      { type: "set scene setting", key: "blockout", value: { ...value, extra: 1 } },
    ]);
    expect(bad.status).toBe(400);
    const angle = await edit(user, scene.id, [
      { type: "set scene setting", key: "blockout", value: { ...value, northAngle: 400 } },
    ]);
    expect(angle.status).toBe(400);
  });
});

describe("lock rule", () => {
  const refused = ["move", "resize", "rotate", "reparent", "remove"] as const;
  const opFor = (type: (typeof refused)[number], id: string) =>
    type === "move"
      ? { type, id, position: { x: 1, y: 1.5, z: 0 } }
      : type === "resize"
        ? { type, id, size: { width: 3, depth: 1, height: 3 } }
        : type === "rotate"
          ? { type, id, rotation: { x: 0, y: 45, z: 0 } }
          : type === "reparent"
            ? { type, id, parentId: "column" }
            : { type, id };
  const allowed = (id: string) => [
    { type: "set role", id, role: "proscenium frame" },
    { type: "set asset", id, asset: null },
    { type: "set status", id, status: "draft" },
    { type: "rename", id, name: "Proscenium" },
  ];

  async function seed() {
    const res = await edit(user, scene.id, [
      { type: "add", object: primitive("wall", "wall", { position: { x: -5, y: 1.5, z: 0 } }) },
      { type: "add", object: primitive("column", "column", { position: { x: 5, y: 1.5, z: 0 } }) },
    ]);
    expect(res.status).toBe(200);
  }

  it("refuses transform, reparent and remove in a structure-locked scene", async () => {
    await seed();
    expect((await edit(user, scene.id, [lockSetting(true)])).status).toBe(200);
    for (const type of refused) {
      const res = await edit(user, scene.id, [opFor(type, "wall")]);
      expect(res.status, type).toBe(422);
      const body = (await res.json()) as { details: { code: string }[] };
      expect(body.details[0].code).toBe("structure-locked");
    }
    for (const op of allowed("wall"))
      expect((await edit(user, scene.id, [op])).status, op.type).toBe(200);
    expect((await edit(user, scene.id, [{ type: "set locked", id: "wall", locked: true }])).status).toBe(200);
    const saved = await getScene(user, scene.id);
    expect(saved.objects.find((o) => o.id === "wall")!.role).toBe("proscenium frame");
    expect(saved.objects.find((o) => o.id === "wall")!.position.x).toBe(-5);
    // The switch can be turned off again, after which moves succeed.
    expect((await edit(user, scene.id, [lockSetting(false)])).status).toBe(200);
    expect((await edit(user, scene.id, [opFor("move", "column")])).status).toBe(200);
  });

  it("refuses the same operations on a locked object only, and the toggle can be turned off", async () => {
    await seed();
    expect((await edit(user, scene.id, [{ type: "set locked", id: "wall", locked: true }])).status).toBe(200);
    for (const type of refused) {
      const res = await edit(user, scene.id, [opFor(type, "wall")]);
      expect(res.status, type).toBe(422);
      const body = (await res.json()) as { details: { code: string }[] };
      expect(body.details[0].code).toBe("object-locked");
    }
    for (const op of allowed("wall")) expect((await edit(user, scene.id, [op])).status).toBe(200);
    // Other objects are unaffected.
    expect((await edit(user, scene.id, [opFor("move", "column")])).status).toBe(200);
    expect((await edit(user, scene.id, [{ type: "set locked", id: "wall", locked: false }])).status).toBe(200);
    expect(
      (await edit(user, scene.id, [{ type: "move", id: "wall", position: { x: -8, y: 1.5, z: 0 } }])).status,
    ).toBe(200);
  });

  it("holds for a batch sent through the scene service, for every writer", async () => {
    await seed();
    await edit(user, scene.id, [lockSetting(true)]);
    const current = await getScene(user, scene.id);
    const moved = await writeScene(
      env,
      user.id,
      scene.id,
      { baseRevision: current.revision, ops: [{ type: "move", id: "wall", position: { x: -6, y: 1.5, z: 0 } }] },
      "service",
      "drawn",
    );
    expect(moved.status).toBe(422);
    expect(((await moved.json()) as { details: { code: string }[] }).details[0].code).toBe(
      "structure-locked",
    );
    const accepted = await writeScene(
      env,
      user.id,
      scene.id,
      {
        baseRevision: current.revision,
        ops: [
          { type: "set asset", id: "wall", asset: null },
          { type: "set status", id: "wall", status: "draft" },
        ],
      },
      "service",
      "drawn",
    );
    expect(accepted.status).toBe(200);
  });

  it("applies the rule in pure applyOps", () => {
    const base: Scene = {
      ...scene,
      settings: { blockout: { ...defaultBlockoutSettings, structureLocked: true } },
      objects: [{ ...primitive("wall"), provenance: "exact" }],
    };
    expect(() => applyOps(base, [{ type: "remove", id: "wall" }])).toThrow(SceneValidationError);
    expect(applyOps(base, [{ type: "set role", id: "wall", role: "bar counter" }]).objects[0].role).toBe(
      "bar counter",
    );
  });

  it("lets a replacement keep locked objects unchanged", async () => {
    await seed();
    await edit(user, scene.id, [{ type: "set locked", id: "wall", locked: true }]);
    const current = await getScene(user, scene.id);
    const objects = current.objects.map(({ provenance: _p, ...o }) =>
      o.id === "column" ? { ...o, position: { ...o.position, x: 6 } } : o,
    );
    const ok = await requestAs(
      user,
      `/api/scenes/${scene.id}`,
      json("PUT", { baseRevision: current.revision, objects }),
    );
    expect(ok.status).toBe(200);
    const refused = await requestAs(
      user,
      `/api/scenes/${scene.id}`,
      json("PUT", { baseRevision: current.revision + 1, objects: objects.filter((o) => o.id !== "wall") }),
    );
    expect(refused.status).toBe(422);
  });

  it("creates no generation job during blockout editing", async () => {
    await seed();
    await edit(user, scene.id, [lockSetting(true)]);
    await edit(user, scene.id, [{ type: "set role", id: "wall", role: "bar counter" }]);
    const { count } = (await env.DB.prepare("SELECT COUNT(*) AS count FROM generation_jobs").first<{
      count: number;
    }>())!;
    expect(count).toBe(0);
  });
});

describe("blockout geometry", () => {
  const placed = (kind: string, w: number, d: number, h: number, x = 0, z = 0, y = 0) => ({
    id: `${kind}-${x}-${z}`,
    kind,
    size: { width: w, depth: d, height: h },
    position: { x, y: y + h / 2, z },
    rotation: { x: 0, y: 0, z: 0 },
  });

  it("reads 12.0 m², 1.0 m and 1 element for a single 4 × 3 m platform", () => {
    const objects = [placed("platform", 4, 3, 1)];
    expect(footprintArea(objects)).toBeCloseTo(12, 6);
    expect(tallestPoint(objects)).toBeCloseTo(1, 6);
    expect(elementCount(objects)).toBe(1);
  });

  it("measures the union, ignores openings and figures, and finds the tallest top", () => {
    const objects = [
      placed("platform", 4, 3, 1),
      placed("platform", 4, 3, 1, 2, 0), // overlaps half of the first
      placed("column", 1, 1, 6, 10, 10, 0.5),
      placed("opening", 1, 0.2, 2, -20, -20),
      placed("figure", 0.5, 0.3, 1.75, 20, 20),
    ];
    expect(footprintArea(objects)).toBeCloseTo(18 + 1, 6);
    expect(tallestPoint(objects)).toBeCloseTo(6.5, 6);
    expect(elementCount(objects)).toBe(5);
    expect(footprintArea([])).toBe(0);
    expect(tallestPoint([])).toBe(0);
  });

  it("uses the rotated footprint extent", () => {
    const rotated = { ...placed("platform", 2, 2, 1), rotation: { x: 0, y: 90, z: 0 } };
    expect(footprintArea([rotated])).toBeCloseTo(4, 6);
  });

  it("snaps to the grid and to nearby edges", () => {
    expect(gridSnap(1.23)).toBeCloseTo(1.2, 9);
    expect(gridSnap(0.29999)).toBe(0.3);
    expect(gridSnap(2.6, 1)).toBe(3);
    expect(edgeSnap(1.9, [2, 5])).toEqual({ value: 2, snapped: true });
    expect(edgeSnap(1.5, [2, 5])).toEqual({ value: 1.5, snapped: false });
    const edges = planEdges([{ ...placed("wall", 4, 0.2, 3), id: "w" }, { ...placed("wall", 2, 2, 1), id: "self" }], "self");
    expect(edges.x).toEqual([-2, 2]);
    expect(snapCoordinate(2.15, edges.x)).toEqual({ value: 2, snap: "edge" });
    expect(snapCoordinate(3.04, edges.x)).toEqual({ value: 3, snap: "grid" });
  });

  it("registers params schemas, overlap and bounds flags for every kind", () => {
    for (const kind of blockoutKinds) {
      const definition = kindRegistry.get(kind)!;
      expect(definition, kind).toBeDefined();
      expect(typeof definition.overlap).toBe("boolean");
      expect(definition.bounds).toBe(true);
    }
    expect(kindRegistry.get("opening")!.overlap).toBe(false);
    expect(kindRegistry.get("figure")!.overlap).toBe(false);
  });

  it("accepts an optional door or window type, hinge and swing on openings", () => {
    const params = kindRegistry.get("opening")!.params;
    expect(params.safeParse({}).success).toBe(true);
    expect(params.safeParse({ type: "door", hinge: "left", swing: "out" }).success).toBe(true);
    expect(params.safeParse({ type: "window" }).success).toBe(true);
    expect(params.safeParse({ type: "hatch" }).success).toBe(false);
    expect(params.safeParse({ hinge: "top" }).success).toBe(false);
    expect(params.safeParse({ type: "door", colour: "red" }).success).toBe(false);
  });
});
