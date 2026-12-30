/**
 * Offline evaluation runner (#375 M2, #394 M3). Every runner gets the same
 * held-out briefs; each prediction becomes a native recipe and is scored the
 * same way. No runner here calls a model: the pinned Workers AI baseline is
 * read from recorded responses, and a brief without a recording is reported
 * as missing, never guessed. A recording marked synthetic is reported as
 * synthetic, apart from model evidence.
 *
 * Metrics per brief: requested features covered, hard constraint failures by
 * type (native validator and authored constraints), edit survival after
 * serialization, cue timing residuals against fixture targets, and cost and
 * latency, which stay null (unknown) unless measured.
 */
import { z } from "zod";
import {
  applyRecipeOps,
  constraintFailures,
  recipeSchema,
  sceneOf,
  type Constraint,
  type Domain,
  type Recipe,
} from "./example";
import { canonical } from "./corpus";
import { validateScene, type Discipline, type SceneObject, type SceneObjectInput } from "../scene";
import { placeComponent } from "../equipment/place";
import { fixtureOnBar } from "../lens/stage/sightlines";
import "../lens/film/schema";

export const TICKS_PER_SECOND = 705_600_000; // S09 project ticks (T1, #380)
export const RESULTS_SCHEMA = "scenographist.corpus-evaluation/v1" as const;

export interface HeldOutBrief {
  id: string;
  familyId: string;
  domain: Domain;
  discipline: Discipline;
  brief: string;
  /** Requested features; a feature is covered when an object's name or kind contains one of `matches`. */
  features: { name: string; matches: string[] }[];
  /** Constraints over features: "f0" is the object matched to features[0]. */
  constraints: Constraint[];
  cues: { label: string; targetTicks: number }[];
  /** A designer edit applied after the prediction: move the object matched to this feature along x. */
  edit: { objectIndex: number; dx: number };
}

export interface Prediction {
  recipe: Recipe;
  cues: { label: string; ticks: number }[];
}
export type Evidence = "authored-rules" | "model-recording" | "synthetic";
export type RunnerOutput =
  | { status: "predicted"; evidence: Evidence; prediction: Prediction; costUsd: number | null; latencyMs: number | null }
  | { status: "missing"; reason: string };
export interface Runner {
  id: string;
  run(brief: HeldOutBrief): RunnerOutput;
}

/** Refuse held-out briefs that share a family with the corpus, or that repeat an id. */
export function loadHeldOut(briefs: HeldOutBrief[], corpusFamilies: Iterable<string>): HeldOutBrief[] {
  const families = new Set(corpusFamilies), ids = new Set<string>();
  for (const b of briefs) {
    if (families.has(b.familyId)) throw new Error(`Held-out brief ${b.id} shares family ${b.familyId} with the corpus`);
    if (ids.has(b.id)) throw new Error(`Duplicate held-out brief ${b.id}`);
    ids.add(b.id);
  }
  // A frozen copy: no runner can change what the next runner sees.
  return Object.freeze(briefs.map((b) => Object.freeze(structuredClone(b)))) as HeldOutBrief[];
}

// ---------------------------------------------------------------- rules runner

