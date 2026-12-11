/**
 * #394 ranker acceptance and editing continuity, pure checks (Dec 12 items
 * 51–66). Stub scores and synthetic examples only; nothing is trained.
 */
import { describe, expect, it } from "vitest";
import { exhibitBlockedRoute, venueMissingClearance, venueUnknownClearance } from "../../evals/corpus/examples";
import { exampleSchema, sceneOf } from "../../shared/corpus/example";
import { candidateId, normalizeOps, rank, type Scored } from "../../shared/ranker/spec";
import {
  acceptProposal,
  checkCandidate,
  correctCandidate,
  decide,
  opConflicts,
  previewPlan,
  proposalDiff,
  reviewFlags,
  targetsOf,
} from "../../shared/ranker/proposal";
import type { SceneOp } from "../../shared/scene";

const venue = exampleSchema.parse(venueMissingClearance);
const input = { recipe: venue.revisions[0].recipe, constraints: venue.constraints };
const scene = () => ({ ...sceneOf(venue.revisions[0].recipe, "scene-1"), revision: 4 });
const expert: SceneOp[] = venue.edits[0].ops; // seating back 0.5 m: fixes the 1.2 m clearance
const tooClose: SceneOp[] = [{ type: "move", id: "seating", position: { x: 0, y: 0.75, z: 1.6 } }]; // 0.6 m from the stage
const nudge: SceneOp[] = [{ type: "move", id: "seating", position: { x: 0.2, y: 0.75, z: 2.5 } }];

