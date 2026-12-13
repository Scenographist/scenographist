/**
 * Calibrated reconstruction and integration readiness (#31, Dec 12 items
 * 72–90). Synthetic masks rendered from authored boxes; local adapters for
 * S05's released take inputs and S07's job contract. No model, GPU or photo.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import {
  correctScale,
  fitAll,
  fuseViews,
  renderMask,
  toHostObjects,
  worldBounds,
  type Camera,
  type FittedBox,
  type TargetBox,
} from "../../shared/reconstruction/fit";
import { admitInput, matchObjects, poseResiduals, runRecord, sha256Hex, toAgentAssignment } from "../../shared/reconstruction/evidence";
import { deriveInput, executeLocally, fitOutput, packMasks, planFitApplication, takeInputsFromPublication, worldLayoutObjects } from "../../shared/reconstruction/integration";
import { canonicalJson, sealPublication, type PublicationManifest } from "../../shared/export/take-publication";
import type { Assignment } from "../../native/agent/protocol";
import { hostOutputSchema, hostToLayout } from "../services/sam3d";
import { applyLayoutOps, layoutAddOp } from "../services/imageLayout";

const K = { width: 800, height: 600, fx: 600, fy: 600, cx: 400, cy: 300 };
const cam = (x: number, y = 1.2, scale?: "known" | "unknown"): Camera => ({ intrinsics: K, extrinsics: { position: { x, y, z: 2 }, pitchDeg: 0 }, ...(scale ? { scale } : {}) });
const A = cam(0), B = cam(1.5);
/** Asymmetric calibration block (1.2 × 0.5 × 0.8 m) and a plinth seen square-on from A. */
const twoView: TargetBox[] = [
  { id: "plinth", label: "plinth", centre: { x: 0, z: -3.5 }, size: { width: 0.5, depth: 0.5, height: 1.0 }, yawDeg: 0 },
  { id: "cal-block", label: "calibration block", centre: { x: -2.2, z: -6 }, size: { width: 1.2, depth: 0.5, height: 0.8 }, yawDeg: 0 },
];
const room: TargetBox[] = [
  { id: "cabinet", label: "cabinet", centre: { x: -1.5, z: -4 }, size: { width: 1, depth: 0.6, height: 2 }, yawDeg: 0 },
  { id: "crate", label: "crate", centre: { x: 1.3, z: -3 }, size: { width: 0.8, depth: 0.8, height: 0.8 }, yawDeg: 0 },
  { id: "column", label: "column", centre: { x: 0, z: -6 }, size: { width: 0.4, depth: 0.4, height: 3 }, yawDeg: 0 },
];
const fitOf = (c: Camera, targets: TargetBox[], render: Camera = c) => fitAll(c, targets.map((t) => renderMask(render, t))).fitted;
const byId = (f: FittedBox[]) => Object.fromEntries(f.map((x) => [x.sourceId, x]));

