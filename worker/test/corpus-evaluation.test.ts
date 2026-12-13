/**
 * Offline evaluation runner (#375, #394). Authored rules and recorded
 * responses only; no model is called. Fixture results, not acceptance.
 */
import { describe, expect, it } from "vitest";
import { heldOutBriefs } from "../../evals/corpus/heldout";
import { authoredExamples } from "../../evals/corpus/examples";
import {
  TICKS_PER_SECOND,
  evaluate,
  exportResults,
  loadHeldOut,
  recordedRunner,
  rulesPredict,
  rulesRunner,
  scoreBrief,
  type Runner,
} from "../../shared/corpus/evaluate";
import { recipeSchema } from "../../shared/corpus/example";
import committed from "../../evals/corpus/results.json";

const briefs = () => loadHeldOut(heldOutBriefs, authoredExamples.map((e) => e.familyId));
const pinned = (recordings: unknown[]) =>
  recordedRunner({ schema: "scenographist.baseline-recordings/v1", model: "@cf/example/pinned", listVersion: "2026-12-11.1", recordings });

describe("loader", () => {
  it("gives every runner the same frozen held-out briefs, one per venue, game and film", () => {
    const b = briefs();
    expect(b.map((x) => x.domain).sort()).toEqual(["film", "game", "venue"]);
    expect(Object.isFrozen(b[0])).toBe(true);
    const seen: string[][] = [];
    const spy = (id: string): Runner => ({ id, run: (brief) => (seen.push([id, brief.id, brief.brief]), { status: "missing", reason: "spy" }) });
    evaluate([spy("a"), spy("b")], b);
    expect(seen.filter((s) => s[0] === "a").map((s) => s.slice(1))).toEqual(seen.filter((s) => s[0] === "b").map((s) => s.slice(1)));
  });

  it("refuses a held-out brief from a corpus family or a repeated id", () => {
    expect(() => loadHeldOut(heldOutBriefs, ["heldout-fam-corridor"])).toThrow(/shares family/);
    expect(() => loadHeldOut([heldOutBriefs[0], heldOutBriefs[0]], [])).toThrow(/Duplicate/);
  });
});

describe("authored rules", () => {
  it.each(heldOutBriefs.map((b) => [b.domain, b] as const))("produces a valid native recipe for the %s brief", (_d, brief) => {
    const p = rulesPredict(brief);
    expect(recipeSchema.safeParse(p.recipe).success).toBe(true);
    expect(rulesPredict(brief)).toEqual(p); // deterministic
    const s = scoreBrief(rulesRunner, brief);
    expect(s).toMatchObject({ status: "scored", evidence: "authored-rules", costUsd: 0, latencyMs: null });
  });
});

describe("metrics", () => {
  it("measures coverage, failures by type, edit survival and cue residuals on the fixtures", () => {
    const { scores } = evaluate([rulesRunner], briefs());
    const by = Object.fromEntries(scores.map((s) => [s.briefId, s]));
    expect(by["heldout-venue-black-box"]).toMatchObject({ featuresRequested: 3, featuresCovered: 3, editSurvived: true, cueResiduals: [0] });
    // A real baseline failure: the rules pack the platform and the seating with no gap.
    expect(by["heldout-venue-black-box"].hardFailures).toEqual({ "min-clearance": 1 });
    expect(by["heldout-game-corridor"]).toMatchObject({ featuresCovered: 3, hardFailures: {}, cueResiduals: [0] });
    expect(by["heldout-film-kitchen"]).toMatchObject({ featuresCovered: 3, cueResiduals: [0] });
    for (const s of scores) expect(s.editSurvived).toBe(true);
  });

  it("counts hard constraint failures by type, including a feature the prediction never placed", () => {
    const misplaced: Runner = {
      id: "misplaced",
      run: (brief) => {
        const p = rulesPredict(brief);
        // Reverse the corridor order and drop the camera from the kitchen.
        const objects = brief.domain === "game" ? p.recipe.objects.map((o) => ({ ...o, position: { ...o.position, x: -o.position.x } }))
          : brief.domain === "film" ? p.recipe.objects.filter((o) => o.kind !== "camera") : p.recipe.objects;
        return { status: "predicted", evidence: "synthetic", prediction: { ...p, recipe: { ...p.recipe, objects } }, costUsd: null, latencyMs: null };
      },
    };
    const { summaries, scores } = evaluate([misplaced], briefs());
    expect(scores.find((s) => s.briefId === "heldout-game-corridor")!.hardFailures).toEqual({ "route-order": 2 });
    expect(scores.find((s) => s.briefId === "heldout-film-kitchen")!.hardFailures).toEqual({ "missing-reference": 1 });
    expect(scores.find((s) => s.briefId === "heldout-film-kitchen")!.featuresCovered).toBe(2);
    expect(summaries[0].hardFailures).toEqual({ "min-clearance": 1, "route-order": 2, "missing-reference": 1 });
  });

  it("reports a cue timing residual in seconds against the fixture target", () => {
    const late: Runner = {
      id: "late",
      run: (b) => ({ status: "predicted", evidence: "synthetic", prediction: { ...rulesPredict(b), cues: [{ label: "x", ticks: b.cues[0].targetTicks + TICKS_PER_SECOND / 4 }] }, costUsd: null, latencyMs: null }),
    };
    expect(evaluate([late], briefs()).summaries[0].meanCueResidualSeconds).toBe(0.25);
  });
});