describe("ranker acceptance (items 52–60)", () => {
  it("52: equal scores give one stable order whatever the input order", async () => {
    const flat = () => 0;
    const orders = [[expert, nudge, tooClose], [tooClose, expert, nudge], [nudge, tooClose, expert]];
    const runs = await Promise.all(orders.map((o) => rank(input, o, flat)));
    expect(new Set(runs.map((r) => r.map((c) => c.id).join())).size).toBe(1);
    // Tied on score: fewer hard failures first, then candidate id.
    const [r] = runs;
    expect(r.map((c) => c.hardFailures)).toEqual([0, 0, 1]);
    expect(r[0].id < r[1].id).toBe(true);
  });

  it("53: a candidate touching an unmeasured dimension or an unknown requirement needs review", () => {
    const bay = exampleSchema.parse(venueUnknownClearance);
    const move: SceneOp[] = [{ type: "move", id: "truss-tower", position: { x: 8, y: 3, z: 6 } }];
    expect(reviewFlags(bay, move)).toEqual(["truss-tower clearance is unmeasured", "required clearance between truss-tower and fire-exit is unknown"]);
    expect(reviewFlags(venue, expert)).toEqual([]); // seating has measured or estimated dimensions
    const unknownStage = { ...venue, measurements: venue.measurements.map((m) => (m.target === "stage" && m.axis === "height" ? { ...m, value: null, provenance: "unmeasured" as const } : m)) };
    expect(reviewFlags(unknownStage, [{ type: "resize", id: "stage", size: { width: 8, depth: 4, height: 0.8 } }])).toEqual(["stage height is unmeasured"]);
  });

  it("54: a better-scoring candidate with a hard violation is refused at preview", async () => {
    // A learned scorer that prefers fewer metres moved would put tooClose first.
    const prefersTooClose = (f: { moved: number }) => -Math.abs(f.moved - 0.4);
    const ranked = await rank(input, [expert, tooClose], prefersTooClose as never);
    expect(ranked[0].ops).toBe(tooClose);
    const plan = previewPlan(scene(), ranked, 4, venue.constraints);
    expect(plan.previewable.map((p) => p.candidate.ops)).toEqual([expert]);
    expect(plan.refused).toEqual([{ id: ranked[0].id, source: null, reasons: ["stage and seating are 0.60 m apart; 1.2 m needed"] }]);
  });

  it("55: duplicate operations normalize to one candidate with one id", async () => {
    const reordered: SceneOp[] = [{ position: { z: 2.5, y: 0.75, x: 0 }, id: "seating", type: "move" } as SceneOp];
    const doubled: SceneOp[] = [...expert, ...expert];
    expect(normalizeOps(doubled)).toEqual(normalizeOps(expert));
    expect(await candidateId(normalizeOps(doubled))).toBe(await candidateId(expert));
    expect(await candidateId(reordered)).toBe(await candidateId(expert));
    const ranked = await rank(input, [expert, doubled, reordered, nudge]);
    expect(ranked).toHaveLength(2);
    expect(ranked.find((r) => r.ops === expert)!.duplicates).toBe(2);
    // A move away and back is not a duplicate: it is kept as written.
    const away: SceneOp[] = [...expert, { type: "move", id: "seating", position: { x: 1, y: 0.75, z: 2.5 } }, ...expert];
    expect(normalizeOps(away)).toHaveLength(3);
  });

  it("56: conflicting operations fail before preview, without applying anything", () => {
    const twoPlaces: SceneOp[] = [...expert, { type: "move", id: "seating", position: { x: 1, y: 0.75, z: 2.5 } }];
    const afterRemove: SceneOp[] = [{ type: "remove", id: "seating" }, ...expert];
    expect(opConflicts(twoPlaces)).toEqual([{ id: "seating", message: "move on seating is given two different values" }]);
    expect(opConflicts(afterRemove)).toEqual([{ id: "seating", message: "move on seating after the candidate removes it" }]);
    const s = Object.freeze(scene());
    const check = checkCandidate(s, { id: "c", ops: afterRemove, baseRevision: 4 });
    expect(check.problems[0]).toEqual({ code: "invalid-operation", message: "move on seating after the candidate removes it", objectIds: ["seating"] });
    expect(opConflicts(expert)).toEqual([]);
  });

  it("58: a designer's correction after preview is a new candidate; the original stays as it was", async () => {
    const [original] = await rank(input, [{ ops: nudge, source: { kind: "ranker", ref: "stub-ranker" } }]);
    const frozen = JSON.stringify(original);
    const fixed = await correctCandidate(original, [{ type: "move", id: "seating", position: { x: 0, y: 0.75, z: 2.5 } }]);
    expect(fixed.id).toBe(await candidateId(expert));
    expect(fixed.id).not.toBe(original.id);
    expect(fixed.source).toEqual({ kind: "designer", ref: "stub-ranker", correctedFrom: original.id });
    expect(fixed.correction).toEqual({ changedOps: 1, originalOps: 1 });
    expect(JSON.stringify(original)).toBe(frozen);
    expect(checkCandidate(scene(), { ...fixed, baseRevision: 4 }).ok).toBe(true);
  });

  it("60: nothing is accepted without a completed assessment covering every review flag", () => {
    const s = scene();
    const flags = ["seating depth is unmeasured"];
    for (const a of [null, { status: "pending" as const, by: "reviewer-a1", reviewed: flags }]) {
      const r = acceptProposal(s, { ops: expert, flags }, a);
      expect(r).toMatchObject({ accepted: false, undo: null });
      expect(r.scene).toBe(s);
    }
    expect(acceptProposal(s, { ops: expert, flags }, { status: "completed", by: "reviewer-a1", reviewed: [] }).reasons).toEqual(["not assessed: seating depth is unmeasured"]);
    const ok = acceptProposal(s, { ops: expert, flags }, { status: "completed", by: "reviewer-a1", reviewed: flags });
    expect(ok).toMatchObject({ accepted: true, reasons: [] });
    expect(ok.scene.revision).toBe(5);
  });
});

