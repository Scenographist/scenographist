import { env } from "cloudflare:test";
import { beforeEach, expect, it } from "vitest";
import { calibratedFootprints } from "../../shared/calibrated-layout";
import { projectFilePrefix, putProjectFile } from "../services/projectFiles";
import { calibratedPhotoPng } from "./fixtures/calibrated-photo";
import { createScene, getScene } from "./scene-fixtures";
import { json, registerUser, requestAs, resetDatabase } from "./helpers";

const anchors = {
  id: "calibrated-camera", fx: 700, fy: 700, cx: 640, cy: 360,
  position: [0, 3, 5], right: [1, 0, 0], down: [0, -0.8, 0.6], forward: [0, -0.6, -0.8],
};
const footprint = (cx: number, cz: number, width: number, depth: number, yaw: number) =>
  [[-width / 2, -depth / 2], [width / 2, -depth / 2], [width / 2, depth / 2], [-width / 2, depth / 2]]
    .map(([x, z]) => {
      const wx = cx + Math.cos(yaw) * x - Math.sin(yaw) * z;
      const wz = cz + Math.sin(yaw) * x + Math.cos(yaw) * z;
      const d = 5.8 - 0.8 * wz;
      return [640 + 700 * wx / d, 360 + 700 * (0.6 * wz - 0.6) / d];
    });

const authored = (fileId = "a".repeat(64)) => ({
  source: { fileId, width: 1280, height: 720 },
  camera: anchors,
  scale: { anchor: "authored-venue-floor", metresPerUnit: 1 },
  observations: [
    { id: "red-block", label: "Red block", maskDigest: "b".repeat(64), heightM: 1, corners: footprint(-2, -1, 2, 1.5, Math.PI / 6) },
    { id: "blue-block", label: "Blue block", maskDigest: "c".repeat(64), heightM: 1.2, corners: footprint(2, 0, 1, 1, 0) },
  ],
});

beforeEach(resetDatabase);

it("fits authored floor boxes with Y-up pose, sub-pixel residuals and deterministic mask ids", () => {
  const fixture = authored();
  const fit = calibratedFootprints(fixture);
  expect(fit).toEqual(calibratedFootprints(fixture));
  if (fit.state !== "estimated" || !fit.result) throw new Error("fixture must fit");
  expect(fit.result.objects.map(o => o.id)).toEqual(["red-block", "blue-block"]);
  const box = fit.result.objects[0];
  expect(box.size.width).toBeCloseTo(2, 8);
  expect(box.size.depth).toBeCloseTo(1.5, 8);
  expect(box.rotation.y).toBeCloseTo(-30, 8);
  expect(box.centre.x).toBeCloseTo(-2, 8);
  expect(box.centre.y).toBeCloseTo(0.5, 8);
  expect(box.centre.z).toBeCloseTo(-1, 8);
  expect(fit.fits.every(f => f.state === "estimated" && f.residualPx < 1e-7)).toBe(true);
});

it("derives scale from the floor span between two photo points", () => {
  const input = authored();
  const anchor = { anchor: "floor-span", points: input.observations[0].corners.slice(0, 2), distanceM: 2.5 };
  const fit = calibratedFootprints({ ...input, scale: anchor });
  if (fit.state !== "estimated" || !fit.result) throw new Error("anchor must fit");
  expect(fit.metresPerUnit).toBeCloseTo(1.25, 8);
  expect(fit.result.objects[0].size.width).toBeCloseTo(2.5, 8);
  expect(fit.result.objects[0].size.depth).toBeCloseTo(1.875, 8);
  expect(fit.result.objects[0].size.height).toBe(1);
  expect(fit.result.objects[0].centre.x).toBeCloseTo(-2.5, 8);
  const reversed = calibratedFootprints({ ...input, scale: { ...anchor, points: [...anchor.points].reverse() } });
  expect(reversed).toEqual(fit);
});

it("refuses anchor points outside the photo, past the horizon, or at the same position", () => {
  const input = authored();
  const [a] = input.observations[0].corners;
  for (const points of [[a, a], [a, [1280, 360]]]) {
    expect(calibratedFootprints({ ...input, scale: { anchor: "floor-span", points, distanceM: 2 } }))
      .toEqual({ state: "refused", reason: "invalid-scale-anchor" });
  }
  const camera = { ...input.camera, cy: 600 };
  expect(calibratedFootprints({ ...input, camera, scale: { anchor: "floor-span", points: [a, [640, 0]], distanceM: 2 } }))
    .toEqual({ state: "refused", reason: "invalid-scale-anchor" });
});