type Size = [number, number, number];
/** Authored lexicon: words a rule recognises. `place` is a production component, built and laid out by shared/equipment/place.ts; the rest are blockout shapes (w, d, h metres). */
const LEXICON: ({ words: string[] } & ({ place: string; pair?: true } | { kind: string; group: SceneObjectInput["group"]; size: Size; params?: Record<string, unknown> }))[] = [
  { words: ["platform", "platforms", "stage"], kind: "platform", group: "set", size: [4, 3, 0.6], params: { deckThickness: 0.1 } },
  { words: ["seating", "seats", "rake"], place: "seating" },
  { words: ["standing area", "standing audience", "standing crowd"], place: "standing-area" },
  { words: ["tower", "towers"], place: "truss-tower" },
  { words: ["truss", "trusses"], place: "truss" },
  { words: ["lighting bar", "lighting bars"], place: "lighting-bar" },
  { words: ["moving head", "moving heads", "moving light", "moving lights"], place: "light-moving-head" },
  { words: ["fresnel", "fresnels"], place: "light-fresnel" },
  { words: ["wash light", "wash lights"], place: "light-wash" },
  { words: ["spotlight", "spotlights", "profile spot", "profile spots"], place: "light-profile" },
  { words: ["loudspeaker", "loudspeakers", "speaker", "speakers"], place: "speaker-point", pair: true },
  { words: ["line array", "line arrays"], place: "speaker-array", pair: true },
  { words: ["subwoofer", "subwoofers", "sub", "subs"], place: "speaker-sub", pair: true },
  { words: ["stage monitor", "stage monitors", "wedge", "wedges"], place: "speaker-monitor" },
  { words: ["projection screen", "projection screens"], place: "projection-screen" },
  { words: ["gauze", "scrim"], place: "projection-gauze" },
  { words: ["projector", "projectors"], place: "projector" },
  { words: ["led screen", "led screens", "video wall"], place: "led-screen" },
  { words: ["rigging point", "rigging points"], place: "rigging-point" },
  { words: ["hoist", "hoists", "chain motor", "chain motors"], place: "hoist" },
  { words: ["dimmer", "dimmers"], place: "dimmer" },
  { words: ["power distro", "power distribution"], place: "distro" },
  { words: ["lighting console", "lighting desk"], place: "lighting-console" },
  { words: ["sound console", "sound desk", "mixing desk"], place: "sound-console" },
  { words: ["door"], kind: "wall", group: "set", size: [2, 0.3, 2.4] },
  { words: ["crate", "crates"], kind: "box", group: "props", size: [1.2, 1.2, 1.2] },
  { words: ["terminal", "console", "desk"], kind: "box", group: "props", size: [1, 0.6, 1.1] },
  { words: ["island", "counter", "table"], kind: "box", group: "set", size: [2.4, 1.2, 0.9] },
  { words: ["fridge", "cabinet"], kind: "box", group: "props", size: [0.8, 0.7, 1.9] },
  { words: ["panel", "wall"], kind: "wall", group: "set", size: [2, 0.2, 2.2] },
];
const CAMERA = { sensorFormat: "Super 35", sensorWidth: 24.89, sensorHeight: 18.66, focalLength: 35, focusDistance: 5, aperture: 2.8, aspect: "2.39:1" };
const NUMBERS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
/** Layout order: what other pieces belong to comes first. */
const FIRST = ["lighting-bar", "truss", "projection-screen", "projection-gauze"];

