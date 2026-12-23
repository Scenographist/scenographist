/**
 * Q1 (#150): the cross-session acceptance receipt. These are fixture results:
 * synthetic evidence records exercise the harness's rules. None of them is
 * acceptance of a real receiver, device or release.
 */
import { describe, expect, it } from "vitest";
import museum from "../../tests/fixtures/experience/museum.json";
import { parseDecimal, toExactString } from "../../shared/pricing/exact";
import {
  PACKAGE_TARGETS,
  Q1_TARGETS,
  canonicalJson,
  diffTakes,
  durationSeconds,
  evaluate,
  evaluateTarget,
  isPinnedLink,
  frameAt,
  framedOpeningVolume,
  matrixMarkdown,
  sampleAt,
  sha256Hex,
  type EvidenceRecord,
  type Q1Expectation,
  type Q1Target,
  type TakeSnapshot,
} from "../../shared/acceptance/q1";

const FPS = { n: 24 };
const PINNED_MUSEUM_CONTENT = "4d847aee60a938846e5c6d9d312eeb80f554ecd60a1975817befe1dd9df39887";

describe("Q1 fixture pin (#150 61–67)", () => {
  it("reuses the canonical three-room fixture at a pinned digest", async () => {
    // tests/fixtures/experience/museum.json, last changed in 30b92dbf (blob af666600, file
    // SHA-256 3d2b4149…74eff). Pinned here by its content: the SHA-256 of its canonical JSON.
    expect(await sha256Hex(canonicalJson(museum))).toBe(PINNED_MUSEUM_CONTENT);
  });

  it("traces the route through the three rooms", () => {
    expect(museum.plan.zones.map((z: { id: string }) => z.id)).toEqual(["zone-0", "zone-1", "zone-2"]);
    expect(museum.plan.routes).toHaveLength(1);
    expect(museum.plan.routes[0].points).toHaveLength(4);
    expect(museum.expected.routeLengthsM).toEqual([18]);
  });

  it("records what the fixture does not carry yet: opening, cameras, emitters, cues", () => {
    const kinds = museum.scene.objects.map((o: { kind: string }) => o.kind);
    expect(kinds).toEqual(["box", "box", "box", "box"]);
    const text = JSON.stringify(museum);
    for (const absent of ["opening", "aperture", "camera", "emitter", "cue"]) expect(text.toLowerCase()).not.toContain(`"${absent}`);
  });
});

describe("Q1 A/B arithmetic (#150 68, 73, 77)", () => {
  it("the framed opening loses 0.030 m³ when the aperture widens from 2.00 to 2.20 m", () => {
    const a = framedOpeningVolume({ w: "3", h: "2", d: "0.10" }, { w: "2.00", h: "1.5" });
    const b = framedOpeningVolume({ w: "3", h: "2", d: "0.10" }, { w: "2.20", h: "1.5" });
    expect(toExactString(a)).toBe("0.3");
    expect(toExactString(b)).toBe("0.27");
  });

  it("48 frames at 24 fps last 2 s; a cue at 1 s is frame 24 and sample 48,000", () => {
    expect(toExactString(durationSeconds(48, FPS))).toBe("2");
    expect(toExactString(frameAt("1", FPS))).toBe("24");
    expect(toExactString(sampleAt("1", 48000))).toBe("48000");
    // A 1 s shift moves the cue 24 frames and 48,000 samples.
    expect(toExactString(frameAt("2", FPS))).toBe("48");
    expect(toExactString(sampleAt("2", 48000))).toBe("96000");
    // NTSC-style rational rates stay exact.
    expect(toExactString(frameAt("1001", { n: 24000, d: 1001 }))).toBe("24000");
  });
});

const A: TakeSnapshot = {
  takeId: "take-synthetic-a",
  objects: [
    { id: "obj-entry-frame", transform: [0, 0, 0], features: { "aperture.width": "2.00", "aperture.height": "1.5", "outer.depth": "0.10" } },
    { id: "obj-exhibit-1", transform: [2, 0, 1] },
    { id: "obj-exhibit-2", transform: [-2, 0, 1] },
  ],
  emitters: [{ id: "emitter-arrival", transform: [0, 2, 0] }, { id: "emitter-dwell", transform: [6, 2, 0] }],
  cues: [{ id: "cue-transition", trackId: "track-light-sound", at: "1" }],
};

