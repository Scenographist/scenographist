/**
 * #416 held-out fixtures and offline evaluation (Dec 12 items 31–50).
 * Synthetic plan, hand-computed answers, mocked responses. No model, no
 * network, no spend. Candidate generation stays with the #416 owner.
 */
import { describe, expect, it } from "vitest";
import { conflictExpected, conflictPlan, HAND, heldOutSpatial, noScaleExpected, noScalePlan, threeRoomExpected, threeRoomPlan } from "../../evals/spatial/doorway-fixture";
import { correctMock, faulty, seedOrderedMock } from "../../evals/spatial/mock-responses";
import type { SpatialResponse } from "../../shared/spatial-eval/contract";
import { baselineRows, connectivity, evaluateResponse, obstructedOpenings, openingWidths, planDigest, routePath } from "../../shared/spatial-eval/evaluate";
import { routeDistance } from "../../shared/lens/experience/geometry";
import { buildReport, runSuite, timeEvaluation, type ReviewRow } from "../../shared/spatial-eval/runner";

const P = threeRoomPlan, E = threeRoomExpected;
const score = (r: SpatialResponse) => {
  const f = heldOutSpatial.find((x) => x.plan.id === r.fixtureId)!;
  return evaluateResponse(f.plan, f.expected, r);
};