it("refuses unknown scale, mirrored and non-finite frames, and holds occlusion and duplicate masks", () => {
  expect(calibratedFootprints({ ...authored(), scale: null })).toEqual({ state: "refused", reason: "scale-missing" });
  expect(calibratedFootprints({ ...authored(), camera: { ...anchors, right: [-1, 0, 0] } })).toEqual({ state: "refused", reason: "invalid-camera-basis" });
  expect(calibratedFootprints({ ...authored(), camera: { ...anchors, fx: Infinity } })).toEqual({ state: "refused", reason: "invalid-input" });

  const input = authored();
  const [red, blue] = input.observations;
  const withProblems = calibratedFootprints({ ...input, observations: [
    { ...red, id: "occluded", corners: [null, ...red.corners.slice(1)] },
    blue,
    { ...blue, id: "duplicate", maskDigest: "d".repeat(64) },
    { ...red, id: "unknown-height", maskDigest: "e".repeat(64), heightM: null,
      corners: footprint(-4, -1, 2, 1.5, 0) },
  ] });
  expect(withProblems).toMatchObject({ state: "estimated", result: null, fits: [
    { reason: "occluded" }, { reason: "duplicate-mask" }, { reason: "duplicate-mask" }, { reason: "height-missing" },
  ] });
  expect(calibratedFootprints({ ...input, observations: [red, red] })).toEqual({ state: "refused", reason: "duplicate-object-id" });
});

it("requires a current preview, uses only project-owned photos and applies a subset as visual estimates", async () => {
  const owner = await registerUser("calibration-owner@example.test");
  const other = await registerUser("calibration-other@example.test");
  const scene = await createScene(owner);
  const sibling = await createScene(owner);
  const photo = await putProjectFile(env, {
    userId: owner.id, projectId: scene.projectId, name: "Synthetic footprint illustration.png",
    contentType: "image/png", bytes: Uint8Array.from(atob(calibratedPhotoPng), c => c.charCodeAt(0)),
  });
  const path = `/api/scenes/${scene.id}/calibrated-layout`;
  const fixture = authored(photo.file.id);
  const input = { ...fixture, scale: { anchor: "floor-span", points: fixture.observations[0].corners.slice(0, 2), distanceM: 2.5 } };
  expect((await requestAs(other, path + "/preview", json("POST", input))).status).toBe(404);
  expect((await requestAs(owner, `/api/scenes/${sibling.id}/calibrated-layout/preview`, json("POST", input))).status).toBe(404);
  const response = await requestAs(owner, path + "/preview", json("POST", input));
  expect(response.status).toBe(200);
  const { revision, previewDigest } = await response.json<{ revision: number; previewDigest: string }>();
  const apply = (calibration = input, baseRevision = revision) => requestAs(owner, path + "/apply", json("POST", {
    calibration, baseRevision, previewDigest, objectIds: ["red-block"],
  }));
  expect((await getScene(owner, scene.id)).objects).toEqual([]);
  expect((await apply({ ...input, scale: { ...input.scale, distanceM: 2 } })).status).toBe(409);
  expect((await apply()).status).toBe(200);
  expect((await apply()).status).toBe(409);
  const reopened = await getScene(owner, scene.id);
  expect(reopened.objects).toHaveLength(1);
  expect(reopened.objects[0]).toMatchObject({ name: "Red block", kind: "box", provenance: "visual only", asset: null });
  expect(reopened.objects[0].size.width).toBeCloseTo(2.5, 8);
  expect(reopened.objects[0].notes).toContain(photo.file.id);
  expect(await env.DB.prepare("SELECT COUNT(*) AS count FROM generation_jobs WHERE scene_id = ?").bind(scene.id).first("count")).toBe(0);
  await env.BUCKET.delete(projectFilePrefix(owner.id, scene.projectId) + photo.file.id);
  expect((await requestAs(owner, path + "/preview", json("POST", input))).status).toBe(404);
});