describe("take B from A (#150 75–79)", () => {
  it("changes exactly the opening, one emitter and one cue, keeping every ID", async () => {
    const before = await sha256Hex(canonicalJson(A));
    const B: TakeSnapshot = structuredClone(A);
    B.takeId = "take-synthetic-b";
    B.objects[0].features!["aperture.width"] = "2.20";
    B.emitters[1].transform = [5, 2, 0.5];
    B.cues[0].at = "2";
    const diff = diffTakes(A, B);
    expect(diff).toEqual({
      changedObjects: [],
      changedFeatures: ["obj-entry-frame#aperture.width"],
      movedEmitters: ["emitter-dwell"],
      retimedCues: ["cue-transition"],
      addedIds: [],
      removedIds: [],
      retrackedCues: [],
    });
    expect(await sha256Hex(canonicalJson(A))).toBe(before); // B never mutates A
  });

  it("a replaced ID shows as removed and added, never as an edit", () => {
    const B: TakeSnapshot = structuredClone(A);
    B.emitters[1] = { id: "emitter-dwell-2", transform: [6, 2, 0] };
    B.cues[0] = { ...B.cues[0], trackId: "track-other" };
    const diff = diffTakes(A, B);
    expect(diff.removedIds).toEqual(["emitter:emitter-dwell"]);
    expect(diff.addedIds).toEqual(["emitter:emitter-dwell-2"]);
    expect(diff.retrackedCues).toEqual(["cue-transition"]);
  });

  it("decimal spellings of the same time are the same cue time", () => {
    const B: TakeSnapshot = structuredClone(A);
    B.cues[0].at = "1.000";
    expect(diffTakes(A, B).retimedCues).toEqual([]);
  });
});

// ---- Evidence --------------------------------------------------------------

const TAKE_A = { label: "A" as const, takeId: "take-synthetic-a", digest: "a".repeat(64) };
const TAKE_B = { label: "B" as const, takeId: "take-synthetic-b", digest: "b".repeat(64) };
const expectA: Q1Expectation = {
  release: "release-synthetic-1",
  worldRevision: 42,
  take: TAKE_A,
  otherTake: TAKE_B,
  identities: {
    desktop: { objects: ["obj-entry-frame", "obj-exhibit-1", "obj-exhibit-2"], cameras: ["cam-arrival", "cam-dwell"] },
    game: { objects: ["obj-entry-frame", "obj-exhibit-1", "obj-exhibit-2"], tracks: ["track-light-sound"] },
    film: { cameras: ["cam-arrival", "cam-dwell"], cues: ["cue-transition"] },
    sound: { emitters: ["emitter-arrival", "emitter-dwell"], cues: ["cue-transition"] },
    "cad-installer": { objects: ["obj-entry-frame"] },
    vr: { objects: ["obj-entry-frame"] },
    ar: { objects: ["obj-entry-frame"] },
    farm: { cameras: ["cam-arrival"] },
  },
  filmFrames: { start: 24, end: 72 },
  routeOrder: ["zone-0", "zone-1", "zone-2", "zone-1"],
};

function record(target: Q1Target, over: Partial<EvidenceRecord> = {}): EvidenceRecord {
  const ids = expectA.identities[target] ?? {};
  return {
    target,
    takeId: TAKE_A.takeId,
    takeDigest: TAKE_A.digest,
    build: { release: "release-synthetic-1", worldRevision: 42 },
    source: { kind: "receiver", name: `receiver-${target}`, version: "1.0.0", options: PACKAGE_TARGETS.includes(target) ? ["units=metres", "up=+Y"] : undefined },
    device: { id: `device-${target}`, requirementRef: "#147", kind: "physical", observedAt: "2026-12-12T09:00:00Z", backend: target === "farm" ? "vulkan" : undefined },
    performance: { ref: "#157 synthetic", release: "release-synthetic-1" },
    packageDigest: "c".repeat(64),
    calibration: target === "ar" ? { ref: "synthetic calibration", residualMetres: "0.01" } : undefined,
    identities: structuredClone(ids),
    frameRange: target === "film" ? { start: 24, end: 72 } : undefined,
    routeOrder: target === "cad-installer" ? ["zone-0", "zone-1", "zone-2", "zone-1"] : undefined,
    checks: [{ name: "synthetic", expected: "x", observed: "x", pass: true }],
    evidenceLink: `https://github.com/Scenographist/scenographist/blob/${"d".repeat(40)}/evidence/${target}.json`,
    ...over,
  };
}
const allPass = () => Q1_TARGETS.map((t) => record(t));

