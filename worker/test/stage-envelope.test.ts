import { Box3, Euler, Matrix4, Vector3 } from "three";
import { beforeEach, describe, expect, it } from "vitest";
import { defaultBar, envelopeException, envelopeExceptions, envelopeStatus, envelopeWarning, exceptionList } from "../../shared/lens/stage/envelope";
import { deriveSeats, seatingBlockSize, sightlines } from "../../shared/lens/stage/sightlines";
import { stageSettings } from "../../shared/lens/stage/schema";
import { validateScene, type Scene, type SceneObject, type SceneObjectInput } from "../../shared/scene";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";

// #849: a stage scene's size is the playing area, and what sits outside it is named the same way everywhere.
const bounds = { width: 12, depth: 8, height: 4 };
const seats = { section: "A", rows: 8, seatsPerRow: 12, rowSpacing: 0.9, seatSpacing: 0.55, floorLevel: 0, risePerRow: 0.2, eyeHeight: 1.15, firstRow: "A", firstSeat: 1 };
const thing = (kind: string, over: Partial<SceneObject>): SceneObject => ({ ...primitive("box", kind), provenance: "exact", kind, ...over }) as SceneObject;
const bar = (b: typeof bounds, index = 0) => {
  const d = defaultBar({ bounds: b }, index);
  return thing("lighting_position", { id: `lx${index}`, name: `LX ${index + 1}`, group: "lights", params: { type: "bar", label: `LX${index + 1}`, length: d.width, height: d.height }, position: { x: 0, y: d.height, z: d.z }, size: { width: d.width, depth: 0.1, height: 0.1 } });
};
const seating = (b: typeof bounds, over: Partial<SceneObject> = {}) => {
  const size = seatingBlockSize(seats);
  return thing("seating_block", { name: "Seating A", params: seats, size, position: { x: 0, y: size.height / 2, z: b.depth / 2 + 1 + size.depth / 2 }, ...over });
};
const scene = (b: typeof bounds, objects: SceneObject[]) => ({ id: "s", projectId: "p", title: "t", discipline: "stage", revision: 1, settings: {}, bounds: b, objects }) as Scene;

describe("the playing area", () => {
  it.each([[{ width: 3, depth: 2, height: 2 }], [bounds], [{ width: 60, depth: 40, height: 25 }]])("fits the default bars and names default seating in %j", (b) => {
    const bars = [0, 1, 2].map((i) => bar(b, i));
    expect(envelopeExceptions(scene(b, bars))).toEqual([]);
    expect(new Set(bars.map((o) => o.position.z)).size).toBe(3);
    const s = scene(b, [...bars, seating(b)]);
    expect(validateScene(s)).toEqual([]);
    // 1 m gap, then 8 rows at 0.9 m.
    expect(envelopeException(s, seating(b))!.past.find((p) => p.side === "in front")!.by).toBeCloseTo(8.2, 9);
    const result = sightlines(s.objects, stageSettings(s), { spacing: 1 });
    expect(result.seats).toHaveLength(96);
  });

  it("measures a turned block as an independent matrix does", () => {
    const o = seating(bounds, { rotation: { x: 0, y: 30, z: 0 }, position: { x: 5, y: 1.275, z: 9 } });
    const m = new Matrix4().makeRotationFromEuler(new Euler(0, Math.PI / 6, 0, "ZYX")).setPosition(5, 1.275, 9);
    const box = new Box3(new Vector3(-o.size.width / 2, -o.size.height / 2, -o.size.depth / 2), new Vector3(o.size.width / 2, o.size.height / 2, o.size.depth / 2)).applyMatrix4(m);
    const past = Object.fromEntries(envelopeException({ bounds }, o)!.past.map((p) => [p.side, p.by]));
    expect(past["in front"]).toBeCloseTo(box.max.z - 4, 9);
    expect(past["to the right"]).toBeCloseTo(box.max.x - 6, 9);
    // The highest eye of the rake is inside the block's own box.
    expect(Math.max(...deriveSeats(seating(bounds)).map((x) => x.eye.y))).toBeCloseTo(seating(bounds).size.height, 9);
  });

  it("counts the fixture's body, not only its centre", () => {
    const lx = thing("fixture", { name: "P1", position: { x: 5.9, y: 3.9, z: 0 }, size: { width: 0.3, depth: 0.3, height: 0.4 } });
    expect(exceptionList([envelopeException({ bounds }, lx)!], "metric")).toBe("P1 (0.10 m above, 50.00 mm to the right)");
    expect(envelopeStatus({ bounds }, lx, "imperial")).toContain("Outside the playing area: 0' 3 7/8\" above, 0' 2\" to the right.");
  });

  it("keeps the rule for scenery, and says which kinds may be outside", () => {
    const far = thing("box", { position: { x: 20, y: 0.5, z: 0 } });
    expect(envelopeStatus({ bounds }, far, "metric")).toBeNull();
    expect(validateScene(scene(bounds, [far]))[0].message).toContain("Only audience seating, lighting positions and fixtures may sit outside it");
    expect(validateScene({ ...scene(bounds, [far]), discipline: "game" })[0].message).toBe("Object lies outside the footprint or height");
  });

  it("ignores hidden objects in the package note, and claims nothing about the venue", () => {
    expect(envelopeWarning(scene(bounds, [seating(bounds, { visible: false })]), "metric")).toBeNull();
    expect(envelopeWarning(scene(bounds, [seating(bounds)]), "metric")).toBe(
      "The scene size, 12.0 m × 8.0 m × 4.0 m, is the playing area, not the venue. Outside it: Seating A (8.20 m in front). Check them against the real venue; nothing here checks venue fit or rigging.");
  });
});

describe("Stage pack preflight", () => {
  let user: TestUser, saved: Scene;
  beforeEach(async () => {
    await resetDatabase();
    user = await registerUser("envelope@example.test");
    saved = await createScene(user, { bounds });
  });
  const notes = async (kind: string) => ((await (await requestAs(user, `/api/scenes/${saved.id}/exports/plan`, json("POST", { kind }))).json()) as { warnings: string[] }).warnings.filter((w) => w.includes("playing area"));

  it("gives the saved scene's exceptions before export, and only in the Stage pack", async () => {
    const strip = ({ provenance: _p, ...o }: SceneObject): SceneObjectInput => o;
    const high = bar(bounds);
    const res = await edit(user, saved.id, [
      { type: "add", object: strip({ ...high, params: { ...high.params, height: 6 }, position: { ...high.position, y: 6 } }) },
      { type: "add", object: strip(seating(bounds)) },
    ]);
    expect(res.status).toBe(200);
    const reloaded = await getScene(user, saved.id);
    expect(reloaded.bounds).toEqual(bounds);
    expect(await notes("stage")).toEqual([envelopeWarning(reloaded, "metric")]);
    expect((await notes("stage"))[0]).toContain("LX 1 (2.05 m above), Seating A (8.20 m in front)");
    expect(await notes("engine")).toEqual([]);
  });
});