/** The authored rules baseline: brief text in, native recipe out. Deterministic; reads no labels. */
export function rulesPredict(brief: Pick<HeldOutBrief, "brief" | "discipline">): Prediction {
  const text = brief.brief.toLowerCase();
  const dims = /(\d+(?:\.\d+)?)\s*m\s*by\s*(\d+(?:\.\d+)?)\s*m/.exec(text);
  const bounds = { width: dims ? Number(dims[1]) : 10, depth: dims ? Number(dims[2]) : 10, height: 6 };
  // Longer names first, and each word is read once: "stage monitors" is not a stage, nor "lighting desk" a desk.
  const phrases = LEXICON.flatMap((entry) => entry.words.map((word) => ({ word, entry }))).sort((a, b) => b.word.length - a.word.length);
  const found: { at: number; word: string; entry: (typeof LEXICON)[number] | "camera" }[] = [];
  let left = text;
  for (const { word, entry } of phrases)
    left = left.replace(new RegExp(`\\b${word}\\b`, "g"), (m, at: number) => {
      const earlier = found.find((f) => f.entry === entry);
      if (!earlier) found.push({ at, word, entry });
      else if (at < earlier.at) Object.assign(earlier, { at, word });
      return " ".repeat(m.length);
    });
  const cam = text.search(/\bcamera\b/);
  if (cam >= 0) found.push({ at: cam, word: "camera", entry: "camera" });
  found.sort((a, b) => a.at - b.at);
  const placed = found.filter((f) => f.entry !== "camera" && "kind" in f.entry);
  const step = bounds.width / (placed.length + 1);
  const objects: SceneObjectInput[] = [], id = () => `rule-${objects.length}`;
  const base = { parentId: null, role: "", rotation: { x: 0, y: 0, z: 0 }, status: "blockout" as const, asset: null, material: null, notes: null, visible: true, locked: false };
  for (const f of found) {
    if (f.entry === "camera")
      objects.push({ ...base, id: id(), name: "Camera", group: "cameras", kind: "camera", params: CAMERA, position: { x: 0, y: 1.5, z: bounds.depth / 2 - 1 }, size: { width: 0.5, depth: 0.5, height: 0.5 } });
    else if ("kind" in f.entry) {
      const [w, d, h] = f.entry.size, k = placed.indexOf(f);
      objects.push({ ...base, id: id(), name: f.word, group: f.entry.group, kind: f.entry.kind, params: f.entry.params ?? {}, position: { x: -bounds.width / 2 + step * (k + 1), y: h / 2, z: 0 }, size: { width: w, depth: d, height: h } });
    }
  }
  const scene = () => ({ bounds, objects: objects.map((o) => ({ ...o, provenance: "exact" }) as SceneObject) });
  const equipment = found.flatMap((f) => (f.entry !== "camera" && "place" in f.entry ? [{ ...f, entry: f.entry }] : []));
  const rank = (type: string) => (FIRST.includes(type) ? 0 : 1);
  for (const { at, word, entry } of equipment.sort((a, b) => rank(a.entry.place) - rank(b.entry.place) || a.at - b.at)) {
    // "four fresnels", "2 line arrays"; speakers named in the plural come as a pair.
    const said = /(\w+)\s+$/.exec(text.slice(0, at))?.[1] ?? "", n = /^\d+$/.test(said) ? Number(said) : NUMBERS.indexOf(said) + 1;
    const many = Math.min(24, Math.max(1, n || (entry.pair && word.endsWith("s") ? 2 : 1)));
    // A light with nothing to hang on brings its own bar.
    if (entry.place.startsWith("light-") && !objects.some((o) => o.kind === "lighting_position")) objects.push(placeComponent(scene(), { type: "lighting-bar" }, id()));
    for (let i = 0; i < many; i++) {
      // Hoists lift the first bar or truss, spread evenly along it.
      const bar = entry.place === "hoist" ? scene().objects.find((o) => o.kind === "lighting_position") : undefined;
      const at = bar && fixtureOnBar(bar, ((i + 0.5) / many) * bar.size.width);
      const object = placeComponent(scene(), {
        type: entry.place,
        ...(entry.pair && many === 2 ? { side: i ? "right" as const : "left" as const } : {}),
        ...(bar && at ? { on: bar.id, position: { ...at, y: at.y + bar.size.height / 2 + 0.5 } } : {}),
      }, id());
      objects.push({ ...object, name: many > 1 ? `${word} ${i + 1}` : word });
    }
  }
  const cues = Array.from(text.matchAll(/at (\d+(?:\.\d+)?) seconds?/g), (m) => ({ label: "cue", ticks: Math.round(Number(m[1]) * TICKS_PER_SECOND) }));
  return { recipe: { discipline: brief.discipline, bounds, objects }, cues };
}
export const rulesRunner: Runner = {
  id: "authored-rules/2",
  run: (brief) => ({ status: "predicted", evidence: "authored-rules", prediction: rulesPredict(brief), costUsd: 0, latencyMs: null }),
};

// ------------------------------------------------------- pinned baseline reader

export const recordingSchema = z
  .object({
    schema: z.literal("scenographist.baseline-recordings/v1"),
    /** The pinned model id and the assistance list version it was allowed under. */
    model: z.string().min(1),
    listVersion: z.string().min(1),
    recordings: z.array(
      z
        .object({
          briefId: z.string(),
          /** True for a hand-written stand-in; such a run is never reported as model evidence. */
          synthetic: z.boolean(),
          costUsd: z.number().nonnegative().nullable(),
          latencyMs: z.number().nonnegative().nullable(),
          response: z.unknown(),
        })
        .strict(),
    ),
  })
  .strict();
const responseSchema = z
  .object({
    objects: z.array(
      z.object({ name: z.string().max(200), kind: z.string().max(100), x: z.number(), z: z.number(), width: z.number(), depth: z.number(), height: z.number() }).strict(),
    ).max(200),
    cues: z.array(z.object({ label: z.string().max(200), seconds: z.number().nonnegative() }).strict()).max(50),
  })
  .strict();