describe("Q1 receipt review (#404 tasks 1–10)", () => {
  it("an unknown target name cannot pass, and blocks acceptance", () => {
    const m = evaluate(expectA, allPass(), [...Q1_TARGETS, "hologram" as Q1Target]);
    expect(m.accepted).toBe(false);
    expect(m.rejected).toEqual(["unknown target hologram"]);
    expect(m.rows.map((r) => r.target)).toEqual([...Q1_TARGETS]);
  });

  it("a record for an unknown target is reported, not silently dropped", () => {
    const stray = { ...record("desktop"), target: "hologram" as Q1Target };
    const m = evaluate(expectA, [...allPass(), stray]);
    expect(m.accepted).toBe(false);
    expect(m.rejected).toEqual(["record for unknown target hologram from receiver-desktop"]);
  });

  it("duplicated target names or records cannot conceal a missing target", () => {
    const withoutFarm = Q1_TARGETS.filter((t) => t !== "farm");
    // Eight entries, but farm is missing: the duplicate is rejected and farm still counts.
    const m = evaluate(expectA, allPass(), [...withoutFarm, "desktop"]);
    expect(m.accepted).toBe(false);
    expect(m.rejected).toEqual(["duplicate target desktop"]);
    // A subset of passing targets is never acceptance of Q1.
    expect(evaluate(expectA, allPass(), ["desktop"]).accepted).toBe(false);
    // Two desktop records do not stand in for the absent sound record.
    const dup = [...allPass().filter((r) => r.target !== "sound"), record("desktop")];
    const d = evaluate(expectA, dup);
    expect(d.accepted).toBe(false);
    expect(d.rows.find((r) => r.target === "sound")).toMatchObject({ status: "pending" });
  });

  it("take A and B receipts carry their own fixture identity", () => {
    const expectB: Q1Expectation = { ...expectA, take: TAKE_B, otherTake: TAKE_A };
    const bRecords = Q1_TARGETS.map((t) => record(t, { takeId: TAKE_B.takeId, takeDigest: TAKE_B.digest }));
    expect(evaluate(expectB, bRecords).accepted).toBe(true);
    expect(evaluate(expectA, bRecords).accepted).toBe(false);
    expect(evaluate(expectB, allPass()).rows.every((r) => r.status === "fail")).toBe(true);
  });

  it("a digest mismatch reports the expected and observed values", () => {
    const observed = "e".repeat(64);
    const row = evaluateTarget(expectA, "game", [record("game", { takeDigest: observed })]);
    expect(row.status).toBe("fail");
    expect(row.firstMismatch).toContain(`@${observed}`);
    expect(row.firstMismatch).toContain(`@${TAKE_A.digest}`);
  });

  it("a missing dependency leaves an actionable pending row", () => {
    for (const t of Q1_TARGETS) {
      const row = evaluateTarget(expectA, t, []);
      expect(["pending", "awaiting-device"]).toContain(row.status);
      expect(row.nextAction).toBeTruthy();
    }
  });

  it("evidence links must identify exact bytes", () => {
    expect(isPinnedLink(`https://x/blob/${"0".repeat(40)}/f.json`)).toBe(true);
    expect(isPinnedLink(`sha256:${"f".repeat(64)}`)).toBe(true);
    expect(isPinnedLink("https://github.com/Scenographist/scenographist/blob/main/f.json")).toBe(false);
    expect(isPinnedLink(`https://x/blob/${"0".repeat(39)}/f.json`)).toBe(false);
    expect(isPinnedLink(undefined)).toBe(false);
    const row = evaluateTarget(expectA, "sound", [record("sound", { evidenceLink: "https://example.invalid/latest" })]);
    expect(row).toMatchObject({ status: "partial", nextAction: expect.stringContaining("immutable") });
  });

  it("an emulated device cannot satisfy a headset or device target", () => {
    for (const t of ["vr", "ar", "farm"] as const) {
      const r = record(t);
      const row = evaluateTarget(expectA, t, [{ ...r, device: { ...r.device!, kind: "emulated" } }]);
      expect(row).toMatchObject({ status: "awaiting-device", firstMismatch: expect.stringContaining("emulated device") });
    }
  });

  it("device evidence needs a valid source timestamp, not earlier than the release", () => {
    const r = record("vr");
    expect(evaluateTarget(expectA, "vr", [{ ...r, device: { ...r.device!, observedAt: "yesterday" } }])).toMatchObject({ status: "fail", firstMismatch: expect.stringContaining("not an ISO time") });
    const released = { ...expectA, releasedAt: "2026-12-12T10:00:00Z" };
    expect(evaluateTarget(released, "vr", [r])).toMatchObject({ status: "fail", firstMismatch: expect.stringContaining("before release") });
    expect(evaluateTarget(released, "vr", [{ ...r, device: { ...r.device!, observedAt: "2026-12-12T10:30:00+00:00" } }]).status).toBe("pass");
  });

  it("CPU or unrecorded backend evidence cannot pass the farm GPU target", () => {
    const r = record("farm");
    for (const backend of ["cpu", "llvmpipe", undefined]) {
      const row = evaluateTarget(expectA, "farm", [{ ...r, device: { ...r.device!, backend } }]);
      expect(row).toMatchObject({ status: "awaiting-device", firstMismatch: expect.stringContaining("not GPU evidence") });
    }
  });

  it("removing any one required evidence field keeps each target from passing", () => {
    const required: Record<Q1Target, (keyof EvidenceRecord)[]> = {
      desktop: ["evidenceLink"],
      "cad-installer": ["packageDigest", "routeOrder", "evidenceLink"],
      game: ["packageDigest", "evidenceLink"],
      film: ["packageDigest", "frameRange", "evidenceLink"],
      vr: ["device", "performance", "evidenceLink"],
      ar: ["device", "performance", "calibration", "evidenceLink"],
      sound: ["evidenceLink"],
      farm: ["device", "performance", "evidenceLink"],
    };
    for (const t of Q1_TARGETS) {
      expect(evaluateTarget(expectA, t, [record(t)]).status).toBe("pass");
      for (const field of required[t]) {
        const r = record(t);
        delete (r as Partial<EvidenceRecord>)[field];
        expect({ t, field, status: evaluateTarget(expectA, t, [r]).status }).not.toMatchObject({ status: "pass" });
      }
      // Identities are required wherever the expectation names any.
      expect(evaluateTarget(expectA, t, [record(t, { identities: {} })]).status).toBe("fail");
      // A missing receiver version is a fail, not a pass.
      expect(evaluateTarget(expectA, t, [record(t, { source: { kind: "receiver", name: `receiver-${t}`, version: "" } })]).status).toBe("fail");
    }
  });

  it("a package receiver must record its tested options", () => {
    for (const t of PACKAGE_TARGETS) {
      const r = record(t);
      const row = evaluateTarget(expectA, t, [{ ...r, source: { ...r.source, options: undefined } }]);
      expect(row).toMatchObject({ status: "fail", firstMismatch: expect.stringContaining("options not recorded") });
    }
    // An empty list is a recorded choice of defaults, not a missing record.
    const r = record("game");
    expect(evaluateTarget(expectA, "game", [{ ...r, source: { ...r.source, options: [] } }]).status).toBe("pass");
  });

  it("a visually inferred dimension stays marked visual-only and keeps the row partial", () => {
    const r = record("cad-installer", { checks: [{ name: "opening width", expected: "2.20", observed: "2.2", pass: true, fidelity: "visual-only" }] });
    const row = evaluateTarget(expectA, "cad-installer", [r]);
    expect(row).toMatchObject({ status: "partial", firstMismatch: "receiver-cad-installer: opening width is visual-only, not a measurement" });
    expect(row.notes).toContain("visual-only: receiver-cad-installer: opening width");
    const measured = record("cad-installer", { checks: [{ name: "opening width", expected: "2.20", observed: "2.2", pass: true, fidelity: "measured" }] });
    expect(evaluateTarget(expectA, "cad-installer", [measured]).status).toBe("pass");
  });

  it("the matrix keeps the owner decision separate from component evidence", () => {
    const m = evaluate(expectA, allPass());
    expect(m.accepted).toBe(true);
    expect(matrixMarkdown(m)).toContain("owner decision pending");
    expect(matrixMarkdown(m)).not.toMatch(/· accepted$/m);
    // A record cannot vote itself an owner approval past a known loss.
    const loss = record("game", { knownLosses: [{ note: "baked lights", packageDigest: "c".repeat(64) }], checks: [{ name: "owner approval", expected: "yes", observed: "yes", pass: true }] });
    const row = evaluateTarget(expectA, "game", [loss]);
    expect(row).toMatchObject({ status: "partial", nextAction: expect.stringContaining("Decide") });
  });
});