describe("calibrated reconstruction (items 71–80)", () => {
  it("72: a second calibrated view measures what the first cannot, and recovers asymmetric known geometry", () => {
    const a = byId(fitOf(A, twoView)), b = byId(fitOf(B, twoView));
    expect(a.plinth.depth.measured).toBe(false); // square-on from A
    expect(b.plinth.depth.measured).toBe(true);
    const { fused, inconsistent } = fuseViews([{ name: "A", fit: Object.values(a) }, { name: "B", fit: Object.values(b) }]);
    expect(inconsistent).toEqual([]);
    const f = byId(fused);
    expect(f.plinth.depth).toMatchObject({ measured: true });
    expect(Math.abs(f.plinth.depth.value - 0.5)).toBeLessThan(0.02);
    expect(f.plinth.review.some((r) => r.startsWith("depth:"))).toBe(false);
    // Width and depth are not swapped: 1.2 m across, 0.5 m deep.
    expect(Math.abs(f["cal-block"].width.value - 1.2)).toBeLessThan(0.02);
    expect(Math.abs(f["cal-block"].depth.value - 0.5)).toBeLessThan(0.05);
    expect(f["cal-block"].width.value - f["cal-block"].depth.value).toBeGreaterThan(0.6);
  });

  it("73: inconsistent camera poses are reported, never averaged or extrapolated", () => {
    const a = fitOf(A, twoView);
    // B's photo was taken at 1.2 m, but its pose says 1.4 m.
    const wrongPose = fitOf(cam(1.5, 1.4), twoView, B);
    const { fused, inconsistent } = fuseViews([{ name: "A", fit: a }, { name: "B", fit: wrongPose }]);
    expect(inconsistent.map((i) => i.what)).toEqual(expect.arrayContaining(["front z", "width"]));
    for (const f of fused) {
      expect([f.width.measured, f.depth.measured, f.height.measured]).toEqual([false, false, false]);
      expect(f.review[0]).toMatch(/^views disagree on .*check each camera's pose; nothing is measured$/);
      // Keeps the first view's values, not a blend of the two.
      expect(f.width.value).toBe(byId(a)[f.sourceId].width.value);
    }
    const w = inconsistent.find((i) => i.sourceId === "cal-block" && i.what === "width")!;
    expect(w.values.B / w.values.A).toBeCloseTo(1.4 / 1.2, 1);
  });

  it("74 and 76: overlapping detections keep their own ids; hidden ground contacts are not used or claimed", () => {
    const front: TargetBox = { id: "plinth-front", label: "plinth", centre: { x: 0.2, z: -3 }, size: { width: 0.6, depth: 0.6, height: 1.0 }, yawDeg: 0 };
    const back: TargetBox = { id: "plinth-back", label: "plinth", centre: { x: 0.6, z: -5 }, size: { width: 1.0, depth: 0.6, height: 1.6 }, yawDeg: 0 };
    const { fitted, unfitted } = fitAll(A, [renderMask(A, front), renderMask(A, back)]);
    expect(unfitted).toEqual([]);
    expect(fitted.map((f) => f.sourceId)).toEqual(["plinth-front", "plinth-back"]);
    const f = byId(fitted);
    expect(f["plinth-front"]).toMatchObject({ hiddenContacts: 0, width: { measured: true } });
    expect(f["plinth-back"].hiddenContacts).toBeGreaterThan(0);
    expect([f["plinth-back"].width.measured, f["plinth-back"].depth.measured, f["plinth-back"].height.measured]).toEqual([false, false, false]);
    expect(f["plinth-back"].review).toContainEqual(expect.stringMatching(/^contacts: \d+ of \d+ ground-contact columns are hidden/));
    // Fitted alone (no occluder), the same mask would wrongly claim a measured width.
    expect(fitAll(A, [renderMask(A, back)]).fitted[0].hiddenContacts).toBe(0);
  });

  it("75: with no known scale nothing is measured; a stated true length makes observed sizes measured", () => {
    const unknown = cam(0, 1.2, "unknown");
    const rel = fitOf(unknown, room, A);
    for (const f of rel) {
      expect([f.width.measured, f.depth.measured, f.height.measured]).toEqual([false, false, false]);
      expect(f.review).toContain("scale: camera height is not a known length; sizes are relative until one true length is stated");
    }
    expect(byId(rel).cabinet.width.scaleOnly).toBe(true);
    expect(byId(rel).column.depth.scaleOnly).toBeUndefined(); // never observed: stays an estimate
    const { fitted } = correctScale(unknown, rel, { sourceId: "cabinet", axis: "height", metres: 2 });
    const c = byId(fitted);
    expect(c.cabinet.width).toEqual({ value: expect.any(Number), measured: true });
    expect(c.column.depth.measured).toBe(false);
    expect(fitted.every((f) => !f.review.some((r) => r.startsWith("scale:")))).toBe(true);
  });

  it("77: an explicit scale adjustment corrects spacing between objects, not just sizes", () => {
    // The pose said 1.0 m; the camera was really at 1.2 m, so every distance reads 1/1.2 short.
    const low = cam(0, 1.0);
    const wrong = fitOf(low, room, A);
    const gap = (f: FittedBox[], a: string, b: string) => Math.hypot(byId(f)[a].centre.x - byId(f)[b].centre.x, byId(f)[a].centre.z + byId(f)[a].depth.value / 2 - (byId(f)[b].centre.z + byId(f)[b].depth.value / 2));
    const trueGap = Math.hypot(-1.5 - 1.3, -3.7 - -2.6);
    expect(Math.abs(gap(wrong, "cabinet", "crate") - trueGap)).toBeGreaterThan(0.3);
    const { fitted, scale } = correctScale(low, wrong, { sourceId: "cabinet", axis: "width", metres: 1 });
    expect(scale).toBeCloseTo(1.2, 1);
    expect(Math.abs(gap(fitted, "cabinet", "crate") - trueGap)).toBeLessThan(0.05);
    expect(fitted.map((f) => f.sourceId)).toEqual(wrong.map((f) => f.sourceId));
  });

  it("78: reads back bounds in declared world units, through the host contract and layout path", () => {
    const fit = fitOf(A, room);
    const bounds = worldBounds(fit)!;
    expect(bounds.units).toBe("metres");
    expect(bounds.min.x).toBeCloseTo(-2, 1);
    expect(bounds.max.x).toBeCloseTo(1.7, 1);
    expect(bounds.max.y).toBeCloseTo(3, 1);
    const span = (ops: ReturnType<typeof applyLayoutOps>) => {
      const xs = ops.flatMap((o) => (o.type === "add" ? [o.object.position.x - o.object.size.width / 2, o.object.position.x + o.object.size.width / 2] : []));
      return { min: Math.min(...xs), max: Math.max(...xs) };
    };
    // The host layout path keeps sizes and spacing but re-centres the footprint on the origin.
    const layout = hostToLayout(hostOutputSchema.parse({ version: 2, frame: "opencv", objects: toHostObjects(A, fit) }), "uploads/x");
    const hosted = span(applyLayoutOps("job-78", layout, layout.objects.map((o) => o.id), 1));
    expect(hosted.max - hosted.min).toBeCloseTo(bounds.max.x - bounds.min.x, 6);
    expect(hosted.min).not.toBeCloseTo(bounds.min.x, 1);
    // The world-frame layout keeps the calibrated position, in the same units.
    const world = span(worldLayoutObjects(fit).map((o, i) => layoutAddOp("job-78", o, 1, i)));
    expect(world.min).toBeCloseTo(bounds.min.x, 9);
    expect(world.max).toBeCloseTo(bounds.max.x, 9);
    expect(worldBounds([])).toBeNull();
  });

  it("80: records pose residuals separately from dimension residuals", () => {
    const m = matchObjects(fitOf(A, room), room);
    const pose = poseResiduals(m.matches);
    expect(pose.translationMetres.n).toBe(3);
    expect(pose.translationMetres.max!).toBeLessThan(0.1);
    expect(pose.angleDegrees).toEqual({ mean: 0, max: 0, n: 3 });
    const r = runRecord({ codeRevision: "1c9712e", dataDigest: "a".repeat(64), takeId: "take-1", fit: fitOf(A, room), targets: room });
    expect(Object.keys(r.metrics)).toEqual(expect.arrayContaining(["meanAbsResiduals", "poseResiduals"]));
    expect(r.metrics.poseResiduals).toEqual(pose);
    expect(r.metrics.meanAbsResiduals.depth.measured).toBe(2); // the column's depth is not a residual
  });
});

async function publication(files: { path: string; bytes: Uint8Array }[]) {
  const manifest: PublicationManifest = {
    contract: "scenographist.take-publication/v1",
    source: { system: "scenographist-take", projectId: "proj-31", sceneId: "scene-31", takeId: "take-31", takeNumber: 2, takeName: "Photo survey", sceneRevision: 9, frozenAt: "2026-12-12T09:00:00Z" },
    publisher: { service: "scenographist", endpoint: "scenographist-export" },
    frame: { units: "metres", upAxis: "Y", handedness: "right", rotation: { units: "degrees", order: "XYZ" }, size: "extents" },
    objects: [{ id: "floor", name: "Floor", kind: "platform", fidelity: "exact", position_m: { x: 0, y: 0, z: 0 }, rotation_deg: { x: 0, y: 0, z: 0 }, size_m: { width: 10, height: 0.1, depth: 10 }, materialId: null, layoutNode: 0, assetRef: null }],
    materials: [],
    files: await Promise.all(files.map(async (f) => ({ path: f.path, writer: "photo-survey", fidelity: "visual_only" as const, bytes: f.bytes.length, sha256: await sha256Hex(f.bytes) }))),
  };
  return sealPublication(manifest);
}

describe("integration readiness (items 81–89)", () => {
  const masks = room.map((t) => renderMask(A, t));
  const packed = packMasks(masks);

  it("81: adapts S05's released take publication v1 as the input port; unverified until A2 says so", async () => {
    const pub = await publication([{ path: "masks.bin", bytes: packed.bytes }]);
    const quarantined = takeInputsFromPublication(pub);
    expect(await admitInput(quarantined, "masks.bin", packed.bytes)).toEqual({ ok: false, reason: "masks.bin is quarantined" });
    const take = takeInputsFromPublication(pub, ["masks.bin"]);
    expect(take).toMatchObject({ takeId: "take-31", projectId: "proj-31", sceneRevision: 9, contentDigest: pub.digest, publicationId: pub.publicationId });
    expect(await admitInput(take, "masks.bin", packed.bytes)).toMatchObject({ ok: true });
    const tampered = packed.bytes.slice();
    tampered[0] ^= 1;
    expect(await admitInput(take, "masks.bin", tampered)).toEqual({ ok: false, reason: "masks.bin digest differs from the take" });
    expect(await admitInput(take, "photo.jpg", packed.bytes)).toEqual({ ok: false, reason: "photo.jpg is not in take take-31" });
  });

  it("82: bytes transformed from an admitted input keep the source digest", async () => {
    const pub = await publication([{ path: "masks.bin", bytes: packed.bytes }]);
    const take = takeInputsFromPublication(pub, ["masks.bin"]);
    const admitted = await admitInput(take, "masks.bin", packed.bytes);
    if (!admitted.ok) throw new Error(admitted.reason);
    const crop = masks[0].bits.slice(0, 800 * 300);
    const derived = await deriveInput({ name: "masks.bin", digest: admitted.digest }, "first mask, top half", "cabinet-top.bin", crop);
    expect(derived).toEqual({ name: "cabinet-top.bin", transform: "first mask, top half", sourceName: "masks.bin", sourceSha256: pub.manifest.files[0].sha256, sha256: await sha256Hex(crop), bytes: 240000 });
    expect(derived.sha256).not.toBe(derived.sourceSha256);
  });

  it("83 and 84: runs the S07 assignment only through a local executor; output keeps project and take identity", async () => {
    const pub = await publication([{ path: "masks.bin", bytes: packed.bytes }]);
    const take = takeInputsFromPublication(pub, ["masks.bin"]);
    const assignment: Assignment = toAgentAssignment({
      jobId: "job-31", attemptId: "att-1", leaseExpiresAt: "2026-12-12T10:00:00Z", take, inputNames: ["masks.bin"], urlFor: (n) => `local://${n}`, camera: A,
      params: { masks: packed.meta, maskInput: "masks.bin", projectId: take.projectId, sceneRevision: take.sceneRevision },
    });
    const { result, files } = await executeLocally(assignment, (n) => (n === "masks.bin" ? packed.bytes : undefined));
    expect(result).toMatchObject({ jobId: "job-31", attemptId: "att-1", status: "succeeded" });
    const out = JSON.parse(new TextDecoder().decode(files["fit.json"]));
    expect(result.outputs).toEqual([{ name: "fit.json", bytes: files["fit.json"].length, sha256: await sha256Hex(files["fit.json"]) }]);
    expect(out).toMatchObject({ schema: "scenographist.reconstruction-fit/v1", units: "metres", projectId: "proj-31", takeId: "take-31", takeDigest: pub.digest, sceneRevision: 9 });
    expect(out.objects.map((o: { ref: string }) => o.ref)).toEqual(["proj-31/take-31/cabinet", "proj-31/take-31/crate", "proj-31/take-31/column"]);
    expect(out.inputs).toEqual([{ name: "masks.bin", sha256: pub.manifest.files[0].sha256 }]);
    // A changed input fails at the inputs-verified step, before any fit.
    const bad = await executeLocally(assignment, () => new Uint8Array(packed.bytes.length));
    expect(bad.result).toEqual({ jobId: "job-31", attemptId: "att-1", status: "failed", outputs: [], reason: "masks.bin does not match its digest" });
  });

  it("85: missing segmentation confidence stays unavailable; a given one is carried, never defaulted", () => {
    const none = fitOf(A, room);
    for (const f of none) expect(f.confidence).toEqual({ state: "unavailable", reason: "the segmenter gave no confidence for this mask" });
    const given = fitAll(A, [{ ...renderMask(A, room[0]), confidence: 0.82 }, renderMask(A, room[1])]).fitted;
    expect(given.map((f) => f.confidence)).toEqual([{ state: "available", value: 0.82 }, { state: "unavailable", reason: "the segmenter gave no confidence for this mask" }]);
    expect(() => fitAll(A, [{ ...renderMask(A, room[0]), confidence: 1.5 }])).toThrow(/confidence must be in \[0, 1\]/);
    const out = fitOutput({ projectId: "p", takeId: "t", takeDigest: "d", sceneRevision: 1, inputs: [] }, none);
    expect(JSON.stringify(out)).not.toMatch(/"confidence":\{"state":"available"/);
  });
});

describe("applying a fit to an authored scene (items 86–88)", () => {
  let user: TestUser, sceneId: string;
  beforeEach(async () => {
    await resetDatabase();
    user = await registerUser("reconstruction-31@example.test");
    sceneId = (await createScene(user)).id;
    // An authored cabinet already stands where the photo's cabinet is.
    expect((await edit(user, sceneId, [{ type: "add", object: primitive("box", "authored-cabinet", { name: "Cabinet (authored)", position: { x: -1.5, y: 1, z: -4 }, size: { width: 1, depth: 0.6, height: 2 }, notes: "Built to drawing D-12", material: null }) }])).status).toBe(200);
  });
  const layoutOps = () => worldLayoutObjects(fitOf(A, room)).map((o, i) => layoutAddOp("job-86", o, 1, i));

  it("86: a fitted object never silently replaces an authored one", async () => {
    const scene = await getScene(user, sceneId);
    const plan = planFitApplication(scene, layoutOps());
    expect(plan.conflicts).toEqual([{ fitId: expect.stringContaining("cabinet"), authoredId: "authored-cabinet", reason: "overlaps authored authored-cabinet; kept the authored object" }]);
    expect(plan.ops.map((o) => (o.type === "add" ? o.object.role : o.type))).toEqual(["crate", "column"]);
    const res = await edit(user, sceneId, plan.ops);
    expect(res.status, await res.clone().text()).toBe(200);
    const after = await getScene(user, sceneId);
    expect(after.objects.find((o) => o.id === "authored-cabinet")).toMatchObject({ name: "Cabinet (authored)", notes: "Built to drawing D-12", position: { x: -1.5, y: 1, z: -4 } });
    // Applying the same fit again adds nothing twice.
    expect(planFitApplication(after, layoutOps()).ops).toEqual([]);
  });

  it("87: an explicit override maps the fit onto the authored object through move and resize", async () => {
    const scene = await getScene(user, sceneId);
    const cabinetFit = layoutOps().find((o) => o.type === "add" && o.object.role === "cabinet")!;
    const fitId = cabinetFit.type === "add" ? cabinetFit.object.id : "";
    const plan = planFitApplication(scene, layoutOps(), { replace: { [fitId]: "authored-cabinet" } });
    expect(plan.overridden).toEqual([{ fitId, authoredId: "authored-cabinet" }]);
    expect(plan.ops.filter((o) => o.type !== "add").map((o) => [o.type, "id" in o ? o.id : null])).toEqual([["move", "authored-cabinet"], ["resize", "authored-cabinet"]]);
    expect((await edit(user, sceneId, plan.ops)).status).toBe(200);
    const cab = (await getScene(user, sceneId)).objects.find((o) => o.id === "authored-cabinet")!;
    expect(cab).toMatchObject({ name: "Cabinet (authored)", notes: "Built to drawing D-12" });
    expect(Math.abs(cab.size.width - 1)).toBeLessThan(0.03);
    expect(planFitApplication(scene, layoutOps(), { replace: { [fitId]: "nowhere" } }).conflicts[0].reason).toBe("override names nowhere, which is not in the scene");
  });

  it("88: a stale revision is refused and the local scale correction survives for the retry", async () => {
    const before = await getScene(user, sceneId);
    const corrected = correctScale(A, fitOf(cam(0, 1.0), room, A), { sourceId: "cabinet", axis: "width", metres: 1 }).fitted;
    const toOps = (fit: FittedBox[]) => worldLayoutObjects(fit).map((o, i) => layoutAddOp("job-88", o, 1, i));
    const plan = planFitApplication(before, toOps(corrected));
    // Someone else edits first.
    expect((await edit(user, sceneId, [{ type: "add", object: primitive("box", "lectern", { position: { x: 5, y: 0.5, z: 5 } }) }])).status).toBe(200);
    const stale = await requestAs(user, `/api/scenes/${sceneId}/ops`, json("POST", { baseRevision: before.revision, ops: plan.ops }));
    expect(stale.status).toBe(409);
    const snapshot = JSON.stringify(corrected);
    expect(JSON.stringify(corrected)).toBe(snapshot);
    const now = await getScene(user, sceneId);
    const retry = planFitApplication(now, toOps(corrected));
    expect(retry.ops).toEqual(plan.ops);
    expect((await requestAs(user, `/api/scenes/${sceneId}/ops`, json("POST", { baseRevision: now.revision, ops: retry.ops }))).status).toBe(200);
    const crate = (await getScene(user, sceneId)).objects.find((o) => o.role === "crate")!;
    expect(Math.abs(crate.size.width - 0.8)).toBeLessThan(0.05); // the corrected size, not the 1.0 m-camera one
  });
});

describe("reproducibility and benchmark gaps (items 89–90)", () => {
  it("89: the same code, data and inputs give the same record, byte for byte", async () => {
    const data = await sha256Hex(packMasks(room.map((t) => renderMask(A, t))).bytes);
    const rec = () => runRecord({ codeRevision: "1c9712e", dataDigest: data, takeId: "take-31", fit: fitOf(A, room), targets: room });
    expect(canonicalJson(rec())).toBe(canonicalJson(rec()));
    const digest = async () => sha256Hex(new TextEncoder().encode(canonicalJson(rec())));
    expect(await digest()).toBe(await digest());
    expect(rec()).toMatchObject({ codeRevision: "1c9712e", algorithm: "ground-contact-box/1", dataDigest: data, gpuMemoryBytes: null, runtimeMs: null });
  });

  it("90: lists what a GPU benchmark still needs and measures none of it", () => {
    const r = runRecord({ codeRevision: "1c9712e", dataDigest: "b".repeat(64), takeId: "t", fit: [], targets: room });
    expect(r.physicalBenchmark.status).toBe("outstanding");
    expect(r.physicalBenchmark.requires).toEqual(expect.arrayContaining([expect.stringContaining("#150"), expect.stringContaining("CPU run of this native fit")]));
    expect(r.hardware.status).toBe("not-measured");
  });
});
