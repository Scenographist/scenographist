/**
 * #394 editing continuity through the supported path (Dec 12 items 67–69):
 * a ranked, previewed and assessed synthetic edit is applied through the
 * revisioned scene operations route, undone through the same route, and
 * checked against a take frozen before it. No model; stub ranking only.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { json, registerUser, requestAs, resetDatabase, type TestUser } from "./helpers";
import { createScene, edit, getScene, primitive } from "./scene-fixtures";
import { rank } from "../../shared/ranker/spec";
import { acceptProposal, inverseOps, previewPlan, targetsOf, checkCandidate } from "../../shared/ranker/proposal";
import type { Constraint, Recipe } from "../../shared/corpus/example";
import type { Scene, SceneObject, SceneOp } from "../../shared/scene";
import type { Take } from "../../shared/takes";

let user: TestUser, sceneId: string;
const constraints: Constraint[] = [{ kind: "min-clearance", between: ["plinth", "screen"], metres: 1 }];
const recipeOf = (s: Scene): Recipe => ({ discipline: s.discipline, bounds: s.bounds, objects: s.objects }) as unknown as Recipe;
const others = (s: Scene, touched: string[]) => s.objects.filter((o) => !touched.includes(o.id)).sort((a, b) => a.id.localeCompare(b.id));
const strip = (objects: SceneObject[]) => objects.map(({ provenance: _p, ...o }) => o);

beforeEach(async () => {
  await resetDatabase();
  user = await registerUser("ranker-continuity@example.test");
  sceneId = (await createScene(user)).id;
  const res = await edit(user, sceneId, [
    { type: "add", object: primitive("box", "plinth", { position: { x: 0, y: 0.5, z: 0 }, size: { width: 1, depth: 1, height: 1 } }) },
    { type: "add", object: primitive("box", "screen", { position: { x: 1.5, y: 1, z: 0 }, size: { width: 0.2, depth: 2, height: 2 } }) },
    { type: "add", object: primitive("box", "bench", { position: { x: -5, y: 0.25, z: 4 }, size: { width: 1.5, depth: 0.5, height: 0.5 }, locked: true }) },
  ]);
  expect(res.status).toBe(200);
});

async function proposal(s: Scene) {
  const fix: SceneOp[] = [{ type: "move", id: "plinth", position: { x: -1, y: 0.5, z: 0 } }];
  const tooClose: SceneOp[] = [{ type: "move", id: "plinth", position: { x: 0.2, y: 0.5, z: 0 } }];
  const ranked = await rank({ recipe: recipeOf(s), constraints }, [
    { ops: tooClose, source: { kind: "ranker", ref: "stub-ranker" } },
    { ops: fix, source: { kind: "rules", ref: "authored-rules/1" } },
  ]);
  const plan = previewPlan(s, ranked, s.revision, constraints);
  expect(plan.previewable).toHaveLength(1);
  return { candidate: plan.previewable[0].candidate, targets: targetsOf(s, fix) };
}

describe("applying a ranked edit through the revisioned path", () => {
  it("67: applies one approved synthetic operation, and the reopened scene shows it with its source kept", async () => {
    const before = await getScene(user, sceneId);
    const { candidate, targets } = await proposal(before);
    expect(candidate.source).toEqual({ kind: "rules", ref: "authored-rules/1" });
    const decided = acceptProposal(before, { ops: candidate.ops, flags: [] }, { status: "completed", by: "reviewer-a1", reviewed: [] });
    expect(decided.accepted).toBe(true);
    // Unapproved, nothing is sent.
    expect(acceptProposal(before, { ops: candidate.ops, flags: [] }, null).accepted).toBe(false);
    expect(checkCandidate(before, { ...candidate, baseRevision: before.revision, targets }).ok).toBe(true);
    const res = await requestAs(user, `/api/scenes/${sceneId}/ops`, json("POST", { baseRevision: before.revision, ops: candidate.ops }));
    expect(res.status).toBe(200);
    const reopened = await getScene(user, sceneId);
    expect(reopened.revision).toBe(before.revision + 1);
    expect(reopened.objects.find((o) => o.id === "plinth")!.position).toEqual({ x: -1, y: 0.5, z: 0 });
    // The route and the local preview agree on the result.
    expect(strip(reopened.objects).sort((a, b) => a.id.localeCompare(b.id))).toEqual(strip(decided.scene.objects).sort((a, b) => a.id.localeCompare(b.id)));
    // A lost acknowledgement retried with the old base revision is refused, not applied twice.
    const retry = await requestAs(user, `/api/scenes/${sceneId}/ops`, json("POST", { baseRevision: before.revision, ops: candidate.ops }));
    expect(retry.status).toBe(409);
    expect((await getScene(user, sceneId)).revision).toBe(reopened.revision);
    // And the stale candidate no longer passes the preview check.
    expect(checkCandidate(reopened, { ...candidate, baseRevision: before.revision, targets }).ok).toBe(false);
  });

  it("68: undo through the same path restores the edited object; unrelated ids and fields never change", async () => {
    const before = await getScene(user, sceneId);
    const { candidate } = await proposal(before);
    const undo = inverseOps(before, candidate.ops);
    expect(undo).toEqual([{ type: "move", id: "plinth", position: { x: 0, y: 0.5, z: 0 } }]);
    expect((await edit(user, sceneId, candidate.ops)).status).toBe(200);
    const applied = await getScene(user, sceneId);
    expect(strip(others(applied, ["plinth"]))).toEqual(strip(others(before, ["plinth"])));
    expect((await edit(user, sceneId, undo)).status).toBe(200);
    const undone = await getScene(user, sceneId);
    expect(undone.revision).toBe(before.revision + 2);
    expect(strip(undone.objects).sort((a, b) => a.id.localeCompare(b.id))).toEqual(strip(before.objects).sort((a, b) => a.id.localeCompare(b.id)));
    expect(undone.objects.map((o) => o.id).sort()).toEqual(before.objects.map((o) => o.id).sort());
  });

  it("69: a take frozen before the edit excludes it, before and after undo", async () => {
    const takeRes = await requestAs(user, `/api/scenes/${sceneId}/takes`, json("POST", { name: "Before ranked edit" }));
    expect(takeRes.status).toBe(201);
    const take = (await takeRes.json()) as Take;
    const before = await getScene(user, sceneId);
    const { candidate } = await proposal(before);
    expect((await edit(user, sceneId, candidate.ops)).status).toBe(200);
    const read = async () => (await (await requestAs(user, `/api/takes/${take.id}`)).json()) as Take;
    const frozen = await read();
    expect(frozen.snapshot!.objects.find((o) => o.id === "plinth")!.position).toEqual({ x: 0, y: 0.5, z: 0 });
    expect((await getScene(user, sceneId)).objects.find((o) => o.id === "plinth")!.position).toEqual({ x: -1, y: 0.5, z: 0 });
    expect((await edit(user, sceneId, inverseOps(before, candidate.ops))).status).toBe(200);
    expect((await read()).snapshot).toEqual(frozen.snapshot);
  });
});
