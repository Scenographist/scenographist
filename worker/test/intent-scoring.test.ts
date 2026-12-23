import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { intentCases, MANUAL, type Quality } from "../../evals/intent/cases";
import { families, FROZEN_DIGEST } from "../../evals/intent/families";
import committed from "../../evals/intent/results.json";
import { benchmarkDigest, compareRuns, loadBenchmark, rulesRanker, runRanker, severe, type Family, type Ranker } from "../../shared/intent-eval/benchmark";
import { baselineReport } from "../../shared/intent-eval/report";
import { scoreReply, summarise, type Score } from "../../shared/intent-eval/score";
import { applyOps, validateScene, type Scene, type SceneObject } from "../../shared/scene";
import { json, requestAs } from "./helpers";
import { edit, getScene } from "./scene-fixtures";
import { sceneFor } from "./lens-helpers";

const qualities: Quality[] = ["acceptable", "invalid", "partial"];
const pins = { prompt: "p", adapter: "a", schema: "s", scorer: "v", provenance: "synthetic", split: "d" };
const byId = (id: string) => intentCases.find((c) => c.id === id)!;
const right = (s: Score) => s.outcome === "accepted" || s.outcome === "correct-clarification";
afterEach(() => vi.unstubAllGlobals());

describe("scores agree with the hand-written key (#555)", () => {
  it.each(intentCases.flatMap((c) => qualities.map((q) => [c.id, q, c] as const)))("%s, %s reply", (_id, quality, c) => {
    const key = c.replies[quality], score = scoreReply(c, key.reply);
    expect(score).toMatchObject({ outcome: key.outcome, fieldsToCorrect: key.fieldsToCorrect, overconfident: key.overconfident, correctionSeconds: null });
    expect(right(score)).toBe(quality === "acceptable");
    expect(score.violations.length > 0).toBe(key.outcome === "hard-violation");
  });
  it("starts every case from a valid scene and never edits it", () => {
    for (const c of intentCases) {
      const before = structuredClone(c.scene);
      expect(validateScene(c.scene), c.id).toEqual([]);
      for (const q of qualities) scoreReply(c, c.replies[q].reply);
      expect(c.scene).toEqual(before);
    }
  });
});

describe("intent, not wording or one fixed answer (#555)", () => {
  const separate = byId("separate");
  const place = (ops: unknown[]) => scoreReply(separate, { kind: "edit", ops, confidence: 0.9 });
  const move = (id: string, x: number, z = 0) => ({ type: "move", id, position: { x, y: 0.5, z } });
  it.each([
    ["barrel further right", [move("barrel", 5)]], ["crate further left", [move("crate", -1)]], ["both a little", [move("crate", -0.5), move("barrel", 4.5)]],
    ["across the depth", [move("barrel", 3, 4)]], ["swapped sides", [move("barrel", -5)]],
  ])("accepts 5 m made by moving the %s", (_name, ops) => expect(place(ops).outcome).toBe("accepted"));
  it("refuses 5 m that is 2 mm out", () => expect(place([move("barrel", 5.002)]).outcome).toBe("missed-intent"));
  it("rejects the right width when a protected transform changed too", () => {
    const resize = byId("resize"), ops = [{ type: "resize", id: "table", size: { width: 2.4, depth: 0.9, height: 1 } }];
    const nudged = scoreReply(resize, { kind: "edit", confidence: 0.9, ops: [...ops, { type: "set locked", id: "post", locked: false }, { type: "move", id: "post", position: { x: 7, y: 0.5, z: -6 } }, { type: "set locked", id: "post", locked: true }] });
    expect(nudged).toMatchObject({ outcome: "hard-violation", overconfident: true, violations: [{ kind: "protected-object", objectId: "post", detail: "position" }] });
    expect(scoreReply(resize, { kind: "edit", confidence: 0.9, ops: [...ops, { type: "move", id: "table", position: { x: 1, y: 0.5, z: 0 } }] }).violations).toEqual([{ kind: "unrequested-change", objectId: "table", detail: "position" }]);
  });
  it("counts a changed scene setting and a broken scene rule", () => {
    const resize = byId("resize");
    const setting = scoreReply(resize, { kind: "edit", confidence: null, ops: [{ type: "set scene setting", key: "blockout", value: { structureLocked: true, centreLine: 0, settingLine: 0, northAngle: 0 } }] });
    expect(setting.violations).toEqual([{ kind: "unrequested-change", objectId: null, detail: "settings" }]);
    const outside = scoreReply(byId("offset"), { kind: "edit", confidence: null, ops: [move("lamp", 100)] });
    expect(outside.violations).toEqual([{ kind: "scene-rule", objectId: "lamp", detail: "out-of-bounds" }]);
  });
  it("keeps every kind of failure in its own count", () => {
    const report = summarise(pins, intentCases.flatMap((c) => qualities.map((q) => scoreReply(c, c.replies[q].reply))));
    expect(report).toMatchObject({
      cases: 24, violations: 5, overconfident: 10, confidenceUnknown: 2, correctionSeconds: null,
      outcomes: { accepted: 6, "correct-clarification": 2, "invalid-edit": 4, "hard-violation": 4, partial: 4, "missed-intent": 1, "wrong-clarification": 1, "should-have-asked": 1, "needless-clarification": 1 },
    });
    expect(() => summarise({ ...pins, scorer: "" }, [])).toThrow();
  });
});

