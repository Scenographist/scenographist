import { describe, expect, it } from "vitest";
import "../../shared/registrations";
import { COMPONENT_SPEC, componentCategory, revisionComponents, revisionDelta } from "../../shared/revision-components";
import { applyOps, kindRegistry, PARTS_MATERIALS_KEY, type Scene, type SceneOp } from "../../shared/scene";
import { scheduleRows } from "../../shared/lens/arch/schedule";
import type { Take } from "../../shared/takes";
import { json, requestAs } from "./helpers";
import { edit, getScene } from "./scene-fixtures";
import { input, obj, sceneFor } from "./lens-helpers";

const palette = (color = "#aa3300") => ({ locked: false, materials: [
  { id: "oak", name: "Oak", color, roughness: 0.6, metalness: 0 }, { id: "ash", name: "Ash", color: "#ddccaa", roughness: 0.5, metalness: 0 },
] });
const chairs = [0, 1, 2, 3, 4].map((n) => ({ name: "Chair", group: "props" as const, material: "oak", position: { x: n * 2 - 4, y: 0.5, z: 0 } }));
const scene = (): Scene => ({
  id: "s", projectId: "p", title: "Foyer", discipline: "interior", revision: 3, bounds: { width: 24, depth: 18, height: 12 },
  settings: { [PARTS_MATERIALS_KEY]: palette() }, objects: chairs.map((c, n) => obj(`chair-${n}`, c)),
});
const delta = (ops: SceneOp[], a = scene()) => revisionDelta({ takeId: "A", scene: a }, { takeId: "B", scene: { ...applyOps(a, ops), revision: a.revision + 1 } });
const recolour: SceneOp = { type: "set material", id: "chair-2", material: "ash" };

