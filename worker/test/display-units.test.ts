// Display units are a shared scene setting (#839): what a change does and does not touch.
import { beforeEach, expect, it } from "vitest";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { defaultArchSettings } from "../../shared/lens/arch/schema";
import { displayUnitsFor } from "../../shared/units";
import type { Take } from "../../shared/takes";
import type { Scene, SceneLog, SceneOp } from "../../shared/scene";

let user: TestUser, scene: Scene;
const units = (value: "metric" | "imperial"): SceneOp => ({ type: "set scene setting", key: "lens-arch", value: { ...defaultArchSettings, units: value } });
const post = (baseRevision: number, ops: SceneOp[]) => requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", { baseRevision, ops }));
beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("units@example.test");
  scene = await createScene(user);
  // Values with no short binary form, so any conversion or rounding would show.
  await edit(user, scene.id, [{ type: "add", object: primitive("platform", "riser", { position: { x: 1 / 3, y: 0.5, z: -0.1 }, size: { width: 3.8, depth: 2.9999999999999996, height: 1 } }) }]);
});

it("changes only the setting, one revision each way, and says so in the history", async () => {
  const before = await getScene(user, scene.id);
  await edit(user, scene.id, [units("imperial")]);
  const imperial = await getScene(user, scene.id);
  expect(displayUnitsFor(imperial)).toBe("imperial");
  await edit(user, scene.id, [units("metric")]);
  const after = await getScene(user, scene.id);
  expect(displayUnitsFor(after)).toBe("metric");
  expect([imperial.revision, after.revision]).toEqual([before.revision + 1, before.revision + 2]);
  expect(JSON.stringify([imperial.objects, imperial.bounds])).toBe(JSON.stringify([before.objects, before.bounds]));
  expect(JSON.stringify([after.objects, after.bounds])).toBe(JSON.stringify([before.objects, before.bounds]));
  const log = (await (await requestAs(user, `/api/scenes/${scene.id}/ops?since=${before.revision}`)).json()) as SceneLog[];
  expect(log.map((e) => [e.userId, e.ops.map((op) => op.type)])).toEqual([[user.id, ["set scene setting"]], [user.id, ["set scene setting"]]]);
});

it("refuses a unit change and a geometry edit from the same revision, keeping the first", async () => {
  const { revision } = await getScene(user, scene.id);
  const move: SceneOp = { type: "move", id: "riser", position: { x: 2, y: 0.5, z: 0 } };
  const statuses = (await Promise.all([post(revision, [units("imperial")]), post(revision, [move])])).map((r) => r.status);
  expect([...statuses].sort()).toEqual([200, 409]);
  const now = await getScene(user, scene.id);
  expect(now.revision).toBe(revision + 1);
  expect([displayUnitsFor(now) === "imperial", now.objects[0].position.x === 2]).toEqual([statuses[0] === 200, statuses[1] === 200]);
});

it("keeps a saved take in the units it was saved with, and restoring it brings them back", async () => {
  const saved = (await (await requestAs(user, `/api/scenes/${scene.id}/takes`, json("POST", {}))).json()) as Take;
  await edit(user, scene.id, [units("imperial")]);
  const frozen = (await (await requestAs(user, `/api/takes/${saved.id}`)).json()) as Take;
  expect(displayUnitsFor(frozen.snapshot!)).toBe("metric");
  const restored = await requestAs(user, `/api/takes/${saved.id}/restore`, json("POST", {}));
  expect(restored.status).toBe(200);
  expect(displayUnitsFor(await getScene(user, scene.id))).toBe("metric");
});
