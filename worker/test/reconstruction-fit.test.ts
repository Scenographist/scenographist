/**
 * Native offline fit from one calibrated photo (#31). Synthetic masks
 * rendered from authored boxes; no model, no GPU, no photo. Local fit
 * evidence only: the physical benchmark is outstanding.
 */
import { describe, expect, it } from "vitest";
import {
  correctScale,
  fitAll,
  fitMask,
  groundPoint,
  intrinsicsSchema,
  project,
  renderMask,
  supportPoints,
  toHostObjects,
  type Camera,
  type FittedBox,
  type TargetBox,
} from "../../shared/reconstruction/fit";
import { admitInput, matchObjects, meanAbsResiduals, runRecord, sha256Hex, stubTake, toAgentAssignment } from "../../shared/reconstruction/evidence";
import { hostOutputSchema, hostToLayout } from "../services/sam3d";
import { applyLayoutOps, layoutObjectId } from "../services/imageLayout";

const camera: Camera = { intrinsics: { width: 800, height: 600, fx: 600, fy: 600, cx: 400, cy: 300 }, extrinsics: { position: { x: 0, y: 1.2, z: 2 }, pitchDeg: 0 } };
const targets: TargetBox[] = [
  { id: "cabinet", label: "cabinet", centre: { x: -1.5, z: -4 }, size: { width: 1, depth: 0.6, height: 2 }, yawDeg: 0 },
  { id: "crate", label: "crate", centre: { x: 1.3, z: -3 }, size: { width: 0.8, depth: 0.8, height: 0.8 }, yawDeg: 0 },
  { id: "column", label: "column", centre: { x: 0, z: -6 }, size: { width: 0.4, depth: 0.4, height: 3 }, yawDeg: 0 },
  // Labelled in the authored scene, but no mask was produced for it.
  { id: "lamp", label: "lamp", centre: { x: 2.5, z: -6 }, size: { width: 0.4, depth: 0.4, height: 1.6 }, yawDeg: 0 },
];
const masks = targets.slice(0, 3).map((t) => renderMask(camera, t));
const fit = () => fitAll(camera, masks).fitted;
const byId = (f: FittedBox[]) => Object.fromEntries(f.map((x) => [x.sourceId, x]));
const maskBytes = () => {
  const out = new Uint8Array(masks.length * 800 * 600);
  masks.forEach((m, i) => out.set(m.bits, i * 800 * 600));
  return out;
};

describe("calibration", () => {
  it("accepts a plausible camera and refuses a focal length in millimetres or a centre outside the image", () => {
    expect(intrinsicsSchema.safeParse(camera.intrinsics).success).toBe(true);
    expect(intrinsicsSchema.safeParse({ ...camera.intrinsics, fx: 35 }).success).toBe(false);
    expect(intrinsicsSchema.safeParse({ ...camera.intrinsics, cy: 900 }).success).toBe(false);
    expect(intrinsicsSchema.safeParse({ ...camera.intrinsics, width: 8.5 }).success).toBe(false);
    expect(() => fitMask({ ...camera, extrinsics: { ...camera.extrinsics, pitchDeg: 10 } }, masks[0])).toThrow(/level camera/);
  });

  it("projects known targets and brings a ground pixel back to the same ground point", () => {
    const p = project(camera, [-1, 0, -3.7])!;
    const back = groundPoint(camera, p[0], p[1])!;
    expect(back[0]).toBeCloseTo(-1, 9);
    expect(back[2]).toBeCloseTo(-3.7, 9);
    expect(groundPoint(camera, 400, 200)).toBeNull(); // above the horizon
  });

  it("refuses a mask that is not binary or not the image's size", () => {
    expect(() => fitMask(camera, { ...masks[0], bits: masks[0].bits.map((b) => b * 2) })).toThrow(/not binary/);
    expect(() => fitMask(camera, { ...masks[0], width: 640 })).toThrow(/is 640x600/);
  });
});

