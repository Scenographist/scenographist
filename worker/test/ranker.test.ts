/**
 * First specialist (#394 M3): ranking editable native operations, versioned
 * thresholds, baseline comparison, blind review and reversible proposals.
 * Stub rankings and synthetic results only; nothing is trained or called.
 */
import { describe, expect, it } from "vitest";
import { exhibitRoute, venueMissingClearance } from "../../evals/corpus/examples";
import { heldOutBriefs } from "../../evals/corpus/heldout";
import thresholdsJson from "../../evals/ranker/thresholds.v1.json";
import recipeJson from "../../evals/ranker/recipe.v1.json";
import { exampleSchema, sceneOf } from "../../shared/corpus/example";
import { evaluate, rulesPredict, rulesRunner, type RunnerSummary } from "../../shared/corpus/evaluate";
import {
  VOCABULARY_VERSION,
  acousticOperations,
  blindPackets,
  candidateId,
  compareToBaselines,
  features,
  rank,
  rankOrder,
  recipeMatchesThresholds,
  releaseGate,
  thresholdsSchema,
  timingProblems,
  trainingRecipeSchema,
  type Scored,
} from "../../shared/ranker/spec";
import { artifactProblems, checkCandidate, chooseRanker, decide, inverseOps, previewable, proposalDiff, type ModelVersion } from "../../shared/ranker/proposal";
import type { SceneOp } from "../../shared/scene";

const venue = exampleSchema.parse(venueMissingClearance);
const input = { recipe: venue.revisions[0].recipe, constraints: venue.constraints };
const expert: SceneOp[] = venue.edits[0].ops;
const worse: SceneOp[] = [{ type: "move", id: "seating", position: { x: 0, y: 0.75, z: 1.5 } }];
const outside: SceneOp[] = [{ type: "move", id: "stage", position: { x: 9, y: 0.3, z: -2.5 } }];
const lockedMove: SceneOp[] = [{ type: "move", id: "control", position: { x: 5, y: 0.5, z: 4 } }];
const unsupported: SceneOp[] = [{ type: "set locked", id: "stage", locked: true }];
const T = thresholdsSchema.parse(thresholdsJson);

describe("ranking editable operations", () => {
  it("puts the expert's fix first and every invalid or unsupported candidate last", async () => {
    const ranked = await rank(input, [outside, worse, unsupported, expert, lockedMove]);
    expect(ranked[0].ops).toEqual(expert);
    expect(ranked.slice(-3).map((r) => r.score)).toEqual([-1000, -1000, -1000]);
    expect(ranked.findIndex((r) => r.ops === worse)).toBe(1);
  });

  it("gives a candidate a stable id from its operations and breaks ties deterministically", async () => {
    expect(await candidateId(expert)).toBe(await candidateId(structuredClone(expert)));
    expect(await candidateId(expert)).not.toBe(await candidateId(worse));
    const tie: Scored[] = [
      { id: "cand-b", ops: [], score: 1, hardFailures: 0 },
      { id: "cand-a", ops: [], score: 1, hardFailures: 0 },
      { id: "cand-c", ops: [], score: 1, hardFailures: 1 },
      { id: "cand-d", ops: [], score: 2, hardFailures: 3 },
    ];
    expect([...tie].sort(rankOrder).map((c) => c.id)).toEqual(["cand-d", "cand-a", "cand-b", "cand-c"]);
    const again = await rank(input, [worse, expert, outside]), reversed = await rank(input, [outside, expert, worse]);
    expect(again.map((c) => c.id)).toEqual(reversed.map((c) => c.id));
  });

  it("encodes spatial constraints without reading reviewer labels", () => {
    const withReviews = { ...input, reviews: venue.reviews } as typeof input;
    const flipped = { ...input, reviews: venue.reviews.map((r) => ({ ...r, judgment: "reject" })) } as typeof input;
    expect(features(withReviews, expert)).toEqual(features(flipped, expert));
    expect(features(input, expert)).toMatchObject({ valid: 1, constraintFailures: 0, failureDelta: -1, opCount: 1 });
    expect(features(input, worse)).toMatchObject({ valid: 1, constraintFailures: 1, failureDelta: 0 });
  });

  it("maps acoustic descriptors only to supported native operations and reports the rest", () => {
    const { ops, unsupported: rest } = acousticOperations(["hushed", "echoing", "rumbling", "sparkly"], "seating");
    expect(ops).toEqual([
      { type: "set material", id: "seating", material: "acoustic absorber" },
      { type: "set material", id: "seating", material: "hard reflective" },
    ]);
    expect(rest).toEqual(["rumbling", "sparkly"]);
  });

  it("checks proposed timing against the T1 tick contract", () => {
    const second = 705_600_000;
    expect(timingProblems([{ id: "cue:a", ticks: 3 * second }, { id: "cue:b", ticks: 0 }], 60 * second)).toEqual([]);
    expect(timingProblems([{ id: "cue:a", ticks: 1.5 }, { id: "cue:a", ticks: -1 }, { id: "bad id", ticks: 60 * second }], 60 * second)).toEqual([
      "cue:a: ticks must be a whole number",
      "cue:a: duplicate cue id",
      "cue:a: outside the score's duration",
      "bad id: not a stable cue id",
      "bad id: outside the score's duration",
    ]);
  });
});

