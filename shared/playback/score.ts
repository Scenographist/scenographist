/**
 * #380 T1: the experience score. Tracks and cues are keyed by stable IDs and
 * target stable object, zone, stop, light, camera and media IDs; labels are for
 * people only. A take without a score plays an empty one; a score of a version
 * this build does not know is refused and never rewritten.
 */
import { z } from "zod";
import { frameRateProblem, isTick, MAX_TICK, TICKS_PER_SECOND } from "./ticks";

export const PLAYBACK_SCORE_VERSION = 1 as const;
/** Where a scene or take keeps its score: settings[PLAYBACK_SETTINGS_KEY]. */
export const PLAYBACK_SETTINGS_KEY = "playback-score";

export const targetKinds = ["object", "zone", "stop", "light", "camera", "media"] as const;
export type TargetKind = (typeof targetKinds)[number];
/**
 * `visible` is on from one half up. `move-*` (metres, scene axes) and `turn`
 * (degrees round the vertical, left is positive) are added to where the scene
 * puts the object, so a cue still fits after the object is moved in the editor.
 */
export const trackParams = ["intensity", "gain", "level", "visible", "move-x", "move-y", "move-z", "turn"] as const;
export type TrackParam = (typeof trackParams)[number];
/** What the parameters that change an object may be; the older ones were never limited here. */
const PARAM_RANGE: Partial<Record<TrackParam, readonly [number, number]>> = { visible: [0, 1], "move-x": [-1000, 1000], "move-y": [-1000, 1000], "move-z": [-1000, 1000], turn: [-3600, 3600] };
/** Why a value cannot be used for a parameter, or null. */
export function paramProblem(param: TrackParam, value: number): string | null {
  const range = PARAM_RANGE[param];
  return !Number.isFinite(value) ? "Values are finite numbers" : range && (value < range[0] || value > range[1]) ? `${param} runs from ${range[0]} to ${range[1]}` : null;
}

const stableId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/, "IDs are 1–200 letters, digits or . _ : / - and never change");
const tick = z.number().refine(isTick, "Ticks are whole numbers in the playable range");
const value = z.number().finite();

export const targetSchema = z.object({ kind: z.enum(targetKinds), id: z.string().min(1).max(200) }).strict();
export type Target = z.infer<typeof targetSchema>;

export const trackSchema = z.object({
  id: stableId,
  label: z.string().max(200).optional(),
  target: targetSchema,
  param: z.enum(trackParams),
  /** The value before any cue changes it. */
  base: value,
}).strict();
export type Track = z.infer<typeof trackSchema>;

/** A control point, `at` ticks after the cue fires. */
export const pointSchema = z.object({ at: tick, value }).strict();
export const changeSchema = z.object({
  trackId: stableId,
  /** "linear" ramps between points from the value at the moment the cue fires; "step" jumps at each point. */
  curve: z.enum(["linear", "step"]),
  points: z.array(pointSchema).min(1).max(64),
}).strict().superRefine((c, ctx) => {
  for (let i = 1; i < c.points.length; i++)
    if (c.points[i].at <= c.points[i - 1].at) ctx.addIssue({ code: "custom", message: "Control points must be in strictly increasing time", path: ["points", i, "at"] });
});
export type Change = z.infer<typeof changeSchema>;

export const triggerSchema = z.discriminatedUnion("type", [
  /** Fires when project time reaches `at`. */
  z.object({ type: z.literal("time"), at: tick }).strict(),
  /** Project time holds at `at` until Go releases and fires it. */
  z.object({ type: z.literal("manual"), at: tick }).strict(),
  /** Fires when a visitor goes from outside to inside the zone, no earlier than `after`. */
  z.object({ type: z.literal("zone-entry"), zoneId: z.string().min(1).max(200), after: tick.default(0), rearm: z.enum(["once", "every-entry"]).default("once") }).strict(),
]);
export type Trigger = z.infer<typeof triggerSchema>;

export const cueSchema = z.object({
  id: stableId,
  label: z.string().max(200).optional(),
  /** Breaks ties between cues at the same tick; then `id` breaks ties between equal orders. */
  order: z.number().int().min(0).max(1_000_000),
  /** The journey stop this cue belongs to, when authored at a stop (#386). */
  stopId: z.string().min(1).max(200).optional(),
  trigger: triggerSchema,
  changes: z.array(changeSchema).max(64),
}).strict();
export type Cue = z.infer<typeof cueSchema>;