/** Read recorded responses for a pinned baseline. Never calls a model. */
export function recordedRunner(raw: unknown): Runner {
  const file = recordingSchema.parse(raw);
  const byBrief = new Map(file.recordings.map((r) => [r.briefId, r]));
  return {
    id: `recorded:${file.model}@${file.listVersion}`,
    run(brief) {
      const rec = byBrief.get(brief.id);
      if (!rec) return { status: "missing", reason: "no recorded response for this brief" };
      const parsed = responseSchema.safeParse(rec.response);
      if (!parsed.success) return { status: "missing", reason: "recorded response does not match the expected shape" };
      const bounds = sceneBoundsFor(brief);
      const objects: SceneObjectInput[] = parsed.data.objects.map((o, i) => ({
        id: `rec-${i}`, parentId: null, name: o.name || "object", group: o.kind === "camera" ? "cameras" : "set", role: "",
        kind: o.kind, params: o.kind === "camera" ? CAMERA : o.kind === "platform" ? { deckThickness: 0.1 } : {},
        position: { x: o.x, y: o.height / 2, z: o.z }, size: { width: o.width, depth: o.depth, height: o.height },
        rotation: { x: 0, y: 0, z: 0 }, status: "blockout", asset: null, material: null, notes: null, visible: true, locked: false,
      }));
      return {
        status: "predicted",
        evidence: rec.synthetic ? "synthetic" : "model-recording",
        prediction: { recipe: { discipline: brief.discipline, bounds, objects }, cues: parsed.data.cues.map((c) => ({ label: c.label, ticks: Math.round(c.seconds * TICKS_PER_SECOND) })) },
        costUsd: rec.costUsd,
        latencyMs: rec.latencyMs,
      };
    },
  };
}
function sceneBoundsFor(brief: HeldOutBrief) {
  return rulesPredict(brief).recipe.bounds;
}

// --------------------------------------------------------------------- scoring

export interface BriefScore {
  runner: string;
  briefId: string;
  domain: Domain;
  status: "scored" | "missing" | "invalid";
  evidence: Evidence | null;
  featuresRequested: number;
  featuresCovered: number;
  hardFailures: Record<string, number>;
  /** null when the prediction could not be edited (no object for the edited feature). */
  editSurvived: boolean | null;
  /** Seconds, per target cue, nearest prediction; null when no cue was predicted. */
  cueResiduals: (number | null)[];
  costUsd: number | null;
  latencyMs: number | null;
  failures: { kind: string; message: string }[];
}

export function matchFeatures(recipe: Recipe, features: HeldOutBrief["features"]) {
  const used = new Set<string>();
  return features.map((f) => {
    const hit = recipe.objects.find((o) => !used.has(o.id) && f.matches.some((m) => `${o.name} ${o.kind}`.toLowerCase().includes(m)));
    if (hit) used.add(hit.id);
    return hit?.id ?? null;
  });
}
function resolveConstraint(c: Constraint, ids: (string | null)[]): Constraint {
  const r = (ref: string) => (/^f\d+$/.test(ref) ? ids[Number(ref.slice(1))] ?? `unmatched:${ref}` : ref);
  if (c.kind === "min-clearance") return { ...c, between: [r(c.between[0]), r(c.between[1])] };
  if (c.kind === "route-order") return { ...c, stops: c.stops.map(r) };
  return { ...c, cameraId: r(c.cameraId) };
}

export function scoreBrief(runner: Runner, brief: HeldOutBrief): BriefScore {
  const base: BriefScore = {
    runner: runner.id, briefId: brief.id, domain: brief.domain, status: "missing", evidence: null,
    featuresRequested: brief.features.length, featuresCovered: 0, hardFailures: {}, editSurvived: null,
    cueResiduals: brief.cues.map(() => null), costUsd: null, latencyMs: null, failures: [],
  };
  const out = runner.run(structuredClone(brief));
  if (out.status === "missing") return { ...base, failures: [{ kind: "missing", message: out.reason }] };
  const fail = (kind: string, message: string) => {
    base.hardFailures[kind] = (base.hardFailures[kind] ?? 0) + 1;
    base.failures.push({ kind, message: message.slice(0, 200) });
  };
  const parsed = recipeSchema.safeParse(out.prediction.recipe);
  if (!parsed.success) return { ...base, status: "invalid", evidence: out.evidence, failures: [{ kind: "schema", message: "prediction is not a native recipe" }] };
  const recipe = parsed.data;
  const ids = matchFeatures(recipe, brief.features);
  base.featuresCovered = ids.filter(Boolean).length;
  for (const v of validateScene(sceneOf(recipe))) fail(v.code, v.message);
  for (const f of constraintFailures(recipe, brief.constraints.map((c) => resolveConstraint(c, ids)))) fail(f.kind, f.message);
  // Edit survival: the designer's move, then a save and reload as JSON.
  const target = ids[brief.edit.objectIndex];
  if (target) {
    const o = recipe.objects.find((x) => x.id === target)!;
    const moved = { ...o.position, x: o.position.x + brief.edit.dx };
    try {
      const edited = applyRecipeOps(recipe, [{ type: "move", id: target, position: moved }]);
      const reloaded = recipeSchema.parse(JSON.parse(canonical(edited)));
      const back = reloaded.objects.find((x) => x.id === target);
      base.editSurvived = !!back && back.position.x === moved.x && canonical(reloaded) === canonical(edited);
    } catch {
      base.editSurvived = false;
    }
  }
  base.cueResiduals = brief.cues.map((target) =>
    out.prediction.cues.length ? Math.min(...out.prediction.cues.map((c) => Math.abs(c.ticks - target.targetTicks))) / TICKS_PER_SECOND : null,
  );
  return { ...base, status: "scored", evidence: out.evidence, costUsd: out.costUsd, latencyMs: out.latencyMs };
}

