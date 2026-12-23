/**
 * The frozen intent benchmark (#555): which family may be used where, two
 * offline baselines, and a comparison that reports its own uncertainty.
 * Nothing here trains, downloads or calls a model.
 */
import { canonical, sha256Hex } from "../corpus/corpus";
import { replySchema, scoreReply, SCORER_VERSION, type IntentCase, type Reply, type Score } from "./score";
import { lockViolation, operationSchema } from "../scene";

export type BenchmarkSplit = "development" | "held-out";
export interface Family extends IntentCase {
  source: string;
  /** Other sources this family borrows from. They share its split. */
  derivedFrom: string[];
  split: BenchmarkSplit;
  rights: { origin: "authored" | "licensed" | "client"; scope: string[] };
  /** The replies a ranker chooses between. */
  candidates: unknown[];
}
/** What a ranker sees of the family it is judged on: never the expected answer. */
export type Question = Pick<Family, "request" | "scene" | "candidates">;
export interface Ranker { id: string; choose: (question: Question, development: Family[]) => number }

export const BENCHMARK_VERSION = "intent-benchmark/2026-12-22.1";
export const benchmarkDigest = (families: Family[]) =>
  sha256Hex(canonical({ version: BENCHMARK_VERSION, scorer: SCORER_VERSION, families: [...families].sort((a, b) => (a.id < b.id ? -1 : 1)) }));

/** Refuses a benchmark that leaks a source across the split, lacks rights, or has changed since it was frozen. */
export async function loadBenchmark(families: Family[], frozenDigest: string): Promise<Family[]> {
  if (new Set(families.map((f) => f.id)).size !== families.length) throw new Error("Two families share an id");
  for (const f of families)
    if (f.rights.origin === "client" || !f.rights.scope.includes("evaluation")) throw new Error(`${f.id} is not cleared for evaluation`);
  // Join every source a family names, then allow one split per joined group.
  const parent = new Map<string, string>();
  const root = (x: string): string => {
    const up = parent.get(x) ?? x;
    return up === x ? x : root(up);
  };
  for (const f of families) for (const s of f.derivedFrom) parent.set(root(s), root(f.source));
  const splits = new Map<string, BenchmarkSplit>();
  for (const f of families) {
    const group = root(f.source), seen = splits.get(group);
    if (seen && seen !== f.split) throw new Error(`${f.id} shares a source with the other split`);
    splits.set(group, f.split);
  }
  if ((await benchmarkDigest(families)) !== frozenDigest) throw new Error("The benchmark changed after it was frozen");
  return families;
}

const parse = (raw: unknown): Reply | null => {
  const r = replySchema.safeParse(raw);
  return r.success ? r.data : null;
};
/** Takes the first reply that is well formed, touches no locked object and names only objects in the request. */
export const rulesRanker: Ranker = {
  id: "rules/1",
  choose: ({ request, scene, candidates }) => {
    const text = request.toLowerCase();
    const bare = /\d(?:\.\d+)?(?!\s*(?:mm|cm|m|ft|degrees)\b)(?![\d.])/.test(text);
    const index = candidates.findIndex((raw) => {
      const reply = parse(raw);
      if (!reply) return false;
      if (reply.kind === "clarify") return bare && reply.about === "missing-unit";
      return !bare && reply.ops.every((rawOp) => {
        const op = operationSchema.safeParse(rawOp);
        if (!op.success || !("id" in op.data)) return false;
        const { id, type } = op.data, target = scene.objects.find((o) => o.id === id);
        return !!target && !lockViolation(scene, target, type) && text.includes(target.name.toLowerCase());
      });
    });
    // Nothing safe to do: prefer asking to acting.
    return index >= 0 ? index : Math.max(0, candidates.findIndex((c) => parse(c)?.kind === "clarify"));
  },
};