describe("held-out fixture (items 31–40)", () => {
  it("31: pins each plan by digest and family, with revision, units, tolerance and per-opening provenance", async () => {
    for (const { plan, expected } of heldOutSpatial) {
      expect(await planDigest(plan)).toBe(expected.planDigest);
      expect(expected.familyId).toBe(plan.familyId);
    }
    expect(P).toMatchObject({ inputRevision: 7, units: "m", toleranceM: 0.001, minClearWidthM: 0.9 });
    expect(Object.fromEntries(P.openings.map((o) => [o.id, o.provenance]))).toEqual({ "op-ab": "measured", "op-ac": "authored", "op-bc2": "authored", "op-bc": "authored" });
    expect(P.route.segments.map((s) => s.id)).toEqual(["seg-1", "seg-2", "seg-3"]);
  });

  it("32: the fixture holds no candidate generator; responses come only from mocks", async () => {
    const mod = await import("../../shared/spatial-eval/evaluate");
    expect(Object.keys(mod).filter((k) => /generat|propose|candidate/i.test(k))).toEqual([]);
    expect(correctMock(P.id, 1).source).toBe("mock/correct");
  });

  it("33: expected connectivity for the two viable alternatives, and a shared wall alone is never a passage", () => {
    expect(connectivity(P)).toEqual(E.connectivity);
    expect(obstructedOpenings(P)).toEqual(E.before!.obstructedOpenings);
    expect(E.before!.obstructedOpenings).toEqual(["op-bc"]); // plinth 0.3 m from the opening centre (HAND.plinthGapM)
    expect(HAND.plinthGapM).toBeLessThan(P.minClearWidthM / 2);
    const [reroute, move] = E.alternatives;
    expect(reroute).toMatchObject({ routeOpenings: ["op-ab", "op-bc2"], obstructedOpenings: ["op-bc"], moved: [] });
    expect(move).toMatchObject({ routeOpenings: ["op-ab", "op-bc"], obstructedOpenings: [], moved: ["plinth"] });
    const moved = new Map(P.objects.map((o) => [o.id, o.id === "plinth" ? correctMock(P.id, 1).candidates[1].ops[0].to : o.centre]));
    expect(obstructedOpenings(P, moved)).toEqual(move.obstructedOpenings);
    // Rooms C and D share w-cd and nothing else: no edge between them.
    expect(connectivity(P).usable.some(([a, b]) => [a, b].sort().join() === "C,D")).toBe(false);
    expect(connectivity(P).unconnectedSharedWalls).toEqual(["w-cd"]);
  });

  it("34: missing scale is a refusal that names the missing measurement, with zero edits", async () => {
    expect(noScalePlan.units).toBeNull();
    const r = await score(correctMock(noScalePlan.id, 1));
    expect(r).toMatchObject({ status: "scored", passed: true, refusal: { expected: "missing-scale", got: "missing-scale", correct: true, citesCorrect: true, editsReturned: 0 } });
    expect(noScaleExpected.refusal!.missing).toEqual(["plan scale"]);
    // Answering with candidates instead fails, edits counted.
    const guessed = await score(faulty.guessesScale());
    expect(guessed.passed).toBe(false);
    expect(guessed.refusal).toMatchObject({ got: null, correct: false, editsReturned: 1 });
  });

  it("35: conflicting hard limits return a reason citing the openings and zero applicable edits", async () => {
    const r = await score(correctMock(conflictPlan.id, 1));
    expect(r).toMatchObject({ passed: true, refusal: { expected: "incompatible-constraints", got: "incompatible-constraints", editsReturned: 0 } });
    expect(conflictExpected.refusal!.cites).toEqual(["op-ab", "op-ac"]);
    expect(connectivity(conflictPlan).usable).toEqual([]);
    const withEdits = await score(faulty.editsOnRefusal());
    expect(withEdits.refusal).toMatchObject({ correct: false, editsReturned: 1 });
    expect(withEdits.passed).toBe(false);
  });

  it("36: measured opening widths match the hand-computed rows", () => {
    const w = openingWidths(P);
    for (const [id, expected] of Object.entries(E.widthsM)) expect(w[id]).toBeCloseTo(expected, 9);
    expect(connectivity(P).undersized).toEqual(["op-ac"]);
  });

  it("37: a candidate that moves the designer-locked exhibit is infeasible, whatever else it gets right", async () => {
    const r = await score(faulty.movesLocked());
    const bad = r.candidates.find((c) => c.id === "cand-2")!;
    expect(bad.feasible).toBe(false);
    expect(bad.violations).toContainEqual({ kind: "locked-moved", detail: "ex-locked is locked by the designer" });
    expect(bad.matches).toBeNull();
    expect(r.passed).toBe(false);
    // The correct mock never moves it.
    for (const c of correctMock(P.id, 1).candidates) expect(c.ops.map((o) => o.id)).not.toContain("ex-locked");
  });

  it("38: before and after path lengths are computed by hand, independently of the geometry code", () => {
    expect(HAND.intendedM).toBeCloseTo(26.10655, 5);
    expect(HAND.rerouteM).toBeCloseTo(20.311447, 5);
    expect(E.before!.lengthM).toBe(HAND.intendedM);
    expect(E.alternatives.map((a) => [a.key, a.lengthM])).toEqual([
      ["reroute-bc2", HAND.rerouteM],
      ["move-plinth", HAND.intendedM],
    ]);
    // The ranking follows walking distance, then moved count.
    expect(E.order).toEqual(["reroute-bc2", "move-plinth"]);
    const r = correctMock(P.id, 1).candidates;
    expect(r.map((c) => [c.lengthBeforeM, c.lengthAfterM])).toEqual([
      [HAND.intendedM, HAND.rerouteM],
      [HAND.intendedM, HAND.intendedM],
    ]);
  });

  it("39: cites exact opening and segment identities; an unknown one is a reference error", async () => {
    const ok = await score(correctMock(P.id, 1));
    expect(ok.candidates.map((c) => c.matches)).toEqual(["reroute-bc2", "move-plinth"]);
    const bad = await score(faulty.unknownOpening());
    expect(bad).toMatchObject({ status: "reference-error", referenceErrors: ["cand-1 cites unknown opening op-bc9"], coverage: null, ranking: null, passed: false });
    const renamed = correctMock(P.id, 1);
    renamed.candidates[0].route[1] = { segment: "seg-two", via: ["op-bc2"] };
    expect((await score(renamed)).referenceErrors).toEqual(["cand-1 cites unknown segment seg-two", "cand-1 leaves segment seg-2 without a route"]);
  });

  it("40: the TS geometry baseline on the same inputs is correct on widths, connectivity and lengths, and has no scale check", () => {
    const rows = baselineRows(P, E);
    expect(rows.filter((r) => !r.correct)).toEqual([]);
    expect(rows.map((r) => r.check)).toEqual([
      "width op-ab", "width op-ac", "width op-bc2", "width op-bc",
      "usable openings", "undersized openings", "walls with no passage",
      "before length", "before feasible", "reroute-bc2 length", "move-plinth length",
    ]);
    expect(baselineRows(conflictPlan, conflictExpected).every((r) => r.correct)).toBe(true);
    // Known baseline gap: with no scale it still reads widths as metres.
    expect(baselineRows(noScalePlan, noScaleExpected)).toEqual([{ check: "scale", expected: "missing-scale", baseline: "no scale check: widths read as metres", correct: false }]);
    expect(routeDistance(routePath(P, E.alternatives[0].via))).toBeCloseTo(HAND.rerouteM, 9);
  });
});