describe("fit", () => {
  it("extracts ground contacts from each labelled mask, all on the ground plane", () => {
    const pts = supportPoints(camera, masks[0]);
    expect(pts.length).toBeGreaterThan(50);
    for (const p of pts) expect(p.ground[1]).toBe(0);
  });

  it("estimates editable boxes within a few centimetres where one view can measure", () => {
    const f = byId(fit());
    expect(f.cabinet.width).toMatchObject({ measured: true });
    expect(Math.abs(f.cabinet.width.value - 1)).toBeLessThan(0.03);
    expect(Math.abs(f.cabinet.depth.value - 0.6)).toBeLessThan(0.06);
    expect(Math.abs(f.cabinet.height.value - 2)).toBeLessThan(0.01);
    expect(Math.abs(f.column.height.value - 3)).toBeLessThan(0.02);
    for (const b of fit()) expect(b.provenance).toBe("visual only");
  });

  it("flags depth seen square-on and height seen from above for manual review, never as measured", () => {
    const f = byId(fit());
    expect(f.column.depth).toEqual({ value: 0.5, measured: false });
    expect(f.column.review).toEqual(["depth: no side face visible from this camera"]);
    expect(f.crate.height.measured).toBe(false);
    expect(f.crate.review[0]).toMatch(/^height: camera above/);
    expect(f.cabinet.review).toEqual([]);
  });

  it("keeps unmeasured geometry visual-only and flagged after saving and reopening", () => {
    const reopened = JSON.parse(JSON.stringify(fit())) as FittedBox[];
    expect(reopened).toEqual(fit());
    const col = byId(reopened).column;
    expect(col).toMatchObject({ provenance: "visual only", depth: { measured: false } });
    expect(col.review.length).toBe(1);
  });

  it("corrects scale from one known length without changing any id or measured flag", () => {
    // The camera height was entered as 1.0 m; it is really 1.2 m.
    const wrong: Camera = { ...camera, extrinsics: { ...camera.extrinsics, position: { ...camera.extrinsics.position, y: 1 } } };
    const before = fitAll(wrong, masks).fitted;
    const { scale, fitted } = correctScale(wrong, before, { sourceId: "cabinet", axis: "height", metres: 2 });
    expect(scale).toBeCloseTo(1.2, 3);
    expect(fitted.map((f) => [f.sourceId, f.width.measured, f.depth.measured, f.height.measured])).toEqual(before.map((f) => [f.sourceId, f.width.measured, f.depth.measured, f.height.measured]));
    expect(() => correctScale(wrong, before, { sourceId: "column", axis: "depth", metres: 0.4 })).toThrow(/not measured/);
    // Residuals by source id over measured dimensions only.
    const truth = Object.fromEntries(targets.map((t) => [t.id, t.size]));
    const err = (f: FittedBox[]) => f.flatMap((b) => (["width", "depth", "height"] as const).filter((a) => b[a].measured).map((a) => Math.abs(b[a].value - truth[b.sourceId][a])));
    const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
    expect(mean(err(before))).toBeGreaterThan(0.1);
    expect(mean(err(fitted))).toBeLessThan(0.03);
    // The wrong scale also moves objects far enough to break matching; the correction restores it.
    expect(matchObjects(before, targets).recall).toBeLessThan(0.75);
    const post = matchObjects(fitted, targets);
    expect(post.recall).toBe(0.75);
    expect(meanAbsResiduals(post.matches).height).toEqual({ mean: 0, measured: 2 });
  });

  it("keeps the same source ids, and the same scene object ids, across refits", () => {
    const again = fitAll(camera, [...masks].reverse()).fitted;
    expect(again.map((f) => f.sourceId).sort()).toEqual(fit().map((f) => f.sourceId).sort());
    expect(layoutObjectId("job-123", "cabinet")).toBe(layoutObjectId("job-123", byId(again).cabinet.sourceId));
    expect(() => fitAll(camera, [masks[0], masks[0]])).toThrow(/Duplicate mask id/);
  });

  it("reuses the host pose contract and the existing layout path", () => {
    const output = hostOutputSchema.parse({ version: 2, frame: "opencv", objects: toHostObjects(camera, fit()) });
    const layout = hostToLayout(output, "users/u/layout/job-123/");
    const f = byId(fit()), l = Object.fromEntries(layout.objects.map((o) => [o.id, o]));
    // The layout re-centres the footprint; relative placement and sizes survive.
    expect(l.cabinet.centre.x - l.crate.centre.x).toBeCloseTo(f.cabinet.centre.x - f.crate.centre.x, 9);
    expect(l.cabinet.centre.z - l.crate.centre.z).toBeCloseTo(f.cabinet.centre.z - f.crate.centre.z, 9);
    expect(l.column.size.height).toBeCloseTo(f.column.height.value, 9);
    const ops = applyLayoutOps("job-123", layout, ["cabinet"]);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({ type: "add", object: { id: layoutObjectId("job-123", "cabinet"), status: "draft" } });
  });
});