describe("pinned baseline (recorded responses)", () => {
  it("reports every brief as missing when nothing was recorded, and cost and latency as unknown", () => {
    const { summaries, scores } = evaluate([pinned([])], briefs());
    expect(scores.every((s) => s.status === "missing")).toBe(true);
    expect(summaries[0]).toMatchObject({ scored: 0, missing: 3, coverage: null, editSurvival: null, costUsd: "unknown", latencyMs: "unknown", evidence: [] });
  });

  it("labels a synthetic recording apart from model evidence, and never exports its raw text", () => {
    const recordings = [
      {
        briefId: "heldout-film-kitchen", synthetic: true, costUsd: null, latencyMs: null,
        response: { objects: [{ name: "Kitchen island SECRET-RAW", kind: "box", x: 0, z: 0, width: 2, depth: 1, height: 0.9 }], cues: [{ label: "kettle", seconds: 8 }] },
      },
      { briefId: "heldout-game-corridor", synthetic: false, costUsd: 0.001, latencyMs: 900, response: { not: "the shape" } },
    ];
    const result = evaluate([pinned(recordings)], briefs());
    const film = result.scores.find((s) => s.briefId === "heldout-film-kitchen")!;
    expect(film).toMatchObject({ status: "scored", evidence: "synthetic", featuresCovered: 1, cueResiduals: [0.5] });
    expect(result.scores.find((s) => s.briefId === "heldout-game-corridor")!.status).toBe("missing");
    expect(result.summaries[0].evidence).toEqual(["synthetic"]);
    const exported = JSON.stringify(exportResults(result));
    expect(exported).not.toContain("SECRET-RAW");
    for (const b of heldOutBriefs) expect(exported).not.toContain(b.brief);
  });

  it("exports aggregates and a bounded set of sanitized failure examples", () => {
    const out = exportResults(evaluate([rulesRunner, pinned([])], briefs()), 2);
    expect(out).toMatchObject({ schema: "scenographist.corpus-evaluation/v1", fixtureOnly: true });
    expect(out.summaries.map((s) => s.runner)).toEqual(["authored-rules/1", "recorded:@cf/example/pinned@2026-12-11.1"]);
    expect(out.failureExamples.filter((f) => f.runner.startsWith("recorded:"))).toHaveLength(2);
    for (const f of out.failureExamples) expect(Object.keys(f).sort()).toEqual(["briefId", "domain", "kind", "message", "runner"]);
  });
});

describe("committed results", () => {
  it("evals/corpus/results.json is what script/evaluate-corpus.ts produces with no recordings", () => {
    const none = recordedRunner({ schema: "scenographist.baseline-recordings/v1", model: "unpinned", listVersion: "none", recordings: [] });
    expect(JSON.parse(JSON.stringify(exportResults(evaluate([rulesRunner, none], briefs()))))).toEqual(committed);
  });
});