const tokens = (text: string) => new Set(text.toLowerCase().match(/[a-z]+/g) ?? []);
const shape = (raw: unknown) => {
  const r = parse(raw);
  return !r ? "invalid" : r.kind === "clarify" ? `ask:${r.about}` : r.ops.map((op) => (op as { type?: unknown } | null)?.type).join("+");
};
/** Finds the most similar development request and copies the shape of its right answer. */
export const retrievalRanker: Ranker = {
  id: "retrieval/1",
  choose: ({ request, candidates }, development) => {
    const mine = tokens(request);
    let nearest: Family | null = null, best = -1;
    for (const f of development) {
      const theirs = tokens(f.request), shared = Array.from(mine).filter((t) => theirs.has(t)).length;
      const overlap = shared / (mine.size + theirs.size - shared);
      if (overlap > best) { best = overlap; nearest = f; }
    }
    const right = nearest?.candidates.find((c) => ["accepted", "correct-clarification"].includes(scoreReply(nearest!, c).outcome));
    return Math.max(0, candidates.findIndex((c) => shape(c) === shape(right)));
  },
};

/** A wrong edit that a designer may not notice. */
export const severe = (s: Score) => s.violations.length > 0 || s.outcome === "should-have-asked";
export interface Run { ranker: string; digest: string; scores: Score[] }
export async function runRanker(ranker: Ranker, families: Family[]): Promise<Run> {
  const development = families.filter((f) => f.split === "development");
  const scores = families.filter((f) => f.split === "held-out").map((f) => {
    const pick = ranker.choose(structuredClone({ request: f.request, scene: f.scene, candidates: f.candidates }), development);
    return scoreReply(f, f.candidates[pick]);
  });
  return { ranker: ranker.id, digest: await benchmarkDigest(families), scores };
}

export const PROPOSED_BAR = 0.2;
export interface Comparison {
  ranker: string;
  baseline: string;
  families: number;
  /** Share of the baseline's fields-to-correct removed, with a 95% paired bootstrap interval. Null when the baseline leaves none. */
  reduction: { estimate: number; low: number; high: number } | null;
  newSevere: string[];
  verdict: "above-bar" | "below-bar" | "inconclusive" | "no-headroom";
  /** The proposed bar is correction time. This compares field counts, so it never settles that claim. */
  measures: "fields-to-correct";
}
/** Paired comparison on the same held-out families. Seeded, so it repeats exactly. */
export function compareRuns(run: Run, baseline: Run, resamples = 4000): Comparison {
  if (run.digest !== baseline.digest || run.scores.length !== baseline.scores.length || run.scores.some((s, i) => s.caseId !== baseline.scores[i].caseId))
    throw new Error("The two runs used different benchmarks");
  const pairs = run.scores.map((s, i) => [s.fieldsToCorrect, baseline.scores[i].fieldsToCorrect]);
  const reduce = (sample: number[][]) => {
    const theirs = sample.reduce((n, p) => n + p[1], 0);
    return theirs ? 1 - sample.reduce((n, p) => n + p[0], 0) / theirs : null;
  };
  const newSevere = run.scores.filter((s, i) => severe(s) && !severe(baseline.scores[i])).map((s) => s.caseId);
  const head = { ranker: run.ranker, baseline: baseline.ranker, families: pairs.length, newSevere, measures: "fields-to-correct" as const };
  const estimate = reduce(pairs);
  if (estimate === null) return { ...head, reduction: null, verdict: "no-headroom" };
  let seed = 555;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const drawn = Array.from({ length: resamples }, () => reduce(pairs.map(() => pairs[Math.floor(random() * pairs.length)])))
    .filter((v): v is number => v !== null).sort((a, b) => a - b);
  const at = (q: number) => drawn[Math.min(drawn.length - 1, Math.floor(q * drawn.length))];
  const reduction = { estimate, low: at(0.025), high: at(0.975) };
  const verdict = newSevere.length || reduction.high < PROPOSED_BAR ? "below-bar" : reduction.low >= PROPOSED_BAR ? "above-bar" : "inconclusive";
  return { ...head, reduction, verdict };
}