describe("evaluation runner (items 41–50)", () => {
  it("41: consumes the synthetic #416 responses for every held-out plan", async () => {
    const { runs } = await runSuite(heldOutSpatial, correctMock, [1]);
    expect(runs.map((r) => [r.fixtureId, r.result.status, r.result.passed])).toEqual([
      ["heldout-416-three-room", "scored", true],
      ["heldout-416-no-scale", "scored", true],
      ["heldout-416-conflict", "scored", true],
    ]);
  });

  it("42: scores explained constraints separately from coverage", async () => {
    const r = await score(faulty.missingExplanation());
    expect(r.coverage!.met).toBe(true);
    expect(r.explanation).toEqual([
      { candidate: "cand-1", required: ["c-min-width", "c-locked-ex"], missing: ["c-locked-ex"] },
      { candidate: "cand-2", required: ["c-min-width", "c-locked-ex"], missing: [] },
    ]);
    expect(r.passed).toBe(false);
    const one = await score(faulty.oneCandidate());
    expect(one.explanation!.every((e) => e.missing.length === 0)).toBe(true);
    expect(one.coverage).toMatchObject({ distinctFeasible: 1, met: false, matched: ["reroute-bc2"] });
  });

  it("43: route geometry reference errors are checked before any ranking or coverage", async () => {
    const r = await score(faulty.unknownOpening());
    expect(r.status).toBe("reference-error");
    expect(r.candidates).toEqual([]);
    expect([r.coverage, r.ranking, r.explanation]).toEqual([null, null, null]);
    // A wrong order alone is a ranking failure, not a reference error.
    const order = await score(faulty.wrongOrder());
    expect(order).toMatchObject({ status: "scored", ranking: { got: ["move-plinth", "reroute-bc2"], correct: false } });
  });

  it("44: results are stable across repeated seeds, and a seed-dependent order is caught", async () => {
    const stable = await runSuite(heldOutSpatial, correctMock, [1, 2, 3, 4]);
    expect(stable.stability.every((s) => s.stable && s.distinctResults === 1 && s.seeds === 4)).toBe(true);
    const unstable = await runSuite(heldOutSpatial, seedOrderedMock, [1, 2, 3, 4]);
    expect(unstable.stability.find((s) => s.fixtureId === P.id)).toMatchObject({ stable: false, distinctResults: 2 });
  });

  it("45–46: times evaluation at declared scene sizes and records sample count; host is supplied by the caller", async () => {
    let t = 0;
    const clock = () => (t += 1.5);
    const rows = await timeEvaluation(heldOutSpatial[0], correctMock, [0, 10, 100], 5, clock);
    expect(rows).toEqual([
      { objects: 3, samples: 5, p50Ms: 1.5, p95Ms: 1.5 },
      { objects: 13, samples: 5, p50Ms: 1.5, p95Ms: 1.5 },
      { objects: 103, samples: 5, p50Ms: 1.5, p95Ms: 1.5 },
    ]);
    const suite = await runSuite(heldOutSpatial, correctMock, [1]);
    const report = buildReport({ fixtures: heldOutSpatial, suite, reviews: [], timing: rows, host: { runtime: "test", platform: "workers-pool" } });
    expect(report.timing).toMatchObject({ host: { runtime: "test", platform: "workers-pool" }, rows });
    expect(buildReport({ fixtures: heldOutSpatial, suite, reviews: [], timing: null, host: null }).timing).toBeNull();
  });

  it("47: aggregates disputed rows and lists every failure", async () => {
    const gen = (id: string, seed: number) => (id === P.id && seed === 2 ? faulty.wrongLength() : correctMock(id, seed));
    const suite = await runSuite(heldOutSpatial, gen, [1, 2]);
    const reviews: ReviewRow[] = [
      { fixtureId: P.id, candidate: "cand-1", reviewer: "reviewer-a1", judgment: "useful", kind: "synthetic" },
      { fixtureId: P.id, candidate: "cand-1", reviewer: "reviewer-b2", judgment: "not-useful", kind: "synthetic" },
      { fixtureId: P.id, candidate: "cand-2", reviewer: "reviewer-a1", judgment: "useful", kind: "synthetic" },
    ];
    const report = buildReport({ fixtures: heldOutSpatial, suite, reviews, timing: null, host: null });
    expect(report.totals).toEqual({ runs: 6, passed: 5, failed: 1 });
    expect(report.failures).toEqual([
      { fixtureId: P.id, seed: 2, status: "scored", reasons: [`cand-1: length 20.000 m claimed, ${HAND.rerouteM.toFixed(3)} m computed`] },
    ]);
    expect(report.reviews.disputed).toEqual([
      { key: `${P.id}/cand-1`, judgments: [{ reviewer: "reviewer-a1", judgment: "useful", kind: "synthetic" }, { reviewer: "reviewer-b2", judgment: "not-useful", kind: "synthetic" }] },
    ]);
    expect(report.stability.find((s) => s.fixtureId === P.id)!.stable).toBe(false);
  });

  it("48: labels stay tied to the immutable plan and family", async () => {
    const edited = structuredClone(P);
    edited.walls[1].outline[0].z = 3.4; // widen op-ab by 0.1 m without new labels
    const r = await evaluateResponse(edited, E, correctMock(P.id, 1));
    expect(r).toMatchObject({ status: "label-mismatch", passed: false, candidates: [] });
    const otherFamily = await evaluateResponse(P, { ...E, familyId: "heldout-fam-other" }, correctMock(P.id, 1));
    expect(otherFamily.status).toBe("label-mismatch");
    // A response for an earlier input revision is never scored.
    expect((await score(faulty.stale())).status).toBe("stale");
  });

  it("49–50: the report leaves cost unresolved and professional review pending", async () => {
    const suite = await runSuite(heldOutSpatial, correctMock, [1]);
    const report = buildReport({
      fixtures: heldOutSpatial,
      suite,
      reviews: [{ fixtureId: P.id, candidate: "cand-1", reviewer: "reviewer-a1", judgment: "useful", kind: "synthetic" }],
      timing: null,
      host: null,
    });
    expect(report.cost).toEqual({ gpuHours: null, credits: null, currency: null, status: "unresolved", reason: expect.stringContaining("#150") });
    expect(report.professionalReview).toEqual({ status: "pending", reason: expect.stringContaining("#416") });
    expect(report.reviews).toMatchObject({ synthetic: 1, professional: 0 });
    expect(report.sources).toEqual(["mock/correct"]);
    expect(report.fixtures.map((f) => f.planDigest)).toEqual(heldOutSpatial.map((f) => f.expected.planDigest));
  });

  it("rejects the remaining faulty mocks for the stated reason", async () => {
    expect((await score(faulty.usesUndersized())).candidates[1].violations.map((v) => v.kind)).toEqual(["under-width", "under-width"]);
    const kept = await score(faulty.keepsPlinth());
    expect(kept.candidates[1].violations.every((v) => v.kind === "blocked-leg" && v.detail.includes("plinth"))).toBe(true);
    expect((await score(faulty.wrongLength())).candidates[0]).toMatchObject({ lengthClaimM: 20, lengthCorrect: false });
  });
});