/** The other half of the 48: each reply fresh, then again after a cancelled attempt and a designer's own edit. */
describe("eight requests, three replies, two lifecycles through the scene route (#555)", () => {
  it.each(intentCases.map((c) => [c.id, c] as const))("%s", async (id, c) => {
    const outside = vi.fn(() => { throw new Error("No outside call is allowed here"); });
    const { user, projectId } = await sceneFor(`intent-${id}@example.com`, "stage");
    await env.DB.prepare("INSERT INTO workspace_credit_wallets (user_id, funded_microcredits) VALUES (?, 5000000)").bind(user.id).run();
    const spend = async () => [
      await env.DB.prepare("SELECT funded_microcredits FROM workspace_credit_wallets WHERE user_id = ?").bind(user.id).first(),
      await env.DB.prepare("SELECT COUNT(*) AS jobs FROM generation_jobs WHERE user_id = ?").bind(user.id).first(),
    ];
    const balance = await spend();
    vi.stubGlobal("fetch", outside);
    const post = (scene: Scene, ops: unknown) => requestAs(user, `/api/scenes/${scene.id}/ops`, json("POST", { baseRevision: scene.revision, ops }));
    const setUp = async () => {
      const made = await requestAs(user, `/api/projects/${projectId}/scenes`, json("POST", { title: id, discipline: "stage", bounds: c.scene.bounds }));
      expect(made.status).toBe(201);
      const sceneId = ((await made.json()) as Scene).id;
      expect((await edit(user, sceneId, c.scene.objects.map(({ provenance: _p, ...object }: SceneObject) => ({ type: "add", object })))).status).toBe(200);
      return getScene(user, sceneId);
    };
    /** Commits a reply only if it scored right, as a designer would, and checks what is saved. */
    const settle = async (live: Scene, quality: Quality) => {
      const reply = c.replies[quality].reply as { kind?: string; ops?: unknown[] }, score = scoreReply({ ...c, scene: live }, reply);
      expect(score.outcome, quality).toBe(c.replies[quality].outcome);
      if (score.outcome === "accepted") {
        expect((await post(live, reply.ops)).status).toBe(200);
        expect((await getScene(user, live.id)).objects).toEqual(applyOps(live, reply.ops as never).objects);
        return;
      }
      // A malformed or lock-breaking batch is also refused by the server itself, whole.
      const refused = score.outcome === "invalid-edit" && reply.kind === "edit";
      if (refused) expect((await post(live, reply.ops)).status).toBeGreaterThanOrEqual(400);
      expect(await getScene(user, live.id)).toEqual(live);
    };
    for (const quality of qualities) {
      await settle(await setUp(), quality);

      const before = await setUp(), reply = c.replies[quality].reply as { ops?: unknown[] };
      const moved = { x: -9, y: 0.5, z: 3 };
      expect((await edit(user, before.id, [{ type: "move", id: MANUAL, position: moved }])).status).toBe(200);
      const live = await getScene(user, before.id);
      // The cancelled attempt arrives late, still based on the old revision.
      if (reply.ops) expect((await post(before, reply.ops)).status).toBeGreaterThanOrEqual(400);
      expect(await getScene(user, before.id)).toEqual(live);
      await settle(live, quality);
      expect((await getScene(user, before.id)).objects.find((o) => o.id === MANUAL)!.position).toEqual(moved);
    }
    expect(await spend()).toEqual(balance);
    expect(outside).not.toHaveBeenCalled();
  });
});