export interface RunnerSummary {
  runner: string;
  evidence: Evidence[];
  briefs: number;
  scored: number;
  missing: number;
  coverage: number | null;
  hardFailures: Record<string, number>;
  editSurvival: number | null;
  meanCueResidualSeconds: number | null;
  /** "unknown" unless every scored brief carries a measured value. */
  costUsd: number | "unknown";
  latencyMs: number | "unknown";
  byDomain: Record<string, { scored: number; coverage: number | null }>;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export function evaluate(runners: Runner[], briefs: HeldOutBrief[]) {
  const scores = runners.flatMap((r) => briefs.map((b) => scoreBrief(r, b)));
  const summaries: RunnerSummary[] = runners.map((r) => {
    const mine = scores.filter((s) => s.runner === r.id), scored = mine.filter((s) => s.status === "scored");
    const failures: Record<string, number> = {};
    for (const s of scored) for (const [k, n] of Object.entries(s.hardFailures)) failures[k] = (failures[k] ?? 0) + n;
    const edits = scored.map((s) => s.editSurvived).filter((v): v is boolean => v !== null);
    const residuals = scored.flatMap((s) => s.cueResiduals).filter((v): v is number => v !== null);
    const known = <K extends "costUsd" | "latencyMs">(k: K) =>
      scored.length && scored.every((s) => s[k] !== null) ? scored.reduce((a, s) => a + (s[k] as number), 0) : ("unknown" as const);
    const byDomain: RunnerSummary["byDomain"] = {};
    for (const d of Array.from(new Set(mine.map((s) => s.domain)))) {
      const ds = scored.filter((s) => s.domain === d);
      byDomain[d] = { scored: ds.length, coverage: mean(ds.map((s) => s.featuresCovered / s.featuresRequested)) };
    }
    return {
      runner: r.id,
      evidence: Array.from(new Set(scored.map((s) => s.evidence!))).sort(),
      briefs: mine.length,
      scored: scored.length,
      missing: mine.length - scored.length,
      coverage: mean(scored.map((s) => s.featuresCovered / s.featuresRequested)),
      hardFailures: failures,
      editSurvival: edits.length ? edits.filter(Boolean).length / edits.length : null,
      meanCueResidualSeconds: mean(residuals),
      costUsd: known("costUsd"),
      latencyMs: known("latencyMs"),
      byDomain,
    };
  });
  return { scores, summaries };
}

/**
 * Exportable results: aggregates plus up to `perRunner` failure examples each,
 * carrying ids, kinds and fixed messages only — never brief text or a raw
 * recorded response.
 */
export function exportResults(result: ReturnType<typeof evaluate>, perRunner = 5) {
  return {
    schema: RESULTS_SCHEMA,
    fixtureOnly: true as const,
    summaries: result.summaries,
    failureExamples: result.summaries.flatMap((s) =>
      result.scores
        .filter((x) => x.runner === s.runner)
        .flatMap((x) => x.failures.map((f) => ({ runner: x.runner, briefId: x.briefId, domain: x.domain, kind: f.kind, message: f.message })))
        .slice(0, perRunner),
    ),
  };
}