describe("component changes between revisions (#572)", () => {
  it("changes one of five matching finishes, keeps four lines and links the fifth to its source", () => {
    const a = scene();
    // The merged schedule loses this: one row of five becomes two rows.
    expect(scheduleRows(a.objects).map((r) => r.quantity)).toEqual([5]);
    const d = delta([recolour], a);
    expect(scheduleRows(applyOps(a, [recolour]).objects).map((r) => r.quantity).sort()).toEqual([1, 4]);
    expect(d.counts).toEqual({ preserved: 4, changed: 1, added: 0, removed: 0 });
    expect(d.lines.filter((l) => l.change === "preserved").map((l) => l.id)).toEqual(["chair-0", "chair-1", "chair-3", "chair-4"]);
    expect(d.lines[2]).toMatchObject({
      id: "chair-2", change: "changed", fields: ["finish"],
      before: { finishes: [{ partId: null, key: "oak", name: "Oak" }] }, after: { finishes: [{ partId: null, key: "ash", name: "Ash" }] },
      source: { before: { takeId: "A", objectId: "chair-2" }, after: { takeId: "B", objectId: "chair-2" } },
    });
    expect(d).toMatchObject({ from: { takeId: "A", revision: 3 }, to: { takeId: "B", revision: 4 } });
  });
  it("separates size, name, added and removed", () => {
    const d = delta([
      { type: "resize", id: "chair-0", size: { width: 0.9, height: 1, depth: 1 } }, { type: "rename", id: "chair-1", name: "Armchair" },
      { type: "remove", id: "chair-3" }, { type: "add", object: input("stool", { group: "props", position: { x: 0, y: 0.5, z: 4 } }) },
    ]);
    expect(d.counts).toEqual({ preserved: 2, changed: 2, added: 1, removed: 1 });
    expect(Object.fromEntries(d.lines.map((l) => [l.id, [l.change, ...l.fields]]))).toMatchObject({ "chair-0": ["changed", "size"], "chair-1": ["changed", "item"], "chair-3": ["removed"], stool: ["added"] });
    expect(d.lines.find((l) => l.id === "stool")!.source).toEqual({ before: null, after: { takeId: "B", objectId: "stool" } });
    expect(d.lines.find((l) => l.id === "chair-3")!.source).toEqual({ before: { takeId: "A", objectId: "chair-3" }, after: null });
  });
  it("does not count moving, or what nobody buys or builds", () => {
    const a = scene();
    a.objects.push(obj("massing", { kind: "volume", position: { x: 0, y: 0.5, z: -5 } }), obj("scale", { kind: "figure", position: { x: 3, y: 0.5, z: -5 } }), obj("hall", { role: "room", position: { x: 6, y: 0.5, z: -5 } }));
    expect(delta([{ type: "move", id: "chair-0", position: { x: -4, y: 0.5, z: 3 } }, ...["massing", "scale", "hall"].map((id): SceneOp => ({ type: "rename", id, name: "Other" }))], a).counts)
      .toEqual({ preserved: 5, changed: 0, added: 0, removed: 0 });
  });
  it("lists the wider aperture of the wall, and leaves the wall and the other opening alone (#543)", () => {
    const a = scene();
    const frame = obj("frame", { kind: "wall", size: { width: 3, height: 2, depth: 0.1 }, position: { x: 0, y: 1, z: -5 } });
    const hole = (id: string, x: number, width: number, type: string) => obj(id, { kind: "opening", parentId: "frame", params: { type }, size: { width, height: 1.5, depth: 0.1 }, position: { x, y: 1, z: -5 } });
    a.objects.push(frame, hole("aperture", 0, 2, "window"));
    const d = delta([{ type: "resize", id: "aperture", size: { width: 2.2, height: 1.5, depth: 0.1 } }], a);
    expect(d.counts).toEqual({ preserved: 6, changed: 1, added: 0, removed: 0 });
    expect(d.lines.find((l) => l.change === "changed")).toMatchObject({ id: "aperture", fields: ["size"], before: { category: "structure", size: { width: 2 } }, after: { size: { width: 2.2 } } });
  });
  it("sees a wider opening inside a CAD part, and not a second save of the same recipe", () => {
    const cad = (sha: string, volumeM3: number, operationId: string) => ({ recipeSha256: sha.repeat(64), meshSha256: operationId.repeat(64), volumeM3, operationId });
    const a = scene();
    a.objects.push(obj("cad-frame", { kind: "native-cad", group: "set", size: { width: 3, height: 2, depth: 0.1 }, params: cad("1", 0.3, "a") }));
    const to = (params: object) => revisionDelta({ takeId: "A", scene: a }, { takeId: "B", scene: { ...a, objects: a.objects.map((o) => (o.id === "cad-frame" ? { ...o, params: params as typeof o.params } : o)) } });
    expect(to(cad("2", 0.27, "b")).lines.filter((l) => l.change === "changed")).toMatchObject([{ id: "cad-frame", fields: ["spec"], before: { spec: { volumeM3: 0.3 } }, after: { spec: { volumeM3: 0.27 } } }]);
    expect(to(cad("1", 0.3, "c")).counts).toEqual({ preserved: 6, changed: 0, added: 0, removed: 0 });
  });
  it("tells another product of the same size from another aim, patch or purpose", () => {
    const fixture = { type: "profile", mode: "Basic", channel: 1, universe: 1, address: 1, colour: "#ffffff", purpose: "Key", positionId: null, offset: 0, focus: { x: 0, y: 0, z: 0 }, beamAngle: 26 };
    const a = scene();
    a.objects.push(obj("spot", { kind: "fixture", group: "lights", params: fixture }), obj("deck", { kind: "platform", group: "set", params: { deckThickness: 0.02 } }));
    const d = (over: object) => revisionDelta({ takeId: "A", scene: a }, { takeId: "B", scene: { ...a, objects: a.objects.map((o) => (o.id === "spot" ? { ...o, params: { ...fixture, ...over } } : o)) } });
    expect(d({ focus: { x: 3, y: 1, z: 0 }, channel: 9, universe: 2, address: 40, purpose: "Fill" }).counts).toEqual({ preserved: 7, changed: 0, added: 0, removed: 0 });
    expect(d({ mode: "Extended", beamAngle: 36 }).lines.find((l) => l.change === "changed")).toMatchObject({
      id: "spot", fields: ["spec"], before: { category: "equipment", spec: { mode: "Basic", beamAngle: 26 } }, after: { spec: { mode: "Extended", beamAngle: 36 } } });
  });
  it("places every object kind, and names only parameters the kind has", () => {
    const left = Array.from(kindRegistry.keys()).filter((kind) => componentCategory(obj("x", { kind, group: "set" })) === null);
    expect(left.sort()).toEqual(["figure", "part", "volume", "world"]);
    for (const [kind, spec] of Object.entries(COMPONENT_SPEC)) {
      const schema = kindRegistry.get(kind)!.params as unknown as { shape: Record<string, unknown> };
      expect(Object.keys(schema.shape), kind).toEqual(expect.arrayContaining(Object.keys(spec).filter((k) => !spec[k]!.measured)));
    }
  });
  it("counts a recoloured palette entry on every component that uses it", () => {
    const d = delta([recolour, { type: "set scene setting", key: PARTS_MATERIALS_KEY, value: palette("#112233") }]);
    expect(d.counts.changed).toBe(5);
    expect(d.lines[0].fields).toEqual(["finish"]);
  });
  it("sees a finish set on one part", () => {
    const part = (n: number) => obj(`seat-${n}`, { kind: "part", parentId: `chair-${n}`, group: "props", params: { name: "Seat", meshRef: n, source: "manual", confidence: null, hidden: false, materialId: null } });
    const a = scene();
    a.objects.push(part(0), part(1));
    const d = delta([{ type: "set material", id: "chair-1", partId: "seat-1", material: "ash" }], a);
    expect(d.lines.filter((l) => l.change === "changed").map((l) => l.id)).toEqual(["chair-1"]);
    expect(d.lines[1].after!.finishes.map((f) => [f.partId, f.key])).toEqual([[null, "oak"], ["seat-1", "ash"]]);
    expect(d.lines).toHaveLength(5);
  });
  it("reports identical revisions as preserved, and refuses two scenes", () => {
    expect(delta([]).counts).toEqual({ preserved: 5, changed: 0, added: 0, removed: 0 });
    expect(() => revisionDelta({ takeId: "A", scene: scene() }, { takeId: "B", scene: { ...scene(), id: "other" } })).toThrow(RangeError);
    expect(revisionComponents({ ...scene(), objects: [] })).toEqual([]);
  });
});