describe("recipe, thresholds and comparison", () => {
  it("specifies an owned training recipe that has not been run and is pinned to thresholds fixed before training", async () => {
    const recipe = trainingRecipeSchema.parse(recipeJson);
    expect(recipe).toMatchObject({ status: "specified-not-run", model: { owned: true, base: null }, vocabularyVersion: VOCABULARY_VERSION });
    expect(await recipeMatchesThresholds(recipe, T)).toBe(true);
    expect(await recipeMatchesThresholds(recipe, { ...T, hardFailuresMax: 0, costUsdPerBriefMax: 1 })).toBe(false);
  });

  const summary = (over: Partial<RunnerSummary>): RunnerSummary => ({
    runner: "x", evidence: ["model-recording"], briefs: 3, scored: 3, missing: 0, coverage: 0.8, hardFailures: {}, editSurvival: 1,
    meanCueResidualSeconds: 0, costUsd: 0.003, latencyMs: 1000, byDomain: {}, ...over,
  });
  it("blocks the comparison until both baselines and the candidate are scored with real evidence", () => {
    const rules = evaluate([rulesRunner], heldOutBriefs).summaries[0];
    const missingAi = summary({ runner: "ai", scored: 0, missing: 3, evidence: [] });
    expect(compareToBaselines(summary({}), rules, missingAi, T)).toMatchObject({ verdict: "blocked" });
    expect(compareToBaselines(summary({ evidence: ["synthetic"] }), rules, summary({}), T).reasons).toContain("candidate: synthetic evidence");
    expect(compareToBaselines(summary({ costUsd: "unknown" }), rules, summary({}), T).reasons).toContain("candidate: cost not measured");
  });
  it("judges a fully evidenced candidate against both baselines on quality and cost", () => {
    const base = summary({ coverage: 0.8 });
    expect(compareToBaselines(summary({ coverage: 0.9 }), base, base, T)).toEqual({ verdict: "meets-thresholds", reasons: [] });
    expect(compareToBaselines(summary({ coverage: 0.82, costUsd: 0.03 }), base, base, T).reasons).toEqual([
      "coverage gain over rules below 0.05",
      "coverage gain over Workers AI below 0.05",
      "cost per brief above threshold",
    ]);
  });

  it("builds anonymized blind-review packets whose key is kept apart", async () => {
    const results = heldOutBriefs.flatMap((b) => [
      { runner: "authored-rules/1", briefId: b.id, recipe: rulesPredict(b).recipe },
      { runner: "stub-ranker", briefId: b.id, recipe: rulesPredict(b).recipe },
    ]);
    const { packet, key } = await blindPackets(results, "review-seed");
    const text = JSON.stringify(packet);
    expect(text).not.toMatch(/authored-rules|stub-ranker|rule-\d/);
    expect(packet.items).toHaveLength(6);
    expect(Object.values(key).every((k) => Object.keys(k).sort().join() === "A,B")).toBe(true);
    for (const k of Object.values(key)) expect(Object.values(k).sort()).toEqual(["authored-rules/1", "stub-ranker"]);
    expect((await blindPackets(results, "review-seed")).key).toEqual(key);
  });

  it("keeps release blocked without professional reviews and a passing benchmark", () => {
    expect(releaseGate({ reviews: [], comparison: null }, T)).toEqual({ state: "blocked", reasons: ["0 of 30 professional blind reviews", "no benchmark comparison"] });
    const synthetic = Array.from({ length: 40 }, () => ({ synthetic: true, judgment: "accept" as const }));
    expect(releaseGate({ reviews: synthetic, comparison: { verdict: "meets-thresholds", reasons: [] } }, T).state).toBe("blocked");
    const real = Array.from({ length: 30 }, (_, i) => ({ synthetic: false, judgment: i < 20 ? ("accept" as const) : ("revise" as const) }));
    expect(releaseGate({ reviews: real, comparison: { verdict: "meets-thresholds", reasons: [] } }, T)).toEqual({ state: "ready-for-owner-decision", reasons: [] });
  });
});

