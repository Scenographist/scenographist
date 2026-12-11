/**
 * Offline runner for #416 held-out evaluation (#375 evaluation runner).
 * Consumes responses from any generator function (mocked here), scores them,
 * checks stability across repeated seeds, times evaluation over declared
 * scene sizes and writes a report that keeps every failure visible.
 */
import type { EvaluationResult, ExpectedAnswers, SpatialPlan, SpatialResponse } from "./contract";
import { baselineRows, canonical, evaluateResponse, percentile, scalePlan } from "./evaluate";

export const REPORT_SCHEMA = "scenographist.spatial-report/v0-local" as const;

export type Generator = (fixtureId: string, seed: number) => SpatialResponse;
export interface HeldOut {
  plan: SpatialPlan;
  expected: ExpectedAnswers;
}
/** A reviewer's judgment of one candidate, kept apart from machine checks. */
export interface ReviewRow {
  fixtureId: string;
  candidate: string;
  reviewer: string;
  judgment: "useful" | "not-useful";
  /** "professional" only for a completed designer assessment; synthetic rows say so. */
  kind: "synthetic" | "professional";
}

export async function runSuite(fixtures: HeldOut[], generate: Generator, seeds: number[]) {
  const runs: { fixtureId: string; seed: number; result: EvaluationResult }[] = [];
  for (const f of fixtures) for (const seed of seeds) runs.push({ fixtureId: f.plan.id, seed, result: await evaluateResponse(f.plan, f.expected, generate(f.plan.id, seed)) });
  const stability = fixtures.map((f) => {
    const outputs = new Set(runs.filter((r) => r.fixtureId === f.plan.id).map((r) => canonical(r.result)));
    return { fixtureId: f.plan.id, seeds: seeds.length, distinctResults: outputs.size, stable: outputs.size === 1 };
  });
  return { runs, stability };
}

/**
 * Time evaluation of one response at each declared scene size. `now` is
 * injected so tests can drive it; the script passes performance.now.
 */
export async function timeEvaluation(fixture: HeldOut, generate: Generator, sizes: number[], samples: number, now: () => number, decoyRoom = "D") {
  const rows: { objects: number; samples: number; p50Ms: number | null; p95Ms: number | null }[] = [];
  for (const n of sizes) {
    const plan = scalePlan(fixture.plan, n, decoyRoom);
    // Timing plans carry their own digest; labels are not scored here, only elapsed time.
    const expected = { ...fixture.expected, fixtureId: plan.id, planDigest: "timing-only" };
    const response = { ...generate(fixture.plan.id, 1), fixtureId: plan.id };
    const ms: number[] = [];
    for (let i = 0; i < samples; i++) {
      const t0 = now();
      await evaluateResponse(plan, expected, response);
      ms.push(now() - t0);
    }
    ms.sort((a, b) => a - b);
    rows.push({ objects: plan.objects.length, samples: ms.length, p50Ms: percentile(ms, 50), p95Ms: percentile(ms, 95) });
  }
  return rows;
}

export function buildReport(input: {
  fixtures: HeldOut[];
  suite: Awaited<ReturnType<typeof runSuite>>;
  reviews: ReviewRow[];
  timing: Awaited<ReturnType<typeof timeEvaluation>> | null;
  host: { runtime: string; platform: string } | null;
}) {
  const { fixtures, suite, reviews, timing, host } = input;
  const failures = suite.runs
    .filter((r) => !r.result.passed)
    .map((r) => ({
      fixtureId: r.fixtureId,
      seed: r.seed,
      status: r.result.status,
      reasons: [
        ...r.result.referenceErrors,
        ...r.result.candidates.flatMap((c) => [...c.violations.map((v) => `${c.id}: ${v.detail}`), ...(c.lengthCorrect ? [] : [`${c.id}: length ${c.lengthClaimM.toFixed(3)} m claimed, ${c.lengthComputedM.toFixed(3)} m computed`])]),
        ...(r.result.refusal && !r.result.refusal.correct ? [`refusal ${r.result.refusal.got ?? "missing"}, expected ${r.result.refusal.expected ?? "none"}, ${r.result.refusal.editsReturned} edits returned`] : []),
        ...(r.result.coverage && !r.result.coverage.met ? [`coverage: matched [${r.result.coverage.matched.join(", ")}] of [${r.result.coverage.expected.join(", ")}]`] : []),
        ...(r.result.ranking && !r.result.ranking.correct ? [`ranking [${r.result.ranking.got.join(", ")}], expected [${r.result.ranking.expected.join(", ")}]`] : []),
        ...(r.result.explanation ?? []).filter((e) => e.missing.length).map((e) => `${e.candidate} does not explain ${e.missing.join(", ")}`),
        ...(r.result.status === "stale" ? ["response is for another input revision"] : []),
        ...(r.result.status === "label-mismatch" ? ["labels do not belong to this plan or family"] : []),
      ],
    }));
  // A row is disputed when reviewers disagree; both judgments stay in the report.
  const byCandidate = new Map<string, ReviewRow[]>();
  for (const r of reviews) byCandidate.set(`${r.fixtureId}/${r.candidate}`, [...(byCandidate.get(`${r.fixtureId}/${r.candidate}`) ?? []), r]);
  const disputed = Array.from(byCandidate.entries())
    .filter(([, rows]) => new Set(rows.map((r) => r.judgment)).size > 1)
    .map(([key, rows]) => ({ key, judgments: rows.map((r) => ({ reviewer: r.reviewer, judgment: r.judgment, kind: r.kind })) }));
  const professional = reviews.filter((r) => r.kind === "professional");
  return {
    schema: REPORT_SCHEMA,
    fixtures: fixtures.map((f) => ({ id: f.plan.id, familyId: f.plan.familyId, planDigest: f.expected.planDigest, inputRevision: f.plan.inputRevision })),
    sources: Array.from(new Set(suite.runs.map((r) => r.result.source))).sort(),
    totals: { runs: suite.runs.length, passed: suite.runs.length - failures.length, failed: failures.length },
    failures,
    stability: suite.stability,
    baseline: fixtures.map((f) => ({ fixtureId: f.plan.id, rows: baselineRows(f.plan, f.expected) })),
    reviews: { synthetic: reviews.filter((r) => r.kind === "synthetic").length, professional: professional.length, disputed },
    professionalReview: professional.length
      ? { status: "recorded" as const, rows: professional.length }
      : { status: "pending" as const, reason: "No designer has scored usefulness or correction effort against manual placement (#416 acceptance, last item)." },
    timing: timing && host ? { host, rows: timing, note: "Local evaluator time only; not generator time and not a GPU benchmark." } : null,
    cost: { gpuHours: null, credits: null, currency: null, status: "unresolved" as const, reason: "No generator has run; cloud GPU rental (#150) has no approved rate or budget." },
  };
}