describe("Q1 evidence rules (#150 81–99)", () => {
  it("accepts only when every target passes on receiver evidence", () => {
    const m = evaluate(expectA, allPass());
    expect(m.accepted).toBe(true);
    expect(m.rows.every((r) => r.status === "pass")).toBe(true);
  });

  it("one missing target prevents overall acceptance", () => {
    const m = evaluate(expectA, allPass().filter((r) => r.target !== "sound"));
    expect(m.accepted).toBe(false);
    expect(m.rows.find((r) => r.target === "sound")).toMatchObject({ status: "pending", firstMismatch: "no evidence recorded" });
  });

  it("a missing hardware target is awaiting a device, not failed", () => {
    const row = evaluateTarget(expectA, "vr", []);
    expect(row).toMatchObject({ status: "awaiting-device", nextAction: expect.stringContaining("#147") });
  });

  it("mixed A and B records trigger a mismatch", () => {
    const row = evaluateTarget(expectA, "desktop", [record("desktop"), record("desktop", { takeId: TAKE_B.takeId, takeDigest: TAKE_B.digest })]);
    expect(row.status).toBe("fail");
    expect(row.firstMismatch).toMatch(/^mixed takes/);
  });

  it("a desktop rehearsal must carry the frozen IDs", () => {
    const row = evaluateTarget(expectA, "desktop", [record("desktop", { identities: { objects: ["obj-entry-frame", "obj-exhibit-1"], cameras: ["cam-arrival", "cam-dwell"] } })]);
    expect(row).toMatchObject({ status: "fail", firstMismatch: "receiver-desktop: missing objects obj-exhibit-2" });
  });

  it("VR evidence for another world revision is superseded", () => {
    const row = evaluateTarget(expectA, "vr", [record("vr", { build: { release: "release-synthetic-1", worldRevision: 41 } })]);
    expect(row.status).toBe("fail");
    expect(row.firstMismatch).toMatch(/^superseded/);
  });

  it("AR is not accepted without calibration evidence", () => {
    expect(evaluateTarget(expectA, "ar", [record("ar", { calibration: undefined })])).toMatchObject({ status: "awaiting-device" });
  });

  it("game handoff must keep object and track mapping", () => {
    const row = evaluateTarget(expectA, "game", [record("game", { identities: { objects: expectA.identities.game!.objects, tracks: [] } })]);
    expect(row.firstMismatch).toBe("receiver-game: missing tracks track-light-sound");
  });

  it("film provenance must give the take's frame range", () => {
    const row = evaluateTarget(expectA, "film", [record("film", { frameRange: { start: 0, end: 48 } })]);
    expect(row.firstMismatch).toBe("receiver-film: frame range 0-48, expected 24-72");
  });

  it("installer route order and package digest are checked", () => {
    expect(evaluateTarget(expectA, "cad-installer", [record("cad-installer", { routeOrder: ["zone-0", "zone-1", "zone-2"] })]).status).toBe("fail");
    expect(evaluateTarget(expectA, "cad-installer", [record("cad-installer", { packageDigest: undefined })])).toMatchObject({
      status: "fail", firstMismatch: "receiver-cad-installer: package digest missing (#316)",
    });
  });

  it("parser and mock results are kept but never count as a receiver pass", () => {
    const row = evaluateTarget(expectA, "sound", [record("sound", { source: { kind: "parser", name: "wav-parser", version: "0.1" } })]);
    expect(row.status).toBe("pending");
    expect(row.notes).toEqual(["parser result from wav-parser 0.1 is not a receiver pass"]);
  });

  it("a failed comparison records the first mismatch", () => {
    const row = evaluateTarget(expectA, "sound", [record("sound", {
      checks: [
        { name: "onset sample", expected: "48000", observed: "48000", pass: true },
        { name: "emitter-dwell position", expected: "[5,2,0.5]", observed: "[6,2,0]", tolerance: "0.01 m", pass: false },
        { name: "level", expected: "-20 dBFS", observed: "-30 dBFS", pass: false },
      ],
    })]);
    expect(row.firstMismatch).toBe("receiver-sound: emitter-dwell position expected [5,2,0.5], observed [6,2,0]");
  });

  it("device targets need #157 performance evidence for the same build", () => {
    const row = evaluateTarget(expectA, "farm", [record("farm", { performance: { ref: "#157", release: "release-synthetic-0" } })]);
    expect(row.status).toBe("partial");
  });

  it("known losses make a pass partial and are listed", () => {
    const row = evaluateTarget(expectA, "cad-installer", [record("cad-installer", { knownLosses: [{ note: "object names lost in STEP", packageDigest: "c".repeat(64) }] })]);
    expect(row).toMatchObject({ status: "partial", notes: ["known loss: object names lost in STEP"] });
  });

  it("a package loss note must name the package that was read", () => {
    const read = "c".repeat(64), other = "e".repeat(64);
    for (const t of PACKAGE_TARGETS) {
      const status = (knownLosses: EvidenceRecord["knownLosses"]) => evaluateTarget(expectA, t, [record(t, { knownLosses })]);
      expect(status([{ note: "solid wall", packageDigest: other }])).toMatchObject({
        status: "fail", firstMismatch: `receiver-${t}: loss note "solid wall" describes package ${other}, not ${read}`,
      });
      for (const unnamed of ["solid wall", { note: "solid wall" }])
        expect(status([unnamed])).toMatchObject({ status: "fail", firstMismatch: `receiver-${t}: loss note "solid wall" does not name the package it describes` });
      // One matching note does not cover for a second that describes another file.
      expect(status([{ note: "names lost", packageDigest: read }, { note: "solid wall", packageDigest: other }]).status).toBe("fail");
      // The two digest spellings used in receipts are the same package.
      expect(status([{ note: "solid wall", packageDigest: `sha256:${read.toUpperCase()}` }])).toMatchObject({ status: "partial", notes: ["known loss: solid wall"] });
    }
  });

  it("targets without a package keep plain loss notes, but a named package must still match", () => {
    expect(evaluateTarget(expectA, "sound", [record("sound", { knownLosses: ["no reverberation"], packageDigest: undefined })])).toMatchObject({ status: "partial", notes: ["known loss: no reverberation"] });
    expect(evaluateTarget(expectA, "sound", [record("sound", { knownLosses: [{ note: "clipped", packageDigest: "e".repeat(64) }], packageDigest: undefined })]).status).toBe("fail");
  });

  it("renders a local matrix of passed, failed and pending targets", () => {
    const records = allPass().filter((r) => r.target !== "ar" && r.target !== "film");
    records.push(record("film", { frameRange: { start: 0, end: 48 } }));
    const md = matrixMarkdown(evaluate(expectA, records));
    expect(md).toContain("not accepted");
    expect(md).toContain("| film | fail | receiver-film: frame range 0-48, expected 24-72 |");
    expect(md).toContain("| ar | awaiting-device | no evidence recorded |");
    expect(md).toContain("| desktop | pass | — | — |");
  });

  it("uses exact decimals for tolerances it is handed", () => {
    expect(toExactString(parseDecimal("0.010"))).toBe("0.01");
  });
});
