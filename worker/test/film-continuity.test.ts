import { expect, it } from "vitest";
import { filmContinuityScene, cameraParams } from "../../tests/fixtures/exports/film-continuity";
import { shotBoard } from "../../shared/lens/film/shot-board";
import { camerasUsda } from "../../shared/export/usd";
import { filmPlanShapes } from "../../shared/export/plans";
import { ledWallCentreColumns, ledWallExtent } from "../../shared/lens/film/optics";
import type { LedWallParams } from "../../shared/lens/film/schema";

it("reserves existing USDA names, preserves source labels, and draws a 0.5 m plan focus at scale", () => {
  const scene = filmContinuityScene();
  expect(Array.from(camerasUsda(scene).matchAll(/def Camera "(.*?)"/g), m => m[1])).toEqual(["Cam", "Cam_3", "Cam_2"]);
  expect(camerasUsda(scene).match(/scenographist:name = "Cam"/g)).toHaveLength(2);
  const focus = filmPlanShapes(scene).find(s => s.type === "poly" && s.width === 0.35);
  if (focus?.type !== "poly") throw new Error("Missing focus line");
  const [a, b] = focus.points;
  expect(Math.hypot(a.x - b.x, a.y - b.y) * 1000 / 50).toBeCloseTo(10, 9);
});

it("counts all 1,920 centre-line columns on the 39 and 40 degree wall case", () => {
  const scene = filmContinuityScene(), wall = scene.objects[3];
  const painted = wall.params as LedWallParams;
  expect(ledWallCentreColumns(scene.objects[0], cameraParams, wall, painted)).toEqual({ count: 1920, missed: 32, kind: "centre_line_preview" });
  const larger = { ...painted, arc: 40 };
  const extent = ledWallExtent(larger);
  expect(ledWallCentreColumns(scene.objects[0], cameraParams, { ...wall, position: { ...wall.position, z: (extent.zMin + extent.zMax) / 2 } }, larger).missed).toBe(0);
});

it("invalidates only the shots linked to a moved mark and leaves the earlier board and override intact", async () => {
  const a = filmContinuityScene();
  const old = await shotBoard(a);
  const b = structuredClone(a);
  b.revision++;
  b.objects.find(o => o.id === "mark-a")!.position.z = -3;
  const next = await shotBoard(b);
  expect(next.shots[0].dependencyDigest).not.toBe(old.shots[0].dependencyDigest);
  expect(next.shots[1].dependencyDigest).toBe(old.shots[1].dependencyDigest);
  expect(next.shots[0].optics?.focusDistance).toBe(1.25);
  expect(await shotBoard(a)).toEqual(old);
});