describe("editing continuity (items 61–66)", () => {
  it("61: operations resolve by stable object id, not by name or position in the list", () => {
    const s = scene();
    const renamedAndReordered = { ...s, objects: [...s.objects].reverse().map((o) => (o.id === "seating" ? { ...o, name: "Rake (renamed)" } : o)) };
    const targets = targetsOf(s, expert);
    expect(checkCandidate(renamedAndReordered, { id: "c", ops: expert, baseRevision: 4 }).ok).toBe(true);
    // Renaming changes the object, so a candidate pinned to the old one is told so.
    expect(checkCandidate(renamedAndReordered, { id: "c", ops: expert, baseRevision: 4, targets }).problems.map((p) => p.message)).toEqual([
      "seating was replaced or changed after the proposal was made",
    ]);
    expect(checkCandidate({ ...s, objects: [...s.objects].reverse() }, { id: "c", ops: expert, baseRevision: 4, targets }).ok).toBe(true);
  });

  it("62: a target removed and re-added under the same id is stale, even at the same revision", () => {
    const s = scene();
    const targets = targetsOf(s, expert);
    const seating = s.objects.find((o) => o.id === "seating")!;
    const replaced = { ...s, objects: s.objects.map((o) => (o.id === "seating" ? { ...seating, size: { ...seating.size, depth: 2 } } : o)) };
    const check = checkCandidate(replaced, { id: "c", ops: expert, baseRevision: 4, targets });
    expect(check.ok).toBe(false);
    expect(check.problems).toContainEqual({ code: "invalid-reference", message: "seating was replaced or changed after the proposal was made", objectIds: ["seating"] });
  });

  it("63: unsupported topology stays a manual decision and is never previewed", async () => {
    const remove: SceneOp[] = [{ type: "remove", id: "seating" }];
    const lock: SceneOp[] = [{ type: "set locked", id: "stage", locked: true }];
    const ranked = await rank(input, [{ ops: remove, source: { kind: "rules", ref: "authored-rules/1" } }, lock, expert]);
    const plan = previewPlan(scene(), ranked, 4, venue.constraints);
    expect(plan.previewable.map((p) => p.candidate.ops)).toEqual([expert]);
    expect(plan.manual.map((m) => m.reasons).sort()).toEqual([["remove is a manual decision"], ["set locked is a manual decision"]]);
    expect(plan.manual.find((m) => m.reasons[0].startsWith("remove"))!.source).toEqual({ kind: "rules", ref: "authored-rules/1" });
  });

  it("64: source provenance stays visible after ranking and through the preview gate", async () => {
    const ranked = await rank(input, [
      { ops: expert, source: { kind: "geometry", ref: "mock/correct" } },
      { ops: tooClose, source: { kind: "ranker", ref: "stub-ranker" } },
      { ops: [...expert], source: { kind: "rules", ref: "authored-rules/1" } },
    ]);
    expect(ranked.map((r) => r.source)).toEqual([{ kind: "geometry", ref: "mock/correct" }, { kind: "ranker", ref: "stub-ranker" }]);
    const plan = previewPlan(scene(), ranked, 4, venue.constraints);
    expect(plan.previewable[0].candidate.source).toEqual({ kind: "geometry", ref: "mock/correct" });
    expect(plan.refused[0].source).toEqual({ kind: "ranker", ref: "stub-ranker" });
  });

  it("65: rejecting every candidate leaves the scene and its revision exactly as they were", async () => {
    const s = Object.freeze(scene());
    const snapshot = JSON.stringify(s);
    const ranked = await rank(input, [expert, nudge, tooClose]);
    let current = s;
    for (const c of ranked) current = decide(current, c.ops, "cancel").scene;
    expect(current).toBe(s);
    expect(current.revision).toBe(4);
    expect(JSON.stringify(current)).toBe(snapshot);
  });

  it("66: previewing a second candidate leaves the first preview untouched", async () => {
    const s = Object.freeze(scene());
    const [a, b] = (await rank(input, [expert, nudge])) as Scored[];
    const first = proposalDiff(s, a.ops), firstText = JSON.stringify(first), aOps = JSON.stringify(a.ops);
    const second = proposalDiff(s, b.ops);
    expect(second).not.toEqual(first);
    expect(JSON.stringify(first)).toBe(firstText);
    expect(JSON.stringify(a.ops)).toBe(aOps);
    expect(proposalDiff(s, a.ops)).toEqual(first);
  });

  it("the blocked-route exhibition: moving the plinth previews; moving the locked partition is refused", async () => {
    const ex = exampleSchema.parse(exhibitBlockedRoute);
    const s = { ...sceneOf(ex.revisions[0].recipe, "scene-2"), revision: 1 };
    const ranked = await rank({ recipe: ex.revisions[0].recipe, constraints: ex.constraints }, [ex.edits[0].ops, [{ type: "move", id: "partition-north", position: { x: 0, y: 1.5, z: 3.5 } }]]);
    const plan = previewPlan(s, ranked, 1, ex.constraints);
    expect(plan.previewable.map((p) => p.candidate.ops)).toEqual([ex.edits[0].ops]);
    expect(plan.refused[0].reasons[0]).toMatch(/locked/i);
  });
});