describe("reversible proposals", () => {
  const scene = () => ({ ...sceneOf(venue.revisions[0].recipe, "scene-1"), revision: 4 });
  const manifest = {
    schema: "scenographist.ranker-artifact/v1" as const, version: "1", codeRevision: "abcdef1", dataManifestDigest: "a".repeat(64),
    vocabularyVersion: VOCABULARY_VERSION, weightsSha256: "b".repeat(64), thresholdsVersion: "1",
  };
  const expected = { codeRevision: "abcdef1234567", dataManifestDigest: "a".repeat(64), weightsSha256: "b".repeat(64) };

  it("validates the artifact against code, data and weights, and refuses a vocabulary mismatch before scoring", () => {
    expect(artifactProblems(manifest, expected)).toEqual([]);
    expect(artifactProblems({ ...manifest, weightsSha256: "c".repeat(64) }, expected)).toEqual(["weights digest does not match"]);
    expect(artifactProblems({ ...manifest, dataManifestDigest: "d".repeat(64), codeRevision: "1234567" }, expected)).toEqual(["code revision does not match", "data manifest digest does not match"]);
    expect(artifactProblems({ ...manifest, vocabularyVersion: "scene-ops/2025-01-01" }, expected)[0]).toMatch(/^vocabulary/);
  });

  it("exercises candidate validation with a stub ranking: bounds, topology, locks and missing references", async () => {
    const cycle: SceneOp[] = [{ type: "reparent", id: "stage", parentId: "seating" }, { type: "reparent", id: "seating", parentId: "stage" }];
    const huge: SceneOp[] = [{ type: "resize", id: "stage", size: { width: 20000, depth: 4, height: 0.6 } }];
    const gone: SceneOp[] = [{ type: "move", id: "lectern", position: { x: 0, y: 0.5, z: 0 } }];
    const ranked = await rank(input, [expert, outside, huge, cycle, lockedMove, gone]);
    const s = scene();
    const checks = Object.fromEntries(ranked.map((c) => [JSON.stringify(c.ops), checkCandidate(s, { ...c, baseRevision: 4 })]));
    expect(checks[JSON.stringify(expert)].ok).toBe(true);
    expect(checks[JSON.stringify(outside)].problems.map((p) => p.code)).toContain("out-of-bounds");
    expect(checks[JSON.stringify(huge)].problems.map((p) => p.code)).toEqual(["non-positive-size"]);
    expect(checks[JSON.stringify(cycle)].problems.map((p) => p.code)).toContain("parent-cycle");
    expect(checks[JSON.stringify(lockedMove)].problems.map((p) => p.code)).toEqual(["object-locked"]);
    expect(checks[JSON.stringify(gone)].problems).toEqual([{ code: "invalid-reference", message: "No object lectern", objectIds: ["lectern"] }]);
    expect(previewable(s, ranked, 4).map((x) => x.candidate.ops)).toEqual([expert]);
  });

  it("refuses a candidate whose object was removed by a concurrent edit, or whose base revision is stale", () => {
    const s = scene();
    const concurrent = decide(s, [{ type: "remove", id: "seating" }], "accept").scene;
    const late = checkCandidate(concurrent, { id: "cand", ops: expert, baseRevision: 4 });
    expect(late.problems.map((p) => p.message)).toEqual(["Proposed against revision 4; the scene is at 5", "No object seating"]);
  });

  it("shows a read-only diff, and cancelling leaves the scene exactly as it was", () => {
    const s = Object.freeze(scene());
    const snapshot = JSON.stringify(s);
    expect(proposalDiff(s, expert)).toEqual([{ id: "seating", field: "position", before: { x: 0, y: 0.75, z: 2 }, after: { x: 0, y: 0.75, z: 2.5 } }]);
    expect(JSON.stringify(s)).toBe(snapshot);
    const cancelled = decide(s, expert, "cancel");
    expect(cancelled).toEqual({ scene: s, undo: null });
    expect(JSON.stringify(cancelled.scene)).toBe(snapshot);
  });

  it("undoes one approved synthetic operation cleanly, and a mixed edit too", async () => {
    const s = scene();
    const accepted = decide(s, expert, "accept");
    expect(accepted.scene.revision).toBe(5);
    const undone = decide(accepted.scene, accepted.undo!, "accept").scene;
    expect({ ...undone, revision: 4 }).toEqual(s);
    const mixed: SceneOp[] = [
      { type: "remove", id: "seating" },
      { type: "set material", id: "stage", material: "acoustic absorber" },
      { type: "add", object: { ...exampleSchema.parse(exhibitRoute).revisions[0].recipe.objects[1], id: "model" } },
    ];
    const done = decide(s, mixed, "accept");
    const restored = decide(done.scene, done.undo!, "accept").scene;
    expect(restored.objects.sort((a, b) => a.id.localeCompare(b.id))).toEqual([...s.objects].sort((a, b) => a.id.localeCompare(b.id)));
  });

  it("falls back to the previous accepted ranker, then to manual mode", () => {
    const versions: ModelVersion[] = [
      { version: "1", accepted: true, manifest },
      { version: "2", accepted: true, manifest: { ...manifest, version: "2", weightsSha256: "e".repeat(64) } },
      { version: "3", accepted: false, manifest: { ...manifest, version: "3" } },
    ];
    // v2's weights on disk no longer match its manifest; v3 was never accepted.
    expect(chooseRanker(versions, () => expected)).toEqual({ mode: "ranker", version: "1" });
    expect(chooseRanker(versions.slice(1), () => expected)).toEqual({ mode: "manual", reasons: ["3: not accepted", "2: weights digest does not match"] });
    expect(chooseRanker([], () => expected)).toEqual({ mode: "manual", reasons: [] });
  });
});