describe("evidence", () => {
  it("admits a released input only through the take stub, and refuses a digest that differs", async () => {
    const bytes = maskBytes(), digest = await sha256Hex(bytes);
    const take = stubTake("take-synthetic-1", "f".repeat(64), [
      { name: "masks.bin", sha256: digest, bytes: bytes.length, verification: "verified" },
      { name: "photo.jpg", sha256: "0".repeat(64), bytes: 10, verification: "quarantined" },
    ]);
    expect(await admitInput(take, "masks.bin", bytes)).toEqual({ ok: true, digest });
    const tampered = bytes.slice();
    tampered[0] ^= 1;
    expect(await admitInput(take, "masks.bin", tampered)).toEqual({ ok: false, reason: "masks.bin digest differs from the take" });
    expect(await admitInput(take, "photo.jpg", new Uint8Array(10))).toEqual({ ok: false, reason: "photo.jpg is quarantined" });
    expect(await admitInput(take, "other.bin", bytes)).toEqual({ ok: false, reason: "other.bin is not in take take-synthetic-1" });
  });

  it("maps the local request onto the node agent's assignment fields", async () => {
    const bytes = maskBytes(), digest = await sha256Hex(bytes);
    const take = stubTake("take-synthetic-1", "f".repeat(64), [{ name: "masks.bin", sha256: digest, bytes: bytes.length, verification: "verified" }]);
    const a = toAgentAssignment({ jobId: "job-1", attemptId: "att-1", leaseExpiresAt: "2026-12-12T00:00:00Z", take, inputNames: ["masks.bin"], urlFor: (n) => `https://example.invalid/${n}`, camera });
    expect(a).toMatchObject({
      recipe: { id: "native-calibrated-box-fit", version: "1" },
      inputs: [{ name: "masks.bin", sha256: digest, bytes: bytes.length }],
      outputs: [{ name: "fit.json", mediaType: "application/json" }],
      limits: { inputBytes: bytes.length },
      params: { takeId: "take-synthetic-1", algorithm: "ground-contact-box/1" },
    });
    expect(() => toAgentAssignment({ jobId: "j", attemptId: "a", leaseExpiresAt: "", take, inputNames: ["nope"], urlFor: String, camera })).toThrow(/not a verified input/);
  });

  it("reports a labelled object without a mask as missing and invents nothing", () => {
    const m = matchObjects(fit(), targets);
    expect(m.missing).toEqual(["lamp"]);
    expect(m.unmatched).toEqual([]);
    expect(fit().some((f) => f.label === "lamp")).toBe(false);
    expect(m.precision).toBe(1);
    expect(m.recall).toBe(0.75);
    const extra = matchObjects([...fit(), { ...fit()[0], sourceId: "ghost", label: "ghost" }], targets);
    expect(extra.unmatched).toEqual(["ghost"]);
    expect(extra.precision).toBe(0.75);
  });

  it("computes translation and angular errors per matched object", () => {
    const m = matchObjects(fit(), targets);
    for (const x of m.matches) {
      // The column's centre rests on a default depth (0.5 m for a 0.4 m truth), so it is looser.
      expect(x.translationError).toBeLessThan(x.targetId === "column" ? 0.1 : 0.05);
      expect(x.angularErrorDeg).toBe(0);
    }
    const turned = matchObjects(fit(), targets.map((t) => (t.id === "crate" ? { ...t, yawDeg: 350 } : t)));
    expect(turned.matches.find((x) => x.targetId === "crate")!.angularErrorDeg).toBeCloseTo(10, 9);
    // Unmeasured dimensions carry no residual.
    expect(m.matches.find((x) => x.targetId === "column")!.residuals.depth).toBeNull();
    expect(m.matches.find((x) => x.targetId === "crate")!.residuals.height).toBeNull();
  });

  it("records code, algorithm and data revisions, leaves GPU memory and runtime unset, and keeps the physical benchmark outstanding", async () => {
    const r = runRecord({ codeRevision: "1da5aae", dataDigest: await sha256Hex(maskBytes()), takeId: "take-synthetic-1", fit: fit(), targets });
    expect(r).toMatchObject({
      evidence: "local-synthetic-fit",
      algorithm: "ground-contact-box/1",
      gpuMemoryBytes: null,
      runtimeMs: null,
      hardware: { status: "not-measured" },
      physicalBenchmark: { status: "outstanding" },
    });
    expect(r.metrics.meanAbsResiduals.depth.measured).toBe(2);
    expect(() => runRecord({ codeRevision: "main", dataDigest: "x", takeId: "t", fit: [], targets })).toThrow(/git commit/);
  });
});