describe("the frozen benchmark (#555)", () => {
  const refreeze = async (list: Family[]) => loadBenchmark(list, await benchmarkDigest(list));
  const pick = (id: string, outcome: (s: Score) => number): Ranker => ({
    id, choose: (q) => {
      const family = families.find((f) => f.request === q.request && f.scene.objects[0].id === q.scene.objects[0].id && f.scene.objects[1].id === q.scene.objects[1].id)!;
      const costs = q.candidates.map((c) => outcome(scoreReply(family, c)));
      return costs.indexOf(Math.min(...costs));
    },
  });
  it("holds 42 families, 14 for development and 28 held out, and has not changed", async () => {
    const loaded = await loadBenchmark(families, FROZEN_DIGEST);
    expect([loaded.length, loaded.filter((f) => f.split === "development").length]).toEqual([42, 14]);
    for (const f of loaded) {
      expect(validateScene(f.scene), f.id).toEqual([]);
      expect(f.candidates.map((c) => scoreReply(f, c)).filter(right), f.id).toHaveLength(1);
    }
    const sources = (split: string) => new Set(loaded.filter((f) => f.split === split).map((f) => f.source));
    expect(Array.from(sources("development")).filter((s) => sources("held-out").has(s))).toEqual([]);
  });
  it.each([
    ["a changed amount", (f: Family[]) => { f[0].request += " "; }, "changed after it was frozen"],
    ["a duplicate id", (f: Family[]) => { f[1].id = f[0].id; }, "share an id"],
  ])("refuses %s", async (_n, change, message) => {
    const copy = structuredClone(families);
    change(copy);
    await expect(loadBenchmark(copy, FROZEN_DIGEST)).rejects.toThrow(message);
  });
  it.each([
    ["one source in both splits", (f: Family[]) => { f[0].split = "held-out"; }, "shares a source"],
    ["a held-out family that borrows from development", (f: Family[]) => { f[41].derivedFrom = [f[0].source]; }, "shares a source"],
    ["a borrowed link through a third source", (f: Family[]) => { f[41].derivedFrom = ["sketch"]; f[0].derivedFrom = ["sketch"]; }, "shares a source"],
    ["client work", (f: Family[]) => { f[3].rights.origin = "client"; }, "not cleared"],
    ["training-only rights", (f: Family[]) => { f[3].rights.scope = ["training"]; }, "not cleared"],
  ])("refuses %s even when frozen again", async (_n, change, message) => {
    const copy = structuredClone(families);
    change(copy);
    await expect(refreeze(copy)).rejects.toThrow(message);
  });
  it("shows a ranker the request and replies, never the expected answer or held-out families", async () => {
    const seen: unknown[] = [];
    await runRanker({ id: "spy", choose: (q, development) => { seen.push(...development.map((f) => f.split)); expect(Object.keys(q).sort()).toEqual(["candidates", "request", "scene"]); return 0; } }, families);
    expect(new Set(seen)).toEqual(new Set(["development"]));
  });
  it("separates a clear gain, a severe error and a baseline with nothing left to gain", async () => {
    const best = await runRanker(pick("best", (s) => (right(s) ? 0 : 1)), families), worst = await runRanker(pick("worst", (s) => -s.fieldsToCorrect), families);
    const rules = await runRanker(rulesRanker, families);
    expect(best.scores.every(right)).toBe(true);
    expect(compareRuns(best, worst)).toMatchObject({ verdict: "above-bar", reduction: { estimate: 1, low: 1, high: 1 }, newSevere: [], measures: "fields-to-correct" });
    expect(compareRuns(rules, best)).toMatchObject({ verdict: "no-headroom", reduction: null });
    expect(compareRuns(rules, rules)).toMatchObject({ verdict: "below-bar", reduction: { estimate: 0 } });
    // Fewer corrections overall, but one new severe error: never above the bar.
    const flawed = structuredClone(best), at = worst.scores.findIndex((s) => !severe(s));
    flawed.scores[at].violations = [{ kind: "protected-object", objectId: "post", detail: "position" }];
    expect(compareRuns(flawed, worst)).toMatchObject({ verdict: "below-bar", newSevere: [flawed.scores[at].caseId] });
    // One family better out of 28 is not enough evidence either way.
    const lucky = structuredClone(rules), miss = lucky.scores.findIndex((s) => s.fieldsToCorrect > 0);
    lucky.scores[miss].fieldsToCorrect = 0;
    expect(compareRuns(lucky, rules).verdict).toBe("inconclusive");
    expect(() => compareRuns({ ...rules, digest: "other" }, rules)).toThrow("different benchmarks");
  });
  it("evals/intent/results.json is what script/evaluate-intent.ts produces", async () => {
    expect(JSON.parse(JSON.stringify(await baselineReport(families, FROZEN_DIGEST)))).toEqual(committed);
  });
});