it("compares two saved takes, and A still reads as it was after B and a reissue (#572)", async () => {
  const { user, scene: made } = await sceneFor("components@example.com", "interior"), id = made.id;
  expect((await edit(user, id, [{ type: "set scene setting", key: PARTS_MATERIALS_KEY, value: palette() }, ...chairs.map((c, n) => ({ type: "add", object: input(`chair-${n}`, c) }))])).status).toBe(200);
  const freeze = async () => ((await (await requestAs(user, `/api/scenes/${id}/takes`, json("POST", {}))).json()) as Take).id;
  const read = async (take: string) => ({ takeId: take, scene: ((await (await requestAs(user, `/api/takes/${take}`)).json()) as Take).snapshot! });
  const compare = (from: string, to: string) => requestAs(user, `/api/takes/${from}/components/${to}`);
  const a = await freeze(), first = await read(a);
  expect((await edit(user, id, [recolour])).status).toBe(200);
  const b = await freeze();
  const res = await compare(a, b);
  expect(res.status).toBe(200);
  const body = (await res.json()) as ReturnType<typeof revisionDelta>;
  expect(body).toEqual(revisionDelta(first, await read(b)));
  expect(body.counts).toEqual({ preserved: 4, changed: 1, added: 0, removed: 0 });
  expect((await edit(user, id, [{ type: "set material", id: "chair-4", material: "ash" }])).status).toBe(200);
  const reissued = await freeze();
  expect(((await (await compare(b, reissued)).json()) as typeof body).lines.filter((l) => l.change === "changed").map((l) => l.id)).toEqual(["chair-4"]);
  expect(await read(a)).toEqual(first);
  expect(await (await compare(a, b)).json()).toEqual(body);

  // The same owner's take of another scene is a bad request, not a comparison.
  const { projectId } = (await getScene(user, id));
  const second = (await (await requestAs(user, `/api/projects/${projectId}/scenes`, json("POST", { title: "Second", discipline: "interior" }))).json()) as Scene;
  const apart = ((await (await requestAs(user, `/api/scenes/${second.id}/takes`, json("POST", {}))).json()) as Take).id;
  expect((await compare(a, apart)).status).toBe(400);

  const other = await sceneFor("components-other@example.com", "interior");
  expect((await requestAs(other.user, `/api/takes/${a}/components/${b}`)).status).toBe(404);
  const elsewhere = ((await (await requestAs(other.user, `/api/scenes/${other.scene.id}/takes`, json("POST", {}))).json()) as Take).id;
  expect((await compare(a, elsewhere)).status).toBe(404);
  expect((await getScene(user, id)).objects).toHaveLength(5);
});