export const scoreSchema = z.object({
  version: z.literal(PLAYBACK_SCORE_VERSION),
  frameRate: z.object({ num: z.number(), den: z.number() }).strict().superRefine((r, ctx) => { const p = frameRateProblem(r); if (p) ctx.addIssue({ code: "custom", message: p }); }),
  durationTicks: tick,
  /** Half-open [start, end): reaching `end` returns to `start`. */
  loop: z.object({ start: tick, end: tick }).strict().nullable(),
  tracks: z.array(trackSchema).max(500),
  cues: z.array(cueSchema).max(2000),
}).strict().superRefine((s, ctx) => {
  const ids = new Set<string>();
  for (const [kind, list] of [["tracks", s.tracks], ["cues", s.cues]] as const)
    list.forEach((item, i) => { if (ids.has(item.id)) ctx.addIssue({ code: "custom", message: `Duplicate ID: ${item.id}`, path: [kind, i, "id"] }); ids.add(item.id); });
  const tracks = new Set(s.tracks.map((t) => t.id));
  s.cues.forEach((cue, i) => cue.changes.forEach((c, j) => { if (!tracks.has(c.trackId)) ctx.addIssue({ code: "custom", message: `Unknown track: ${c.trackId}`, path: ["cues", i, "changes", j, "trackId"] }); }));
  const params = new Map(s.tracks.map((t) => [t.id, t.param]));
  s.tracks.forEach((t, i) => {
    if (PARAM_RANGE[t.param] && !["object", "light", "camera"].includes(t.target.kind)) ctx.addIssue({ code: "custom", message: `${t.param} changes a scene object, not a ${t.target.kind}`, path: ["tracks", i, "target"] });
    const problem = paramProblem(t.param, t.base);
    if (problem) ctx.addIssue({ code: "custom", message: problem, path: ["tracks", i, "base"] });
  });
  s.cues.forEach((cue, i) => cue.changes.forEach((c, j) => c.points.forEach((p, k) => {
    const param = params.get(c.trackId), problem = param && paramProblem(param, p.value);
    if (problem) ctx.addIssue({ code: "custom", message: problem, path: ["cues", i, "changes", j, "points", k, "value"] });
  })));
  if (s.loop && !(s.loop.start < s.loop.end && s.loop.end <= s.durationTicks)) ctx.addIssue({ code: "custom", message: "A loop needs start before end, within the score", path: ["loop"] });
});
export type Score = z.infer<typeof scoreSchema>;

export function emptyScore(): Score {
  return { version: PLAYBACK_SCORE_VERSION, frameRate: { num: 25, den: 1 }, durationTicks: 60 * TICKS_PER_SECOND, loop: null, tracks: [], cues: [] };
}

export type ScoreRead =
  | { status: "ok"; score: Score }
  /** No score stored (a take from before #380): play an empty, virtual score. */
  | { status: "legacy"; score: Score }
  | { status: "unsupported"; version: unknown }
  | { status: "invalid"; issues: string[] };

/** Read a stored score without changing it. */
export function readScore(raw: unknown): ScoreRead {
  if (raw === undefined || raw === null) return { status: "legacy", score: emptyScore() };
  const version = typeof raw === "object" ? (raw as { version?: unknown }).version : undefined;
  if (version !== PLAYBACK_SCORE_VERSION) return { status: "unsupported", version };
  const parsed = scoreSchema.safeParse(raw);
  return parsed.success ? { status: "ok", score: parsed.data }
    : { status: "invalid", issues: parsed.error.issues.map((i) => `${i.path.join(".") || "score"}: ${i.message}`) };
}

/** The score stored with a scene or take snapshot. */
export function scoreOf(snapshot: { settings: Record<string, unknown> }): ScoreRead {
  return readScore(snapshot.settings[PLAYBACK_SETTINGS_KEY]);
}

/** Cue order: fire tick, then `order`, then `id`. */
export function compareCues(a: { tick: number; cue: Cue }, b: { tick: number; cue: Cue }): number {
  return a.tick - b.tick || a.cue.order - b.cue.order || (a.cue.id < b.cue.id ? -1 : a.cue.id > b.cue.id ? 1 : 0);
}
export { MAX_TICK };
